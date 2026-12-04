import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { withSpecimen, evidenceDir } from '../proof-helpers.mjs';

async function recording(page, name, checks) {
  const trace = await page.evaluate(() => window.HomeDSPreviewTrace);
  assert.ok(trace.length);
  if (process.env.DS_RECORD === '1') {
    await mkdir(evidenceDir,{recursive:true});
    await writeFile(path.join(evidenceDir,name+'-lifecycle.json'),JSON.stringify({clock:'Playwright Chromium virtual clock',checks,trace},null,2)+'\n');
  }
}
async function clock(page) {
  await page.clock.install({time:new Date('2026-12-04T10:41:00Z')});
  await page.clock.pauseAt(new Date('2026-12-04T10:41:01Z'));
}
test('Switch readback, delayed knob, receipt pause, keyboard undo, failure and second-tap retry', async() => {
  await withSpecimen(async({page}) => {
    await clock(page);
    const live=page.locator('#switch [data-live]'), sw=live.getByRole('switch',{name:'Rear left power'});
    const phase=()=>page.locator('#switch').getAttribute('data-phase');
    await sw.focus(); await sw.press('Space');
    assert.equal(await sw.getAttribute('aria-checked'),'true');
    assert.equal(await sw.getAttribute('data-filled'),'false');
    assert.equal(await sw.getAttribute('aria-description'),null);
    assert.equal(await sw.getAttribute('aria-describedby'),'rear-left-status');
    assert.match(await live.innerText(),/Turning on…/);
    await page.clock.runFor(199); assert.equal(await sw.getAttribute('data-state'),'asked');
    await page.clock.runFor(1); assert.equal(await sw.getAttribute('data-state'),'sending');
    await page.clock.runFor(150); assert.equal(await phase(),'confirmed');
    assert.equal(await sw.getAttribute('data-filled'),'true'); assert.match(await live.getByRole('status').innerText(),/confirmed 10:41/);
    await page.clock.runFor(8100); assert.equal(await phase(),'confirmed');
    await sw.press('Control+z'); await page.clock.runFor(350);
    assert.equal(await phase(),'restored'); assert.equal(await sw.getAttribute('aria-checked'),'false');
    await page.clock.runFor(3999); assert.equal(await phase(),'restored');
    await page.clock.runFor(1); assert.equal(await phase(),'idle');
    await page.getByLabel('Simulated outcome').selectOption('timeout');
    await sw.press('Enter'); await page.clock.runFor(3999); assert.equal(await phase(),'sending');
    await page.clock.runFor(1); assert.equal(await phase(),'failed'); assert.match(await live.innerText(),/Couldn’t turn on/);
    assert.equal(await sw.getAttribute('aria-checked'),'false');
    await page.getByLabel('Simulated outcome').selectOption('confirm'); await sw.press('Space'); await page.clock.runFor(350);
    assert.equal(await phase(),'confirmed'); assert.equal(await page.locator('#switch').getAttribute('data-operation'),'retry');
    await page.keyboard.press('Tab'); await page.clock.runFor(7999); assert.equal(await phase(),'confirmed');
    await page.clock.runFor(1); assert.equal(await phase(),'idle');
    await recording(page,'switch',['199/200 ms delayed knob','350 ms immediate readback, switch bypasses busy hold','focused receipt held beyond 8 s','Control+Z restores prior power','4000 ms note','4000 ms timeout','new tap retries','8000 ms unpaused receipt']);
  },{name:'switch'});
});
test('Slider key preview, confirmation floor, focus hand-off, retry, timeout and announcements', async() => {
  await withSpecimen(async({page}) => {
    await clock(page);
    const section=page.locator('#slider'), live=section.locator('[data-live]'), slider=live.getByRole('slider',{name:'Brightness'});
    const phase=()=>section.getAttribute('data-phase');
    await slider.focus(); assert.equal(await slider.getAttribute('aria-valuetext'),'40%');
    await page.keyboard.down('ArrowRight'); await page.keyboard.down('ArrowRight');
    assert.equal(await phase(),'idle'); assert.equal(await slider.getAttribute('aria-valuetext'),'42%');
    await page.keyboard.up('ArrowRight'); await page.clock.runFor(199);
    assert.equal(await section.getAttribute('data-busy'),'false'); await page.clock.runFor(1);
    assert.equal(await section.getAttribute('data-busy'),'true'); await page.clock.runFor(499);
    assert.equal(await phase(),'sending'); await page.clock.runFor(1); assert.equal(await phase(),'confirmed');
    await page.clock.runFor(1); assert.equal(await live.getByRole('status').innerText(),'Confirmed 42%');
    const undo=live.getByRole('button',{name:'Undo: set 03 Rear right back to 40%'}); await undo.focus(); await page.clock.runFor(8100);
    assert.equal(await phase(),'confirmed'); await undo.press('Enter'); assert.equal(await slider.evaluate(e=>e===document.activeElement),true);
    await page.clock.runFor(700); assert.equal(await phase(),'restored'); await page.clock.runFor(1);
    assert.equal(await live.getByRole('status').innerText(),'Restored 40%');
    await page.clock.runFor(3999); assert.equal(await phase(),'idle');
    await page.getByLabel('Simulated outcome').selectOption('timeout'); await slider.press('ArrowRight');
    await page.clock.runFor(3999); assert.equal(await phase(),'sending'); await page.clock.runFor(1);
    assert.equal(await phase(),'failed'); assert.equal(await slider.getAttribute('aria-valuetext'),'40%');
    await page.clock.runFor(1); assert.equal(await live.getByRole('status').innerText(),'Couldn’t confirm 41%. Brightness is 40%');
    await page.getByLabel('Simulated outcome').selectOption('confirm');
    const retry=live.getByRole('button',{name:'Try again: set 03 Rear right to 41%'}); await retry.focus(); await retry.press('Enter');
    assert.equal(await slider.evaluate(e=>e===document.activeElement),true);
    await page.clock.runFor(700); assert.equal(await phase(),'confirmed'); assert.equal(await slider.getAttribute('aria-valuetext'),'41%');
    await page.clock.runFor(7999); assert.equal(await phase(),'confirmed'); await page.clock.runFor(1); assert.equal(await phase(),'idle');
    await recording(page,'slider',['held-key previews send once on keyup','200 ms delayed busy','500 ms busy floor','focus holds receipt beyond 8 s','Undo/Try again return focus to native range','4000 ms restored note and timeout','8000 ms unpaused receipt']);
  },{name:'slider'});
});
test('Switch and Slider phone hits, natively disabled controls, reduced motion and forced colours',async() => {
  for (const name of ['switch','slider']) await withSpecimen(async({page})=>{
    await page.emulateMedia({reducedMotion:'reduce',forcedColors:'active'});
    const live=page.locator('[data-live]');
    if(name==='switch') {
      const sw=live.getByRole('switch'); await sw.scrollIntoViewIfNeeded();
      const hit=await sw.evaluate(el=>{
        const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
        return [[-21,0],[21,0],[0,-21],[0,21]].every(([dx,dy])=>el.contains(document.elementFromPoint(x+dx,y+dy)));
      }); assert.equal(hit,true);
      assert.equal(await page.getByRole('switch',{name:'Disabled off'}).isDisabled(),true);
      await sw.tap(); assert.equal(await sw.getAttribute('aria-checked'),'true');
      assert.equal(await sw.locator('.ds-switch-knob').evaluate(e=>getComputedStyle(e).transitionProperty),'background-color, color');
    } else {
      const control=live.locator('.ds-slider-control').first(); const box=await control.boundingBox(); assert.equal(box.height,44);
      await control.tap({position:{x:Math.round(box.width*.6),y:1}});
      const native=live.getByRole('slider',{name:'Brightness'}); assert.equal(Number(await native.getAttribute('aria-valuenow'))%5,0);
      assert.match(await page.locator('[data-case="Offline"] input').getAttribute('aria-valuetext'),/Offline, last 35%/);
      assert.equal(await page.locator('[data-case="Warmth while off"] input').getAttribute('aria-valuetext'),'2700 K, light off');
      assert.equal(await page.locator('[data-case="Warmth while off"] input').isDisabled(),true);
      assert.equal(await native.evaluate(e=>getComputedStyle(e.parentElement).transitionDuration),'0s');
    }
  },{name,width:390,height:844});
});
test('Switch superseded successful readback moves the track without changing the newer request',async() => {
  await withSpecimen(async({page})=>{
    await clock(page);
    const sw=page.locator('[data-live]').getByRole('switch'), line=page.locator('#rear-left-status');
    await sw.press('Enter'); await page.clock.runFor(100);
    await page.getByLabel('Simulated outcome').selectOption('fail');
    await page.getByLabel('Response time').selectOption('1000'); await sw.press('Enter');
    await page.clock.runFor(250);
    assert.equal(await sw.getAttribute('aria-checked'),'false'); assert.equal(await sw.getAttribute('data-filled'),'true');
    assert.match(await line.innerText(),/Turning off…/); assert.equal(await page.locator('[data-live] [role=status]').innerText(),'');
    await page.clock.runFor(750); assert.equal(await sw.getAttribute('aria-checked'),'true');
    assert.match(await line.innerText(),/Couldn’t turn off/);
  },{name:'switch'});
});
test('Slider pointer capture, cancelled drag, native AT increment, queued keys and action Escape',async() => {
  await withSpecimen(async({page})=>{
    await clock(page);
    const live=page.locator('[data-live]'), level=live.getByRole('slider',{name:'Brightness'}), control=live.locator('.ds-slider-control').first();
    const b=await control.boundingBox();
    await page.mouse.move(b.x+b.width*.6,b.y+b.height/2); await page.mouse.down();
    assert.equal(await level.getAttribute('aria-valuetext'),'61%');
    await page.keyboard.press('Escape'); await page.mouse.up(); await page.clock.runFor(1);
    assert.equal(await level.getAttribute('aria-valuetext'),'40%'); assert.equal(await live.getByRole('status').innerText(),'Cancelled, nothing sent');
    assert.equal(await page.locator('#slider').getAttribute('data-phase'),'idle');
    await page.mouse.move(b.x+b.width*.6,b.y+b.height/2); await page.mouse.down();
    await page.mouse.move(b.x+b.width+30,b.y+b.height/2); await page.mouse.up();
    assert.equal(await level.getAttribute('aria-valuetext'),'100%');
    await page.clock.runFor(700);
    await level.evaluate(e=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,51);
      e.dispatchEvent(new Event('change',{bubbles:true}));
    });
    assert.equal(await level.getAttribute('aria-valuetext'),'51%');
    await level.press('ArrowRight'); await level.press('ArrowRight');
    assert.equal(await level.getAttribute('aria-valuetext'),'53%');
    await page.clock.runFor(700); assert.equal(await page.locator('#slider').getAttribute('data-phase'),'sending');
    assert.doesNotMatch(await live.innerText(),/Confirmed/);
    await page.clock.runFor(701); assert.equal(await live.getByRole('status').innerText(),'Confirmed 53%');
    const undo=live.getByRole('button',{name:/^Undo/}); await undo.focus(); await undo.press('Escape');
    assert.equal(await level.evaluate(e=>e === document.activeElement),true); assert.equal(await undo.count(),1);
    await page.keyboard.down('ArrowLeft'); assert.equal(await undo.count(),0); await live.getByRole('slider',{name:'Warmth'}).focus();
    await page.keyboard.up('ArrowLeft'); assert.equal(await page.locator('#slider').getAttribute('data-phase'),'sending');
  },{name:'slider'});
});
test('Saved settings confirm silently, modeled power stays local, and offline power cannot send',async() => {
  await withSpecimen(async({page})=>{
    await clock(page);
    const mode=page.getByLabel('Switch example'), live=page.locator('[data-live]');
    await mode.selectOption('setting'); const setting=live.getByRole('switch',{name:'Move while lit'});
    await setting.press('Space'); await page.clock.runFor(199);
    assert.doesNotMatch(await live.innerText(),/Saving/); await page.clock.runFor(1); assert.match(await live.innerText(),/Saving…/);
    await page.clock.runFor(150); assert.equal(await setting.getAttribute('aria-checked'),'true');
    assert.equal(await live.getByRole('status').innerText(),''); assert.equal(await page.locator('#switch').getAttribute('data-phase'),'idle');
    await page.getByLabel('Simulated outcome').selectOption('fail'); await setting.press('Space'); await page.clock.runFor(350);
    assert.equal(await live.getByRole('status').innerText(),'Couldn’t save move while lit.');
    await mode.selectOption('virtual'); const modeled=live.getByRole('switch'); await modeled.press('Space');
    assert.equal(await modeled.getAttribute('aria-checked'),'true'); assert.equal(await page.locator('#switch').getAttribute('data-phase'),'idle');
    await mode.selectOption('offline'); assert.equal(await live.getByRole('switch').isDisabled(),true);
    assert.match(await live.innerText(),/Offline since 10:12/);
  },{name:'switch'});
});
test('Level can wake a fixture and undo back to Off; external notes expire and Offline preserves readback',async() => {
  await withSpecimen(async({page})=>{
    await clock(page);
    const mode=page.getByLabel('Fixture state'), live=page.locator('[data-live]');
    const level=live.getByRole('slider',{name:'Brightness'}), warm=live.getByRole('slider',{name:'Warmth'});
    await mode.selectOption('off'); assert.equal(await level.getAttribute('aria-valuetext'),'Off'); assert.equal(await warm.isDisabled(),true);
    await level.press('ArrowRight'); assert.equal(await level.getAttribute('aria-valuetext'),'1%');
    await page.clock.runFor(700); assert.equal(await warm.isDisabled(),false);
    await live.getByRole('button',{name:/^Undo/}).press('Enter'); assert.match(await live.innerText(),/Turning off…/);
    await page.clock.runFor(701); assert.equal(await level.getAttribute('aria-valuetext'),'Off');
    assert.equal(await live.getByRole('status').innerText(),'Restored, light off');
    await mode.selectOption('wall'); await page.clock.runFor(1); assert.equal(await level.getAttribute('aria-valuetext'),'75%');
    assert.equal(await live.getByRole('status').innerText(),'Set at the wall switch, 75%');
    await page.clock.runFor(4000); assert.equal(await page.locator('#slider').getAttribute('data-phase'),'idle');
    await mode.selectOption('offline'); assert.equal(await level.isDisabled(),true); assert.equal(await warm.isDisabled(),true);
    assert.equal(await level.getAttribute('aria-valuetext'),'Offline, last 75%');
  },{name:'slider'});
});
test('Board boolean attributes and normal React boolean props operate the same controls',async() => {
  await withSpecimen(async({page})=>{
    await page.evaluate(()=>{
      const el=document.createElement('div'); el.id='prop-contract'; document.body.append(el);
      const {createElement:h}=React;
      ReactDOM.flushSync(()=>ReactDOM.createRoot(el).render(h(React.Fragment,null,
        h(HomeDS.Switch,{checked:'false',disabled:'false',stretch:'false',label:'False switch'}),
        h(HomeDS.Switch,{checked:'true',disabled:'',stretch:'true',label:'True switch'}),
        h(HomeDS.Slider,{label:'False slider',disabled:'false',tracking:'false',fill:'false',reducedMotion:'false'}),
        h(HomeDS.Slider,{label:'True slider',disabled:true,tracking:'true',fill:'',reducedMotion:true}))));
    });
    const area=page.locator('#prop-contract'), off=area.getByRole('switch',{name:'False switch'}), on=area.getByRole('switch',{name:'True switch'});
    assert.equal(await off.isDisabled(),false); assert.equal(await off.getAttribute('aria-checked'),'false');
    assert.equal(await on.isDisabled(),true); assert.equal(await on.getAttribute('aria-checked'),'true');
    assert.deepEqual(await area.locator('.ds-switch-label').evaluateAll(es=>es.map(e=>e.dataset.stretch)),['false','true']);
    assert.equal(await area.getByRole('slider',{name:'False slider'}).isEnabled(),true);
    assert.equal(await area.getByRole('slider',{name:'True slider'}).isDisabled(),true);
    assert.deepEqual(await area.locator('.ds-slider').evaluateAll(es=>es.map(e=>[e.dataset.follow,e.dataset.fill,e.dataset.reduced])),[['false','false','false'],['true','true','true']]);
  },{name:'switch'});
});
