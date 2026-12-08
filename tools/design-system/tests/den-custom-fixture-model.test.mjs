import test from 'node:test';
import assert from 'node:assert/strict';
import fixtures from '../../../app/src/design-system/den-fixture-client.js';

const id = 'victoria-den-mount-04-virtual-fixture';
const secondId = 'victoria-den-mount-01-virtual-fixture';
const readTarget = point=>({kind:'registered_mesh',point,normal:[0,0,1]});
function descriptor() {
  const channel = {on:true,brightness:.314,color_temp_kelvin:3200};
  return {generation:3,fixture_kind:'engineered_den_fixture_v1',spot_only:false,
    radial_zone_count:6,downward_zone_count:1,robotic_spotlight_count:1,
    color_temp_ranges:{radials:[2200,5000],downward:[2200,5000],spotlight:[2700,5000]},
    aim:{target:null,pan_deg:-12,tilt_deg:35},
    state:{radials:Array.from({length:6},(_,i)=>({number:i+1,azimuth_deg:i*60,...channel})),
      downward:{...channel,on:false},spotlight:{...channel}}};
}
function localRoom() {
  const records = new Map([[id,descriptor()],[secondId,descriptor()]]);
  const writes = [], aims = [];
  const room = {siteId:'victoria',key:'review-room',lights:[{id},{id:secondId}],
    readLayoutModeledLight:ref=>structuredClone(records.get(ref.id)),
    applyLayoutModeledPatch(ref,patch,generation) {
      const d = records.get(ref.id);
      assert.equal(ref.siteId,room.siteId);assert.equal(ref.key,room.key);assert.equal(generation,d.generation);
      const next = structuredClone(d.state);
      for (const [part,values] of Object.entries(patch)) {
        if (part === 'radials') for (const zone of values) Object.assign(next.radials.find(r=>r.number===zone.number),zone);
        else Object.assign(next[part],values);
      }
      d.state = next; writes.push({id:ref.id,patch});
      return {ok:true,state:structuredClone(next)};
    },
    applyLayoutModeledAim(ref,aim,generation) {
      const d = records.get(ref.id);assert.equal(generation,d.generation);
      d.aim = aim.target ? {target:structuredClone(aim.target),pan_deg:40,tilt_deg:50} : {...aim};
      aims.push({id:ref.id,aim});
      return {ok:true};
    },
    applyModeledPatch:()=>assert.fail('classic hand-change path')};
  const store = new fixtures.FixtureStore({client:null,room:()=>room});
  store.setMode('virtual');
  return {store,records,room,writes,aims,current:(key=id)=>store.custom(key)};
}

test('all eight native outputs share a staged stroke across redraws, landing as one local patch and one Undo',()=>{
  const {current,store,records,writes} = localRoom();
  const before = structuredClone(records.get(id).state);
  assert.deepEqual(Object.keys(current().outputs),['r1','r2','r3','r4','r5','r6','down','spot']);
  assert.deepEqual(current().outputs.down,{brightness:0,kelvin:3200,minKelvin:2200,maxKelvin:5000});
  assert.equal(current().outputs.spot.minKelvin,2700);
  const token = current().begin('r4','brightness');
  assert.deepEqual(current().beforeRing,[31,31,31,31,31,31]);
  assert.equal(current().preview(token,'r4',{brightness:83}),true);
  store.syncModel();
  assert.equal(current().outputs.r4.brightness,83);
  assert.equal(current().preview(token,'r6',{brightness:0,kelvin:4500}),true);
  assert.equal(current().preview(token,'bad',{brightness:10}),false);
  assert.equal(current().preview(token,'spot',{kelvin:2400}),false);
  assert.equal(current().preview(token,'r4',{brightness:101}),false);
  assert.equal(current().preview(token,'r4',{brightness:10,pan:1}),false);
  assert.equal(current().begin(),null);
  assert.deepEqual(records.get(id).state,before);assert.equal(writes.length,0);
  assert.equal(current().commit(token),true);assert.equal(current().beforeRing,null);
  assert.equal(writes.length,1);assert.equal(store.history(id).undo.length,1);
  assert.deepEqual(writes[0].patch.radials,[{number:4,brightness:.83},{number:6,on:false,brightness:0,color_temp_kelvin:4500}]);
  assert.equal(current().commit(token),false);
  assert.equal(current().undo(),true);assert.deepEqual(records.get(id).state,before);
  assert.equal(current().redo(),true);assert.equal(current().outputs.r4.brightness,83);
  assert.equal(current().outputs.r6.kelvin,4500);
  assert.equal(current().outputs.r1.brightness,31);
});

test('a single-zone pull owns its two values until release, and switching technique discards its preview',()=>{
  const {current,records,writes} = localRoom();
  const before = structuredClone(records.get(id).state);
  assert.equal(current().technique,'single');
  const token = current().begin('r4','pull');
  assert.ok(token);
  assert.equal(current().preview(token,'r4',{brightness:83,kelvin:4300}),true);
  assert.equal(current().preview(token,'r3',{brightness:75}),false);
  assert.equal(current().beforeRing,null);
  assert.equal(current().commit(token),true);
  assert.deepEqual(writes[0].patch,{radials:[{number:4,brightness:.83,color_temp_kelvin:4300}]});
  assert.equal(current().undo(),true);
  assert.equal(current().canUndo,false);
  assert.deepEqual(records.get(id).state,before);
  assert.equal(current().redo(),true);
  const next = current().begin('r6','pull');
  current().preview(next,'r6',{brightness:95});
  assert.equal(current().setTechnique('sweep'),true);
  assert.equal(current().commit(next),false);
  assert.equal(current().outputs.r6.brightness,31);
  assert.equal(current().technique,'sweep');
  assert.equal(current(secondId).technique,'single');
  assert.equal(current().setTechnique('unknown'),false);
});

test('cancel, returning to the starting percentage, a changed output, a room rebind or mode change cannot land a stale edit',()=>{
  const {store,current,room,records,writes} = localRoom();
  const original = structuredClone(records.get(id).state);
  let control = current(), token = control.begin();
  control.preview(token,'down',{brightness:85});
  assert.equal(current().preview(token,'down',{brightness:0}),true);
  assert.equal(control.commit(token),false);assert.equal(writes.length,0);
  token = control.begin();control.preview(token,'spot',{kelvin:4900});assert.equal(control.cancel(token),true);
  assert.deepEqual(records.get(id).state,original);assert.equal(control.commit(token),false);assert.equal(writes.length,0);
  token = control.begin();control.preview(token,'r2',{brightness:14});
  records.get(id).state.radials[1].brightness = .73;
  assert.equal(control.commit(token),false);assert.equal(current().outputs.r2.brightness,73);
  assert.equal(writes.length,0);
  token = control.begin();control.preview(token,'r1',{brightness:80});
  records.get(id).generation++;store.syncModel();
  assert.equal(current().beforeRing,null);assert.equal(control.commit(token),false);assert.equal(control.begin(),null);
  control = current();token = control.begin();control.preview(token,'r2',{kelvin:4800});
  store.setMode('installed');assert.equal(control.commit(token),false);assert.equal(current(),null);
  store.setMode('virtual');control=current();token=control.begin();
  control.preview(token,'down',{kelvin:2500});room.key='different-room';
  assert.equal(control.commit(token),false);assert.equal(writes.length,0);
});

test('aim shares history order with independent downlight warmth, and appearance toggles remain local',()=>{
  const {current,records,writes,aims} = localRoom();
  const start = structuredClone(records.get(id));
  current().select('r6');current().select('down');current().setSolo(true);current().setWhite(true);
  assert.equal(current().lastRadial,'r6');assert.equal(current().canResetAim,false);
  const token = current().begin();
  current().preview(token,'down',{kelvin:4400});assert.equal(current().commit(token),true);
  assert.equal(current().outputs.down.brightness,0);assert.equal(current().outputs.down.kelvin,4400);
  assert.equal(current().outputs.r5.kelvin,3200);assert.equal(current().outputs.spot.kelvin,3200);
  const target = readTarget([1.2,-.3,.1]);
  assert.equal(current().landAim(target),true);assert.deepEqual(current().aimedTarget,target);
  assert.equal(current().canResetAim,true);
  assert.equal(current().undo(),true);assert.deepEqual(records.get(id).aim,start.aim);assert.equal(current().outputs.down.kelvin,4400);
  assert.equal(current().undo(),true);assert.equal(current().outputs.down.kelvin,3200);
  assert.equal(current().redo(),true);assert.equal(current().redo(),true);
  assert.deepEqual(current().aimedTarget,target);assert.equal(current().selected,'down');
  assert.equal(current().white,true);assert.equal(current().solo,true);
  assert.equal(current(secondId).white,false);assert.equal(current(secondId).canUndo,false);
  assert.equal(writes.length,3);assert.equal(aims.length,3);
  assert.equal(current().resetAim(),true);assert.equal(current().canResetAim,false);
  assert.deepEqual(records.get(id).aim,start.aim);assert.equal(current().undo(),true);
  assert.deepEqual(current().aimedTarget,target);
  records.get(id).aim = {target:readTarget([3,2,1]),pan_deg:50,tilt_deg:60};
  assert.equal(current().undo(),false);assert.equal(aims.length,5);
});

test('a fixture remembers admitted Floor edits across targets, history and its own generation',()=>{
  const {current,store,records,room}=localRoom();
  const floor=x=>({...readTarget([x,1,0]),surfaceName:'Floor'});
  const a=floor(1),b=floor(1.25);
  assert.equal(current().lastFloorTarget,null);
  assert.equal(current().landAim(a,'tray'),true);
  assert.equal(current().landAim(b,'scan','beam'),true);
  assert.deepEqual(current().lastFloorTarget,b);
  assert.equal(current().undo(),true);
  assert.deepEqual(current().lastFloorTarget,a);
  assert.equal(current().redo(),true);
  assert.deepEqual(current().lastFloorTarget,b);
  assert.equal(current().landAim(readTarget([2,2,.8]),'scan'),true);
  assert.equal(current().resetAim('tray'),true);
  assert.deepEqual(current().lastFloorTarget,b);
  assert.equal(current().undo(),true);
  assert.deepEqual(current().lastFloorTarget,b);
  room.applyLayoutModeledAim=()=>({ok:false});
  const history=structuredClone(store.history(id));
  assert.equal(current().landAim(floor(9),'tray'),false);
  assert.equal(current().redo(),false);
  assert.deepEqual(store.history(id),history);assert.deepEqual(current().lastFloorTarget,b);
  assert.equal(current(secondId).lastFloorTarget,null);
  const stale=current();records.get(id).generation++;store.syncModel();
  assert.equal(stale.landAim(a,'tray'),false);
  assert.equal(current().lastFloorTarget,null);assert.equal(current().canUndo,false);
});

test('each EL-1 Undo and Redo restores the output, surface and control that created the edit',()=>{
  const {current,records}=localRoom();
  const start=structuredClone(records.get(id));
  for(const [output,field,value,surface] of [['r2','brightness',70,'scan'],['down','kelvin',3500,'tray']]){
    current().select(output);
    const token=current().begin(output,field,surface);
    current().preview(token,output,{[field]:value});assert.equal(current().commit(token),true);
  }
  current().select('spot');
  assert.equal(current().landAim(readTarget([1,2,3]),'scan'),true);
  const expected=[['spot','target','scan'],['down','kelvin','tray'],['r2','brightness','scan']];
  const restore=([output,field,surface])=>origin=>{
    assert.equal(current().selected,output);
    assert.deepEqual(origin,{output,field,surface,technique:'single'});
  };
  for(const entry of expected)assert.equal(current().undo(restore(entry)),true);
  assert.deepEqual(records.get(id),start);
  for(const entry of expected.toReversed())assert.equal(current().redo(restore(entry)),true);
  assert.equal(current().outputs.r2.brightness,70);assert.equal(current().outputs.down.kelvin,3500);
  assert.deepEqual(current().aimedTarget,readTarget([1,2,3]));
  records.get(id).aim={target:readTarget([9,9,9])};
  assert.equal(current().undo(()=>assert.fail('a rejected Undo cannot redirect focus')),false);
});

test('incomplete, spot-only and legacy hardware records retain the existing modeled rows without inventing an editor',()=>{
  const {store,records,current} = localRoom();
  const record = records.get(id);
  for (const invalid of [{spot_only:true},{radial_zone_count:5},{color_temp_ranges:{spotlight:[2200,5000]}},
      {fixture_kind:undefined},{generation:undefined},{state:{...record.state,radials:record.state.radials.slice(1)}},
      {state:{...record.state,radials:[null,...record.state.radials.slice(1)]}},
      {state:{...record.state,radials:{length:6}}}]) {
    records.set(id,{...record,...invalid});store.syncModel();
    assert.equal(current(),null);assert.ok(store.byId(id));
  }
});
