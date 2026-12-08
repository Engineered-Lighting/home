import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createDenEL1Housings, el1HousingCenter, el1HousingLight } from './den-el1-housing.mjs';

const ids=['r1','r2','r3','r4','r5','r6','down','spot'];
function spec() {
    return {mount:[1,2,2.5], angles:ids.slice(0,6).map((id,i)=>(30+60*i)*Math.PI/180),
        direction:[0,0,-1],outputs:Object.fromEntries(ids.map(id=>[id,{brightness:0,kelvin:2200}]))};
}
function near(actual,expected,epsilon=1e-7) {
    assert.ok(Math.abs(expected-actual)<epsilon, 'expected '+actual+' to be within '+epsilon+' of '+expected);
}
test('the six registered zones each brighten one continuous, camera-facing fill',()=>{
    const state=spec();
    for (let n=0;n<6;n++) {
        const a=state.angles[n], face=[Math.cos(a),Math.sin(a),0];
        const channel=state.outputs[ids[n]];
        channel.brightness=25;
        near(el1HousingLight(state,face).intensity,1/6);
        channel.brightness=100;
        const front=el1HousingLight(state,face);
        near(front.intensity,2/3);
        assert.deepEqual(front.fill,[189,199,213]);
        const away=el1HousingLight(state,face.map(v=>-v));
        assert.equal(away.intensity,0);assert.deepEqual(away.fill,[18,22,26]);
        channel.brightness=0;
    }
    for (const id of ids.slice(0,6)) state.outputs[id].brightness=50;
    for (let i=0;i<360;i+=9) near(el1HousingLight(state,[Math.cos(i),Math.sin(i),0]).intensity,.5);
    assert.equal(el1HousingLight({...state,lighting:false},[1,0,0]).intensity,0);
});
test('Down, landed Spot, Solo and White preview obey the orbit study material',()=>{
    const state=spec();
    state.outputs.down.brightness=100;state.outputs.spot.brightness=100;
    let v=[0,0,-1];
    assert.deepEqual(el1HousingLight({...state,solo:'down'},v).fill,[227,239,255]);
    assert.deepEqual(el1HousingLight({...state,solo:'down',white:true},v).fill,[254,207,144]);
    state.outputs.down.kelvin=5000;
    assert.deepEqual(el1HousingLight({...state,solo:'down',white:true},v).fill,[255,248,238]);
    near(el1HousingLight({...state,solo:'down'},[0,1,0]).intensity,0);
    v=[.6,0,-.8];state.direction=v;
    near(el1HousingLight({...state,solo:'spot'},v).intensity,.8);
    near(el1HousingLight({...state,solo:'spot',spotlights:false},v).intensity,0);
    near(el1HousingLight({...state,solo:'spot'},[.6,0,.8]).intensity,0);
});

test('the housing and its single antialiased outline share perspective and depth',t=>{
    const state=spec(),root=new THREE.Group(), xrayLayer=30, manager=createDenEL1Housings(root,xrayLayer);
    t.after(()=>manager.dispose());
    assert.equal(manager.hasHousings(),false);
    root.rotation.x=-Math.PI/2;manager.set('04',state);
    const [group]=root.children, [mesh,halo,rim,depthBody]=group.children;
    assert.ok(mesh.isMesh);assert.ok(mesh.material.depthTest);assert.ok(mesh.material.depthWrite);
    assert.ok(halo.isSprite);assert.ok(halo.material.depthTest);assert.equal(halo.material.depthWrite,false);
    assert.equal(mesh.material.map,null,'the physical fill has no painted rim');
    assert.deepEqual(group.children.filter(child=>child.name==='EL-1 housing outline'),[rim]);
    assert.ok(rim.isMesh && rim.material.depthTest && rim.material.transparent);
    const mask=rim.material.map.image.data;
    assert.equal(mask[3],0);assert.equal(mask.at(-1),0);assert.equal(mask[4*32+3],255);
    assert.ok(manager.hasHousings());
    assert.equal(depthBody.geometry,mesh.geometry);assert.ok(depthBody.layers.isEnabled(xrayLayer));
    assert.equal(depthBody.layers.mask,1<<xrayLayer);assert.equal(mesh.layers.isEnabled(xrayLayer),false);
    assert.equal(halo.layers.isEnabled(xrayLayer),false);assert.equal(depthBody.material.colorWrite,false);
    assert.equal(depthBody.material.depthWrite,true);assert.equal(depthBody.material.depthTest,true);
    assert.equal(depthBody.material.transparent,false);
    mesh.geometry.computeBoundingBox();
    const size=mesh.geometry.boundingBox.getSize(new THREE.Vector3());
    near(size.x,.1524);near(size.y,.1524);near(size.z,.1016);
    assert.deepEqual(group.position.toArray(),el1HousingCenter(state.mount));
    const center=root.localToWorld(group.position.clone());
    const camera=new THREE.PerspectiveCamera(35,1.6,.05,20);
    const pointFrom=(x,y,z)=>root.localToWorld(group.position.clone().add(new THREE.Vector3(x,y,z)));
    function project(x,y,z) {
        camera.position.copy(pointFrom(x,y,z));camera.lookAt(center);camera.updateMatrixWorld();
        return manager.projected('04',camera,1440,900);
    }
    const side=project(8.7,0,0), far=project(17.4,0,0), below=project(0,0,-1);
    near(side.bounds.width/side.bounds.height,1.4912,.001);
    near(below.bounds.width/below.bounds.height,1,.001);
    near(far.bounds.width/side.bounds.width,.5,.005);
    near(side.center.x,720);near(side.center.y,450);
    assert.ok(side.hull.length>=32);
    assert.deepEqual(side.outline,{state:'rest',color:null,width:0});
    assert.equal(rim.visible,false);
    assert.equal(rim.geometry.drawRange.count,0);
    manager.setInteraction('04','hover');
    assert.deepEqual(manager.projected('04',camera,1440,900).outline,{state:'hover',color:'#ffffff',width:1.5});
    assert.equal(rim.visible,true);
    assert.equal(rim.geometry.drawRange.count,below.hull.length*6);

    const projection=manager.projected('04',camera,1440,900),first=projection.hull[0];
    const edge=side=>{
        const point=new THREE.Vector3().fromBufferAttribute(rim.geometry.attributes.position,side);
        group.localToWorld(point).project(camera);
        return {x:(1+point.x)*720,y:(1-point.y)*450,depth:point.z};
    };
    assert.ok(edge(0).depth<first.depth && edge(1).depth<first.depth);
    const width=()=>Math.hypot(edge(0).x-edge(1).x,edge(0).y-edge(1).y);
    const normalWidth=width();
    manager.setInteraction('04','selected');
    assert.deepEqual(manager.projected('04',camera,1440,900).outline,{state:'selected',color:'#ffffff',width:1.5});
    assert.equal(rim.material.color.getHexString(),'ffffff');
    near(width(),normalWidth);
    manager.setInteraction('04','focus');
    assert.deepEqual(manager.projected('04',camera,1440,900).outline,{state:'focus',color:'#ededed',width:2});
    assert.ok(width()>normalWidth+.35);
    manager.setInteraction('04','rest','magenta');
    assert.equal(rim.visible,false);
    const attachment=Array.from(group.position);
    state.outputs.down.brightness=75;manager.set('04',state);
    const changed=manager.projected('04',camera,1440,900);
    assert.deepEqual(changed.bounds,below.bounds);assert.deepEqual(Array.from(group.position),attachment);
    assert.deepEqual(changed.outline,{state:'rest',color:null,width:0});
    near(changed.intensity,.75);
    let geometryDisposals=0,depthDisposals=0,rimDisposals=0;
    mesh.geometry.addEventListener('dispose',()=>geometryDisposals++);
    depthBody.material.addEventListener('dispose',()=>depthDisposals++);
    rim.geometry.addEventListener('dispose',()=>rimDisposals++);
    manager.set('04',null);assert.equal(depthDisposals,1);assert.equal(geometryDisposals,1);
    assert.equal(rimDisposals,1);
    assert.equal(manager.hasHousings(),false);assert.equal(root.children.length,0);
    assert.equal(manager.projected('04',camera,1440,900),null);
});
