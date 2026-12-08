import {deferred} from '../tray-proof/deferred.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import api from '../../../app/src/design-system/den-fixture-client.js';
import delivery from '../../../app/src/design-system/delivery.js';
import {installReplay} from '../tray-proof/fixture-replay.mjs';

const timing = {busyDelay:200,busyHold:500,receipt:8000,note:4000,fail:4000};
const clock = {performance:{now:()=>0},setTimeout:()=>1,clearTimeout:()=>{}};
const socket = n => 'victoria-den-mount-0' + n;
test('two optical witnesses bind replacement hardware; only a matching receiver pin admits commands',async()=>{
  let routeHandler;
  const replay = await installReplay({addInitScript:async()=>{},route:async(_,run)=>{routeHandler=run;}});
  const base = replay.runtime.coordinator;
  async function request(path,body) {
    const req={url:()=>new URL(base+path,'https://fixture.invalid').href,method:()=>body?'POST':'GET',
      headers:()=>({'x-home-den-live-csrf':'1'}),postDataJSON:()=>body};
    return routeHandler({request:()=>req,fulfill:async({status,body:json})=>({status,data:JSON.parse(json)})});
  }
  const socketId=socket(4);
  const mapping=(action,extra={})=>request('/hue-sockets',{action,socket:socketId,revision:replay.map.revision,...extra});
  const state=async()=>(await request('/installed-control')).data;
  const readTarget=async()=>(await state()).targets.find(t=>t.id===socketId);
  async function turnOff(event_id) {
    const {visit_id,mapping_revision,epoch,control_revision}=await state();
    return request('/installed-control',{action:'apply',event_id,target:socketId,channel:'power',value:false,
      visit_id,mapping_revision,epoch,control_revision});
  }
  const replacement=replay.simulateReplacement(socketId);
  assert.notEqual(replacement.identity,replacement.previousIdentity);
  assert.equal(replacement.entity,replacement.previousEntity);
  assert.equal((await mapping('remove')).status,200);
  assert.equal(replay.map.entities[replacement.entity],'Rear left');
  const identify=await mapping('identify',{entity:replacement.entity,request_id:'first'});
  assert.equal((await mapping('confirm',{token:identify.data.token})).data.verified,false);
  assert.equal((await readTarget()).available,false);
  assert.equal((await readTarget()).on,null);
  assert.deepEqual((await readTarget()).channels,[]);
  const verify=await mapping('verify',{request_id:'second'});
  assert.equal((await mapping('confirm',{token:verify.data.token})).data.verified,true);
  assert.equal(replay.map.sockets[3].entity,replacement.entity);
  assert.equal((await readTarget()).reason,'receiver_operator_approval_required');
  assert.equal((await turnOff('waiting')).status,409);
  assert.equal(replay.lights[3].on,true);
  assert.deepEqual(replay.commands.filter(c=>c.path.endsWith('/hue-sockets')).map(c=>c.action),
    ['remove','identify','confirm','verify','confirm']);
  const requestsBeforeConfig=replay.network.length;
  replay.configureOperatorPin(replacement.entity,replacement.previousIdentity);
  assert.equal(replay.network.length,requestsBeforeConfig);
  assert.equal((await readTarget()).reason,'receiver_operator_approval_required');
  const beforeApproval=replay.network.length;
  replay.configureOperatorPin(replacement.entity,replacement.identity);
  assert.equal(replay.network.length,beforeApproval);
  assert.equal((await readTarget()).available,true);
  assert.equal((await turnOff('after-approval')).data.status,'confirmed');
  assert.equal(replay.lights[3].on,false);
});
async function setup(opts = {}) {
  const commands = [], failures = new Set(), lights = [1,2,3,4].map(n => ({
    id:socket(n), sockets:[socket(n)], label:'Socket 0' + n, available:true, channels:['power','brightness','kelvin'],
    on:true,brightness_pct:40,kelvin:3000,min_kelvin:2200,max_kelvin:6500
  }));
  const state = {schema:'den-installed-control-1', epoch:'a', visit_id:'v',mapping_revision:'m', control_revision:1,
    available:true,targets:[...lights,{id:'area:all',available:true,sockets:lights.map(r=>r.id),channels:['power']}]};
  const client = {writable:true, read:async()=>structuredClone(state), post:async body => {
    commands.push({...body});
    if (body.action === 'remember') return {status:'saved',preference_id:'p-' + body.event_id};
    if (body.action === 'undo') return {status:'removed'};
    const matched = lights.filter(l=>body.target === 'area:all' || l.id === body.target);
    assert.equal(body.control_revision,state.control_revision);
    state.control_revision++;
    const receipts = matched.map(l=>{
      if (failures.has(l.id)) return {socket:l.id,status:'unconfirmed',actual:null};
      if (body.channel === 'power') l.on = body.value;
      if (body.channel === 'brightness') {l.on=true;l.brightness_pct=body.value;}
      if (body.channel === 'kelvin') l.kelvin = Math.floor(1000000 / Math.round(1000000 / body.value));
      return {socket:l.id,status:'confirmed',actual:{on:l.on,brightness:Math.min(254,Math.round(l.brightness_pct * 255 / 100)),kelvin:l.kelvin}};
    });
    const ok = receipts.filter(r=>r.status==='confirmed').length;
    return {event_id:body.event_id,receipts,status:ok===matched.length?'confirmed':ok?'partial':'unconfirmed',
      lesson:ok && matched.length===1 && body.channel!=='power'?{activity:'resting',scopes:['household']}:null};
  }};
  let seq = 0;
  const store = new api.FixtureStore({client,room:()=>null, clock, delivery:delivery.createDelivery,timing,
    now:()=>Date.UTC(2026,11,4,10,41),uuid:()=>String(++seq),...opts});
  store.setMode('installed'); await store.refresh();
  return {store,lights,client,state,commands,failures};
}
test('one real readback enables the row; repeat -> corrected activity save -> targeted undo', async()=>{
  const {store,commands} = await setup();
  const id=socket(3);
  assert.equal(store.byId(id).name,'Rear right');
  await store.change(id,'brightness',50);
  assert.equal(store.lessons.get(id).inRow,false);
  await store.change(id,'brightness',60);
  assert.equal(store.lessons.get(id).inRow,true);
  store.correction='reading';
  assert.equal(await store.lesson(id),true);
  assert.match(store.line(id).text,/Saved for reading/);
  assert.deepEqual(commands[2],{action:'remember',scope:'household',activity:'reading',event_id:commands[1].event_id});
  await store.undo(id);
  assert.deepEqual(commands[3],{action:'undo',preference_id:'p-' + commands[1].event_id});
  assert.equal(store.byId(id).brightness,60);
  assert.equal(store.line(id).text,'Removed');
  store.stop();
});
test('only the owner-selected task overrides the receiver lesson; scope and channel must be offered',async()=>{
  const {store,commands,client}=await setup(),id=socket(3);
  const post=client.post;
  await store.change(id,'brightness',55);
  assert.equal(store.offer(id,false),null);
  assert.equal(store.offer(id,true).task,'resting');
  await store.lesson(id);
  assert.deepEqual(commands.at(-1),{action:'remember',event_id:commands[0].event_id,scope:'household'});
  assert.equal(store.savedCorrection('resting'),false);
  store.correction='reading';
  for(const [channel,value,scopes] of [['power',false,['household']],['brightness',65,['owner']]]) {
    client.post=async packet=>({...await post(packet),lesson:{activity:'resting',scopes}});
    await store.change(id,channel,value);
    assert.equal(store.offer(id,true),null);
    assert.equal(await store.lesson(id),false);
  }
  assert.equal(commands.filter(packet=>packet.action==='remember').length,1);
  store.stop();
});
test('the confirmed change stays in place during Save; retry keeps the chosen task and original event',async()=>{
  const {store,commands,client,state}=await setup(),id=socket(3);
  store.correction='reading';
  await store.change(id,'brightness',60);
  const change=store.ownerChange(id), line=store.line(id);
  const post=client.post;
  let fail;
  client.post=async packet=>{
    const result=await post(packet);
    if(packet.action==='remember') await new Promise((_,reject)=>{fail=reject;});
    return result;
  };
  const pending=store.lesson(id);
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(store.line(id),line);
  assert.equal(store.offer(id,true).task,'reading');
  assert.equal(await store.lesson(id),false);
  assert.equal(store.savedCorrection('reading'),false);
  fail(new Error('Lost mock response'));
  assert.equal(await pending,false);
  assert.equal(store.offer(id,true),null);
  assert.equal(store.line(id).action,'retry');
  store.correction='working';
  client.post=post;
  const retried=store.retry(id);
  assert.equal(store.line(id).text,'Saving…');
  assert.equal(store.offer(id,true),null);
  assert.equal(await retried,true);
  assert.deepEqual(commands[1],commands[2]);
  assert.equal(commands[2].activity,'reading');
  assert.equal(store.line(id).text,'Saved for reading');
  const pref='p-'+commands[0].event_id;
  state.preferences=[{id:pref}];
  await store.refresh();
  assert.equal(store.savedCorrection('reading'),true);
  assert.deepEqual(store.ownerChange(id),change);
  await store.undo(id);
  assert.deepEqual(commands[3],{action:'undo',preference_id:pref});
  assert.equal(store.savedCorrection('reading'),false);
  assert.equal(store.line(id).text,'Removed');
  assert.deepEqual(store.ownerChange(id),change);
  assert.equal(store.byId(id).brightness,60);
  state.control_revision++;
  await store.refresh();
  assert.equal(store.ownerChange(id),null);
  store.stop();
});
test('a saved correction outlasts the transient receipt; stale reads cannot erase it and fresh withdrawals do',async()=>{
  const {store,client,state,commands}=await setup(),id=socket(3);
  store.correction='reading';
  await store.change(id,'brightness',55);
  const snapshot=structuredClone({...state,preferences:[]});
  let releaseRead;
  client.read=()=>new Promise(resolve=>{releaseRead=()=>resolve(snapshot);});
  const stale=store.refresh();
  assert.equal(await store.lesson(id),true);
  releaseRead();
  assert.equal(await stale,false);
  store.entries.get(id).delivery.reset();
  assert.equal(store.line(id),null);
  assert.equal(store.savedCorrection('reading'),true);
  assert.equal(store.ownerChange(id).value,55);
  client.read=async()=>({...state,preferences:[]});
  await store.refresh();
  assert.equal(store.savedCorrection('reading'),false);
  assert.equal(store.ownerChange(id).value,55);
  assert.deepEqual(commands.map(c=>c.action),['apply','remember']);
  store.stop();
});
test('unconfirmed physical result retains readback; Try again refreshes fences; source owns the receipt',async()=>{
  const {store,commands,failures}=await setup();
  failures.add(socket(2));
  assert.equal(await store.change(socket(2),'kelvin',2700,'room'),false);
  assert.equal(store.line(socket(2)),null);
  assert.equal(store.line(socket(2),'room').action,'retry');
  assert.equal(store.byId(socket(2)).kelvin,3000);
  failures.clear();
  await store.retry(socket(2));
  assert.notEqual(commands[0].event_id,commands[1].event_id);
  assert.equal(store.byId(socket(2)).kelvin,2702);
  await store.undo(socket(2));
  assert.equal(commands[2].value,3000);
  assert.equal(store.byId(socket(2)).kelvin,3003);
  store.stop();
});
test('Hue sliders retain verified acknowledgements while the receiver snapshot catches up', async()=>{
  for (const [channel, requested, field, from, confirmed] of [
    ['brightness',75,'brightness_pct',40,75], ['kelvin',2700,'kelvin',3000,2702]
  ]) {
    const {store,client,state,lights,commands}=await setup(), id=socket(2);
    lights.forEach(row=>{row.verified=true;});
    await store.refresh();
    const before=structuredClone(state), read=client.read, post=client.post;
    let receipt;
    client.post=async packet=>{receipt=await post(packet);return receipt;};
    client.read=async()=>({...before,last_receipt:receipt});
    assert.equal(await store.change(id,channel,requested),true);
    assert.equal(store.byId(id)[channel],confirmed,channel+' must not snap to the pre-write readback');
    assert.ok(store.ownerChange(id));
    assert.equal(await store.undo(id),false,'an old revision cannot send Undo');
    assert.equal(commands.length,1);

    const staleValues=structuredClone(before.targets);
    staleValues[0].brightness_pct=42;
    client.read=async()=>({...state,targets:staleValues,last_receipt:receipt});
    await store.refresh();
    assert.equal(store.byId(id)[channel],confirmed,'the receipt can be newer than the bulb data in the same GET');
    assert.equal(store.byId(socket(1)).brightness,42,'other bulbs still refresh');

    client.read=async()=>({...await read(),last_receipt:receipt});
    await store.refresh();
    assert.equal(store.byId(id)[channel],confirmed);
    assert.equal(store.line(id).action,'undo');
    const beforeUndo=structuredClone(state);
    client.read=async()=>({...beforeUndo,last_receipt:receipt});
    assert.equal(await store.undo(id),true);
    const restored=channel==='kelvin'?3003:from;
    assert.equal(store.byId(id)[channel],restored,'Undo also retains its verified acknowledgement');

    // A different observation has its own value and must supersede the held receipt.
    state.control_revision++;
    lights[1][field]=channel==='kelvin'?3200:55;
    client.read=read;
    await store.refresh();
    assert.equal(store.byId(id)[channel],lights[1][field]);
    store.stop();
  }
});
test('Hue acknowledgements yield to a later command, loss of approval, or an expired snapshot window', async()=>{
  for (const stateChange of ['later command','approval lost','expired']) {
    let now=Date.UTC(2026,11,4,10,41);
    const {store,client,state,lights,commands}=await setup({now:()=>now}), id=socket(2);
    lights.forEach(row=>{row.verified=true;});
    await store.refresh();
    const staleTargets=structuredClone(state.targets), post=client.post;
    let latest;
    client.post=async packet=>{latest=await post(packet);return latest;};
    client.read=async()=>({...state,last_receipt:latest,targets:staleTargets});
    assert.equal(await store.change(id,'brightness',75),true);
    assert.equal(store.byId(id).brightness,75);
    if (stateChange==='later command') {latest={...latest,event_id:'different-owner-request'};state.control_revision++;}
    if (stateChange==='approval lost') {
      staleTargets[1].available=false; staleTargets[1].reason='receiver_operator_approval_required';
    }
    if (stateChange==='expired') now+=5000;
    await store.refresh();
    assert.equal(store.byId(id).brightness,40,stateChange);
    assert.equal(store.ownerChange(id),null);
    assert.equal(commands.length,1);
    store.stop();
  }
});
test('the receiver acknowledgement revision distinguishes a stale report from a later reversion to the old level', async()=>{
  let now=Date.UTC(2026,11,4,10,41);
  const {store,client,state,lights,commands}=await setup({now:()=>now}), id=socket(2);
  lights.forEach(row=>{row.verified=true;});
  await store.refresh();
  const staleTargets=structuredClone(state.targets), post=client.post;
  let latest;
  client.post=async packet=>{
    const receipt=await post(packet);
    // Victoria increments the fence for the in-flight hold and again at confirmation.
    latest={...receipt,control_revision:++state.control_revision};
    return latest;
  };
  client.read=async()=>({...state,control_revision:state.control_revision-1,last_receipt:latest,targets:staleTargets});
  assert.equal(await store.change(id,'brightness',75),true);
  assert.equal(await store.undo(id),false);
  assert.equal(commands.length,1);

  now+=10000;
  client.read=async()=>({...state,last_receipt:latest,targets:staleTargets});
  await store.refresh();
  assert.equal(store.byId(id).brightness,75);
  assert.ok(store.ownerChange(id));

  // A later wall adjustment restores the original level without a new owner receipt.
  state.control_revision++;
  await store.refresh();
  assert.equal(store.byId(id).brightness,40);
  assert.equal(store.ownerChange(id),null);
  assert.equal(store.line(id),null);
  store.stop();
});
test('partial group uses the group endpoint, retries only failed lights and undoes only still-owned changes',async()=>{
  const {store,commands,failures}=await setup();
  failures.add(socket(4)); await store.group(false);
  assert.equal(commands[0].target,'area:all');
  assert.match(store.line('group').text,/3 of 4 off/);
  assert.deepEqual(store.groupFailures.map(r=>r.id),[socket(4)]);
  assert.equal(store.line(socket(1)),null);
  failures.clear(); await store.group(false,false,socket(4));
  assert.equal(commands[1].target,socket(4));
  await store.change(socket(1),'power',true);
  const prior = commands.length;
  await store.undo('group');
  assert.deepEqual(commands.slice(prior).map(c=>[c.target,c.value]),[[socket(2),true],[socket(3),true],[socket(4),true]]);
  assert.equal(store.rows.every(r=>r.on),true);
  store.stop();
});
test('already-on group sends zero commands, offline sockets receive no writes, external opposing readback retires Undo',async()=>{
  const {store,commands,lights}=await setup();
  await store.group(true); assert.equal(commands.length,0); assert.equal(store.line('group').text,'Already on');
  await store.change(socket(1),'brightness',55); lights[0].brightness_pct=30; await store.refresh();
  assert.equal(store.line(socket(1)),null);
  lights[1].available=false; await store.refresh(); await store.group(false);
  assert(!commands.some(c=>c.target===socket(2)));
  assert.deepEqual(store.groupFailures.map(r=>r.id),[socket(2)]);
  store.stop();
});
test('off receipts and repeated off reads retain only the last verified display warmth in this scope',async()=>{
  const {store,client,state,lights,commands}=await setup();
  const id=socket(1),lamp=lights[0];
  Object.assign(lamp,{verified:true,kelvin:3000});
  await store.refresh();
  const post=client.post;
  client.post=async packet=>{
    const receipt=await post(packet);
    lamp.kelvin=null;
    lamp.channels=['power','brightness'];
    // Only the power operation was acknowledged. An off bulb supplies no fresh Kelvin.
    delete receipt.receipts[0].actual.kelvin;
    return receipt;
  };
  assert.equal(await store.change(id,'power',false),true);
  for (let i=0;i<2;i++) {
    await store.refresh();
    const row=store.byId(id);
    assert.equal(row.kelvin,null);assert.equal(row.lastKelvin,3000);
    assert.deepEqual(row.channels,['power','brightness']);
    assert.equal(await store.change(id,'kelvin',3000),false);
  }
  assert.deepEqual(commands.map(p=>p.channel),['power']);
  for (const boundary of ['mapping_revision','epoch','visit_id']) {
    Object.assign(lamp,{on:true,kelvin:3300});await store.refresh();
    Object.assign(lamp,{on:false,kelvin:null});await store.refresh();
    assert.equal(store.byId(id).lastKelvin,3300);
    state[boundary]+='-new';await store.refresh();
    assert.equal(store.byId(id).lastKelvin,undefined);
    assert.equal(store.byId(id).kelvin,null);
  }
  Object.assign(lamp,{verified:false,on:true,kelvin:4000});await store.refresh();
  Object.assign(lamp,{verified:true,on:false,kelvin:null});await store.refresh();
  assert.equal(store.byId(id).lastKelvin,undefined);
  Object.assign(lamp,{on:true,kelvin:4000});await store.refresh();
  Object.assign(lamp,{on:false,kelvin:null,verified:false});await store.refresh();
  assert.equal(store.byId(id).lastKelvin,undefined);
  Object.assign(lamp,{verified:true,on:true,kelvin:3000});await store.refresh();
  Object.assign(lamp,{on:false,kelvin:null,min_kelvin:2700});await store.refresh();
  assert.equal(store.byId(id).lastKelvin,undefined);
  store.setMode('installed');await store.refresh();
  assert.equal(store.byId(id).lastKelvin,undefined);
  assert.equal(commands.length,1);
  store.stop();
});
// OwnerInputs discards every observation when the receiver sample ages out.
// Its registered sockets and mapping revision are still included in the public GET.
function staleReceiver(state) {
  return {...structuredClone(state),available:false,reason:'fresh_receiver_required',
    targets:state.targets.map(t=>({...t,available:false,verified:false,reason:'verified_readbacks_required',
      on:null,brightness_pct:null,kelvin:null,min_kelvin:null,max_kelvin:null,channels:[]}))};
}
test('last confirmed belongs to a verified reading and is renewed on a value change, new scope or bridge recovery',async()=>{
  let now=100;
  const {store,lights,client,state,commands}=await setup({now:()=>now});
  const stamp=n=>store.byId(socket(n)).confirmedAt;
  lights.forEach(l=>{l.verified=true;});
  Object.assign(lights[1],{on:false,brightness_pct:null,kelvin:null,channels:['power','brightness']});
  Object.assign(lights[2],{available:false,reason:'receiver_operator_approval_required'});
  Object.assign(lights[3],{verified:false,on:null,brightness_pct:null,kelvin:null});
  await store.refresh();
  assert.deepEqual([1,2,3,4].map(stamp),[100,100,undefined,undefined]);

  now=200;state.control_revision++;await store.refresh();
  assert.deepEqual([1,2].map(stamp),[100,100]);
  now=300;lights[0].kelvin=3400;await store.refresh();
  assert.deepEqual([1,2].map(stamp),[300,100]);
  const read=client.read;
  now=400;
  client.read=async()=>{now=500;return read();};
  assert.equal(await store.change(socket(1),'brightness',60),true);
  assert.equal(stamp(1),400);assert.equal(stamp(2),100);
  client.read=async()=>staleReceiver(state);now=600;await store.refresh();
  assert.deepEqual([1,2,3,4].map(stamp),Array(4).fill(undefined));
  assert.equal(store.byId(socket(1)).lastKnown.confirmedAt,400);
  assert.equal(store.byId(socket(2)).lastKnown.confirmedAt,100);
  now=700;await store.refresh();assert.equal(store.byId(socket(1)).lastKnown.confirmedAt,400);
  // One bulb changes while disconnected. Both are newly observed when the route returns.
  lights[0].brightness_pct=64;now=800;client.read=read;await store.refresh();
  assert.deepEqual([1,2,3,4].map(stamp),[800,800,undefined,undefined]);
  now=900;client.writable=false;await store.refresh();
  assert.deepEqual([1,2].map(stamp),[800,800]); // Fresh read-only session still receives approved observations.
  store.setMode('virtual');store.setMode('installed');await store.refresh();
  assert.deepEqual([1,2].map(stamp),[800,800]);
  for(const key of ['epoch','mapping_revision','visit_id']){
    now+=100;state[key]+='-new';await store.refresh();
    assert.deepEqual([1,2].map(stamp),[now,now]);
  }
  now+=100;state.mapping_revision=null;await store.refresh();
  assert.deepEqual([1,2,3,4].map(stamp),Array(4).fill(undefined));
  assert.equal(commands.length,1);
  store.stop();
});
test('stale receiver holds the first outage time and verified display only; recovery is fresh reads with no replay',async()=>{
  let now=1000;
  const room={siteId:'victoria',key:'registered-den',lights:[]};
  const {store,lights,client,state,commands}=await setup({room:()=>room,now:()=>now});
  Object.assign(lights[0],{verified:true,brightness_pct:35,kelvin:2700});
  Object.assign(lights[1],{verified:true,on:false,brightness_pct:null,kelvin:null,channels:['power','brightness']});
  Object.assign(lights[3],{verified:false,available:false,channels:[],on:null,brightness_pct:null,kelvin:null});
  await store.refresh();
  const fresh=client.read;
  const held=store.captureGesture(socket(1)), heldGroup=store.captureGesture('group');
  client.read=async()=>staleReceiver(state);
  assert.equal(await store.refresh(),false);
  function assertOffline() {
    assert.equal(store.connection,'offline');assert.equal(store.bridgeOfflineSince,1000);
    assert.ok(store.rows.every(r=>r.reason==='offline' && !r.available && !r.readback && r.on===null &&
      r.kelvin===null && r.brightness===null && !r.channels.length));
    const previous=store.byId(socket(1)).lastKnown;
    assert.equal(previous.on,true);assert.equal(previous.brightness,35);assert.equal(previous.kelvin,2700);
    assert.equal(previous.model,'Hue bulb');assert.equal(previous.verified,true);
    assert.equal(previous.minKelvin,2200);assert.equal(previous.maxKelvin,6500);
    assert.deepEqual(previous.channels,['power','brightness','kelvin']);
    assert.equal(store.byId(socket(2)).lastKnown.on,false);
    assert.equal(store.byId(socket(2)).lastKnown.brightness,null);
    assert.equal(store.byId(socket(2)).lastKnown.kelvin,null);
    assert.equal(store.byId(socket(4)).lastKnown,null);
  }
  assertOffline(); now=6000; await store.refresh();assertOffline();
  assert.equal(await store.change(socket(1),'brightness',80),false);
  assert.equal(await store.group(true),false);assert.equal(await store.retry(socket(1)),false);
  assert.equal(await store.lesson(socket(1)),false);
  store.setMode('virtual');
  assert.equal(store.connection,'online');assert.equal(store.bridgeOfflineSince,null);assert.deepEqual(store.rows,[]);
  store.setMode('installed');assertOffline();await store.refresh();assertOffline();
  const acquiredOffline=store.captureGesture(socket(1)),groupOffline=store.captureGesture('group');
  Object.assign(lights[0],{brightness_pct:58,kelvin:4100});Object.assign(lights[1],{on:true,brightness_pct:82,kelvin:3300});
  client.read=fresh;assert.equal(await store.refresh(),true);
  assert.equal(store.bridgeOfflineSince,null);assert.equal(store.connection,'online');
  assert.equal(store.byId(socket(1)).brightness,58);assert.equal(store.byId(socket(1)).kelvin,4100);
  assert.equal(store.byId(socket(2)).on,true);assert.equal(store.byId(socket(2)).brightness,82);
  assert.equal(store.byId(socket(1)).lastKnown,undefined);assert.equal(store.byId(socket(4)).available,false);
  for(const gesture of [held,acquiredOffline]) assert.equal(await store.change(socket(1),'brightness',80,'room',{gesture}),false);
  for(const gesture of [heldGroup,groupOffline]) assert.equal(await store.group(false,false,null,gesture),false);
  assert.equal(store.line(socket(1)),null);assert.deepEqual(commands,[]);
  store.stop();
});
test('a later bridge disconnect retires an in-flight reply, old GET, group continuation and receipt actions',async()=>{
  for(const group of [false,true]) {
    const {store,lights,client,state,commands}=await setup();
    lights.forEach(row=>{row.verified=true;});
    state.targets.at(-1).available=false;await store.refresh();
    const read=client.read,post=client.post;
    const lateRead=deferred(),latePost=deferred();
    client.read=()=>lateRead.promise;
    const outdated=store.refresh(),oldState=structuredClone(state);
    let receipt;
    client.post=async packet=>{
      receipt=await post(packet);
      await latePost.promise;
      return receipt;
    };
    const pending=group ? store.group(false) : store.change(socket(1),'brightness',75);
    await Promise.resolve();assert.equal(commands.length,1);
    client.read=async()=>{throw Error('Local installed GET unavailable');};
    assert.equal(await store.refresh(),false);
    assert.equal(store.byId(socket(1)).lastKnown.brightness,40);
    assert.equal(await store.undo('group') || false,false);
    assert.equal(await store.retry(socket(1)),false);
    lights[0].on=true;lights[0].brightness_pct=29;lights[0].kelvin=3500;
    state.last_receipt=receipt;client.read=read;
    assert.equal(await store.refresh(),true);
    lateRead.resolve(oldState);assert.equal(await outdated,false);
    latePost.resolve();assert.equal(await pending,false);
    assert.equal(store.byId(socket(1)).brightness,29);assert.equal(store.line(socket(1)),null);
    assert.equal(store.ownerChange(socket(1)),null);
    assert.equal(store.line('group'),null);assert.deepEqual(store.groupFailures,[]);assert.deepEqual(store.groupUndo,[]);
    assert.equal(await store.undo(socket(1)),false);assert.equal(await store.retry(socket(1)),false);
    assert.equal(await store.lesson(socket(1)),false);assert.equal(commands.length,1);
    store.stop();
  }
});
test('last-known light readings cannot cross the room, registered map, visit or receiver epoch',async()=>{
  for (const key of ['mapping_revision','visit_id','epoch','room']) {
    const room={siteId:'victoria',key:'den',lights:[]};
    const {store,lights,client,state}=await setup({room:()=>room});
    lights.forEach(l=>{l.verified=true;});await store.refresh();
    const old=structuredClone(state);
    client.read=async()=>staleReceiver(state);await store.refresh();
    assert.equal(store.rows.filter(r=>r.lastKnown).length,4);
    if(key==='room'){
      store.setMode('virtual');room.key='another-room';store.setMode('installed');
    } else state[key]=key==='epoch'?null:'replacement';
    await store.refresh();
    assert.ok(store.rows.every(r=>r.lastKnown===null));
    client.read=async()=>staleReceiver(old);await store.refresh();
    assert.ok(store.rows.every(r=>r.lastKnown===null));
    store.stop();
  }
});
test('cold, unconfigured, denied and unverified states do not invent last-known values or bridge faults',async()=>{
  const {store,client,state,lights,commands}=await setup();
  const raw=structuredClone(state);
  for(const reason of ['owner_control_unconfigured','verified_mapping_required','receiver_requires_occupied_visit']){
    client.read=async()=>({...staleReceiver(state),reason});await store.refresh();
    assert.equal(store.connection,'online');assert.equal(store.bridgeOfflineSince,null);
    assert.ok(store.rows.every(r=>!r.lastKnown && !r.available));
    assert.equal(await store.group(false),false);
  }
  client.read=async()=>({...raw,targets:lights.map(l=>({...l,available:false,verified:true,reason:'receiver_operator_approval_required'}))});
  await store.refresh();
  assert.equal(store.connection,'online');assert.equal(store.bridgeOfflineSince,null);
  // A permission denial or invalid payload ends access to the previously seen rows.
  for (const response of [{ok:false,status:403},{ok:false,status:404},{ok:true,json:async()=>({})}]){
    const route=api.installedClient({installedControls:true,installedControl:api.installedPath},async()=>response);
    client.read=route.read;await store.refresh();
    assert.equal(store.connection,'unavailable');assert.equal(store.bridgeOfflineSince,null);assert.deepEqual(store.rows,[]);
  }
  client.read=async()=>staleReceiver(state);await store.refresh();
  assert.equal(store.connection,'offline');assert.ok(store.rows.every(r=>r.lastKnown===null));
  assert.deepEqual(commands,[]);
  store.stop();
});
test('mixed group restores only confirmed power changes, including a successful one-light retry',async()=>{
  for (const retry of [false,true]) {
    const {store,commands,lights,client,failures}=await setup();
    lights.forEach((light,i)=>Object.assign(light,{on:i%2===0,brightness_pct:[30,35,40,45][i],kelvin:[2700,3000,3300,4000][i]}));
    await store.refresh();
    const initial=structuredClone(lights);
    failures.add(socket(4));
    assert.equal(await store.group(true),false);
    assert.match(store.line('group').text,/3 of 4 on/);
    assert.deepEqual(commands.map(p=>p.target),[socket(2),socket(4)]);
    assert.deepEqual(store.groupUndo.map(p=>p.id),[socket(2)]);
    assert.equal(store.ownerChange(socket(2)).value,true);
    assert.equal(store.ownerChange(socket(1)),null);
    assert.equal(store.ownerChange(socket(4)),null);
    assert.equal(store.groupFailures[0].retryable,true);
    if (retry) {
      failures.clear();
      let release;
      const post=client.post;
      client.post=async packet=>{await new Promise(resolve=>{release=resolve;});return post(packet);};
      const pending=store.group(true,false,socket(4));
      assert.equal(store.entry('group').retryId,socket(4));
      assert.match(store.line('group').text,/3 of 4 on/);
      assert.equal(store.line('group').action,'undo');
      assert.deepEqual(store.groupFailures.map(p=>p.id),[socket(4)]);
      assert.deepEqual(Array.from(store.entry('group').requestedPower.keys()),[socket(4)]);
      release();await pending;client.post=post;
      assert.equal(commands[2].target,socket(4));
      assert.equal(store.groupFailures.length,0);
      assert.equal(store.ownerChange(socket(4)).value,true);
      assert.match(store.line('group').text,/All on/);
    }
    const count=commands.length;
    await store.undo('group');
    assert.deepEqual(commands.slice(count).map(p=>p.target),retry?[socket(2),socket(4)]:[socket(2)]);
    assert.ok(commands.slice(count).every(p=>p.channel==='power' && p.value===false));
    assert.deepEqual(lights,initial);
    assert.equal(store.ownerChange(socket(2)),null);assert.equal(store.ownerChange(socket(4)),null);
    assert.match(store.line('group').text,/Restored/);
    assert.equal(store.line('group').tone,'default');
    assert.equal(store.groupFailures.length,0);
    store.stop();
  }
});
test('failed Undo retries only the unresolved restoration and never becomes a new group change',async()=>{
  const {store,commands,failures,client}=await setup();
  await store.group(false);
  failures.add(socket(4)); assert.equal(await store.undo('group'),false);
  const [failed]=store.groupFailures;
  assert.equal(failed.restoring,true);assert.equal(failed.value,true);assert.equal(failed.id,socket(4));
  assert.equal(store.line('group'),null);
  const before=commands.length;
  let release;
  const post=client.post;
  client.post=async packet=>{await new Promise(resolve=>{release=resolve;});return post(packet);};
  failures.clear();const pending=store.group(failed.value,false,failed.id);
  assert.equal(store.entry('group').op,'undo-retry');assert.equal(store.entry('group').value,false);
  assert.equal(store.entry('group').retryId,socket(4));
  release();assert.equal(await pending,true);
  assert.deepEqual(commands.slice(before).map(p=>[p.target,p.value]),[[socket(4),true]]);
  assert.equal(store.groupUndo.length,0);assert.equal(store.groupFailures.length,0);
  assert.match(store.line('group').text,/Restored/);
  store.stop();
});
test('a lost area response only reconciles its matching receipt; anonymous matching power grants no Undo or retry',async()=>{
  const {store,commands,client,state,failures}=await setup();
  const post=client.post;
  let original;
  failures.add(socket(4));
  client.post=async body=>{
    original=await post(body);
    state.last_receipt={...original,event_id:'other-command'};
    throw Error('Synthetic loss after receiver replies');
  };
  assert.equal(await store.group(false),false);
  assert.equal(commands.length,1);
  assert.equal(store.groupFailures.length,4);assert.equal(store.groupUndo.length,0);
  assert.ok(store.groupFailures.every(f=>f.uncertain && !f.retryable));
  assert.equal(await store.group(false,false,socket(1)),false);
  assert.equal(commands.length,1);
  state.last_receipt=original;await store.refresh();
  assert.deepEqual(store.groupUndo.map(p=>p.id),[socket(1),socket(2),socket(3)]);
  assert.deepEqual(store.groupFailures.map(p=>[p.id,p.retryable]),[[socket(4),true]]);
  assert.match(store.line('group')?.text || '',/3 of 4 off/);
  assert.equal(commands.length,1);
  store.stop();
});
test('superseding, repeated, and stale group actions never reuse an older failure',async()=>{
  const {store,lights,commands,failures,state}=await setup();
  failures.add(socket(4)); await store.group(false);
  const count=commands.length;
  lights[3].on=false; await store.refresh();
  assert.equal(store.groupFailures.length,0);
  assert.equal(await store.group(false,false,socket(4)),false);
  assert.deepEqual(store.groupUndo.map(i=>i.id),[socket(1),socket(2),socket(3)]);
  assert.equal(await store.group(false),true); assert.equal(store.line('group').text,'Already off');assert.equal(store.groupUndo.length,0);
  assert.equal(commands.length,count);
  failures.clear();await store.group(true);failures.add(socket(4));await store.group(false);
  state.mapping_revision='replacement';await store.refresh();
  const after=commands.length;
  assert.equal(await store.group(false,false,socket(4)),false);assert.equal(commands.length,after);
  assert.equal(store.groupFailures.length,0);assert.equal(store.groupUndo.length,0);
  store.stop();
});
test('a missing acknowledgement cannot inflate the settled count or create an owner hold from a polled level',async()=>{
  const {store,lights,commands,failures,client}=await setup();
  lights[3].on=false;await store.refresh();failures.add(socket(4));
  const post=client.post;
  client.post=async packet=>{
    const response=await post(packet);
    // The level could have been switched on separately before the next poll.
    lights[3].on=true;
    return response;
  };
  assert.equal(await store.group(true),false);
  assert.equal(store.line('group').text,'3 of 4 on');
  assert.equal(store.line('group').action,'none');
  assert.equal(store.ownerChange(socket(4)),null);
  assert.equal(store.groupFailures.length,1);
  assert.equal(await store.group(true,false,socket(4)),true);
  assert.equal(commands.length,1);assert.equal(store.groupUndo.length,0);assert.equal(store.groupFailures.length,0);
  assert.equal(store.line('group').text,'Already on');
  store.stop();
});
test('a lost HTTP response is reconciled against the exact receiver event without a second command',async()=>{
  const {store,client,state,commands}=await setup();
  const post=client.post.bind(client);
  client.post=async body=>{
    state.last_receipt=await post(body);
    throw new Error('Synthetic transport disconnected after completion');
  };
  assert.equal(await store.change(socket(2),'brightness',75),true);
  assert.equal(commands.length,1);
  assert.equal(store.line(socket(2)).action,'undo');
  assert.equal(store.byId(socket(2)).brightness,75);
  assert.equal(store.lessons.get(socket(2)).event,state.last_receipt.event_id);
  store.stop();
});
test('a slow installed write keeps sending and publishes its receipt before the follow-up read',async()=>{
  const timers = new Map();
  let elapsed = 0, timerId = 0;
  const manualClock = {performance:{now:()=>elapsed},
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id,{fn,due:elapsed + ms}); return id; },
    clearTimeout(id) { timers.delete(id); }};
  const tick = ms => {
    const end = elapsed + ms;
    for (;;) {
      const next = [...timers].sort((a,b)=>a[1].due-b[1].due)[0];
      if (!next || next[1].due > end) break;
      elapsed = next[1].due;
      timers.delete(next[0]);
      next[1].fn();
    }
    elapsed = end;
  };
  const {store, client, commands} = await setup({clock:manualClock}), id = socket(2);
  const post = client.post, read = client.read;
  const receiver = deferred(), outstandingRead = deferred(), readStarted = deferred();
  let signal;
  client.post = async (body, abort) => { signal=abort; await receiver.promise; return post(body); };
  client.read = async () => { readStarted.resolve(); await outstandingRead.promise; return read(); };
  const result = store.change(id,'brightness',75);
  tick(5_100);
  assert.equal(signal.aborted,false);
  assert.equal(store.line(id).text,'Sending…');
  assert.equal(store.line(id).glyph,'busy');
  assert.equal(commands.length,0);
  receiver.resolve();
  await readStarted.promise;
  assert.equal(store.line(id).action,'undo');
  assert.equal(store.byId(id).brightness,75);
  outstandingRead.resolve();
  assert.equal(await result,true);
  assert.equal(commands.length,1);
  client.post = (body, abort) => {
    signal=abort;
    return new Promise((_,reject)=>abort.addEventListener('abort',()=>reject(Error('Request deadline reached')),{once:true}));
  };
  const unanswered = store.change(id,'brightness',80);
  tick(55_999);
  assert.equal(signal.aborted,false);
  assert.equal(store.line(id).text,'Sending…');
  tick(1);
  assert.equal(signal.aborted,true);
  assert.equal(await unanswered,false);
  assert.equal(store.line(id).action,'retry');
  assert.equal(store.byId(id).brightness,75);
  assert.equal(commands.length,1);
  store.stop();
});
test('an ambiguous installed send retains the same packet through retry rejections and ignores another receipt',async()=>{
  const {store,client,state,lights} = await setup(), id = socket(2);
  const priorGesture = store.captureGesture(id);
  const attempts = [];
  client.post = async packet => {
    attempts.push(structuredClone(packet));
    if (attempts.length === 1) return {event_id:'another-write',status:'confirmed',receipts:[]};
    throw Object.assign(new Error('Receiver is still processing the original request'),{rejected:true});
  };
  assert.equal(await store.change(id,'brightness',75),false);
  assert.equal(store.line(id).action,'retry');
  assert.equal(store.byId(id).brightness,40);
  const first = attempts[0];
  const receipt = {status:'confirmed',control_revision:first.control_revision+1,
    receipts:[{socket:id,status:'confirmed',actual:{on:true,brightness:191,kelvin:3000}}]};
  state.control_revision++;
  state.last_receipt = {...receipt,event_id:'another-write'};
  await store.refresh();
  assert.equal(store.line(id).action,'retry');
  assert.equal(await store.change(id,'brightness',65,'tray',{gesture:priorGesture}),false);
  assert.equal(attempts.length,1);
  assert.equal(await store.retry(id),false);
  assert.equal(await store.retry(id),false);
  assert.deepEqual(attempts,[first,first,first]);
  assert.equal(store.line(id).action,'retry');
  lights[1].brightness_pct=75;
  state.last_receipt = {...receipt,event_id:first.event_id};
  await store.refresh();
  assert.equal(store.line(id).action,'undo');
  assert.equal(store.byId(id).brightness,75);
  assert.equal(attempts.length,3);
  store.stop();
});
test('a new visit retires the previous visit’s offers, retry packets, and Undo',async()=>{
  const {store,state,commands} = await setup();
  const id = socket(2);
  await store.change(id,'brightness',50);
  await store.change(id,'brightness',65);
  assert.equal(store.lessons.get(id).inRow,true);
  state.visit_id = 'new-visit';
  await store.refresh();
  assert.equal(store.lessons.has(id),false);
  assert.equal(store.line(id),null);
  assert.equal(await store.lesson(id),false);
  assert.equal(await store.undo(id),false);
  assert.equal(commands.length,2);
  store.stop();
});
test('an installed gesture cannot move to a newly mapped socket, a new visit, or a newer control revision',async()=>{
  const {store,state,commands}=await setup(),id=socket(3);
  for(const key of ['mapping_revision','visit_id','epoch','control_revision']){
    const held=store.captureGesture(id),group=store.captureGesture('group');
    state[key]=typeof state[key]==='number'?state[key]+1:state[key]+'-next';
    await store.refresh();
    assert.equal(store.byId(id).available,true);
    assert.equal(await store.change(id,'brightness',70,'room',{gesture:held}),false);
    assert.equal(await store.group(false,false,null,group),false);
  }
  assert.equal(commands.length,0);
  assert.equal(await store.change(id,'brightness',70,'room',{gesture:store.captureGesture(id)}),true);
  store.stop();
});
test('the old fixture is retired before a mapping change and only a new approved read can enable its replacement',async()=>{
  const {store,client,state,lights,commands}=await setup(),id=socket(4);
  lights[3].verified=true;await store.refresh();
  const previous=structuredClone(state),held=store.captureGesture(id),successfulRead=client.read;
  const oldGet=deferred();client.read=()=>oldGet.promise;
  const stale=store.refresh();
  const finish=deferred(),fresh=deferred(),requested=deferred();
  const edit=store.editMapping(id,()=>finish.promise);
  assert.equal(store.connection,'loading');assert.equal(store.byId(id).on,null);
  assert.equal(store.byId(id).available,false);assert.equal(await store.refresh(),false);
  assert.equal(await store.change(id,'power',false),false);assert.equal(await store.group(false),false);
  await assert.rejects(store.editMapping(id,()=>assert.fail()),/unavailable/);
  oldGet.resolve(previous);assert.equal(await stale,false);
  assert.equal(store.byId(id).readback,false);
  store.setMode('virtual');store.setMode('installed');
  assert.equal(store.connection,'loading');assert.equal(await store.refresh(),false);
  assert.equal(await store.change(id,'power',false),false);
  state.mapping_revision+='-replaced';
  lights[3].available=false;lights[3].reason='receiver_operator_approval_required';
  client.read=()=>{requested.resolve();return fresh.promise;};
  finish.resolve({ok:true});await requested.promise;
  assert.equal(await store.change(id,'brightness',70),false);
  fresh.resolve(structuredClone(state));assert.deepEqual(await edit,{ok:true});
  assert.equal(store.byId(id).available,false);
  assert.equal(await store.change(id,'brightness',70),false);
  lights[3].available=true;lights[3].reason=null;
  assert.equal(await store.change(id,'brightness',70),false);
  client.read=successfulRead;await store.refresh();
  assert.equal(store.byId(id).available,true);
  assert.equal(await store.change(id,'brightness',70,'room',{gesture:held}),false);
  assert.deepEqual(commands,[]);
  store.stop();
});
test('sequential group control stops when an earlier response reveals a new visit',async()=>{
  const {store,state,client,commands}=await setup();
  state.targets.find(t=>t.id==='area:all').available=false;await store.refresh();
  const post=client.post;
  client.post=async(...args)=>{const reply=await post(...args);state.visit_id='next-visit';return reply;};
  assert.equal(await store.group(false),false);
  assert.equal(commands.length,1);
  store.stop();
});
test('virtual selection, level, Undo and Redo use only the modeled room bridge',async()=>{
  const id='victoria-den-mount-03-virtual-fixture'; let selected=null;
  const model={downward:{on:true,brightness:.25},spotlight:{on:true,brightness:.3}};
  const room={siteId:'victoria',key:'model-v1',lights:[{id,label:'Rear right'}],
    select:ref=>{selected=ref.id;}, readLayoutModeledLight:ref=>ref.id===selected?{state:structuredClone(model)}:null,
    applyModeledPatch:()=>assert.fail('classic coordinator hand-change seam was called'),
    applyLayoutModeledPatch:(ref,patch)=>{
      assert.equal(ref.id,selected); for(const [part,delta] of Object.entries(patch)) Object.assign(model[part],delta);
      return {ok:true,state:structuredClone(model)};
    }};
  const {store,commands}=await setup({room:()=>room});
  store.setMode('virtual');
  assert.equal(store.byId(id).available,false);
  assert.equal(await store.change(id,'spot',65),false);
  store.activate(id); store.syncModel(); assert.equal(await store.change(id,'spot',65),true);
  assert.equal(model.spotlight.brightness,.65); assert.equal(store.byId(id).channels.includes('kelvin'),false);
  await store.undo(id); assert.equal(model.spotlight.brightness,.3);
  store.stepModel(id,true); assert.equal(model.spotlight.brightness,.65);
  assert.equal(store.lessons.size,0); assert.equal(commands.length,0);
  store.stop();
});
test('modeled power changes only the outputs supported on each socket',async()=>{
  const lights = [1,2,3,4].map(n=>({id:socket(n)+'-virtual-fixture'}));
  const states = new Map(lights.map(({id},index)=>[id,{
    downward:{on:false,brightness:.4},spotlight:{on:index!==2,brightness:.35},
    radials:[{number:1,on:index===2,brightness:.2},{number:2,on:index===2,brightness:.75}]
  }]));
  const writes = [];
  const room = {siteId:'victoria',key:'model-v1',lights,
    readLayoutModeledLight:({id})=>({state:structuredClone(states.get(id))}),
    applyLayoutModeledPatch:({id},patch)=>{
      writes.push(patch);
      const model = states.get(id);
      for (const [part,delta] of Object.entries(patch)) {
        if (part==='radials') for (const update of delta) Object.assign(model.radials.find(r=>r.number===update.number),update);
        else Object.assign(model[part],delta);
      }
      return {ok:true,state:structuredClone(model)};
    }};
  const {store,commands} = await setup({room:()=>room});
  store.setMode('virtual');
  for (const [index,{id}] of lights.entries()) {
    assert.equal(store.byId(id).on,false);
    const previous = structuredClone(states.get(id));
    assert.equal(await store.change(id,'power',true),true);
    assert.deepEqual(Object.keys(writes.at(-1)),index===2 ? ['downward','spotlight'] : ['downward','radials']);
    assert.equal(store.byId(id).on,true);
    await store.undo(id);
    assert.deepEqual(states.get(id),previous);
  }
  const gesture = store.captureGesture('group');
  assert.equal(await store.group(true,false,null,gesture),true);
  assert.ok(store.rows.every(row=>row.on));
  assert.equal(store.modelAnnouncement,'All four on, in the model.');
  assert.equal(store.entries.has('group'),false);
  assert.equal(await store.group(false),true);
  assert.ok(store.rows.every(row=>!row.on));
  store.setMode('installed');
  assert.equal(await store.group(false,false,null,gesture),false);
  assert.equal(commands.length,0);
  store.stop();
});
test('apartment local bridge passes the hand-change gate and edits only the unclaimed local fixture',()=>{
  const source=readFileSync(new URL('../../../app/src/home-apartment.jsx',import.meta.url),'utf8');
  const hand=source.slice(source.indexOf('  const releaseFixtureForHandChange ='),source.indexOf('  const changeVirtualChannel ='));
  const actual=source.slice(source.indexOf('  const readLayoutModeledLight = ref =>'),source.indexOf('  chatRoomActionsRef.current = {'));
  assert.match(actual,/changeVirtualFixtureByHand\(patch, ref\.id,/);
  const room={siteId:'victoria',key:'room',kind:'light',id:'spot'};
  const fixture={fixture_id:'spot',state:{spotlight:{on:true,brightness:.1}}};
  let active=true,contextReady=true,held=false,deskActive=false;
  const edits=[],commands=[];
  const engine={siteId:'victoria',overlay:{
    virtualFixtureHandHolds:()=>held?[{fixture_id:'spot'}]:[],
    holdVirtualFixtureForHand:()=>commands.push('coordinator hold')
  }};
  const row={id:room.id,mode:'virtual',available:true};
  const scan={active:true,mode:'virtual',fixtures:{byId:id=>id===room.id?row:null}};
  const sandbox={window:{HomeDenLayout:{read:()=>active},HomeDS:{DenScanBus:{get:()=>scan}}},selectedSiteId:'victoria',
    engineRef:{current:engine},
    denDeskAimPreviewRef:{current:{readback:()=>({active:deskActive,fixtureId:'spot'}),manualTakeover:()=>commands.push('desk takeover')}},
    lightingBrainRef:{current:{follower:{handChange:()=>commands.push('brain override')}}},
    chatRoomIsCurrent:ref=>ref.siteId==='victoria'&&ref.key==='room',
    getVirtualFixtureSelectionContext:()=>contextReady?{preview:{fixtures:[fixture]},engine}:null,
    changeVirtualFixture:(patch,id)=>{edits.push(id);Object.assign(fixture.state.spotlight,patch.spotlight);return true;},
    fetch:()=>commands.push('network request')};
  const apply=vm.runInNewContext(hand+actual+'\napplyLayoutModeledPatch',sandbox);
  const patch={spotlight:{brightness:.7}};
  assert.equal(apply(room,patch).state.spotlight.brightness,.7);
  scan.active=false;assert.equal(apply(room,patch),null);
  scan.active=true;scan.mode='installed';assert.equal(apply(room,patch),null);
  scan.mode='virtual';row.available=false;assert.equal(apply(room,patch),null);
  row.available=true;
  for(const wrong of [{...room,key:'old'},{...room,siteId:'echo'},{...room,id:'new'},{...room,kind:'aim'}]) assert.equal(apply(wrong,patch),null);
  active=false;assert.equal(apply(room,patch),null);
  active=true;held=true;assert.equal(apply(room,patch),null);
  held=false;deskActive=true;assert.equal(apply(room,patch),null);
  deskActive=false;engine.siteId='echo';assert.equal(apply(room,patch),null);
  engine.siteId='victoria';contextReady=false;assert.equal(apply(room,patch),null);
  assert.deepEqual(edits,['spot']);
  assert.deepEqual(commands,[]);
  assert.match(source,/applyModeledPatch: \(ref, patch\) => \{[\s\S]*?changeVirtualFixtureByHand\(patch, ref.id\)/);
});
test('custom room bridge isolates output and aim edits and validates room, generation, mode, hold and target',()=>{
  const source=readFileSync(new URL('../../../app/src/home-apartment.jsx',import.meta.url),'utf8');
  const hand=source.slice(source.indexOf('  const changeVirtualFixture ='),source.indexOf('  const changeVirtualChannel ='));
  const body=source.slice(source.indexOf('  const readLayoutModeledLight = ref =>'),source.indexOf('  chatRoomActionsRef.current = {'));
  const room={siteId:'victoria',key:'den',kind:'light',id:'custom'};
  const fixture={fixture_id:'custom',fixture_kind:'engineered_den_fixture_v1',spot_only:false,
    radial_zone_count:6,downward_zone_count:1,robotic_spotlight_count:1,color_temp_ranges:{spotlight:[2700,5000]}};
  const native={physical_commands:false,generation:7,state:{pan_deg:10,tilt_deg:30},target:null};
  let mode='virtual',held=false,valid=true,preview=true,deskActive=false;
  const writes=[];
  const ok={ok:true,physical_commands:false};
  const row={available:true,mode:'virtual'};
  const overlay={virtualFixtureHandHolds:()=>held?[{fixture_id:'custom'}]:[],virtualFixtureInteractionDescriptor:()=>native,
    virtualFixtureLayoutDescriptor:()=>preview?native:null,virtualFixturesReadback:()=>({fixtures:[fixture]}),
    setVirtualFixtureLayoutState:(id,patch,opts)=>{writes.push(['level',id,opts.expectedGeneration]);return ok;},
    aimVirtualFixtureLayoutAtTarget:(id,target,opts)=>{writes.push(['aim',id,opts.expectedGeneration]);return ok;},
    restoreVirtualFixtureLayoutAim:(id,aim,opts)=>{writes.push(['restore',id,opts.expectedGeneration]);return ok;},
    setVirtualFixtureState:()=>assert.fail('coordinator fixture writer entered'),
    holdVirtualFixtureForHand:()=>assert.fail('preview cannot acquire a coordinator hold')};
  const engine={siteId:'victoria',overlay,sceneIdentity:{siteId:'victoria',contentRevision:'local',registrationVersion:1,frameDigest:'test'}};
  const sandbox={window:{HomeDenLayout:{read:()=>true},HomeDS:{DenScanBus:{get:()=>({active:true,mode,fixtures:{byId:id=>id===room.id&&row}})}}},
    chatRoomIsCurrent:r=>r.siteId===room.siteId&&r.key===room.key,selectedSiteId:'victoria',
    engineRef:{current:engine},getVirtualFixtureSelectionContext:()=>({engine,preview:{fixtures:[fixture]}}),
    aimPresentationRef:{current:{describeDirectAim:()=>({valid})}},
    denDeskAimPreviewRef:{current:{readback:()=>({active:deskActive,fixtureId:'custom'})}},
    lightingBrainRef:{current:{follower:{handChange:()=>assert.fail('preview cannot override the lighting brain')}}},
    virtualFixtureItems:[fixture],phase:'ready',apartmentAuthorityKey:'den',workspaceAuthorityRef:{current:{key:'den'}},
    virtualFixtureDocument:{scope:{site_id:'victoria'},binding:{content_revision:'local',registration_version:1,frame_digest:'test'}}};
  const {read,patch,aim}=vm.runInNewContext(hand+body+'\n;({read:readLayoutModeledLight,patch:applyLayoutModeledPatch,aim:applyLayoutModeledAim})',sandbox);
  const output={spotlight:{brightness:.5}},point={target:{point:[1,2,0]}},prior={target:null,pan_deg:10,tilt_deg:30};
  assert.equal(read(room).color_temp_ranges.spotlight[0],2700);
  assert.ok(patch(room,output,7)?.ok);assert.ok(aim(room,point,7)?.ok);assert.ok(aim(room,prior,7)?.ok);
  for(const wrong of [{...room,key:'stale'},{...room,id:'other'},{...room,siteId:'echo'}]) {
    assert.equal(patch(wrong,output,7),null);assert.equal(aim(wrong,point,7),null);
  }
  for(const generation of [null,8]) {
    assert.equal(patch(room,output,generation),null);assert.equal(aim(room,point,generation),null);
  }
  mode='installed';assert.equal(patch(room,output,7),null);assert.equal(aim(room,point,7),null);
  const denied=()=>{
    assert.equal(patch(room,output,7),null);assert.equal(aim(room,point,7),null);assert.equal(aim(room,prior,7),null);
  };
  mode='virtual';held=true;assert.equal(read(room),null);denied();
  held=false;deskActive=true;assert.equal(read(room),null);denied();
  deskActive=false;row.available=false;denied();
  row.available=true;native.physical_commands=true;denied();
  native.physical_commands=false;valid=false;assert.equal(aim(room,point,7),null);
  preview=false;assert.equal(aim(room,prior,7),null);
  assert.deepEqual(writes,[['level','custom',7],['aim','custom',7],['restore','custom',7]]);
  valid=true;preview=true;ok.physical_commands=true;
  denied();
  assert.deepEqual(writes.slice(3),[['level','custom',7],['aim','custom',7],['restore','custom',7]],
    'a writer must return explicit modeled-only confirmation');
});
test('owner client accepts only the injected same-origin installed route and requires write capability',async()=>{
  for(const url of ['https://elsewhere.invalid/api','/api/den-live/v1/homes/den/coordinator/virtual/installed-control']) {
    assert.equal(api.installedClient({installedControls:true,installedControl:url},()=>assert.fail()),null);
  }
  const captured=[];
  const client=api.installedClient({installedControls:true,installedControl:api.installedPath,installedWrites:false},
    async(...args)=>{captured.push(args);return {ok:true,json:async()=>({schema:'den-installed-control-1',targets:[]})};});
  await client.read(); await assert.rejects(client.post({action:'apply'})); assert.equal(captured.length,1);
});
