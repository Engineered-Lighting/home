import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

const threeURL = new URL('../app/src/vendor/three-0.180.0/three.module.js', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(specifier, context, next) {
    if (specifier === 'three') return { url: ${JSON.stringify(threeURL)}, shortCircuit: true };
    return next(specifier, context);
}`));
const THREE = await import(threeURL);
const { attachApartmentLabelsLayer } = await import('../app/src/home-3d/apartment-labels-layer.mjs');
const { DEN_SWELL_PRO_ID, DEN_SWELL_PLATE_ID } = await import('../app/src/home-den-long-swell-clock.mjs');

test('the arrival lights the focused wall face and clears on exit, editing, or removal', () => {
    const root = new THREE.Group();
    const layer = attachApartmentLabelsLayer({ apartmentRoot: root });
    const plate = { id: 'plate', on_wall: true, box: { centre_m: [1, 2, 1.2], size_m: [.12, .02, .12], yaw_deg: 90 } };
    const look = state => ({ quiet: new Map([[plate.id, state]]) });
    const face = () => root.getObjectByName('den-swell-receiver-face');

    layer.set([plate], look('rest'));
    layer.setPlateArrival(plate.id, 1);
    assert.equal(face(), undefined);
    layer.set([plate], look('focus'));
    layer.setPlateArrival(plate.id, 0);
    assert.equal(face(), undefined);
    layer.setPlateArrival(plate.id, .75);
    const receiver = face();
    assert.equal(receiver.visible, true);
    assert.equal(receiver.material.opacity, .75);
    assert.ok(receiver.getWorldPosition(new THREE.Vector3()).distanceTo(new THREE.Vector3(.98996, 2, 1.2)) < .00001);
    assert.ok(!layer.meshes().includes(receiver));

    layer.setPlateArrival(plate.id, 0);
    assert.equal(receiver.visible, false);
    layer.setPlateArrival(plate.id, 1);
    layer.set([plate], {});
    assert.equal(receiver.visible, false);
    layer.setPlateArrival(plate.id, 1);
    assert.equal(receiver.visible, false);
    layer.set([{ ...plate, on_wall: false }], look('focus'));
    layer.setPlateArrival(plate.id, 1);
    assert.equal(receiver.visible, false);

    const disposed = [];
    for (const resource of [receiver.geometry, receiver.material, receiver.material.map])
        resource.addEventListener('dispose', () => disposed.push(resource));
    layer.set([], look('rest'));
    assert.equal(face(), undefined);
    assert.equal(disposed.length, 3);
    layer.dispose();
    assert.equal(root.children.length, 0);
});

test('Pro arrival glows at the selected mount point independently of wall mounting and handle yaw', () => {
    const root = new THREE.Group(), layer = attachApartmentLabelsLayer({apartmentRoot:root});
    const box = {centre_m:[1,2,.8],size_m:[.1,.1,.1],yaw_deg:90};
    const pro = {id:DEN_SWELL_PRO_ID,kind:'other',made_by:'owner',status:'confirmed',on_wall:false,box};
    const plate = {id:DEN_SWELL_PLATE_ID,on_wall:true,box:{...box,centre_m:[0,1,1]}};
    const focus = id => ({quiet:new Map([[id,'focus']])});
    layer.set([plate,pro],focus(plate.id));
    layer.setPlateArrival(plate.id,.8);
    const original = root.getObjectByName('den-swell-receiver-face');
    layer.set([plate,pro],focus(pro.id));
    layer.setPlateArrival(pro.id,.9);
    assert.equal(original.visible,false);
    const selected = root.getObjectsByProperty('name','den-swell-receiver-face').find(x => x.isSprite);
    assert.equal(selected.visible,true);
    assert.deepEqual(selected.getWorldPosition(new THREE.Vector3()).toArray(),box.centre_m);
    assert.equal(selected.material.opacity,.9);
    assert.ok(!layer.meshes().includes(selected));
    layer.set([plate,{...pro,status:'check'}],focus(pro.id));
    layer.setPlateArrival(pro.id,1);
    assert.equal(selected.visible,false);
    layer.dispose();
});

test('the Pro heading follows the editable room pose and respects occlusion outside Labels', () => {
    const room = new THREE.Group();
    room.position.set(-2, 4, 1);
    room.rotation.z = Math.PI / 3;
    const layer = attachApartmentLabelsLayer({ apartmentRoot: room });
    const id = DEN_SWELL_PRO_ID;
    const pro = { id, kind: 'other', made_by: 'owner', status: 'confirmed', on_wall: false,
        box: { centre_m: [1, 2, .8], size_m: [.12, .12, .12], yaw_deg: 0 } };
    const quiet = (state, confirmed = true) => ({ quiet: new Map([[id, state]]), proFacingConfirmed: confirmed });
    layer.set([pro], quiet('rest'));
    assert.equal(room.getObjectByName('den-pro-facing'), undefined);
    layer.set([pro], { selectedId: id });
    const arrow = room.getObjectByName('den-pro-facing');
    const ghost = arrow.getObjectByName('den-pro-facing-occluded');
    assert.equal(arrow.visible, true);
    assert.equal(ghost.visible, true);
    assert.equal(arrow.material.depthTest, true);
    assert.equal(ghost.material.depthFunc, THREE.GreaterDepth);
    assert.equal(ghost.geometry, arrow.geometry);
    assert.ok(!layer.meshes().includes(arrow));
    const vertices = arrow.geometry.getAttribute('position');
    let tip = new THREE.Vector3();
    for (let i = 0; i < vertices.count; i++) {
        if (vertices.getY(i) > tip.y) tip.fromBufferAttribute(vertices, i);
    }
    assert.ok(Math.abs(tip.y - .44) < .000001);
    for (const [yaw, dx, dy] of [[0, 0, 1], [90, -1, 0], [180, 0, -1], [270, 1, 0], [45, -Math.SQRT1_2, Math.SQRT1_2]]) {
        pro.box = { centre_m: [1.06, -.4, 1.35], size_m: [.24, .08, .2], yaw_deg: yaw };
        layer.set([pro], { selectedId: id });
        assert.equal(room.getObjectByName('den-pro-facing'), arrow);
        const base = room.worldToLocal(arrow.getWorldPosition(new THREE.Vector3()));
        const end = room.worldToLocal(arrow.localToWorld(tip.clone()));
        assert.ok(base.distanceTo(new THREE.Vector3(...pro.box.centre_m)) < .000001);
        assert.ok(end.sub(base).distanceTo(new THREE.Vector3(dx * .44, dy * .44, 0)) < .000001);
    }
    layer.set([pro], quiet('focus'));
    assert.equal(arrow.visible, true);
    assert.equal(ghost.visible, false);
    layer.set([pro], quiet('focus', false));
    assert.equal(arrow.visible, false);
    layer.set([pro], quiet('off'));
    assert.equal(arrow.visible, false);
    layer.set([{ ...pro, status: 'suggested' }], quiet('focus'));
    assert.equal(arrow.visible, false);
    const disposed = [];
    for (const resource of [arrow.geometry, arrow.material, ghost.material])
        resource.addEventListener('dispose', () => disposed.push(resource));
    layer.set([], {});
    assert.equal(room.getObjectByName('den-pro-facing'), undefined);
    assert.equal(disposed.length, 3);
    layer.dispose();
});

test('isolating the Pro hides the other labels without replacing the registered pick meshes', () => {
    const room = new THREE.Group(), layer = attachApartmentLabelsLayer({ apartmentRoot: room });
    const box = {centre_m:[1,2,1],size_m:[.12,.12,.12],yaw_deg:0};
    const pro = {id:DEN_SWELL_PRO_ID,kind:'other',made_by:'owner',status:'confirmed',box};
    const labels = [pro, {id:'table',box}];
    layer.set(labels);
    const [sensor,table] = layer.meshes();
    layer.set(labels,{selectedId:pro.id,isolatePro:true});
    assert.equal(sensor.parent.visible,true);
    assert.equal(table.parent.visible,false);
    assert.equal(layer.looks().table.edges,false);
    layer.set(labels,{isolatePro:true});
    assert.equal(sensor.parent.visible,false);
    assert.equal(table.parent.visible,false);
    assert.equal(room.getObjectByName('den-pro-facing').visible,false);
    layer.set(labels,{quiet:new Map()});
    assert.equal(sensor.parent.visible,true);
    assert.equal(table.parent.visible,true);
    assert.deepEqual(layer.meshes(),[sensor,table]);
    layer.dispose();
});
