import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {createScanPulse,pulseRadius} from './apartment-scan-pulse.mjs';
import {dollhouseKeep} from './dollhouse-cutaway.mjs';

globalThis.requestAnimationFrame??=()=>{};
globalThis.cancelAnimationFrame??=()=>{};

function fixture(t,vertices) {
    let now=0,frame=null;
    t.mock.method(globalThis,'requestAnimationFrame',fn=>{frame=fn;return 1;});
    t.mock.method(globalThis,'cancelAnimationFrame',()=>{frame=null;});
    const root=new THREE.Group(),g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(vertices.flat(),3));
    const points=new THREE.Points(g);
    root.add(points);
    const camera=new THREE.PerspectiveCamera(50,1,.1,100);
    camera.position.z=5;camera.updateMatrixWorld();root.updateMatrixWorld(true);
    const engine={siteId:'victoria',apartmentRoot:root,residentScanPoints:()=>points,camera,
        renderer:{domElement:{clientHeight:800}},cutawayKeep:dollhouseKeep};
    function run(origin,options) {
        const lease=createScanPulse(engine,origin,{...options,now:()=>now});
        const group=root.getObjectByName('Illustrative pulse'),wave=group.getObjectByName('Pulse surfaces');
        t.after(()=>lease.dispose());
        return {lease,group,wave};
    }
    t.after(()=>{g.dispose();points.material.dispose();});
    return {engine,root,g,run,seek:seconds=>{now=seconds*1000;frame?.();}};
}

test('point fallback draws the admitted range, weights the three still contours and respects the cutaway',t=>{
    const f=fixture(t,[[9,0,1],[-1,0,1],[-2,0,1],[-3,0,1],[1,0,1],[-3.5,0,1]]);
    // Even with a collision mesh, a node renderer uses the registered samples.
    f.engine.renderer.isWebGPURenderer=true;
    const collision=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial());
    f.engine.collision=collision;f.engine.cutawayUniforms={};
    t.after(()=>{collision.geometry.dispose();collision.material.dispose();});
    // Skip one admissible point before the draw range and one slot after it.
    f.g.setIndex([3,1,2,3,4,1]);f.g.setDrawRange(1,4);
    f.engine.getCutaway=()=>({enabled:true,center:[0,0,0],halfExtent:[1,1,1],direction:[1,0],floorZ:.25,threshold:.78,feather:.03});
    const {wave}=f.run([0,0,1],{reducedMotion:true});
    assert.equal(wave.isPoints,true);
    assert.equal(wave.material.isPointsMaterial,true);
    f.seek(.22);
    const {position,color}=wave.geometry.attributes;
    assert.equal(wave.geometry.drawRange.count,3);
    assert.deepEqual([0,1,2].map(i=>position.getX(i)),[-1,-2,-3]);
    assert.deepEqual([0,1,2].map(i=>color.getW(i).toFixed(2)),['0.60','0.45','0.30']);
    assert.equal(wave.material.opacity,1);assert.ok(wave.material.vertexColors);
    const ice=new THREE.Color().fromBufferAttribute(color,0);
    assert.equal(ice.getHexString(),'b8d8ff');
    assert.equal(wave.geometry===f.g,false);
});

test('point fallback dims repeated moving waves and the same drawing fades on stop',t=>{
    const f=fixture(t,[[pulseRadius(1.5),0,0],[pulseRadius(.3),0,0]]);
    f.g.setAttribute('color',new THREE.Float32BufferAttribute([.10,.11,.12,.7,.74,.78],3));
    const {wave,lease,group}=f.run([0,0,0],{contact:null});
    f.seek(1.5);
    const rgba=wave.geometry.attributes.color;
    assert.equal(wave.geometry.drawRange.count,2);
    assert.ok(Math.abs(rgba.getW(0)-1)<1e-5);assert.ok(Math.abs(rgba.getW(1)-.45)<1e-5);
    assert.ok(rgba.getX(1)>rgba.getX(0),'the brighter resident sample keeps its higher luminance');
    lease.stop();f.seek(1.6);assert.ok(Math.abs(wave.material.opacity-.5)<1e-6);
    f.seek(1.71);assert.equal(group.parent,null);
});

test('crest follows updated measured geometry and presentation objects never answer raycasts',t=>{
    const f=fixture(t,[[1,0,0],[2,0,0],[3,0,0]]);
    const geometry=new THREE.BufferGeometry(),p=new THREE.Float32BufferAttribute([1,0,0,1.05,0,0],3);
    geometry.setAttribute('position',p);geometry.setAttribute('aKind',new THREE.Float32BufferAttribute([0,0],1));
    geometry.setAttribute('normal',new THREE.Float32BufferAttribute([-1,0,0,-1,0,0],3));
    const body=new THREE.Points(geometry,new THREE.PointsMaterial());
    body.material.uniforms={uMeasuredOnly:{value:1}};
    body.name='body-recording';f.root.add(body);
    t.after(()=>{geometry.dispose();body.material.dispose();});
    let head=[1,0,0];
    const {group}=f.run([0,0,0],{getContact:()=>head,reducedMotion:true,once:true});
    const crest=group.getObjectByName('Measured crest');
    f.seek(.25);assert.equal(crest.geometry.attributes.position.getX(0),1);
    p.setXYZ(0,2.75,0,0);p.setXYZ(1,2.8,0,0);p.needsUpdate=true;
    head=[2.75,0,0];f.seek(.38);
    assert.equal(crest.geometry.drawRange.count,2);assert.equal(crest.geometry.attributes.position.getX(0),2.75);
    const ray=new THREE.Raycaster();ray.camera=f.engine.camera;ray.params.Points.threshold=.06;
    for(const x of [0,1,2.75]){
        ray.set(new THREE.Vector3(x,0,5),new THREE.Vector3(0,0,-1));assert.deepEqual(ray.intersectObject(group,true),[]);
    }
});
