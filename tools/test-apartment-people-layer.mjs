// The live den view's people layer (app/src/home-3d/apartment-people-layer.mjs): markers from den-live-people-1 events.
//   node --test tools/test-apartment-people-layer.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fileUrl = relative => pathToFileURL(path.join(ROOT, 'app/src', relative)).href;
const threeURL = fileUrl('vendor/three-0.180.0/three.module.js');
// The browser's importmap, for Node: bare 'three' is the vendored r180 build.
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(specifier, context, next) {
  if (specifier === 'three') return { url: ${JSON.stringify(threeURL)}, shortCircuit: true };
  return next(specifier, context);
}`));
const THREE = await import(threeURL);
const { attachApartmentPeopleLayer, validPeopleEvent, PEOPLE_SCHEMA } = await import(fileUrl('home-3d/apartment-people-layer.mjs'));
const { captionAnchor } = await import(fileUrl('home-den-inference-caption.mjs'));

function fixture(options = {}) {
    const apartmentRoot = new THREE.Group(), clock = { t: 100 };
    const layer = attachApartmentPeopleLayer({ apartmentRoot }, { now: () => clock.t, animate: false, ...options });
    const advance = (seconds, steps = Math.max(1, Math.round(seconds / .02))) => {
        for (let i = 0; i < steps; i++) { clock.t += seconds / steps; layer.tick(seconds / steps); }
    };
    const event = (tracks, extra = {}) => ({ schema: PEOPLE_SCHEMA, home: 'den', seq: 1, capture_ts: 1, emitted_ts: 1.4, mode: 'rgb',
        camera: { status: 'ok', why: null }, health: { fps_in: 4.9, dropped_per_min: 0, lag_s_median: .4 }, tracks, ...extra });
    const track = (id, xy, extra = {}) => ({ track_id: id, state: 'confirmed', xy_m: xy, sigma_m: .1, heading_deg: null, age_s: 0, ...extra });
    return { apartmentRoot, layer, clock, advance, event, track, root: () => apartmentRoot.getObjectByName('home-apartment-people-owned') };
}

test('the den trail and graph cannot jump to the recorded ambiguous coast and plane positions', () => {
    const f = fixture({ floorMarker: false });
    const scope = { service_run_id: 'den-run', camera_epoch: 1 };
    const first = f.track('14', [5.053, 4.05], { ...scope, association_status: 'confident',
        position_basis: 'stereo', current_obs_ids: ['stereo-observation'] });
    f.layer.update(f.event([first], scope));
    assert.deepEqual(f.layer.markers()[0].xy_m, first.xy_m);
    f.layer.update(f.event([{ ...first, association_status: 'ambiguous' }], scope));
    assert.deepEqual(f.layer.markers(), []);
    // Rounded person-state receipts from Victoria, Dec 6 01:32–01:40 UTC.
    // Each track jumped across the room within one camera interval while association was ambiguous.
    for (const [id, observations] of [['20', [['coast', 1.962, [1.062, .213]], ['plane', .062, [4.238, 3.033]]]],
                                       ['45', [['coast', 2.609, [3.061, .194]], ['coast', .046, [5.022, 3.9]]]]]) {
        for (const [basis, sigma, xy] of observations) {
            f.layer.update(f.event([f.track(id, xy, { ...scope, sigma_m: sigma, association_status: 'ambiguous',
                position_basis: basis, current_obs_ids: [] })], scope));
            f.advance(.2);
            assert.deepEqual(f.layer.markers(), []);
            assert.equal(f.root().getObjectByName('trail-' + id), undefined);
        }
    }
});

test('qualified room positions take precedence, hold once and start a new trail for a reused identity', () => {
    let source = 40.1;
    const f = fixture({ floorMarker: false, sourceNow: () => source });
    const scope = { service_run_id: 'den-run', camera_epoch: 1 };
    function emit(basis, xy, stamp, revision = 1, epoch = 1, segment = 1) {
        const current = { ...scope, camera_epoch: epoch };
        f.layer.update(f.event([f.track('20', [1.062, .213], { ...current, association_revision: revision,
            room_position: {basis, xy_m: xy, observed_mono: stamp, segment} })], current));
    }
    emit('measured', [5, 4], 40);
    assert.deepEqual(f.layer.markers()[0].xy_m, [5, 4]);
    for (let i = 0; i < 5; i++) { source += .15; emit('last_measured', [5, 4], 40); f.advance(.15); }
    assert.equal(f.layer.markers()[0].coasting, true);
    f.advance(.16); // Even a lost connection cannot renew the original deadline.
    assert.deepEqual(f.layer.markers(), []);
    source = 41.1;
    emit('measured', [5, 4], 41);
    emit('unknown', null, null);
    assert.deepEqual(f.layer.markers(), []);
    source = 42.1;
    emit('measured', [5, 4], 42);
    source = 42.3;
    emit('measured', [1, 1], 42.25, 1, 1, 2);
    assert.deepEqual(f.layer.markers()[0].xy_m, [1, 1], 'a new spatial segment never sweeps through the room');
    assert.equal(f.layer.markers()[0].trail, 0);
    source = 43.1;
    emit('measured', [3, 3], 43, 2);
    assert.deepEqual(f.layer.markers()[0].xy_m, [3, 3]);
    source = 3.1;
    emit('measured', [2, 2], 3, 2, 2);
    assert.deepEqual(f.layer.markers()[0].xy_m, [2, 2]);
    emit('measured', [8, Infinity], 4, 2, 2);
    assert.deepEqual(f.layer.markers(), []);
    source = null;
    emit('measured', [3, 2], 4, 2, 2);
    assert.deepEqual(f.layer.markers(), [], 'a missing producer clock cannot grant a current measured marker');
});

test('a caption can use its own measured body without a floor marker and cannot borrow a nearby shoulder', () => {
    const body = { trackId: '14', centroid: [5.037, 3.969, .801], presence: 1 };
    const marker = { xy_m: [5.03, 3.96] };
    assert.equal(captionAnchor({ track_id: '14' }, null, body).body, true);
    assert.deepEqual(captionAnchor({ track_id: '16' }, marker, body), { point: [5.03, 3.96, .02], body: false });
    assert.equal(captionAnchor({ track_id: '16' }, null, body), null);
});

test('the layer is its own group under the apartment root, and dispose removes it', () => {
    const f = fixture();
    assert.ok(f.root());
    assert.equal(f.root().userData.noLightingAuthority, true);
    f.layer.dispose();
    assert.equal(f.root(), undefined);
    assert.equal(f.layer.update(f.event([f.track('trk-1', [1, 2])])), false, 'a disposed layer draws nothing');
});

test('a marker springs to its track and stays on the floor', () => {
    const f = fixture();
    assert.equal(f.layer.update(f.event([f.track('trk-1', [1, 2])])), true);
    f.layer.update(f.event([f.track('trk-1', [2, 2])]));
    f.advance(.2);
    const early = f.layer.markers()[0].xy_m[0];
    assert.ok(early > 1 && early < 2, `the spring is under way, not a jump (${early})`);
    for (let i = 0; i < 10; i++) { f.layer.update(f.event([f.track('trk-1', [2, 2])])); f.advance(.2); }
    assert.ok(Math.abs(f.layer.markers()[0].xy_m[0] - 2) < .01);
    assert.equal(f.root().getObjectByName('person-trk-1').position.z, 0);
});

test('a second person is a second marker', () => {
    const f = fixture();
    f.layer.update(f.event([f.track('trk-1', [1, 1]), f.track('trk-2', [3, 1])]));
    assert.deepEqual(f.layer.markers().map(m => m.track_id).sort(), ['trk-1', 'trk-2']);
});

test('the heading arrow points along the bearing, clockwise from +y', () => {
    const f = fixture();
    f.layer.update(f.event([f.track('trk-1', [0, 0], { heading_deg: 90 })]));
    f.advance(.02);
    const pivot = f.root().getObjectByName('person-trk-1').children[2];
    assert.equal(pivot.visible, true);
    const tip = new THREE.Vector3(0, 1, 0).applyAxisAngle(new THREE.Vector3(0, 0, 1), pivot.rotation.z);
    assert.ok(Math.abs(tip.x - 1) < 1e-9 && Math.abs(tip.y) < 1e-9, 'a bearing of 90 points at +x');
    f.layer.update(f.event([f.track('trk-1', [0, 0], { heading_deg: null })]));
    f.advance(.02);
    assert.equal(pivot.visible, false, 'no heading, no arrow');
});

test('coasting dims, and a track gone from the stream fades and is removed', () => {
    const f = fixture();
    f.layer.update(f.event([f.track('trk-1', [1, 1], { state: 'coasting' })]));
    f.advance(.02);
    const disc = f.root().getObjectByName('person-trk-1').children[0];
    assert.ok(disc.material.opacity < .5, 'coasting is dimmed');
    f.layer.update(f.event([]));
    f.advance(1.5);
    assert.equal(f.layer.markers().length, 1, 'still fading');
    f.advance(1.2);
    assert.equal(f.layer.markers().length, 0, 'gone 2.5 s after it left');
    assert.equal(f.root().children.length, 0, 'its trail went with it');
});

test('the trail keeps 10 s at most', () => {
    const f = fixture();
    for (let i = 0; i < 80; i++) { f.layer.update(f.event([f.track('trk-1', [i * .05, 0])])); f.advance(.2, 2); }
    const trail = f.layer.markers()[0].trail;
    assert.ok(trail <= 50 && trail >= 45, `about 10 s of points (${trail})`);
});

test('an event that is not den-live-people-1 draws nothing', () => {
    const f = fixture();
    for (const bad of [null, {}, { schema: 'other', tracks: [] }, f.event([f.track('trk-1', [Number.NaN, 0])]),
        f.event([f.track('trk-1', [1, 1], { state: 'tentative' })]), f.event([f.track('', [1, 1])]), f.event([f.track('trk-1', [1e6, 0])])]) {
        assert.equal(validPeopleEvent(bad), false);
        assert.equal(f.layer.update(bad), false);
    }
    assert.equal(f.layer.markers().length, 0);
});

test('the status says what the stream said, and how long ago', () => {
    const f = fixture();
    f.layer.update(f.event([], { mode: 'none', camera: { status: 'ok', why: 'too dark' } }));
    f.advance(3);
    const status = f.layer.status();
    assert.equal(status.mode, 'none');
    assert.equal(status.camera.why, 'too dark');
    assert.ok(Math.abs(status.since_s - 3) < 1e-6);
});

test("each marker keeps what's near it from den-live's labels, words only", () => {
    const f = fixture();
    f.layer.update(f.event([f.track('t-1', [1, 2], { near: 'at the desk, beside the 3D printer' }), f.track('t-2', [3, 3]),
        f.track('t-3', [0, 0], { near: 'x'.repeat(161) })]));
    const near = Object.fromEntries(f.layer.markers().map(m => [m.track_id, m.near]));
    assert.deepEqual(near, { 't-1': 'at the desk, beside the 3D printer', 't-2': null, 't-3': null });
    f.layer.update(f.event([f.track('t-1', [1, 2], { near: null })]));
    assert.equal(f.layer.markers().find(m => m.track_id === 't-1').near, null);
});

test('with the den’s body feature on there is no floor marker at all, so a body gap can’t flash it back; the trail stays', () => {
    const f = fixture({ floorMarker: false });
    f.layer.update(f.event([f.track('trk-1', [0, 0], { heading_deg: 90 }), f.track('trk-2', [2, 0])]));
    const marker = id => f.root().getObjectByName(`person-${id}`), trail = id => f.root().getObjectByName(`trail-${id}`);
    for (let i = 0; i < 3; i++) {
        f.advance(.4);
        f.layer.update(f.event([f.track('trk-1', [0, .1 * i], { heading_deg: 90 }), f.track('trk-2', [2, 0])]));
        for (const id of ['trk-1', 'trk-2']) assert.equal(marker(id).visible, false, `${id}: no disc, ring or arrow`);
        assert.equal(trail('trk-1').visible, true, 'the faint trail stays');
    }
    assert.deepEqual(f.layer.markers().map(m => m.dot), [false, false]);
    const plain = fixture();
    plain.layer.update(plain.event([plain.track('trk-1', [0, 0])]));
    plain.advance(.02);
    assert.equal(plain.root().getObjectByName('person-trk-1').visible, true, 'without the body feature the marker shows the person');
});
