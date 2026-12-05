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
  assert.notEqual(replacement.entity,replacement.previousEntity);
  assert.equal((await mapping('remove')).status,200);
  assert.equal(replay.map.entities[replacement.previousEntity],undefined);
  assert.equal(replay.map.entities[replacement.entity],'Rear left');
  const identify=await mapping('identify',{entity:replacement.entity,request_id:'first'});
  assert.equal((await mapping('confirm',{token:identify.data.token})).data.verified,false);
  assert.equal((await readTarget()).available,false);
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
  store.activity='reading';
  assert.equal(await store.lesson(id),true);
  assert.match(store.line(id).text,/Saved for reading/);
  assert.deepEqual(commands[2],{action:'remember',scope:'household',activity:'reading',event_id:commands[1].event_id});
  await store.undo(id);
  assert.deepEqual(commands[3],{action:'undo',preference_id:'p-' + commands[1].event_id});
  assert.equal(store.byId(id).brightness,60);
  assert.equal(store.line(id).text,'Removed');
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
test('owner client accepts only the injected same-origin installed route and requires write capability',async()=>{
  for(const url of ['https://elsewhere.invalid/api','/api/den-live/v1/homes/den/coordinator/virtual/installed-control']) {
    assert.equal(api.installedClient({installedControls:true,installedControl:url},()=>assert.fail()),null);
  }
  const captured=[];
  const client=api.installedClient({installedControls:true,installedControl:api.installedPath,installedWrites:false},
    async(...args)=>{captured.push(args);return {ok:true,json:async()=>({schema:'den-installed-control-1',targets:[]})};});
  await client.read(); await assert.rejects(client.post({action:'apply'})); assert.equal(captured.length,1);
});
