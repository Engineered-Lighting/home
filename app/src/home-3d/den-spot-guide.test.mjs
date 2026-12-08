import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';
import {createDenSpotGuide} from './den-spot-guide.mjs';

const context={window:{}};
vm.runInNewContext(readFileSync(new URL('../design-system/den-virtual-optics.js',import.meta.url),'utf8'),context);
const {spotFootprint}=context.window.HomeDS.denVirtualOptics;
const source=[0,0,2],target=[.8,.5,0],normal=[0,0,1];
const floor={hit:{surface_class:'floor',normal_m:normal}};
const view={scanBounds:()=>({min:[-3,-3,-.1],max:[3,3,3]})};

test('the spot contour stays on the cone and the floor, with open ends where physical support runs out',()=>{
    const axis=new THREE.Vector3(...target).sub(new THREE.Vector3(...source)).normalize();
    const whole=spotFootprint({...view,beamPath:()=>floor},source,target,normal,'floor');
    assert.equal(whole.length,1);
    assert.equal(whole[0][0],whole[0].at(-1));
    const partial=spotFootprint({...view,beamPath:start=>start[0]>=target[0]?floor:null},source,target,normal,'floor');
    assert.equal(partial.length,1);
    const arc=partial[0];
    for(const point of arc){
        assert.ok(point[0]>=target[0]&&Math.abs(point[2])<1e-9);
        const direction=new THREE.Vector3(...point).sub(new THREE.Vector3(...source)).normalize();
        assert.ok(Math.abs(axis.angleTo(direction)*180/Math.PI-12)<1e-8);
    }
    assert.ok(Math.abs(arc[0][0]-target[0])<.003&&Math.abs(arc.at(-1)[0]-target[0])<.003);
    assert.ok(Math.abs(arc[0][1]-arc.at(-1)[1])>.5,'the endpoints stop at opposite lips of the gap');
    assert.equal(spotFootprint({...view,beamPath:()=>null},source,target,normal,'floor').length,0);
});

test('the native spot guide preserves screen width, scene depth and open arcs without any lighting state',()=>{
    const scene=new THREE.Scene(),root=new THREE.Group(),camera=new THREE.PerspectiveCamera(45,1,.02,50);
    scene.add(root);
    camera.position.set(2,-5,3);camera.lookAt(.6,.5,.6);camera.updateMatrixWorld();
    const guide=createDenSpotGuide(root);
    const runs=spotFootprint({...view,beamPath:start=>start[0]>.8?floor:null},source,target,normal,'floor');
    const spec={source,target,runs,trim:14};
    guide.set('02',spec);guide.frame(camera,800,800);
    const ray=root.getObjectByName('EL-1 Spot ray'),foot=root.getObjectByName('EL-1 Spot footprint');
    assert.ok(ray.visible&&foot.visible);
    assert.ok(ray.material.depthTest&&foot.material.depthTest);
    assert.equal(ray.material.depthWrite,false);
    assert.equal(foot.geometry.drawRange.count,(runs[0].length-1)*6,'the native strip adds no closing chord');
    const screen=i=>new THREE.Vector3().fromBufferAttribute(ray.geometry.attributes.position,i).project(camera)
        .multiply(new THREE.Vector3(400,-400,1));
    assert.ok(Math.abs(screen(0).distanceTo(screen(1))-4.5)<.001);
    guide.set('02',{...spec,systemInk:'rgb(0,0,0)',systemBack:'rgb(255,255,255)'});
    guide.frame(camera,800,800);
    const texels=ray.material.map.image.data;
    assert.equal(texels[0],255);assert.equal(texels[(17*80+22)*4],0);
    guide.set('02',null);assert.equal(ray.parent.visible,false);
    guide.dispose();assert.equal(root.children.length,0);
});
