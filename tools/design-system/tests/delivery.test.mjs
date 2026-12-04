import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import delivery from '../../../app/src/design-system/delivery.js';
const tokens = JSON.parse(readFileSync(new URL('../../../design-system/tokens.json',import.meta.url)));
const timing = Object.fromEntries(Object.entries({busyDelay:'delay.busy',busyHold:'hold.busy',fail:'delay.fail',receipt:'hold.receipt',note:'hold.note'}).map(([key,name])=>[key,parseInt(tokens.motion.timing[name].value,10)]));
function fixture(options) {
  let now=0, id=0;
  const timers=new Map();
  const clock={performance:{now:()=>now},setTimeout(fn,d){timers.set(++id,{fn,at:now+d});return id;},clearTimeout(k){timers.delete(k);}};
  const model=delivery.createDelivery(timing,clock,options);
  function tick(ms) {
    const end=now+ms;
    for(;;) {
      const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if(!next||next[1].at>end) break;
      now=next[1].at; timers.delete(next[0]); next[1].fn();
    }
    now=end;
  }
  return {model,tick,state:model.getState};
}
test('a fast acknowledgment never shows a spinner; receipt expires after eight seconds',()=>{
  const {model,tick,state}=fixture();
  const req=model.send(60,40);tick(150);model.resolve(req,true);
  assert.equal(state().phase,'confirmed');assert.equal(state().busy,false);
  tick(7999);assert.equal(state().phase,'confirmed');tick(1);assert.equal(state().phase,'idle');
});
test('busy begins at 200 ms and holds for 500 ms while the control readback updates immediately',()=>{
  const {model,tick,state}=fixture();
  const req=model.send('on','off');
  tick(199);assert.equal(state().busy,false);tick(1);assert.equal(state().busy,true);
  tick(150);model.resolve(req,true);assert.equal(state().confirmed,'on');assert.equal(state().phase,'sending');
  tick(349);assert.equal(state().busy,true);tick(1);assert.equal(state().phase,'confirmed');assert.equal(state().busy,false);
});
test('switch track and receipt follow the real readback without a 500 ms floor',()=>{
  const {model,tick,state}=fixture({holdBusy:false});
  const req=model.send(true,false);tick(350);model.resolve(req,true);
  assert.equal(state().confirmed,true);assert.equal(state().phase,'confirmed');assert.equal(state().busy,false);
});
test('only the latest request can settle; the current timed-out request may receive a late readback',()=>{
  const {model,tick,state}=fixture();
  const first=model.send(30);const fresh=model.send(80);assert.equal(model.resolve(first,true),false);
  tick(3999);assert.equal(state().phase,'sending');tick(1);assert.equal(state().phase,'failed');
  model.resolve(fresh,true);assert.equal(state().confirmed,80);assert.equal(state().phase,'confirmed');
});
test('retry, Undo and neutral note keep separate lifetimes',()=>{
  const {model,tick,state}=fixture();
  let req=model.send(60,40);model.resolve(req,false);assert.equal(state().phase,'failed');
  req=model.send(60,40,'retry');model.resolve(req,true);assert.equal(state().confirmed,60);
  req=model.send(40,60,'undo');model.resolve(req,true);assert.equal(state().phase,'restored');
  tick(3999);assert.equal(state().phase,'restored');tick(1);assert.equal(state().phase,'idle');
  model.note('Saved');tick(3999);assert.equal(state().phase,'note');tick(1);assert.equal(state().phase,'idle');
});
test('receipt clock resumes with remaining time only after every pause clears',()=>{
  const {model,tick,state}=fixture();
  const req=model.send(true);model.resolve(req,true);tick(2600);
  model.pause('pointer',true);model.pause('focus',true);tick(8000);model.pause('hidden',true);model.pause('pointer',false);
  tick(8000);model.pause('focus',false);tick(1000);model.pause('hidden',false);
  tick(5399);assert.equal(state().phase,'confirmed');tick(1);assert.equal(state().phase,'idle');
});
test('reset and disposal retire pending callbacks',()=>{
  const {model,tick,state}=fixture();const req=model.send('a');model.reset();
  assert.equal(model.resolve(req,true),false);tick(4000);assert.equal(state().phase,'idle');
  const other=model.send('b');model.dispose();assert.equal(model.resolve(other,true),false);
});
test('a retry preserves the meaning of a failed Undo or withdrawal',()=>{
  for (const [operation,phase] of [['undo','restored'],['withdraw','note']]) {
    const {model,state}=fixture();
    model.resolve(model.send('off','on',operation),false);
    model.resolve(model.send('off','on','retry'),true);
    assert.equal(state().phase,phase);
    assert.equal(state().confirmed,'off');
  }
});
test('Choices receives a full note window after the last pause clears',()=>{
  const {model,tick,state}=fixture({freshWindow:true});
  model.note('Removed');tick(3900);
  model.pause('pointer',true);model.pause('focus',true);tick(4000);
  model.pause('pointer',false);tick(4000);model.pause('focus',false);
  tick(3999);assert.equal(state().phase,'note');tick(1);assert.equal(state().phase,'idle');
});
test('a switch readback for a superseded request changes only the track',()=>{
  const {model,state}=fixture({trackReadbacks:true,holdBusy:false});
  const first=model.send(true,false),second=model.send(false,false);
  model.resolve(first,true,true);assert.equal(state().confirmed,true);
  assert.equal(state().phase,'sending');assert.equal(state().value,false);
  model.resolve(second,true,false);assert.equal(state().confirmed,false);
});
test('opposite group commands transfer a visible busy indication without restarting its floor',()=>{
  const {model,tick,state}=fixture({transferBusy:true});
  model.send('on','off');tick(350);
  const next=model.send('off','off');assert.equal(state().busy,true);
  model.resolve(next,true);tick(349);assert.equal(state().busy,true);
  tick(1);assert.equal(state().phase,'confirmed');assert.equal(state().confirmed,'off');
});
test('a hovered slider restoration note keeps its remaining lifetime',()=>{
  const {model,tick,state}=fixture({holdNotes:true});
  model.resolve(model.send(30,60,'undo'),true);tick(3000);
  model.pause('pointer',true);tick(6200);assert.equal(state().phase,'restored');
  model.pause('pointer',false);tick(999);assert.equal(state().phase,'restored');tick(1);assert.equal(state().phase,'idle');
});
