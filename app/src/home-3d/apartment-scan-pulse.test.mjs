import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createScanPulse, pulseRadius} from './apartment-scan-pulse.mjs';

function setup(t, options={}) {
    let time=0,next=0,ended=0;
    const frames=new Map();
    t.mock.method(globalThis,'requestAnimationFrame',fn=>{frames.set(++next,fn);return next;});
    t.mock.method(globalThis,'cancelAnimationFrame',id=>frames.delete(id));
    const apartmentRoot=new THREE.Group(),g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,1,0,0,2,0,0,3,0,0],3));
    const points=new THREE.Points(g);apartmentRoot.add(points);
    const camera=new THREE.PerspectiveCamera(50,1,0.1,100);camera.position.z=5;camera.updateMatrixWorld();
    const engine={siteId:'victoria',apartmentRoot,residentScanPoints:()=>points,camera,renderer:{domElement:{clientHeight:800}}};
    const lease=createScanPulse(engine,[0,0,0],{...options,now:()=>time,onEnd:()=>ended++});
    const group=apartmentRoot.getObjectByName('Illustrative pulse');
    function seek(seconds){
        time=seconds*1000;
        const pending=[...frames.values()];frames.clear();pending.forEach(fn=>fn(time));
    }
    t.after(()=>{lease.dispose();points.geometry.dispose();points.material.dispose();});
    return {group,lease,seek,ended:()=>ended,frames};
}

// Node provides no presentation clock. A separate slot is installed for each
// fixture so node:test can restore the global methods after the test ends.
globalThis.requestAnimationFrame??=()=>{};
globalThis.cancelAnimationFrame??=()=>{};

test('single measured return uses the registered distance and fades after the last visible part',t=>{
    const {group,seek,ended,frames}=setup(t,{once:true,contact:[2.9,0,0]});
    const {crestAt,echoAt,arrivalAt,endAt}=group.userData;
    assert.ok(Math.abs(pulseRadius(crestAt)-2.9)<1e-9);
    assert.ok(Math.abs(crestAt-1.77)<.02);
    assert.ok(Math.abs(arrivalAt-echoAt-.9)<1e-12);
    const echo=group.getObjectByName('Sensor echo'),arrival=group.getObjectByName('Sensor arrival');
    seek(crestAt);assert.equal(echo.visible,false);
    seek((echoAt+arrivalAt)/2);assert.ok(echo.visible);assert.ok(Math.abs(echo.position.x-1.45)<1e-6);
    assert.ok(Math.abs(echo.position.z-.22)<1e-6);assert.equal(arrival.visible,false);
    seek(arrivalAt+.15);assert.equal(echo.visible,false);assert.ok(arrival.visible);assert.equal(arrival.material.opacity,1);
    seek(endAt+.21);assert.equal(group.parent,null);assert.equal(ended(),1);assert.equal(frames.size,0);
});

test('a clear room has no crest, echo or arrival',t=>{
    const {group,seek}=setup(t,{getContact:()=>null});
    seek(2);assert.equal(group.getObjectByName('Sensor echo').visible,false);
    assert.equal(group.getObjectByName('Sensor arrival').visible,false);
    assert.equal(group.getObjectByName('Measured crest').visible,false);
    assert.equal(group.userData.contact,null);
});

test('the return has a bright head, dark keyline and tapered wake',t=>{
    const {group}=setup(t,{once:true,contact:[.84,0,0]});
    const echo=group.getObjectByName('Sensor echo');
    const arrival=group.getObjectByName('Sensor arrival');
    const pixel=(sprite,u,v)=>{
        const {data,width,height}=sprite.material.map.image;
        const index=4*(Math.floor(v*height)*width+Math.floor(u*width));
        return data.subarray(index,index+4);
    };
    const head=pixel(echo,echo.center.x,.5),edge=pixel(echo,echo.center.x,.81);
    const wake=pixel(echo,.32,.5),tail=pixel(echo,.14,.5),ahead=pixel(echo,.98,.5);
    assert.ok(head[2]>240 && head[3]>240);
    assert.ok(edge[2]<40 && edge[3]>75);
    assert.ok(wake[2]>200 && wake[3]>tail[3] && tail[3]>ahead[3]);
    const rim=pixel(arrival,.5,.84);
    assert.ok(rim[2]<40 && rim[3]>75);
    assert.equal(pixel(arrival,.08,.5)[3],pixel(arrival,.92,.5)[3]);
});

test('later observation starts a return on the next wave with its own clock',t=>{
    let contact=null;
    const {group,seek}=setup(t,{getContact:()=>contact});
    contact=[1,0,0];
    seek(1.1);assert.equal(group.getObjectByName('Sensor echo').visible,false);
    seek(1.2);seek(2.3);
    assert.equal(group.getObjectByName('Sensor echo').visible,true);
    contact=null;seek(2.31);
    assert.equal(group.getObjectByName('Sensor echo').visible,false);
});

test('reduced motion holds a stationary return and removes every resource after stopping',t=>{
    let contact=[1,0,0];
    const {group,lease,seek,ended,frames}=setup(t,{getContact:()=>contact,reducedMotion:true});
    const arrival=group.getObjectByName('Sensor arrival'),receiver=group.getObjectByName('Pulse surfaces');
    seek(.4);assert.ok(arrival.visible);assert.equal(arrival.material.opacity,.8);
    const shape=receiver.geometry.drawRange.count;
    seek(1.8);assert.equal(shape,receiver.geometry.drawRange.count);
    assert.equal(group.getObjectByName('Sensor echo').visible,false);
    contact=null;seek(1.9);assert.equal(arrival.visible,false);
    lease.stop();seek(2);assert.ok(group.parent);
    seek(2.11);assert.equal(group.parent,null);assert.equal(frames.size,0);assert.equal(ended(),1);
});
