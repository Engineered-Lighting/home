import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from '../vendor/three-0.180.0/three.module.js';
import { mountDenOakMap } from './den-oak-map.mjs';

const scan = 'test-scan', transform = 'test-camera.1', sha = 'a'.repeat(64);
const geometry = { origin_m: [0, .5, 0], registration: { id: transform }, stream_size_px: [640, 360],
    metadata: { depth_calibration_sha256: sha, scan_revision: scan }, mesh: { name: 'mesh.glb', sha256: sha,
        mobile_equivalent: { same_geometry_as_sha256: sha, sha256: 'b'.repeat(64) } } };
const flush = () => new Promise(resolve => setImmediate(resolve));
const nativeFrame = (image = {}) => ({ image, width: 640, height: 360, receivedAtMs: performance.now(), source: 'rgb' });

function fixture(t) {
    const scope = new AbortController(), page = Object.assign(new EventTarget(), { hidden: false });
    const feeds = [], flights = [], frames = [], states = [], statuses = [], groups = [], requests = [];
    const timers = new Map(), rafs = new Map();
    let id = 0, now = 0, pickable = true, invalid = 0, settledCount = 0;
    const manifest = { sceneAvailable: true, siteId: 'victoria', revision: scan, registrationVersion: 1,
        assets: { 'mesh.glb': { sha256: sha }, 'frame.json': { sha256: 'f'.repeat(64) } } };
    const labels = { content_revision: scan, labels: [] };
    const data = { people: { schema: 'den-live-people-1', seq: 10, home: 'den', content_revision: scan, transform_id: transform,
        mode: 'rgb', camera: { status: 'ok' }, service_run_id: 'run', camera_epoch: 2,
        emitted_ts: Date.now()/1000, capture_ts: Date.now()/1000,
        frame: { scan_revision: scan, transform_id: transform, mode: 'rgb', rgb: { width: 640, height: 360 },
            depth_calibration_sha256: sha, camera_epoch: 2, frame_id: 125, service_run_id: 'run', camera_session: 'session' } } };
    const host = { clientWidth: 800, clientHeight: 600 };
    const held = { flying: false, settled: false };
    const engine = { siteId: 'victoria', contentRevision: scan,
        camera: { position: new Vector3(...geometry.origin_m), quaternion: new Quaternion(1, 0, 0, 0) },
        sceneIdentity: {siteId:'victoria', contentRevision:scan, registrationVersion:1, frameDigest:manifest.assets['frame.json'].sha256},
        modes: { mode: 'mesh', debugInfo: () => ({ meshSource: 'mesh.glb' }) },
        rig: { cameraPoseSettled: () => held.settled, cameraPoseFlying: () => held.flying,
            inCameraPose: () => held.settled || held.flying }, apartmentRoot: { localToWorld: v => v,
            getWorldQuaternion: q => q.identity(), add: group => groups.push(group) },
        flyToDevice(device, options) { held.flying = true; held.settled = false; flights.push({ device, ...options }); } };
    const projection = { group: { removeFromParent() { groups.splice(0); } },
        device: { id: 'oak', camera: { extrinsics: { q_wxyz: [1, 0, 0, 0] } } },
        setFrame(image) { frames.push(image); }, setCoverageVisible(v) { this.coverage = v; },
        setOpacity(v) { this.opacity = v; }, dispose() { this.disposed = true; } };
    class Vec {
        constructor(x, y, z) { Object.assign(this, { x, y, z }); }
        copy(v) { return Object.assign(this, v); }
    }
    const renderer = { createOakProjection: () => projection, oakProjectionFrame: (width, height) => ({width, height}),
        validateOakProjection: (doc, expected) => expected.meshSha === doc.mesh.sha256
            && expected.scanRevision === doc.metadata.scan_revision && expected.transformId === doc.registration.id };
    const replace = (key, value) => {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
        t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
    };
    replace('document', page); replace('window', { HomeContentPacks: { get: () => ({ manifest }) } });
    replace('fetch', async (url, options) => {
        assert.equal(options.credentials, 'same-origin'); assert.equal(options.cache, 'no-store');
        requests.push(url);
        const body = url.endsWith('/labels') ? labels : url.includes('visibility.json') ? geometry : data;
        return { ok: true, json: async () => structuredClone(body) };
    });
    replace('requestAnimationFrame', fn => { rafs.set(++id, fn); return id; }); replace('cancelAnimationFrame', key => rafs.delete(key));
    replace('performance', { now: () => now });
    replace('setTimeout', (fn, ms) => { timers.set(++id, { fn, ms }); return id; }); replace('clearTimeout', key => timers.delete(key));
    function runNext(queue) {
        const next = queue.entries().next().value; assert.ok(next, 'expected scheduled work');
        queue.delete(next[0]); next[1]();
    }
    const open = async () => {
        const map = await mountDenOakMap({ THREE: { Vector3: Vec, Quaternion }, engine, host, signal: scope.signal, renderer,
            openOakRgb(args) { const owner = { args, dispose() { this.closed = true; } }; feeds.push(owner); return owner; },
            onAvailable(v) { states.push(v); }, onInvalid() { invalid++; }, onSettled() { settledCount++; }, onStatus(v) { statuses.push(v); },
            allowPick: () => pickable });
        await flush();
        return map;
    };
    return { open, scope, host, page, feeds, flights, frames, states, statuses, groups, requests, held, manifest, labels, data, engine, projection,
        denyPick() { pickable = false; }, tick() { runNext(rafs); }, advance(ms) { now += ms; },
        async check(ms = 6000) {
            const next = [...timers].find(([, task]) => task.ms === ms); assert.ok(next, 'expected timer '+ms);
            timers.delete(next[0]); next[1].fn(); await flush();
        },
        get invalid() { return invalid; }, get settledCount() { return settledCount; } };
}

test('idle room stays clean; a cold click warms in flight and presents the latest frame on settlement', async t => {
    const f = fixture(t), map = await f.open();
    f.tick(); assert.ok(map.available); assert.equal(f.projection.coverage, false);
    map.setCoverage(false); assert.equal(f.projection.coverage, false); map.setCoverage(true);
    map.setOpacity(.4); assert.equal(f.projection.opacity, .4);
    assert.equal(f.feeds.length, 0); assert.equal(f.flights.length, 0);
    assert.ok(map.enter()); f.tick(); assert.equal(f.projection.coverage, false);
    assert.deepEqual(f.flights[0].projectionFrame, { width: 800, height: 600 });
    assert.equal(f.flights[0].device, map.device); assert.equal(f.feeds.length, 1);
    const feed = f.feeds[0], image = {};
    feed.args.onFrame(nativeFrame({ previous: true })); feed.args.onFrame(nativeFrame(image));
    assert.equal(f.frames.length, 0);
    f.held.flying = false; f.held.settled = true; f.tick(); f.tick();
    assert.equal(f.settledCount, 1); assert.equal(f.feeds.length, 1);
    assert.equal(f.frames.at(-1), image);
    f.host.clientWidth = 810; f.tick(); assert.equal(f.flights[1].projectionFrame.width, 810);
    map.leave(); assert.equal(feed.args.signal.aborted, true); assert.equal(feed.closed, true);
    assert.equal(f.projection.coverage, false); assert.equal(f.frames.at(-1), null);
    feed.args.onFrame(nativeFrame(image)); assert.equal(f.frames.at(-1), null);
    f.held.flying = f.held.settled = false; f.denyPick(); map.setPreview(true); f.tick();
    assert.equal(f.projection.coverage, false); assert.equal(f.feeds.length, 1);
    f.scope.abort(); assert.equal(map.available, false); assert.equal(f.groups.length, 0); assert.equal(f.projection.disposed, true);
});

test('hover or focus shows layer coverage, warms one reader and transfers it across mesh loading and marker blur', async t => {
    const f = fixture(t), map = await f.open();
    map.setPreview(true); assert.equal(f.projection.coverage,true);
    map.setCoverage(false); assert.equal(f.projection.coverage,false);
    map.setCoverage(true); map.setPreview(false); assert.equal(f.projection.coverage,false);
    assert.equal(f.feeds.length,0);
    map.setPreview(true); await f.check(100); const [feed] = f.feeds;
    assert.ok(feed); assert.equal(f.flights.length,0);
    const image = {}; feed.args.onFrame(nativeFrame(image)); assert.equal(f.frames.length,0);
    assert.ok(map.enter()); map.setPreview(false); f.denyPick(); f.tick();
    assert.equal(f.feeds.length,1); assert.equal(feed.closed,undefined); assert.equal(f.projection.coverage,false);
    assert.equal(f.frames.length,0);
    f.held.flying = false; f.held.settled = true; f.tick();
    assert.equal(f.frames.at(-1),image); assert.equal(f.feeds.length,1);
    map.leave(); feed.args.onFrame(nativeFrame()); assert.equal(f.frames.at(-1),null);
    assert.equal(feed.closed,true); f.scope.abort();
});

test('releasing interest, canceled flights and late callbacks cannot show preview pixels', async t => {
    const f = fixture(t), map = await f.open();
    map.setPreview(true); await f.check(100); const first=f.feeds[0];
    map.setPreview(false); assert.equal(first.closed,true); assert.equal(f.projection.group.visible,false);
    assert.ok(map.enter()); const active=f.feeds[1];
    first.args.onFrame(nativeFrame()); first.args.onStatus({state:'live'}); active.args.onFrame(nativeFrame());
    f.held.flying=false; f.tick(); assert.equal(f.invalid,1); assert.equal(active.closed,true);
    active.args.onFrame(nativeFrame()); assert.equal(f.frames.length,0);
    map.dispose();
});

test('scope loss while warming releases the reader and stale or invalid cached frames cannot flash at settlement', async t => {
    const f = fixture(t), map = await f.open();
    map.setPreview(true); await f.check(100);
    f.data.people.camera.status='offline'; await f.check();
    assert.equal(f.feeds[0].closed,true);
    f.data.people.camera.status='ok'; await f.check(); assert.equal(f.feeds.length,2);
    const reader=f.feeds[1]; reader.args.onFrame(nativeFrame()); f.advance(1501);
    assert.ok(map.enter()); f.held.flying=false; f.held.settled=true; f.tick();
    assert.equal(f.frames.length,0);
    reader.args.onFrame({ ...nativeFrame(), width:320 }); assert.equal(f.frames.length,0);
    const image={}; reader.args.onFrame(nativeFrame(image)); assert.equal(f.frames.at(-1),image);
    f.advance(1501); f.tick(); assert.equal(f.frames.at(-1),image);
    assert.equal(f.statuses.at(-1),'Buffering · last frame');
    reader.args.onStatus({state:'buffering'}); f.advance(2499); f.tick(); assert.equal(f.frames.at(-1),null);
    reader.args.onFrame(nativeFrame(image)); f.held.settled=false;
    reader.args.onFrame(nativeFrame()); assert.equal(f.frames.at(-1),null);
    f.tick(); assert.equal(reader.closed,true); map.dispose();
});

test('hidden prewarm clears interest without reopening a stream when the document becomes visible again', async t => {
    const f=fixture(t), map=await f.open(); map.setPreview(true); await f.check(100);
    f.page.hidden=true; f.page.dispatchEvent(new Event('visibilitychange')); assert.equal(f.feeds[0].closed,true);
    f.feeds[0].args.onFrame(nativeFrame()); assert.equal(f.frames.length,0);
    f.page.hidden=false; f.page.dispatchEvent(new Event('visibilitychange')); await flush();
    assert.equal(f.feeds.length,1); assert.equal(f.projection.coverage,false); f.scope.abort();
});

test('only previously displayed pixels at the held camera pose may bridge a buffered interval', async t => {
    const f = fixture(t), map = await f.open();
    assert.ok(map.enter()); const reader=f.feeds[0], image={};
    reader.args.onFrame(nativeFrame(image)); reader.args.onStatus({state:'buffering'});
    f.held.flying=false; f.held.settled=true; f.tick();
    assert.equal(f.frames.length,0);
    reader.args.onFrame(nativeFrame(image)); reader.args.onStatus({state:'buffering'});
    assert.equal(f.frames.at(-1),image); assert.equal(f.statuses.at(-1),'Buffering · last frame');
    reader.args.onStatus({state:'unavailable',reason:'camera_scope_mismatch'});
    assert.equal(f.frames.at(-1),null);
    f.scope.abort();
});

test('a different camera pose superseding the flight cannot display the warmed texture', async t => {
    const f = fixture(t), map = await f.open();
    assert.ok(map.enter());
    f.feeds[0].args.onFrame(nativeFrame());
    f.held.flying = false; f.held.settled = true;
    f.engine.camera.quaternion.identity(); f.tick();
    assert.equal(f.invalid, 1); assert.equal(f.frames.length, 0); assert.equal(f.feeds[0].closed, true);
    f.scope.abort();
});

test('a saved lens in the selected scan keeps camera access available without a projection', async t => {
    const f = fixture(t);
    f.manifest.assets['mesh.glb'].sha256 = 'b'.repeat(64);
    f.labels.labels.push({ id: 'l-oak-d-pro-optical-origin', box: { centre_m: [0, .5, 0] } });
    f.labels.content_revision = 'previous-scan';
    assert.equal(await f.open(), null); assert.equal(f.states.at(-1), false);
    f.labels.content_revision = scan;
    assert.equal(await f.open(), null); assert.equal(f.states.at(-1), true);
    assert.equal(f.groups.length, 0); assert.equal(f.feeds.length, 0); assert.equal(f.flights.length, 0);
    f.scope.abort();
});

test('the mobile texture variant must have a verified geometry match and its own asset digest', async t => {
    const f = fixture(t), map = await f.open();
    f.engine.modes.debugInfo = () => ({ meshSource: 'mesh.mobile.glb' });
    assert.equal(map.enter(), false);
    f.manifest.assets['mesh.mobile.glb'] = { sha256: 'c'.repeat(64) };
    assert.equal(map.enter(), false);
    f.manifest.assets['mesh.mobile.glb'].sha256 = geometry.mesh.mobile_equivalent.sha256;
    assert.ok(map.enter());
    map.dispose();
});

test('a different live transform blocks pixels and a different scan mesh also invalidates the pose', async t => {
    const f = fixture(t);
    f.manifest.assets['mesh.glb'].sha256 = 'b'.repeat(64);
    assert.equal(await f.open(), null); assert.equal(f.groups.length, 0);
    f.manifest.assets['mesh.glb'].sha256 = sha;
    f.data.people.frame.transform_id = 'another-camera';
    const map = await f.open(); f.tick();
    assert.ok(map.available); assert.ok(map.enter()); assert.equal(f.feeds.length, 0);
    f.data.people.frame.transform_id = transform; await f.check(); assert.equal(map.available, true);
    f.held.flying = false; f.held.settled = true; f.tick();
    const feed = f.feeds[0]; feed.args.onFrame(nativeFrame());
    f.manifest.assets['mesh.glb'].sha256 = 'c'.repeat(64); await f.check(); f.tick();
    assert.equal(map.available, false); assert.equal(f.invalid, 1);
    assert.equal(f.projection.group.visible, false); assert.equal(feed.args.signal.aborted, true); assert.equal(f.frames.at(-1), null);
    assert.equal(map.enter(), false); f.scope.abort();
});

test('an open camera stops while hidden and does not restart on return with mismatched registration', async t => {
    const f = fixture(t), map = await f.open();
    map.enter(); f.held.flying = false; f.held.settled = true; f.tick();
    f.page.hidden = true; f.page.dispatchEvent(new Event('visibilitychange'));
    assert.equal(f.feeds[0].closed, true); assert.equal(f.projection.group.visible, false);
    f.data.people.frame.rgb.width = 320; f.page.hidden = false; f.page.dispatchEvent(new Event('visibilitychange'));
    await flush(); f.tick(); assert.equal(map.available, true); assert.equal(f.feeds.length, 1);
    assert.equal(f.invalid,0);
    f.scope.abort();
});

test('fly and show qualified RGB in the registered cloud while its textured mesh loads', async t => {
    const f = fixture(t), map = await f.open(), image = {};
    f.engine.modes.mode = 'points';
    f.engine.sceneIdentity.frameDigest = 'wrong';
    assert.equal(map.enter(), false);
    f.engine.sceneIdentity.frameDigest = f.manifest.assets['frame.json'].sha256;
    assert.ok(map.enter()); assert.equal(f.flights.length, 1);
    f.feeds[0].args.onFrame(nativeFrame(image));
    assert.equal(f.frames.length, 0);
    f.held.flying = false; f.held.settled = true; f.tick();
    assert.equal(f.frames.at(-1),image);
    f.engine.modes.mode = 'mesh'; f.tick();
    assert.equal(f.invalid, 0); assert.equal(f.flights.length, 1); assert.equal(f.feeds.length, 1);
    f.scope.abort();
});

test('unreachable live registration still allows a calibrated flight and recovers pixels in place', async t => {
    const f = fixture(t), fetchOk = globalThis.fetch;
    globalThis.fetch = (url, options) => url.endsWith('/state') ? Promise.reject(Error('offline')) : fetchOk(url, options);
    const map = await f.open();
    assert.ok(map.enter()); assert.equal(f.flights.length, 1); assert.equal(f.feeds.length, 0);
    f.held.flying = false; f.held.settled = true; f.tick();
    globalThis.fetch = fetchOk; await f.check();
    const image = {}; f.feeds[0].args.onFrame(nativeFrame(image));
    assert.equal(f.frames.at(-1), image); assert.equal(f.flights.length, 1);
    f.scope.abort();
});

test('a matching static map can outlive its live registration and never projects onto the fallback mesh', async t => {
    const f = fixture(t);
    f.data.people.emitted_ts -= 60;
    const map = await f.open(); f.tick();
    assert.ok(map.available); assert.ok(map.enter());
    f.held.flying = false; f.held.settled = true; f.tick(); assert.equal(f.feeds.length, 0);
    f.data.people.emitted_ts = Date.now() / 1000;
    f.data.people.camera.status = 'offline'; await f.check(); assert.equal(f.feeds.length, 0);
    map.leave(); f.held.settled = false;
    f.data.people.camera.status = 'ok'; await f.check();
    f.engine.modes.debugInfo = () => ({ meshSource: 'collision.glb' });
    assert.equal(map.enter(), false); assert.equal(f.feeds.length, 0);
    f.engine.modes.debugInfo = () => ({ meshSource: 'mesh.glb' });
    assert.ok(map.enter()); f.held.flying = false; f.held.settled = true; f.tick();
    f.data.people.emitted_ts -= 60; await f.check();
    assert.ok(map.available); assert.equal(f.feeds.at(-1).closed, true);
    assert.ok(!f.frames.at(-1));
    f.data.people.emitted_ts = Date.now()/1000; await f.check();
    assert.equal(f.feeds.length, 2); assert.equal(f.feeds[1].closed, undefined);
    f.held.settled = false; f.tick();
    assert.equal(f.invalid, 1); assert.equal(f.feeds[1].closed, true); f.scope.abort();
});
