// Read actual Mesh-view framebuffer pixels on both sides of a body replacement, with producer and presentation
// times under test control. The room geometry and measured packets are authored, as in the geometry walkthrough test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { authoredBodyTrio, measuredBodyEvent } from './fixtures/den-measured-body.mjs';

test('the Mesh view retains the last displayable measured cloud through uneven arrivals', { timeout: 60000 }, async t => {
    const browser = await chromium.launch({ headless: true, channel: 'chromium',
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 512, height: 384 }, reducedMotion: 'no-preference' });
    const origin = 'http://den-body.test';
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body:
            '<style>body{margin:0}main{position:relative;width:512px;height:384px}canvas{display:block}</style><main></main>'
            + '<script type="importmap">{"imports":{"three":"/vendor/three-0.180.0/three.module.js"}}</script>' });
        if (!/\.m?js$/.test(url.pathname)) return route.fulfill({ status: 404 });
        const module = new URL('../app/src' + url.pathname, import.meta.url);
        return route.fulfill({ contentType: 'text/javascript', body: await fs.readFile(module) });
    });
    await page.goto(origin + '/?den-geometry=1');
    await t.test('the native Someone dot stays connected to the measured surface across support changes, camera orbit and visibility toggles', async () => {
        const result = await page.evaluate(async () => {
            const THREE = await import('three');
            const { attachApartmentBodyLabels } = await import('/home-3d/apartment-body-labels.mjs');
            const host = document.querySelector('main'), root = new THREE.Group();
            const camera = new THREE.PerspectiveCamera(40, host.clientWidth / host.clientHeight, .05, 50);
            camera.up.set(0,0,1); camera.position.set(5,-1,2); camera.lookAt(5,4,.8); camera.updateMatrixWorld();
            const center = [5.042,3.986,.829];
            let snap = { trackId:'14', centroid:center, torso:{shoulder:[4.99,3.92,.87],pelvisZ:null},
                measurementScope:'one', measurementSeq:46203, captureTs:100, presence:1, joints:{}, objectPoints:[] };
            let held = false, dot, text;
            const labels = attachApartmentBodyLabels({engine:{camera,apartmentRoot:root},host,
                layer:{snapshot:()=>snap}, lastMeasured:()=>held, animate:false});
            const ctx=host.querySelector('.apt-body-labels').getContext('2d');
            const arc=ctx.arc.bind(ctx), fill=ctx.fillText.bind(ctx);
            ctx.arc=(x,y,r,...rest)=>{if(r===3)dot=[x,y];arc(x,y,r,...rest);};
            ctx.fillText=(word,...rest)=>{if(['Someone','Last measured'].includes(word))text=word;fill(word,...rest);};
            const paint=()=>{dot=null;text=null;labels.tick(1/60);return {dot,text};};
            const original=paint();
            snap={...snap,measurementSeq:46209,captureTs:100.548,centroid:[5.034,3.986,.816],torso:{shoulder:null,pelvisZ:null}};
            const missingShoulder=paint();
            camera.position.x += .6; camera.updateMatrixWorld();
            const shifted=paint();
            const v=new THREE.Vector3(...center).project(camera);
            const expected=[(v.x+1)/2*host.clientWidth,(1-v.y)/2*host.clientHeight-6];
            held=true; const heldPaint=paint(); held=false;
            labels.setVisible(false);const hidden=paint();labels.setVisible(true);
            snap={...snap,measurementSeq:46210,captureTs:100.75,centroid:[1.062,.213,.8]};
            const distal=paint();
            snap={...snap,measurementSeq:46211,captureTs:100.99};const repeated=paint();
            snap={...snap,measurementSeq:46203,captureTs:100,centroid:center};const stale=paint();
            labels.dispose();
            return {original,missingShoulder,shifted,expected,heldPaint,hidden,distal,repeated,stale};
        });
        assert.equal(result.original.text,'Someone');
        assert.deepEqual(result.missingShoulder,result.original);
        assert.notDeepEqual(result.shifted.dot,result.original.dot);
        assert.deepEqual(result.shifted.dot,result.expected);
        assert.equal(result.heldPaint.text,'Last measured');
        for(const state of [result.hidden,result.distal,result.repeated,result.stale]) assert.deepEqual(state,{dot:null,text:null});
    });
    // Unmodified body-v2 responses from RgbBodyTests.shared_body_replay and remaining_body_replay on generated stereo.
    const nativePair = JSON.parse(gunzipSync(await fs.readFile(new URL('./fixtures/den-stereo-body-pair.json.gz', import.meta.url))));
    // Authored stereo-depth packets; the checked-in public fixture must match its generator.
    const nativeTrio = JSON.parse(gunzipSync(await fs.readFile(new URL('./fixtures/den-stereo-body-trio.json.gz', import.meta.url))));
    assert.deepEqual(nativeTrio, authoredBodyTrio());
    const crossClock = JSON.parse(await fs.readFile(new URL('./fixtures/den-caption-cross-clock.json', import.meta.url)));
    const walk = JSON.parse(await fs.readFile(new URL('./fixtures/den-walk-delivery-timing.json', import.meta.url)));
    const { frames, nativeTrioPixels, crossClockLabels, catchup, swapApplied, rejectedReason, transientClock, missingClock, queuedClock, waitingDelivery, visibleDelivery, graphBodies } = await page.evaluate(async ({ left, middle, right, clear, nativePair, nativeTrio, crossClock, walk }) => {
        const THREE = await import('three');
        const { createApartmentUiOverlayLayer } = await import('/home-3d/apartment-ui-overlay-bridge.mjs');
        const renderer = new THREE.WebGLRenderer({ antialias: false });
        const width = 512, height = 384, host = document.querySelector('main');
        renderer.setSize(width, height);
        host.append(renderer.domElement);
        const scene = new THREE.Scene(), apartmentRoot = new THREE.Group(), overlayRoot = new THREE.Group();
        scene.background = new THREE.Color(0x14202a);
        scene.add(apartmentRoot);
        apartmentRoot.add(overlayRoot);
        const floor = new THREE.Mesh(new THREE.PlaneGeometry(5, 5), new THREE.MeshBasicMaterial({ color: 0x405468 }));
        floor.position.set(1.7, 1.7, -.03);
        apartmentRoot.add(floor);
        const camera = new THREE.PerspectiveCamera(30, width / height, .05, 20);
        camera.up.set(0, 0, 1);
        camera.position.set(1.7, -3.7, 2.2);
        camera.lookAt(1.7, 1.5, .8);
        camera.updateMatrixWorld();

        let nowMs = 0, previousMs = 0, presentation;
        Object.defineProperty(performance, 'now', { value: () => nowMs });
        window.__APT_ENGINE = { apartmentRoot, camera, renderer, rendererBackend: 'webgl', siteId: 'victoria',
            contentRevision: left.content_revision, modes: { mode: 'mesh', getMesh: () => floor }, picking: { getHost: () => host },
            createUiOverlayLayer(options) {
                presentation = createApartmentUiOverlayLayer({ ...options, THREE, camera, apartmentRoot, overlayRoot,
                    projectWorld: () => null, pickSurface: () => null });
                return presentation;
            } };
        const streams = new Map();
        window.EventSource = class extends EventTarget {
            constructor(url) { super(); this.readyState = 1; this.started = performance.now(); streams.set(url, this); }
            close() { this.readyState = 2; }
        };
        const coordinator = '/api/den-live/v1/homes/den/coordinator/virtual';
        let mmWave = null, pollStatus = 200, reads = 0, bodyStatus = 503, bodyChecks = 0, polledRadar = null;
        const fetch = window.fetch.bind(window);
        window.fetch = (url, init) => {
            if (new URL(url, location.href).pathname === '/body') {
                bodyChecks++;
                return Promise.resolve(new Response(null, { status: bodyStatus }));
            }
            if (url !== coordinator) return fetch(url, init);
            reads++;
            return Promise.resolve(new Response(JSON.stringify({ physical_lighting: mmWave,
                ...(polledRadar ? { body_occupancy: polledRadar, body_occupancy_server_ts: 100 + nowMs / 1000 } : {}) }), { status: pollStatus }));
        };
        window.HomeDenLive = { home: 'den', site: 'victoria', stream: '/people', body: '/body', virtual: true, coordinator };
        // Once the async body module has mounted, every app sync is driven by the same test clock as the camera.
        const nativeInterval = window.setInterval, syncTimers = [];
        window.setInterval = (callback, delay, ...args) => {
            const id = nativeInterval.call(window, callback, delay, ...args);
            if (callback.name === 'sync' && delay === 500) syncTimers.push(id);
            return id;
        };
        await import('/home-den-live-view.mjs');
        for (let i = 0; i < 300 && !streams.has('/body'); i++) await new Promise(requestAnimationFrame);
        if (!streams.has('/body')) throw Error('Measured body stream did not open');
        syncTimers.forEach(clearInterval);
        window.setInterval = nativeInterval;
        const send = (type, event) => streams.get('/body').dispatchEvent(new MessageEvent(type, { data: JSON.stringify(event) }));
        let seq = 0;
        function offer(atMs, packet, captureTs, lease = 2) {
            nowMs = atMs;
            send('body', { ...packet, seq: ++seq, capture_ts: captureTs, expires_ts: captureTs + lease });
        }

        const gl = renderer.getContext(), pixels = new Uint8Array(width * height * 4);
        const rows = [], reference = {}, fillText = CanvasRenderingContext2D.prototype.fillText;
        let lastMeasuredLabel = false, someoneLabel = false;
        CanvasRenderingContext2D.prototype.fillText = function(text, ...args) {
            if (text === 'Last measured' && this.canvas.className === 'apt-body-labels') lastMeasuredLabel = true;
            if (text === 'Someone' && this.canvas.className === 'apt-body-labels') someoneLabel = true;
            return fillText.call(this, text, ...args);
        };
        async function draw(atMs, name, expected = name) {
            await new Promise(requestAnimationFrame);
            nowMs = atMs;
            lastMeasuredLabel = someoneLabel = false;
            if (!presentation.update({ nowMs, deltaSeconds: (nowMs - previousMs) / 1000 })) throw Error('Body layer retired');
            previousMs = nowMs;
            renderer.render(scene, camera);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            if (['room', 'left', 'right'].includes(name)) reference[name] = pixels.slice();
            let litLeft = 0, litRight = 0, litX = 0, floorPixels = 0, floorChanges = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                const x = (i / 4) % width;
                if (pixels[i] - reference.room[i] > 3) {
                    litX += x;
                    if (x < width / 2) litLeft++;
                    else litRight++;
                }
                // The off-person strips include a broad swath of the opaque blue-gray floor.
                if ((x < 100 || x >= width - 100) && reference.room[i] === 0x40) {
                    floorPixels++;
                    if (pixels[i] !== 0x40 || pixels[i + 1] !== 0x54 || pixels[i + 2] !== 0x68) floorChanges++;
                }
            }
            const matches = Object.keys(reference).filter(key => pixels.every((value, i) => value === reference[key][i]));
            const view = window.HomeDenLiveView.status().body;
            rows.push({ name, expected, matches, litLeft, litRight, meanX: litX / (litLeft + litRight), floorPixels, floorChanges,
                held: view.presentation === 'last_measured', marked: lastMeasuredLabel, livePoints: view.layer?.points ?? 0 });
        }

        await draw(0, 'room');
        const framesReceived = () => window.HomeDenLiveView.status().body.frames;
        const firstSource = streams.get('/body');
        offer(0, left, 100);
        const waitingDelivery = JSON.parse(window.HomeDenLatency.exportJson()).body_delivery;
        renderer.domElement.style.visibility = 'hidden';
        send('body_clock', { server_ts: 100 });
        offer(5, right, 100);
        const whileHidden = framesReceived();
        renderer.domElement.style.visibility = '';
        offer(10, left, 100);
        await draw(16, 'left');
        const visibleDelivery = JSON.parse(window.HomeDenLatency.exportJson()).body_delivery;
        const transientClock = { whileHidden, whenVisible: framesReceived(), sameSource: streams.get('/body') === firstSource };
        function roster(rows) {
            const { home, run_id, track_epoch, content_revision, transform_id, mode } = left;
            const bodySeq = ++seq, capture_ts = 100 + nowMs / 1000;
            const event = { schema: 'den-live-body-roster-1', home, run_id, track_epoch, content_revision, transform_id, mode,
                seq: bodySeq, capture_ts, expires_ts: capture_ts + (rows.length ? 2 : 0), people: rows.map(([id, frame, xy, reason, revision = 1]) => ({
                    track_id: id, association_revision: revision, xy_m: xy, status: frame ? 'ready' : xy ? 'location' : 'unknown',
                    ...(!frame ? { reason: reason ?? (xy ? 'insufficient_depth' : 'ambiguous') } : {}),
                    ...(frame ? { frame: { ...frame, track_id: id, seq: bodySeq, capture_ts, expires_ts: capture_ts + 2 } } : {}) })) };
            send('body_roster', event);
            return event;
        }
        roster([['sofa', left, [1.12, 1.5]], ['desk', right, [2.24, 1.5]]]);
        await draw(30, 'two measured people', 'two');
        roster([['sofa', null, [1.12, 1.5]], ['desk', right, [2.24, 1.5]]]);
        await draw(42, 'one marker and one cloud', 'marker');
        const locationState = window.HomeDenLiveView.status().body;
        if (locationState.people.find(person => person.track_id === 'sofa')?.status !== 'location') throw Error('Missing location fallback');
        roster([['sofa', null, [1.12, 1.5]]]);
        await draw(47, 'sole measured sofa position after desk departure', 'left marker only');
        roster([['sofa', null, [1.12, 1.5], 'owner_report']]);
        await draw(53, 'owner report cannot replace measured location', 'left marker only');
        roster([['sofa', null, null], ['desk', right, [2.24, 1.5]]]);
        await draw(59, 'uncertain sofa leaves desk intact', 'right only');
        roster([]);
        offer(70, left, 100);
        await draw(75, 'singleton after shared room', 'left');
        await draw(137, 'quiet', 'left');
        // Move every measured point 36 mm sideways while preserving the exact depth-pixel keys.
        const bytes = Uint8Array.from(atob(left.points.position_mm), char => char.charCodeAt(0));
        const positions = new DataView(bytes.buffer);
        for (let i = 0; i < bytes.length; i += 6) positions.setInt16(i, positions.getInt16(i, true) + 36, true);
        const shift = { ...left, points: { ...left.points, position_mm: btoa(String.fromCharCode(...bytes)) } };
        offer(142, shift, 100.12);
        await draw(146, 'small movement starts', 'moving start');
        await draw(176, 'small movement midpoint', 'moving');
        await draw(218, 'small movement settles', 'moving');
        offer(228, left, 100.19);
        await draw(236, 'small movement returns', 'moving');
        await draw(286, 'returned to start', 'left');
        offer(302, left, 100.24);
        await draw(326, 'repeated', 'left');
        // Both candidate captures are newer than the displayed sample; their own shorter lease runs out first.
        offer(1350, right, 100.30, 1);
        await draw(1366, 'expired on arrival', 'left');
        offer(1380, right, 100.42, 1);
        await draw(1445, 'expired before draw', 'left');
        offer(1550, right, 101.48);
        const swapSeq = seq;
        offer(1552, left, 101.90); // A future-dated packet arrives before the valid replacement draws.
        await draw(1572, 'right');
        await draw(1795, 'quiet after swap', 'right');

        offer(1820, left, 101.80);
        send('body', { ...clear, seq: ++seq });
        await draw(1836, 'empty with pending replacement', 'room');
        await draw(1920, 'still empty', 'room');
        offer(2010, left, 102, 1);
        await draw(2029, 'returned', 'left');
        await draw(2960, 'inside lease', 'left');
        await draw(3015, 'displayed sample expired', 'room');

        offer(3100, right, 103.05);
        await draw(3116, 'before camera change', 'right');
        offer(3130, { ...left, transform_id: 'second-camera-transform' }, 101.70, 1);
        await draw(3146, 'new camera with expired candidate', 'room');
        offer(3250, left, 103.20);
        await draw(3266, 'camera returned', 'left');
        offer(3280, { ...right, content_revision: 'other-room' }, 103.24);
        await draw(3296, 'new room scan', 'room');
        const entries = window.HomeDenLatency.snapshot().entries;
        async function poll(at, value, status = 200) {
            nowMs = at; mmWave = { occupancy: value, occupancy_source: 'binary_sensor.inovelli_vzm32_sn_occupancy', fresh: true, age_s: 0 };
            pollStatus = status;
            const before = reads;
            document.dispatchEvent(new Event('visibilitychange'));
            if (reads !== before + 1) throw Error('Coordinator did not request the new fixture');
            await new Promise(requestAnimationFrame);
        }
        const miss = reason => send('body', { ...clear, seq: ++seq, reason });
        await poll(7000, 'on');
        await draw(7001, 'occupancy alone has no body', 'room');
        offer(7010, left, 107.0);
        await draw(7020, 'measured with occupancy', 'left');
        miss('ambiguous');
        await draw(7050, 'held for ambiguous mask', 'left');
        // The stand-up produced clear(ambiguous), followed by a roster containing
        // the seated track and a new candidate. Neither had a measured location.
        const split = [[left.track_id, null, null], ['candidate', null, null]];
        roster(split);
        await draw(7053, 'held through unresolved stand-up roster', 'left');
        const uncertainRows = window.HomeDenLiveView.status().body.people;
        if (uncertainRows.length !== 2 || uncertainRows.some(row => row.status !== 'unknown' || row.points)) {
            throw Error('A held singleton must not supply either candidate with a position');
        }
        roster([split[0], ['candidate', null, null, 'pose_unavailable']]);
        await draw(7054, 'held when the competing pose is unavailable', 'left');
        roster([split[0], ['candidate', null, [2.24, 1.5], 'insufficient_depth']]);
        await draw(7055, 'only the located candidate has a floor marker', 'located candidate');
        if (!someoneLabel || lastMeasuredLabel) throw Error('The measured floor position needs an anonymous current caption');
        const uncertainFloor = [split[0], ['candidate', null, null, 'ambiguous', 2]];
        roster(uncertainFloor);
        await draw(7055.1, 'held floor through ambiguous association revision', 'room');
        if (someoneLabel || window.HomeDenLiveView.status().body.people.some(row => row.status !== 'unknown' || row.points)) {
            throw Error('Historical floor caption promoted an unplaced candidate');
        }
        roster([]);
        await draw(7055.2, 'standalone empty roster clears floor caption', 'room');
        send('body', { ...clear, mode: left.mode, seq: ++seq, reason: 'ambiguous' });
        await draw(7055.3, 'held floor after adjacent same-scope singleton reset', 'room');
        send('body', { ...clear, mode: left.mode, seq: ++seq, reason: 'scope_changed' });
        await draw(7055.4, 'held floor through same-scope subject transition', 'room');
        roster([['unrelated-a', null, null], ['unrelated-b', null, null]]);
        await draw(7055.5, 'unrelated roster retires historical floor', 'room');
        const locateCandidate = () => roster([split[0], ['candidate', null, [2.24, 1.5], 'insufficient_depth']]);
        locateCandidate(); roster([]);
        send('body', { ...clear, mode: left.mode, seq: ++seq, reason: 'empty' });
        send('body', { ...clear, mode: left.mode, seq: ++seq, reason: 'ambiguous' });
        await draw(7055.6, 'authoritative empty singleton retires reset and floor', 'room');
        locateCandidate(); roster(uncertainFloor);
        send('body', { ...clear, mode: left.mode, track_epoch: left.track_epoch + 1, seq: ++seq, reason: 'scope_changed' });
        await draw(7055.7, 'new camera epoch retires anonymous floor', 'room');
        locateCandidate(); roster(uncertainFloor);
        roster([split[0], ['candidate', right, [2.24, 1.5]]]);
        await draw(7056, 'fresh measurement ends historical hold', 'right only');
        offer(7058, left, 107.05);
        await draw(7060, 'desk singleton returns', 'left');
        roster([['other-a', null, null], ['other-b', null, null]]);
        await draw(7062, 'unrelated candidates cannot hold a former person', 'room');
        if (someoneLabel || lastMeasuredLabel) throw Error('The previous position caption survived loss of its subject');
        offer(7064, left, 107.06);
        await draw(7066, 'desk singleton after unrelated roster', 'left');
        miss('scope_changed');
        await draw(7070, 'held in same registration', 'left');
        const connection = streams.get('/body');
        connection.readyState = 0; connection.dispatchEvent(new Event('error'));
        await draw(7090, 'held through camera reconnect', 'left');
        nowMs = 9400;
        document.dispatchEvent(new Event('visibilitychange'));
        if (streams.get('/body') === connection) throw Error('Body stream did not reconnect');
        send('body_clock', { server_ts: 109.4 });
        offer(9410, { ...right, track_id: 'another-track', track_epoch: 2 }, 109.39);
        await draw(9420, 'new track snaps to current body', 'right');
        await draw(11500, 'held after camera lease expires', 'right');
        await poll(11800, 'off');
        await draw(11810, 'vacancy clears held body', 'room');
        await poll(14000, 'on');
        await draw(14010, 'returning occupancy cannot resurrect body', 'room');
        offer(14020, left, 114.0);
        await draw(14030, 'another measurement', 'left');
        miss('pose_unavailable');
        await draw(14040, 'held with missing pose', 'left');
        await poll(16200, 'on', 403);
        await draw(16220, 'denied sensor drops hold', 'room');
        await poll(18400, 'on');
        offer(18410, left, 118.4);
        await draw(18420, 'fresh after sensor recovery', 'left');
        miss('empty');
        await draw(18440, 'held on empty camera with occupancy', 'left');
        send('body', { ...clear, seq: ++seq, transform_id: 'other-camera-registration' });
        await draw(18460, 'registration change drops held body', 'room');
        offer(18500, left, 118.45);
        await draw(18510, 'measured before sensor expiry', 'left');
        miss('stale');
        await draw(18530, 'held while sensor receipt is fresh', 'left');
        await draw(33500, 'expired sensor receipt drops held body', 'room');
        await poll(35000, 'on');
        offer(35010, left, 135.0);
        await draw(35020, 'new camera after long gap', 'left');
        miss('ambiguous');
        const framesBeforeHold = window.HomeDenLiveView.status().body.frames;
        for (let at = 45000; at <= 105000; at += 10000) await poll(at, 'on');
        await draw(105010, 'held past one minute on renewed occupancy', 'left');
        if (window.HomeDenLiveView.status().body.frames !== framesBeforeHold)
            throw Error('Occupancy synthesized a camera observation');
        function peopleRegistration(transform_id, content_revision = left.content_revision) {
            const people = { schema: 'den-live-people-1', home: 'den', site: 'victoria', tracks: [], content_revision, transform_id };
            streams.get('/people').dispatchEvent(new MessageEvent('people', { data: JSON.stringify(people) }));
        }
        offer(105020, left, 205.0);
        peopleRegistration('new-registration');
        await draw(105025, 'people registration drops pending and held old body', 'room');
        offer(105030, left, 205.01);
        await draw(105035, 'late old registration stays retired', 'room');
        offer(105040, { ...left, transform_id: 'new-registration' }, 205.02);
        await draw(105045, 'current registration paints', 'left');
        peopleRegistration('irrelevant-registration', 'different-scan');
        peopleRegistration(null);
        offer(105050, right, 205.03);
        await draw(105055, 'late old ready cannot replace current registration', 'left');
        const failed = streams.get('/body'); failed.readyState = 2; failed.dispatchEvent(new Event('error'));
        await draw(105065, 'held through camera gateway 503', 'left');
        nowMs = 107100;
        document.dispatchEvent(new Event('visibilitychange'));
        const denied = streams.get('/body');
        if (denied === failed) throw Error('Missing retry after camera gateway failure');
        bodyStatus = 403; denied.readyState = 2; denied.dispatchEvent(new Event('error'));
        await draw(107120, 'body gateway access denial drops hold', 'room');
        if (bodyChecks !== 2) throw Error('Expected one status check for each terminal error');

        function sync(at) {
            nowMs = at;
            document.dispatchEvent(new Event('visibilitychange'));
        }
        sync(109200);
        const unclocked = streams.get('/body');
        unclocked.readyState = 0;
        sync(169200);
        const survivedConnecting = unclocked.readyState === 0 && streams.get('/body') === unclocked;
        unclocked.readyState = 1;
        unclocked.dispatchEvent(new Event('open'));
        send('body_clock', { server_ts: 'malformed' });
        sync(169700);
        const waitedForClock = unclocked.readyState === 1;
        const beforeRetry = framesReceived();
        offer(169710, right, 269.7);
        sync(175200);
        const closedWithoutClock = unclocked.readyState === 2;
        sync(177300);
        const replacement = streams.get('/body');
        unclocked.dispatchEvent(new MessageEvent('body_clock', { data: JSON.stringify({ server_ts: 277.3 }) }));
        unclocked.dispatchEvent(new Event('error'));
        offer(177310, right, 277.3);
        const beforeOwnedClock = framesReceived();
        send('body_clock', { server_ts: 277.3 });
        offer(177320, left, 277.3);
        await draw(177330, 'recovered from missing clock', 'left');
        const missingClock = { survivedConnecting, waitedForClock, closedWithoutClock,
            replaced: replacement !== unclocked && replacement.readyState === 1,
            acceptedWithoutClock: beforeOwnedClock - beforeRetry, acceptedAfterClock: framesReceived() - beforeOwnedClock };
        replacement.dispatchEvent(new Event('error'));
        sync(180000);
        const queued = streams.get('/body');
        nowMs = 185450;
        queued.dispatchEvent(new Event('open'));
        send('body_clock', { server_ts: 285.45 });
        const beforeCalibration = framesReceived();
        offer(185460, right, 281); // This expired even against the earliest possible producer time.
        const keptForExpired = queued.readyState === 1;
        offer(185470, right, 285); // Two-second lease inside the new clock's 5.45-second uncertainty.
        const releasedSocket = queued.readyState === 2;
        sync(187469);
        const respectedDelay = streams.get('/body') === queued;
        sync(187470);
        const second = streams.get('/body');
        nowMs = 193000;
        send('body_clock', { server_ts: 293 });
        offer(193020, right, 292.6);
        sync(195020);
        const backedOff = second.readyState === 2 && streams.get('/body') === second;
        sync(197020);
        const tight = streams.get('/body');
        nowMs = 197060;
        send('body_clock', { server_ts: 297.05 });
        offer(197070, right, 294); // Still expired after calibration improves.
        const admittedExpired = framesReceived() - beforeCalibration;
        offer(197080, right, 296.8);
        await draw(197100, 'recovered after queued HTTP clock', 'right');
        const queuedClock = { keptForExpired, releasedSocket, respectedDelay, backedOff,
            newStream: tight !== second, admittedExpired, accepted: framesReceived() - beforeCalibration };

        // Reproduce the original tab: valid but 554 ms-wide body clock, independent fresh camera people
        // stream, an old Den radar receipt, and an admitted replacement expiring before the next draw.
        await poll(200000, 'on');
        pollStatus = 503;
        streams.get('/body').dispatchEvent(new Event('error'));
        streams.get('/people').dispatchEvent(new Event('error'));
        sync(218000);
        const peopleStream = streams.get('/people');
        const peopleEvent = (type, value) => peopleStream.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(value) }));
        nowMs = 218020;
        peopleEvent('source_clock', { schema: 'den-source-clock-1', clock_domain: 'producer_monotonic', server_mono: 718.02 });
        nowMs = 218554;
        send('body_clock', { server_ts: 318.554 });
        const currentTrack = { track_id: left.track_id, service_run_id: left.run_id, camera_epoch: left.track_epoch,
            state: 'confirmed', association_status: 'confident', position_basis: 'stereo', current_obs_ids: ['measured-pose'], xy_m: [1.12, 1.5] };
        function observe(at, track = currentTrack, lag = .2) {
            nowMs = at;
            const captured = 500 + at / 1000 - lag;
            peopleEvent('people', { schema: 'den-live-people-1', home: 'den', mode: left.mode, service_run_id: left.run_id,
                camera_epoch: left.track_epoch, content_revision: left.content_revision, transform_id: left.transform_id,
                perception_status: 'fresh', presence: 'present', tracks: [track], frame: { service_run_id: left.run_id, mode: left.mode,
                    camera_epoch: left.track_epoch, scan_revision: left.content_revision, transform_id: left.transform_id,
                    capture_mono: captured, arrival_mono: captured + .05 } });
        }
        offer(218565, left, 318.49);
        await draw(218580, 'before expired swap with stale radar', 'left');
        observe(219800);
        offer(219810, right, 318.4);
        await draw(219950, 'held for a positive person observation during stalled radar', 'left');
        offer(219960, right, 319.80);
        await draw(219980, 'next current capture replaces held body', 'right');
        miss('stale');
        await draw(220000, 'held on next camera gap while same person observed', 'right');
        await draw(221500, 'both camera observation and radar expired', 'room');
        observe(221510);
        await draw(221520, 'person observation alone cannot resurrect the body', 'room');
        const unsupported = [{ state: 'coasting' }, { track_id: 'other-track' }, { service_run_id: 'earlier-run' },
            { camera_epoch: 2 }, { position_basis: 'plane' }, { association_status: 'ambiguous' }, { current_obs_ids: [] }];
        for (const [i, change] of unsupported.entries()) {
            const at = 221600 + 30 * i;
            offer(at, left, 100 + at / 1000 - .1);
            await draw(at + 3, 'measured before rejected observation ' + i, 'left');
            observe(at + 5, { ...currentTrack, ...change });
            miss('stale');
            await draw(at + 10, 'unsupported observation clears body ' + i, 'room');
        }
        offer(221900, left, 321.8);
        await draw(221903, 'measured before unproven observation time', 'left');
        observe(221905, currentTrack, -.01);
        miss('stale');
        await draw(221910, 'observation in the uncertain clock window cannot hold', 'room');
        await poll(226000, 'off');
        offer(226010, left, 325.9);
        await draw(226020, 'measured before vacant radar', 'left');
        observe(226030);
        miss('stale');
        await draw(226040, 'vacant radar wins over current positive person', 'room');
        await poll(228500, 'on', 403);
        offer(228510, left, 328.4);
        await draw(228520, 'measured before denied radar', 'left');
        observe(228530);
        miss('stale');
        await draw(228540, 'denied radar wins over current positive person', 'room');

        await poll(231000, 'on');
        pollStatus = 503;
        const radar = (seq, occupancy, sampled, extra = {}) => ({ schema: 'den-body-occupancy-1',
            source: 'binary_sensor.inovelli_vzm32_sn_occupancy', home: 'den', site: 'victoria', epoch: 'd'.repeat(32),
            seq, occupancy, sampled_ts: sampled, expires_ts: sampled == null ? null : sampled + 15, ...extra });
        nowMs = 250000;
        send('occupancy', radar(1, 'on', 349.8));
        offer(250005, left, 349.8);
        await draw(250010, 'camera returns while both other feeds are stalled', 'left');
        miss('stale');
        await draw(250020, 'held by the real radar receipt on the body stream alone', 'left');
        send('occupancy', radar(2, 'off', 350));
        await draw(250040, 'body stream vacancy immediately removes the held cloud', 'room');
        send('occupancy', radar(1, 'on', 349.8));
        offer(250060, right, 350);
        await draw(250080, 'new live camera after radar vacancy', 'right');
        miss('stale');
        await draw(250100, 'older occupied receipt cannot supersede vacancy', 'room');
        send('occupancy', radar(3, 'on', 350.05));
        await draw(250110, 'a fresh occupied receipt cannot resurrect cleared geometry', 'room');
        offer(250120, left, 350.05);
        await draw(250130, 'new camera with streamed occupied room', 'left');
        miss('ambiguous');
        await draw(250140, 'held with stalled radar polling and stalled people', 'left');
        polledRadar = radar(4, 'off', 350.1);
        await poll(252000, 'off');
        await draw(252010, 'newer polled vacancy supersedes the older stream receipt', 'room');
        polledRadar = radar(6, 'on', 353);
        await poll(254500, 'on');
        send('occupancy', radar(5, 'off', 351));
        offer(254510, right, 354.4);
        await draw(254520, 'new image with newer polled occupied room', 'right');
        miss('stale');
        await draw(254540, 'held by the newer GET receipt despite out-of-order stream vacancy', 'right');
        send('occupancy', radar(7, 'unknown', null));
        await draw(254560, 'new explicit sensor unknown drops the hold', 'room');
        pollStatus = 503;
        send('occupancy', radar(8, 'on', 354.4, { source: 'binary_sensor.other_occupancy' }));
        offer(254570, left, 354.4);
        await draw(254580, 'new body with unmatched radar source', 'left');
        miss('stale');
        await draw(254590, 'wrong radar source cannot grant a hold', 'room');
        send('occupancy', radar(8, 'on', 354.4));
        offer(254600, left, 354.5);
        await draw(254610, 'last camera before both streams go quiet', 'left');
        miss('stale');
        await draw(255000, 'held until the producer radar deadline', 'left');
        polledRadar = radar(8, 'on', 354.4);
        await poll(267000, 'on');
        await draw(268700, 'held just inside the original radar deadline', 'left');
        await draw(269100, 'silence expires the original receipt even after GET replay', 'room');
        nowMs = 269120;
        send('occupancy', radar(9, 'on', 368.9));
        offer(269130, left, 369);
        await draw(269140, 'measured just before camera connection closes', 'left');
        miss('stale');
        const oldRadarStream = streams.get('/body');
        oldRadarStream.dispatchEvent(new Event('error'));
        await draw(269150, 'held through a reconnect only on the original radar lease', 'left');
        sync(272000);
        send('body_clock', { server_ts: 372 });
        send('occupancy', radar(0, 'unknown', null, { epoch: 'e'.repeat(32) }));
        await draw(272010, 'new producer epoch invalidates old radar authority', 'room');
        offer(272025, left, 372);
        await draw(272030, 'measured after a producer restart', 'left');
        oldRadarStream.dispatchEvent(new MessageEvent('occupancy', { data: JSON.stringify(radar(10, 'on', 371.5)) }));
        miss('stale');
        await draw(272040, 'retired callback and earlier producer cannot authorize a hold', 'room');
        send('occupancy', radar(1, 'on', 371.9, { epoch: 'e'.repeat(32) }));
        offer(272050, right, 372);
        await draw(272060, 'measured with a new producer radar receipt', 'right');
        miss('stale');
        await draw(272070, 'held on a new producer sensor read', 'right');
        await poll(274500, 'on', 403);
        await draw(274510, 'denied coordinator access retires even a fresh streamed hold', 'room');
        const visit = nowMs;
        roster([['sofa', left, [1.12, 1.5]], ['desk', right, [2.24, 1.5]]]);
        await draw(visit + 10, 'shared scene before depth loss', 'two');
        for (let second = 1; second <= 11; second++) {
            nowMs = visit + second * 1000;
            roster([['sofa', null, null, 'pose_unavailable'], ['desk', right, [2.24, 1.5]]]);
            await draw(nowMs + 10, 'sofa depth gap second ' + second, second === 1 ? 'marker' : 'right only');
            const sofa = window.HomeDenLiveView.status().body.people.find(person => person.track_id === 'sofa');
            if (sofa?.status !== (second === 1 ? 'last_location' : 'unknown')) throw Error('Incorrect location age during the sofa gap');
        }
        await draw(visit + 14000, 'expired shared scene has no live bodies', 'room');

        const crowd = [['sofa', left, [1.12,1.5]], ['visitor', middle, [1.7,1.5]], ['desk', right, [2.24,1.5]]];
        async function drawCrowd(at, name, expected) {
            await draw(at, name, 'crowd');
            const zones = [0,0,0];
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i] <= reference.room[i] + 3) continue;
                const x = (i / 4) % width;
                zones[x < width * .425 ? 0 : x < width * .575 ? 1 : 2]++;
            }
            const actual = zones.map(n => n > 1000 ? 'cloud' : n > 0 ? 'marker' : 'empty');
            if (String(actual) !== String(expected)) throw Error(name + ': ' + JSON.stringify(zones));
        }
        roster(crowd);
        await drawCrowd(nowMs + 10, 'three independent measured bodies', ['cloud','cloud','cloud']);
        const uploads = [], upload = gl.bufferSubData;
        gl.bufferSubData = function(target, offset, array, start, count) {
            uploads.push((count ?? array.length) * array.BYTES_PER_ELEMENT);
            return upload.apply(this, arguments);
        };
        let cached;
        try {
            cached = roster([crowd[2],crowd[0],crowd[1]]);
            await drawCrowd(nowMs + 10, 'same people in a reordered roster', ['cloud','cloud','cloud']);
        } finally { gl.bufferSubData = upload; }
        if (!uploads.length || Math.max(...uploads) > middle.points.count * 3 * Float32Array.BYTES_PER_ELEMENT)
            throw Error('Expected WebGL attribute updates bounded by actual measured points: ' + JSON.stringify(uploads));
        const lostCrowd = streams.get('/body');
        lostCrowd.readyState = 0;
        lostCrowd.dispatchEvent(new Event('error'));
        sync(nowMs + 2500);
        if (streams.get('/body') === lostCrowd) throw Error('Crowd stream did not reconnect');
        send('body_clock', {server_ts:100 + nowMs / 1000});
        send('body_roster', cached);
        await draw(nowMs + 2, 'expired cached crowd after reconnect', 'room');
        roster([crowd[0], ['visitor',null,[1.7,1.5]], crowd[2]]);
        await drawCrowd(nowMs + 10, 'middle outline unavailable after reconnect', ['cloud','marker','cloud']);
        roster([crowd[2],crowd[0]]);
        await drawCrowd(nowMs + 10, 'remaining people after visitor leaves', ['cloud','empty','cloud']);

        // Open a new scan and use the producer's original clock, registration, track IDs, depth samples and leases.
        async function openNativeScan(first, x, cameraY, targetY, clocks = null) {
            const priorBody = streams.get('/body'), start = nowMs;
            window.dispatchEvent(new Event('pagehide'));
            window.__APT_ENGINE.contentRevision = first.content_revision;
            floor.position.set(x, targetY, -.03);
            camera.position.set(x, cameraY, 2.2);
            camera.lookAt(x, targetY, .8);
            camera.updateMatrixWorld();
            window.dispatchEvent(new Event('pageshow'));
            for (let i = 0; i < 90 && streams.get('/body') === priorBody; i++) {
                await new Promise(requestAnimationFrame);
                sync(start);
            }
            if (streams.get('/body') === priorBody) throw Error('Missing native replay stream');
            if (clocks) {
                nowMs = start + clocks.sourceClock.received_at_ms;
                streams.get('/people').dispatchEvent(new MessageEvent('source_clock', { data: JSON.stringify(clocks.sourceClock) }));
                nowMs = start + clocks.bodyClock.clockReceivedAt;
                send('body_clock', { server_ts: clocks.bodyClock.serverTs });
                return start;
            }
            send('body_clock', { server_ts: first.capture_ts + .05 });
            await draw(start + 1, 'room');
            return start;
        }
        const start = await openNativeScan(nativePair[0], 0, -2, 3);
        send('body_roster', nativePair[0]);
        await draw(start + 16, 'registered stereo pair from body-v2', 'two');
        nowMs = start + 1000 * (nativePair[1].capture_ts - nativePair[0].capture_ts);
        send('body_roster', nativePair[1]);
        await draw(nowMs + 16, 'registered position when the right outline is withheld', 'right marker only with left cloud');
        const steps = [
            ['body_roster', 'desk measurement during native identity uncertainty', 'left cloud only'],
            ['body', 'desk measurement eleven seconds after the other actor leaves', 'left cloud only'],
            ['body_roster', 'remaining actor loses outline but retains measured position', 'left marker only'],
        ];
        for (const [i, [type, name, expected]] of steps.entries()) {
            const packet = nativePair[i + 2];
            nowMs = start + 1000 * (packet.capture_ts - nativePair[0].capture_ts);
            send(type, packet);
            await draw(nowMs + 16, name, expected);
        }
        const crowdStart = await openNativeScan(nativeTrio[0], -.6, -5.2, 2.65);
        const nativeTrioPixels = [];
        const cutoff = Math.floor((new THREE.Vector3(-.6,2.65,.45).project(camera).y + 1) * height / 2);
        for (const [i, packet] of nativeTrio.entries()) {
            nowMs = crowdStart + 1000 * (packet.capture_ts - nativeTrio[0].capture_ts);
            send('body_roster',packet);
            await draw(nowMs + 16, 'native three-person packet ' + i, 'native crowd');
            const actors = Array.from({length:3}, () => ({cloud:0, floor:0}));
            for (let p = 0; p < pixels.length; p += 4) {
                if (pixels[p] <= reference.room[p] + 3) continue;
                const x = (p / 4) % width, y = Math.floor(p / 4 / width);
                const actor = actors[x < width * .4 ? 0 : x < width * .6 ? 1 : 2];
                actor[y >= cutoff ? 'cloud' : 'floor']++;
            }
            nativeTrioPixels.push(actors);
        }
        // Feed an authored close-in-time body/track pair to Home's actual EventSource handlers.
        // The visible synthetic body intentionally differs from the certified site.
        // If source clocks do not join, the native caption draws "Someone" on that conflicting shape.
        const packet = { ...left, ...crossClock.body.packet };
        const replayStart = await openNativeScan(packet, 1.12, -3.7, 1.5, crossClock);
        const peopleSource = streams.get('/people');
        const sendPeople = event => peopleSource.dispatchEvent(new MessageEvent('people', {data: JSON.stringify(event)}));
        for (const row of crossClock.people.filter(row => row.at < crossClock.body.at)) {
            nowMs = replayStart + row.at;
            sendPeople(row.event);
        }
        nowMs = replayStart + crossClock.body.at;
        send('body', packet);
        let captionDraws = 0;
        const paintWords = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function(word, ...args) {
            if (word === 'Someone' && this.canvas.className === 'apt-body-labels') captionDraws++;
            return paintWords.call(this, word, ...args);
        };
        let crossClockLabels;
        try {
            const paint = () => {
                captionDraws = 0;
                for (let i = 0; i < 10; i++) {
                    nowMs += 1000 / 60;
                    if (!presentation.update({nowMs, deltaSeconds: 1 / 60})) throw Error('Native caption replay lost its layer');
                }
                return captionDraws;
            };
            const conflicting = paint();
            const next = structuredClone(crossClock.people.at(-1));
            nowMs = Math.max(nowMs, replayStart + next.at);
            // One missing certificate cannot rehabilitate a previously contradicted body packet.
            next.event.tracks[0].room_position = {basis: 'unknown'};
            sendPeople(next.event);
            const afterExpiry = paint();
            // A new identity with the same authored geometry is the visible control.
            const captured = packet.capture_ts + .05;
            send('body', { ...packet, track_id: 'other-person', seq: packet.seq + 1, capture_ts: captured, expires_ts: captured + 2 });
            crossClockLabels = { conflicting, afterExpiry, newPerson: paint() };
        } finally { CanvasRenderingContext2D.prototype.fillText = paintWords; }
        // Replay an authored backlog with independent body lease and people monotonic clocks.
        const bodyPacket = r => ({...left, seq:r.seq, run_id:walk.run, track_epoch:walk.epoch, track_id:r.track_id,
            transform_id:walk.transform, content_revision:walk.revision, capture_ts:r.capture_ts, expires_ts:r.capture_ts + 2});
        const peoplePacket = r => {
            const event = structuredClone(crossClock.people[1].event);
            Object.assign(event, {service_run_id:walk.run, camera_epoch:walk.epoch, seq:r.seq, transform_id:walk.transform,
                content_revision:walk.revision, presence:r.presence ?? 'present'});
            Object.assign(event.frame, {service_run_id:walk.run, camera_epoch:walk.epoch, frame_id:r.frame_id, capture_mono:r.capture_mono,
                arrival_mono:r.arrival_mono, capture_ts:r.capture_ts, transform_id:walk.transform, scan_revision:walk.revision});
            Object.assign(event.tracks[0], {service_run_id:walk.run,camera_epoch:walk.epoch,track_id:r.track_id,xy_m:r.xy_m,
                current_obs_ids:r.current_obs_ids,association_revision:r.association_revision,association_status:r.association_status,
                position_basis:r.position_basis});
            return event;
        };
        const clocks = {sourceClock:{...crossClock.sourceClock,server_mono:walk.source_mono_at_zero,received_at_ms:25},
            bodyClock:{serverTs:walk.body_ts_at_zero,clockReceivedAt:25}};
        const initial = bodyPacket(walk.records.find(r => r.kind === 'body'));
        const epoch = await openNativeScan(initial,1.12,-3.7,1.5,clocks);
        const oldPeople = streams.get('/people'), oldBody = streams.get('/body');
        const fire = (stream,type,packet) => stream.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(packet)}));
        const before = HomeDenLiveView.status();
        let decodedPayloads = 0;
        const unpack = window.atob;
        window.atob = s => { if (s.length > 256) decodedPayloads++; return unpack(s); };
        try {
            for (const row of walk.records.filter(r => r.receipt_ms < 1500)) {
                nowMs = epoch + row.receipt_ms;
                if (row.kind === 'people') fire(oldPeople,'people',peoplePacket(row));
                else fire(oldBody,'body',bodyPacket(row));
            }
        } finally { window.atob = unpack; }
        sync(nowMs);
        const nextPeople = streams.get('/people'), nextBody = streams.get('/body');
        const rejected = HomeDenLiveView.status();
        nowMs += 25;
        fire(nextPeople,'source_clock',{...clocks.sourceClock,server_mono:walk.source_mono_at_zero + (nextPeople.started-epoch)/1000});
        fire(nextBody,'body_clock',{server_ts:walk.body_ts_at_zero + (nextBody.started-epoch)/1000});
        // The reconnect gets fresh synthetic samples. They cannot revive the expired outline.
        fire(nextPeople,'people',peoplePacket(walk.recovery.people));
        fire(nextBody,'body',bodyPacket(walk.recovery.body));
        // Even a higher sequence from a retired socket cannot clear this new offer.
        fire(oldBody,'body',{...clear, run_id:walk.run, track_epoch:walk.epoch, transform_id:walk.transform,
            content_revision:walk.revision, seq:walk.recovery.body.seq + 100, reason:'empty'});
        fire(oldPeople,'people',peoplePacket(walk.records.at(-2)));
        nowMs += 8;
        presentation.update({nowMs,deltaSeconds:1/60});
        const recovered = HomeDenLiveView.status();
        const catchup = {decodedPayloads, streamsChanged:oldPeople!==nextPeople && oldBody!==nextBody,
            peopleResubs:rejected.transport.people.reconnects-before.transport.people.reconnects,
            bodyResubs:rejected.transport.body.reconnects-before.transport.body.reconnects,
            stalePaints:rejected.body.frames-before.body.frames, stalePeople:rejected.events-before.events,
            peopleAfter:recovered.events-before.events, current:recovered.body.presentation, track:recovered.body.layer?.trackId};
        const startCycles = recovered.transport;
        // A second channel can deliver cached, obsolete geometry from a different
        // camera epoch. A clear or a repeated cache packet is never the second fix.
        nowMs += 3200;
        const oldRoster = row => ({schema:'den-live-body-roster-1',home:'den',run_id:walk.run,track_epoch:walk.epoch+1,
            transform_id:walk.transform,content_revision:walk.revision,seq:row.seq+100,mode:'rgb',
            capture_ts:row.capture_ts,expires_ts:row.capture_ts+2,people:[{track_id:row.track_id,
                association_revision:1,xy_m:null,status:'unknown',reason:'ambiguous'}]});
        const oldShapes = walk.records.filter(r => r.kind === 'body').map(oldRoster);
        fire(nextBody,'body_roster',oldShapes[0]); fire(nextBody,'body_roster',oldShapes[0]);
        catchup.cachedRosterOpen = nextBody.readyState === 1;
        const cachedReset = {...oldShapes[0],seq:1,expires_ts:oldShapes[0].capture_ts,people:[]};
        fire(nextBody,'body_roster',cachedReset);
        fire(nextBody,'body_roster',oldShapes[1]); sync(nowMs);
        catchup.rosterResubs = HomeDenLiveView.status().transport.body.reconnects - startCycles.body.reconnects;
        // A current projection of an old capture says the delay is upstream of
        // transport. It cannot refresh the drawn observation or churn the connection.
        const oldCapture = walk.records.filter(r => r.kind === 'people');
        for (const row of oldCapture) {
            const e = peoplePacket(row);
            e.health = {model_stages:{schema:'den-model-stages-1',clock:'producer_monotonic',
                sampled_mono:walk.source_mono_at_zero+(nowMs-epoch)/1000-.05}};
            fire(nextPeople,'people',e);
        }
        catchup.slowProducerOpen = nextPeople.readyState === 1 && HomeDenLiveView.status().events === recovered.events;
        polledRadar = null;
        pollStatus = 200;
        const floorStart = await openNativeScan({ ...left, capture_ts: 100 + nowMs / 1000 }, 1.12, -3.7, 1.5);
        const radarEpoch = { epoch: 'a'.repeat(32) };
        send('occupancy', radar(1, 'on', 100 + floorStart / 1000 - .25, radarEpoch));
        roster([['floor-track', null, [1.12, 1.5]], ['candidate', null, null]]);
        await draw(floorStart + 20, 'newly measured floor before stalled tracker', 'floor pin');
        if (!someoneLabel || lastMeasuredLabel) throw Error('A new qualified floor measurement must paint as current');
        roster([['floor-track', null, null, 'ambiguous', 2], ['candidate', null, null]]);
        await draw(floorStart + 40, 'held anonymous floor after revision', 'room');
        await draw(floorStart + 11000, 'held anonymous floor after eleven-second tracker gap', 'room');
        send('occupancy', radar(2, 'off', 100 + nowMs / 1000 - .1, radarEpoch));
        await draw(floorStart + 11020, 'vacancy retires historical floor', 'room');
        send('occupancy', radar(3, 'on', 100 + nowMs / 1000, radarEpoch));
        await draw(floorStart + 11100, 'new occupied visit cannot resurrect unmeasured floor', 'room');

        // The scan radar uses only visible depth tops joined to this roster's qualifying people observations.
        await openNativeScan({ ...left, capture_ts: 100 + nowMs / 1000 }, 1.7, -3.7, 1.5);
        const packetScope = roster(crowd), currentEngine = window.__APT_ENGINE;
        const { run_id, track_epoch, transform_id, content_revision, mode } = packetScope;
        const radarPeople = (skip = null, transform = transform_id) => {
            const stamp = 100 + nowMs / 1000;
            fire(streams.get('/people'), 'people', {
                schema:'den-live-people-1',home:'den',mode,content_revision,transform_id:transform,
                service_run_id:run_id,camera_epoch:track_epoch,perception_status:'fresh',presence:'present',
                capture_ts:stamp,emitted_ts:stamp,camera:{status:'ok'},
                tracks:crowd.map(([id, , xy])=>({track_id:id,xy_m:xy,service_run_id:run_id,camera_epoch:track_epoch,
                    state:id===skip?'coasting':'confirmed',position_basis:id===skip?'coast':'stereo',
                    association_status:id===skip?'ambiguous':'confident',current_obs_ids:id===skip?[]:[id]})),
            });
        };
        const readTops = () => HomeDenLiveView.graphBodies(currentEngine);
        radarPeople();
        nowMs += 16;
        if (!presentation.update({nowMs,deltaSeconds:1/60})) throw Error('Graph body proof lost its presentation owner');
        const measured = readTops();
        radarPeople('visitor');
        const withoutCoasting = readTops();
        const otherEngine = HomeDenLiveView.graphBodies({...currentEngine});
        radarPeople(null, 'unmatched-registration');
        const otherRegistration = readTops();
        radarPeople();
        nowMs += 2050;
        const expired = readTops();
        const graphBodies = {measured,withoutCoasting,otherEngine,otherRegistration,expired};

        return { frames: rows, nativeTrioPixels, crossClockLabels, catchup, transientClock, missingClock, queuedClock, waitingDelivery, visibleDelivery, graphBodies, swapApplied: entries.some(row => row.seq === swapSeq && row.phase === 'applied'),
            rejectedReason: entries.find(row => row.seq === swapSeq + 1 && row.phase === 'unavailable')?.reason };
    }, { nativePair, nativeTrio, crossClock, walk, left: measuredBodyEvent({ x: 1.12 }), middle: measuredBodyEvent({x:1.7,keyOffset:90}), right: measuredBodyEvent({ x: 2.24, keyOffset: 45 }),
        clear: measuredBodyEvent({ reason: 'empty', mode: 'none' }) });

    await t.test('the native caption receives a measured site through the operating mixed-clock SSE callbacks', () => {
        assert.equal(crossClockLabels.conflicting, 0);
        assert.equal(crossClockLabels.afterExpiry, 0);
        assert.ok(crossClockLabels.newPerson > 0, 'an independent person must draw the same visible authored geometry');
    });
    await t.test('the delayed walk discards stale people and geometry and reconnects to current producer snapshots', () => {
        assert.deepEqual(catchup,{decodedPayloads:0,streamsChanged:true,peopleResubs:1,bodyResubs:1,stalePaints:0,stalePeople:0,
            peopleAfter:1,current:'live',track:walk.recovery.body.track_id,cachedRosterOpen:true,rosterResubs:1,slowProducerOpen:true});
    });
    await t.test('scan radar returns use only current, visible measured bodies with matching people tracks', () => {
        const {measured,withoutCoasting,otherEngine,otherRegistration,expired} = graphBodies;
        assert.equal(measured.length,3);
        assert.ok(measured.every(point=>point.every(Number.isFinite) && point[2]>1.4));
        assert.deepEqual(withoutCoasting,[measured[0],measured[2]]);
        assert.deepEqual(otherEngine,[]);
        assert.deepEqual(otherRegistration,[]);
        assert.deepEqual(expired,[]);
    });
    await t.test('the owned clock survives a briefly hidden canvas while hidden body packets stay excluded', () => {
        assert.equal(waitingDelivery.mounted, true);
        assert.equal(waitingDelivery.stream, 'open');
        assert.equal(waitingDelivery.clock_received, false);
        assert.equal(waitingDelivery.before_clock_events, 1);
        assert.equal(waitingDelivery.last_event, 'before_clock');
        assert.equal(visibleDelivery.clock_received, true);
        assert.equal(visibleDelivery.ignored_events, 1);
        assert.equal(visibleDelivery.ready_events, 1);
        assert.equal(visibleDelivery.presentation, 'live');
        assert.deepEqual(transientClock, { whileHidden: 0, whenVisible: 1, sameSource: true });
    });
    await t.test('an open stream missing its clock retries, leaves connecting sockets alone and ignores retired callbacks', () => {
        assert.deepEqual(missingClock, { survivedConnecting: true, waitedForClock: true, closedWithoutClock: true,
            replaced: true, acceptedWithoutClock: 0, acceptedAfterClock: 1 });
    });
    await t.test('a body stream queued over five seconds resamples with backoff and honors two-second leases', () => {
        assert.deepEqual(queuedClock, { keptForExpired: true, releasedSocket: true, respectedDelay: true, backedOff: true,
            newStream: true, admittedExpired: 0, accepted: 1 });
    });
    await t.test('stereo roster draws three authored clouds, then only the middle location when its head mask fails', () => {
        assert.equal(nativeTrioPixels.length, 2);
        t.diagnostic('native trio framebuffer counts: ' + JSON.stringify(nativeTrioPixels));
        for (const [i, actors] of nativeTrioPixels.entries()) {
            for (const [j, sample] of actors.entries()) {
                if (i === 1 && j === 1) assert.ok(sample.cloud === 0 && sample.floor > 5);
                else assert.ok(sample.cloud > 300 && sample.floor === 0);
            }
        }
    });
    assert.equal(await page.getByRole('checkbox', { name: 'Keep body visible', includeHidden: true }).count(), 0,
        'the geometry walkthrough already shows the body');
    assert.ok(swapApplied, 'timing follows the replacement that actually drew');
    assert.equal(rejectedReason, 'stale', 'the rejected packet has its own timing entry');
    for (const { name, expected, matches, litLeft, litRight, floorPixels, floorChanges, held, marked, livePoints } of frames) {
        assert.ok(floorPixels > 1000 && floorChanges === 0, name + ' must preserve the room mesh');
        if (expected === 'left') assert.ok(litLeft > 1000 && litRight === 0, name + ' must show only the left cloud');
        if (expected === 'right') assert.ok(litRight > 1000 && litLeft === 0, name + ' must show only the right cloud');
        if (expected === 'two') assert.ok(litLeft > 1000 && litRight > 1000, 'both clouds must occupy separate pixel regions');
        else if (expected === 'marker') assert.ok(litLeft > 0 && litLeft < 1000 && litRight > 1000, 'a floor ring must replace only the sofa cloud');
        else if (expected === 'left marker only') assert.ok(litLeft > 0 && litLeft < 1000 && litRight === 0, name);
        else if (expected === 'floor pin') assert.ok(litLeft + litRight > 0 && litLeft + litRight < 1000, name);
        else if (expected === 'left cloud only') assert.ok(litLeft > 1000 && litRight === 0, name);
        else if (expected === 'right marker only with left cloud') assert.ok(litLeft > 1000 && litRight > 0 && litRight < 1000, name);
        else if (expected === 'right only') assert.ok(litLeft === 0 && litRight > 1000, 'one uncertain person must not erase the other');
        else if (expected === 'located candidate') assert.ok(litLeft === 0 && litRight > 0 && litRight < 1000, name);
        else if (expected === 'crowd' || expected === 'native crowd') assert.ok(litLeft > 1000 && litRight > 1000, name);
        else if (expected === 'moving start') assert.ok(litLeft > 1000 && litRight === 0, 'movement starts in the left body region');
        else if (expected === 'moving') assert.deepEqual(matches, [], name + ' must differ from the original render');
        else assert.deepEqual(matches, [expected], name + ' must match the complete reference render');
        assert.equal(held, name.startsWith('held '), name + ' must distinguish current and last measured');
        assert.equal(marked, held, name + ' shows the historical label only for held geometry');
        if (held) assert.equal(livePoints, 0, name + ' contributes no fresh camera points');
    }
    const meanX = name => frames.find(frame => frame.name === name).meanX;
    const start = meanX('small movement starts'), midpoint = meanX('small movement midpoint'), end = meanX('small movement settles');
    t.diagnostic(`36 mm camera shift, rendered cloud center in pixels: ${[start, midpoint, end].map(x => x.toFixed(2)).join(', ')}`);
    assert.ok(Math.abs(start - meanX('left')) < 0.5, `the first render starts at the last measured cloud, ${start} vs ${meanX('left')}`);
    assert.ok(end - start > 3, 'the measured shift must span at least three framebuffer pixels');
    assert.ok(Math.abs(midpoint - (start + end) / 2) < 0.65, `midpoint of rendered cloud: ${start}, ${midpoint}, ${end}`);
});
