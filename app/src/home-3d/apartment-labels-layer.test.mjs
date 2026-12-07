import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { attachApartmentLabelsLayer } from './apartment-labels-layer.mjs';

test('Virtual label strokes stay attached and retain their screen width and depth through orbit and resize', () => {
    const scene = new THREE.Scene(), apartmentRoot = new THREE.Group();
    const camera = new THREE.PerspectiveCamera(55, 1, .1, 100);
    scene.add(apartmentRoot, camera);
    apartmentRoot.rotation.z = .2;
    const before = scene.onBeforeRender;
    const layer = attachApartmentLabelsLayer({ scene, apartmentRoot, camera });
    const label = { id: 'table', box: { centre_m: [0, 0, 0], size_m: [2, 1, .7], yaw_deg: 30 } };
    const quiet = new Map();
    layer.set([label], { quiet, scanMarks: new Set() });
    const root = scene.getObjectByName('home-den-labels-owned');
    const stroke = root.getObjectByName('Virtual label strokes');
    const ticks = root.children.find(child => child.isLineSegments);
    for (const [width, height, position] of [[1440, 900, [1, 4, 6]], [390, 844, [4, -1, 3]]]) {
        camera.position.fromArray(position);
        camera.lookAt(0, 0, 0);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        scene.updateMatrixWorld();
        scene.onBeforeRender({ getSize: out => out.set(width, height) }, scene, camera);
        const point = (object, i) => new THREE.Vector3().fromBufferAttribute(object.geometry.attributes.position, i)
            .applyMatrix4(object.matrixWorld).project(camera);
        for (const [corner, endpoint] of [[0, 0], [2, 1]]) {
            const a = point(stroke, corner), b = point(stroke, corner + 1);
            const measured = Math.hypot((a.x - b.x) * width / 2, (a.y - b.y) * height / 2);
            assert.ok(Math.abs(measured - 4.5) < .001);
            assert.ok(Math.abs(a.z - b.z) < 1e-7);
            assert.ok(a.lerp(b, .5).distanceTo(point(ticks, endpoint)) < 1e-7);
        }
        assert.equal(stroke.geometry.drawRange.count, 24 * 6);
    }
    assert.equal(stroke.material.depthTest, true);
    assert.equal(stroke.material.depthWrite, false);
    const [pickMesh] = layer.meshes();
    layer.set([label], { quiet, scanMarks: new Set(['table']) });
    assert.equal(layer.looks().table.ticks, false);
    assert.deepEqual(layer.meshes(), [pickMesh]);
    layer.set([label], { quiet });
    assert.equal(stroke.visible, false);
    assert.equal(ticks.visible, true);
    assert.equal(ticks.material.opacity, .34);
    layer.dispose();
    assert.equal(scene.onBeforeRender, before);
    assert.equal(apartmentRoot.children.length, 0);
});
