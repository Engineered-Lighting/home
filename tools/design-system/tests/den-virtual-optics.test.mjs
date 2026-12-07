import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function load(){
  const window={};vm.runInNewContext(readFileSync(new URL('../../../app/src/design-system/den-virtual-optics.js',import.meta.url),'utf8'),{window});
  return window;
}
test('each modeled aperture varies continuously with its own level and camera side',()=>{
  const {ids,optics}=load().HomeDS.denVirtualOptics;
  const outputs=Object.fromEntries(ids.map(id=>[id,{brightness:0,kelvin:2200}]));
  const angles=ids.slice(0,6).map((_,i)=>i*Math.PI/3),point=[0,0,2.2],lens=[0,1,-.03];
  const light=(v,white=false,solo=null)=>optics(outputs,angles,point,lens,v,white,solo);
  assert.equal(light([1,0,0]).intensity,0);
  outputs.r1.brightness=20;
  assert.ok(light([1,0,0]).intensity>light([-1,0,0]).intensity*10);
  const dim=light([1,0,0]).intensity;
  outputs.r1.brightness=21;
  assert.ok(light([1,0,0]).intensity>dim);
  assert.deepEqual(Array.from(light([1,0,0]).color),[184,216,255]);
  assert.deepEqual(Array.from(light([1,0,0],true).color),[254,207,144]);
  outputs.down.brightness=90;outputs.spot.brightness=90;
  assert.ok(light([0,0,-1],false,'down').intensity>light([0,0,1],false,'down').intensity*10);
  assert.ok(light(lens,false,'spot').intensity>light([1,0,0],false,'spot').intensity*5);
});
test('smooth contour visits each registered spoke and stays between adjacent throws',()=>{
  const {reach,contour}=load().HomeDS.denVirtualOptics;
  const angles=[0,5,4,3,2,1].map(i=>i*Math.PI/3),levels=[90,0,100,45,18,68];
  const points=contour(levels,angles),order=[0,5,4,3,2,1];
  assert.equal(points.length,144);
  for(let i=0;i<6;i++){
    const a=reach(levels[order[i]]),b=reach(levels[order[(i+1)%6]]);
    const tip=points[i*24];assert.ok(Math.abs(Math.hypot(...tip)-a)<1e-10);
    for(const point of points.slice(i*24,(i+1)*24))assert.ok(Math.hypot(...point)>=Math.min(a,b)-1e-9&&Math.hypot(...point)<=Math.max(a,b)+1e-9);
  }
});
test('phone fit moves the whole projection and keeps all throws inside the editing area',()=>{
  const {frameForThrows}=load().HomeDS.denVirtualOptics;
  const bounds={left:0,top:20,right:390,bottom:720},w=390,h=844,margin=24;
  const samples=[{x:-75,y:207},{x:241,y:104},{x:411,y:585},{x:-32,y:687}];
  const {scale,dx,dy}=frameForThrows(samples,bounds,w,h,margin);
  assert.ok(scale<1);
  for(const point of samples){
    const x=w/2+(point.x-w/2)*scale+dx,y=h/2+(point.y-h/2)*scale+dy;
    assert.ok(x>=bounds.left+margin-1e-7 && x<=bounds.right-margin+1e-7);
    assert.ok(y>=bounds.top+margin-1e-7 && y<=bounds.bottom-margin+1e-7);
  }
});
test('fixed pool stops at a cutaway gap or a vertical face even when a farther floor exists',()=>{
  const {supportedRim}=load().HomeDS.denVirtualOptics;
  const receiver={beamPath:([x,y])=>{
    if(x>.4&&x<.8)return null;
    return {hit:{point_m:[x,y,0],normal_m:y>.4?[0,1,0]:[0,0,1]}};
  }};
  const rim=supportedRim(receiver,[0,0,0],1);
  assert.equal(rim.length,36);assert.equal(rim[0][0],.25);assert.equal(rim[9][1],.25);
  assert.equal(rim[18][0],-1);assert.equal(rim[27][1],-1);
});
test('named fixture landing requires a reachable, upward registered hit inside its own label',()=>{
  const window=load(),DS=window.HomeDS;
  const descriptor={generation:2,state:{},display_origin_m:[0,0,2]};
  const engine={siteId:'victoria',overlay:{virtualFixtureLayoutDescriptor:()=>descriptor,virtualFixturesReadback:()=>({fixtures:[]})},
    scanBounds:()=>({min:[-2,-2,-.1],max:[2,2,2]}),modes:{getCollision:()=>({})},
    beamPath:([x,y,z])=> z>.6 && Math.abs(x)>.25?{hit:{point_m:[x,y,.7],normal_m:[0,0,1],surface_class:'flat surface'}}:
      z<.3?{hit:{point_m:[x,y,.03],normal_m:[0,0,1],surface_class:'floor'}}:null};
  window.HomeDenLabelsView={registeredLabels:()=>[{name:'Desk',kind:'table',box:{centre_m:[0,0,.35],size_m:[1.5,.7,.7],yaw_deg:0}}]};
  const places=DS.denVirtualAimTools(engine,'fixture',{describeDirectAim:(_d,_l,h)=>({valid:h.point[0]>=0})});
  assert.ok(places.named('desk').point[0]>.25);assert.equal(places.named('sofa'),null);
  assert.equal(places.name({point:[0,0,1],normal:[0,0,1]}),null);
  assert.equal(places.named('floor').surfaceName,'Floor');
  assert.deepEqual(places.onFurniture({point:[.64,.31,.69],normal:[0,0,1]}),places.named('desk'));
  assert.equal(places.onFurniture({point:[.64,.36,.69],normal:[0,0,1]}),null);
  assert.equal(places.onFurniture({point:[.64,.31,.1],normal:[0,0,1]}),null);
  assert.equal(places.onFurniture({point:[.64,.31,.69],normal:[1,0,0]}),null);
});

test('Floor recalls an exact registered point only while the floor, reach and clear beam still agree',()=>{
  const window=load(),target={point:[1.25,1,-.03],normal:[0,0,1],kind:'registered_mesh'};
  const mesh={},descriptor={generation:2,display_origin_m:[1,1,2.4]};
  let z=-.03,surface='floor',reachable=true;
  const engine={siteId:'victoria',overlay:{virtualFixtureLayoutDescriptor:()=>descriptor},
    scanBounds:()=>({min:[0,0,-.1],max:[3,3,3]}),modes:{getCollision:()=>mesh},
    beamPath:([x,y])=>({hit:{point_m:[x,y,z],normal_m:[0,0,1],surface_class:surface}})};
  const presentation={describeDirectAim:()=>({valid:reachable})};
  const tools=window.HomeDS.denVirtualAimTools(engine,'04',presentation,target);
  assert.deepEqual(tools.named('Floor').point,target.point);
  assert.equal(tools.places.find(p=>p.name==='Floor').hit.surfaceName,'Floor');
  reachable=false;assert.equal(tools.named('Floor'),null);
  reachable=true;surface='furniture';assert.equal(tools.named('Floor'),null);
  surface='floor';z=.08;assert.equal(tools.named('Floor'),null);
  // A distinct admitted point can be explicitly picked in the room.
  assert.deepEqual(tools.floorAt({...target,point:[2,1,z]}).point,[2,1,z]);
  assert.equal(tools.floorAt({...target,point:[4,1,z]}),null);
});
