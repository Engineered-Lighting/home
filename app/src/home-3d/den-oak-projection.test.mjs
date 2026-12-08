import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three-0.180.0/three.module.js';
import { createOakProjection, oakProjectionFrame, validateOakProjection } from './den-oak-projection.mjs';

const pins = { scanRevision: 'synthetic-scan', meshSha: 'a'.repeat(64), transformId:'synthetic-pose' };
function fixture() {
    const origin = [1, 2, 3];
    // Synthetic room basis. Right = +room Y, down = +room Z, forward = +room X.
    const uv = [[0,0],[.5,0],[1,0],[0,1],[.5,1],[1,1]];
    const K = [[590,0,317],[0,610,181],[0,0,1]];
    const radial = .04;
    const sheet = uv.map(([u,v]) => {
        const xd=(640*u-.5-317)/590, yd=(360*v-.5-181)/610;
        let x=xd, y=yd;
        for (let i=0; i<12; i++) {
            const r=1+radial*(x*x+y*y); x=xd/r; y=yd/r;
        }
        return [origin[0]+1,origin[1]+x,origin[2]+y];
    });
    const hits = sheet.map((p,i) => i === 2 ? null : p.map((v,j) => origin[j] + .6*(v-origin[j])));
    return {schema:'den-oak-rgb-mesh-visibility-1',frame:'z_up_metric_floor0',units:'m',stream_size_px:[640,360],
        metadata:{mode:'rgb',width:640,height:360,scan_revision:pins.scanRevision,transform_id:pins.transformId,
            depth_calibration_sha256:'b'.repeat(64)},mesh:{name:'mesh.glb',sha256:pins.meshSha},
        registration:{id:pins.transformId,camera_id:'den-oak',qualified:true,held_out_passed:true},
        rgb_registration:{schema:'den-oak-rgb-scan-fit-1',id:'synthetic-colour-fit',qualified:true,
            source_transform_id:pins.transformId,scan_revision:pins.scanRevision,mesh_sha256:pins.meshSha,
            check_points:8,median_px:1.5,p95_px:3},
        calibration:{K, distortion:[radial,0,0,0,0,0,0,0], room_from_rgb:[[0,0,1,1],[1,0,0,2],[0,1,0,3],[0,0,0,1]]},
        origin_m:origin, grid:{width:3,height:2,image_uv:uv,sheet_at_rgb_z1_m:sheet,points_m:hits,
            range_m:hits.map(p=>p&&Math.hypot(...p.map((v,i)=>v-origin[i]))),indices:[[0,3,1],[1,3,4],[1,4,5]]}};
}

test('admits the bound RGB profile and rejects stale bindings, mirrored lens and gaps used as faces', () => {
    assert.equal(validateOakProjection(fixture(),pins),true);
    for (const key of Object.keys(pins)) assert.equal(validateOakProjection(fixture(),{...pins,[key]:'stale'}),false);
    for (const damage of [
        doc => { doc.metadata.width=1920; }, doc => {doc.registration.qualified=false;},
        doc => {delete doc.rgb_registration;}, doc => {doc.rgb_registration.source_transform_id='old';},
        doc => {doc.rgb_registration.mesh_sha256='other';}, doc => {doc.rgb_registration.qualified=false;},
        doc => {doc.calibration.room_from_rgb[0][2]=-1;}, doc => {doc.calibration.distortion[0]=0;},
        doc => {doc.grid.indices.push([2,5,1]);}, doc => {doc.grid.indices.push([0,1,5]);},
        doc => {doc.grid.image_uv[0]=[0,1];}, doc => {doc.grid.sheet_at_rgb_z1_m[4][1]+=.02;},
        doc => {doc.grid.points_m[0][0]+=.05;}, doc=> {doc.grid.range_m[2]=0;},
    ]) {
        const doc=fixture(); damage(doc);
        assert.equal(validateOakProjection(doc,pins),false);
    }
});

test('surface footprint respects a missing triangle, the complete lens sheet carries native source UVs', () => {
    const doc=fixture(), layer=createOakProjection(THREE, doc);
    const coverage=layer.group.getObjectByName('oak-registered-coverage'), mesh=layer.group.getObjectByName('oak-visible-surfaces');
    const sheet=layer.group.getObjectByName('oak-rgb-image');
    assert.ok(coverage.visible); assert.equal(sheet.visible,false);
    assert.deepEqual(Array.from(mesh.geometry.index.array),doc.grid.indices.flat());
    assert.equal(sheet.geometry.index.count,12);
    assert.deepEqual(Array.from(sheet.geometry.getAttribute('uv').array),doc.grid.image_uv.flat());
    layer.setCoverageVisible(false); assert.equal(coverage.visible,false);
    const canvas={width:640,height:360}; layer.setFrame(canvas);
    const texture=sheet.material.map; let released=0;texture.addEventListener('dispose',()=>released++);
    assert.equal(texture.image,canvas); assert.equal(texture.flipY,false); assert.equal(sheet.visible,true);
    const version=texture.version; layer.setFrame(canvas); assert.ok(texture.version>version); assert.equal(sheet.material.map,texture);
    layer.setOpacity(.42); assert.equal(sheet.material.opacity,.42);
    layer.setOpacity(2); assert.equal(sheet.material.opacity,1);
    assert.throws(()=>layer.setFrame({width:1920,height:1080}),/frame_size_mismatch/);
    assert.equal(sheet.visible,false); assert.equal(sheet.material.map,null); assert.equal(released,1);
    layer.setFrame(canvas); layer.setFrame(null); assert.equal(sheet.visible,false);
    const scene=new THREE.Scene(); scene.add(layer.group);
    let disposed=0; sheet.geometry.addEventListener('dispose',()=>disposed++);
    layer.dispose();layer.dispose();layer.setFrame(canvas);
    assert.equal(scene.children.length,0); assert.equal(disposed,1); assert.equal(sheet.visible,false);
});

test('maps OpenCV RGB pose and centre-based K to the existing flyToDevice eye and frame', () => {
    const doc=fixture(),layer=createOakProjection(THREE,doc);
    const {C,q_wxyz:[w,x,y,z]}=layer.device.camera.extrinsics;
    assert.deepEqual(C,doc.origin_m);
    const view=new THREE.Quaternion(x,y,z,w).conjugate().multiply(
        new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeScale(1,-1,-1)));
    assert.ok(new THREE.Vector3(0,0,-1).applyQuaternion(view).distanceTo(new THREE.Vector3(1,0,0))<1e-10);
    assert.ok(new THREE.Vector3(0,1,0).applyQuaternion(view).distanceTo(new THREE.Vector3(0,0,-1))<1e-10);
    assert.deepEqual(layer.device.camera.intrinsics.K,[[590,0,317.5],[0,610,181.5],[0,0,1]]);
    for (const [width,height] of [[1400,800],[390,844],[600,600]]) {
        const f=oakProjectionFrame(width,height,doc);
        assert.ok(Math.abs(f.width/f.height-16/9)<1e-12); assert.ok(f.left>0&&f.top>0);
        assert.equal(f.viewportWidth,width); assert.equal(f.viewportHeight,height);
        assert.ok(Math.abs(f.left+f.width/2-width/2)<1e-10); assert.ok(Math.abs(f.top+f.height/2-height/2)<1e-10);
    }
    assert.equal(oakProjectionFrame(0,400,doc),null); layer.dispose();
});
