import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { openOakRgb, validatedOakMediaProfile } from './home-den-oak-media.mjs';
const cameraApi = createRequire(import.meta.url)('./home-apartment-camera-source.js');
const { acquireVideo } = cameraApi;

function geometry() {
    const K = [[480, 0, 322], [0, 481, 177], [0, 0, 1]], distortion = [0, 1, 2, 3, 4, 5, 6, 7];
    const digest = 'c'.repeat(64);
    return {
        stream_size_px: [640, 360], metadata: { scan_revision: 'demo-scan', depth_calibration_sha256: digest },
        registration: { id: 'demo-transform' }, calibration: { K, distortion },
        media_qualification: { schema: 'home-den-oak-rgb-media-1', site_id: 'victoria', camera_id: 'den',
            optical_frame: 'CAM_A_RGB', operation: 'cameras.video', method: 'registered_rgb_static_landmarks',
            source_size: [1920, 1080], output_size: [640, 360], scan_revision: 'demo-scan', transform_id: 'demo-transform',
            calibration_sha256: digest, K, distortion, resized_to_rgb: [[1, .001, 1], [0, 1, -1]],
            check: { inliers: 120, grid_4x3_cells: 11, independent_p95_px: .7 } }
    };
}

test('a crop proof requires the corresponding native RGB registration and an independent pixel check', () => {
    assert.ok(validatedOakMediaProfile(geometry()));
    for (const alter of [
        g => { g.registration.id = 'replaced'; }, g => { g.calibration.K = [[480, 0, 319], [0, 481, 177], [0, 0, 1]]; },
        g => { g.metadata.depth_calibration_sha256 = 'd'.repeat(64); }, g => { g.media_qualification.check.independent_p95_px = 3; },
        g => { g.media_qualification.resized_to_rgb[0][0] = -1; }, g => { g.media_qualification.camera_id = 'another'; },
        g => { delete g.media_qualification; }
    ]) {
        const g = geometry(); alter(g); assert.equal(validatedOakMediaProfile(g), null);
    }
});

test('decodes only newly presented frames of a bound epoch and clears on a stall, profile change or close', () => {
    let now = 1000, presented = 0, poll, notify, started = 0, destroyed = 0;
    const frames = [], statuses = [], transforms = [];
    const video = { currentTime: 1, paused: false, readyState: 3, currentSrc: 'blob:video', src: 'blob:video',
        videoWidth: 1920, videoHeight: 1080, getVideoPlaybackQuality: () => ({ totalVideoFrames: presented, droppedVideoFrames: 0 }) };
    const context = { resetTransform() {}, clearRect() {}, drawImage() {}, setTransform(...args) { transforms.push(args); } };
    const canvas = { getContext: () => context }, document = Object.assign(new EventTarget(), { hidden: false,
        createElement: tag => tag === 'video' ? video : canvas });
    const env = Object.assign(new EventTarget(), { document, performance: { now: () => now },
        setInterval(fn) { poll = fn; return 1; }, clearInterval() { poll = null; },
        HomeApartmentCameraSource: { create({ onUpdate }) { notify = onUpdate; return {
            attachVideo(element) { assert.equal(element, video); }, start() { started++; }, destroy() { destroyed++; } }; } } });
    const signal = new AbortController();
    const handle = openOakRgb({ calibration: geometry(), signal: signal.signal, onFrame: f => frames.push(f),
        onStatus: s => statuses.push(s), env });
    assert.equal(started, 1); presented++; poll(); assert.equal(frames.length, 0);
    const live = { schema: 'home-apartment-camera-view-1', siteId: 'victoria', cameraId: 'den', rawCamera: true,
        recordingStarted: false, status: 'live', mode: 'video', video: { timestamp_semantics: 'remux_receipt_only', status: 'receiving',
            generation: 'e'.repeat(32) } };
    notify(live); poll(); assert.equal(frames.length, 0); presented++; poll(); poll();
    assert.equal(frames.length, 1); assert.equal(frames[0].image, canvas); assert.equal(frames[0].captureTimeKnown, false);
    const [a, c, b, d, tx, ty] = transforms[0];
    assert.deepEqual([a, c, b, d, ty], [1, 0, .001, 1, -1]); assert.ok(Math.abs(tx - .9995) < 1e-12);
    now += 1600; poll(); assert.equal(frames.length, 1);
    assert.deepEqual(statuses.at(-1), {state:'buffering',reason:'rgb_frame_stale'});
    now += 2400; poll(); assert.equal(frames.at(-1), null); assert.equal(statuses.at(-1).state,'unavailable');
    presented++; poll(); assert.equal(frames.at(-1).sequence, 2);
    video.src = 'blob:reinitialized'; poll(); assert.equal(frames.at(-1), null);
    video.currentSrc = video.src; notify(live); poll(); assert.equal(frames.at(-1), null);
    presented++; poll(); assert.equal(frames.at(-1).sequence, 3);
    video.videoWidth = 1280; presented++; poll();
    assert.equal(frames.at(-1), null); assert.equal(statuses.at(-1).reason, 'rgb_source_geometry_changed');
    notify({ ...live, mode: 'preview' }); video.videoWidth = 1920; presented++; poll(); assert.equal(frames.at(-1), null);
    signal.abort(); handle.dispose(); assert.equal(destroyed, 1); assert.equal(poll, null); assert.equal(canvas.width, 0);
});

function playbackFixture() {
    let count = 0, poll, emit, started = 0, destroyed = 0;
    const node = () => ({
        children: [], parentNode: null,
        appendChild(child) { child.remove(); this.children.push(child); child.parentNode = this; },
        remove() {
            if (this.parentNode) this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
            this.parentNode = null;
        },
    });
    const drawer = node(), body = node(), drawn = [], videos = [];
    body.appendChild(drawer);
    const document = Object.assign(new EventTarget(), { hidden: false, body, createElement(tag) {
        if (tag === 'video') {
            const video = Object.assign(new EventTarget(),node(),{currentTime: 1, readyState: 3, paused: false, src: '', currentSrc: '',
                videoWidth: 1920, videoHeight: 1080, play() {return Promise.resolve();}, pause() {}, load() {},
                removeAttribute(name) {if(name==='src')this.src=this.currentSrc='';},
                getVideoPlaybackQuality: () => ({totalVideoFrames:count, droppedVideoFrames:0})});
            videos.push(video);
            return video;
        }
        if (tag === 'canvas') return {getContext: () => ({resetTransform() {}, clearRect() {}, setTransform() {},
            drawImage(source) { drawn.push(source); }})};
        return node();
    }});
    const source = {acquireVideo, create({siteId, cameraId, onUpdate}) {
        assert.equal(siteId, 'victoria'); assert.equal(cameraId, 'den'); emit = onUpdate;
        return {attachVideo(video) { video.src = video.currentSrc = 'blob:decoder'; }, start() { started++; },
            destroy() { destroyed++; }, readFrame() { return null; }};
    }};
    const env = Object.assign(new EventTarget(), { document, HomeApartmentCameraSource: source, performance: {now: () => 100},
        setInterval(fn) { poll = fn; return 1; }, clearInterval() { poll = null; }});
    const live = {schema:'home-apartment-camera-view-1', siteId:'victoria', cameraId:'den', status:'live', mode:'video',
        rawCamera:true, recordingStarted:false, video:{timestamp_semantics:'remux_receipt_only',status:'receiving',generation:'f'.repeat(32)}};
    return {drawer, body, drawn, videos, env, source, acquireDrawer: () => acquireVideo({siteId:'victoria',cameraId:'den',source,env,host:drawer}),
        openMap: onFrame => openOakRgb({calibration:geometry(),env,onFrame}), advance() {count++;poll?.();}, sample() {poll?.();},
        live() {emit(live);}, refused() {emit({...live,status:'refused'});}, get started() {return started;}, get destroyed() {return destroyed;}};
}

test('tapping the map borrows the playing drawer decoder and closing either view keeps the other lease alive', () => {
    const f = playbackFixture(), drawer = f.acquireDrawer(), frames = [];
    f.live(); f.advance();
    const map = f.openMap(value => frames.push(value));
    assert.equal(f.started, 1); assert.equal(f.videos.length, 1);
    f.sample(); assert.equal(frames.length, 0, 'an old cached drawer frame cannot appear current');
    f.advance(); assert.equal(frames.length, 1); assert.equal(f.drawn[0], drawer.video);
    assert.equal(drawer.video.parentNode, f.drawer);
    drawer.destroy(); assert.equal(f.destroyed, 0); assert.equal(drawer.video.parentNode.hidden, true);
    f.advance(); assert.equal(frames.at(-1).sequence, 2);
    const reopened = f.acquireDrawer(); assert.equal(reopened.video, drawer.video); assert.equal(f.started, 1);
    map.dispose(); assert.equal(frames.at(-1), null); assert.equal(f.destroyed, 0); assert.equal(reopened.video.parentNode, f.drawer);
    reopened.destroy(); assert.equal(f.destroyed, 1); assert.equal(f.body.children.length, 1);
});

test('a cold map-first reader can move into the drawer and an auth refusal cannot be recycled by a new view', () => {
    const f = playbackFixture(), frames = [], map = f.openMap(value => frames.push(value));
    assert.equal(f.started, 1); f.live(); f.advance();
    const drawer = f.acquireDrawer();
    assert.equal(drawer.video, f.drawn[0]); assert.equal(drawer.video.parentNode, f.drawer);
    assert.equal(f.started, 1);
    f.refused(); assert.equal(frames.at(-1), null); f.advance(); assert.equal(frames.at(-1), null);
    const next = f.acquireDrawer(); assert.notEqual(next.video, drawer.video); assert.equal(f.started, 2);
    map.dispose(); drawer.destroy(); assert.equal(f.destroyed, 1); assert.equal(next.video.parentNode, f.drawer);
    next.destroy(); assert.equal(f.destroyed, 2);
});

function realSourceFixture(request,capabilities=()=>({site_id:'victoria',live_videos:{den:true}})) {
    const f = playbackFixture(), timers = new Map();
    let now = 0, id = 0, urls = 0;
    f.env.performance.now = () => now;
    f.env.setTimeout = (fn, ms) => {timers.set(++id,{fn, at:now+ms}); return id;};
    f.env.clearTimeout = key => timers.delete(key);
    f.env.atob = globalThis.atob;
    f.env.URL = {createObjectURL: () => 'blob:media'+(++urls), revokeObjectURL() {}};
    f.env.MediaSource = class extends EventTarget {static isTypeSupported() {return true;}};
    const transport = {request: (op,args,opts) => op==='capabilities.get'?capabilities(args,now,opts):request(op,args,now,opts)};
    f.source.create = options => cameraApi.create({...options,transport});
    async function run(until) {
        await new Promise(resolve=>setImmediate(resolve));
        for(let n=0;n<300;n++){
            const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
            if(!next||next[1].at>until){now=until;return;}
            timers.delete(next[0]);now=next[1].at;next[1].fn();
            await new Promise(resolve=>setImmediate(resolve));
        }
        assert.fail('unbounded provider loop');
    }
    return {f,run,timers,get urls(){return urls;}};
}

function fragment(args,age=0) {
    return {version:1,site_id:'victoria',camera_id:'den',recorded:false,generation:'d'.repeat(32),
        codec_mime:'video/mp4; codecs="avc1.64002a"', timestamp_semantics:'remux_receipt_only',exposure_timing:'unverified',
        receipt_age_seconds:age,reset:!args.afterSequence,init_base64:args.afterSequence?null:'AQI=',
        fragments:[{sequence:(args.afterSequence||0)+1,data_base64:'AQI='}]};
}

test('real source retries only remux warmup promptly, preserves source error cooldown, and pauses and revokes both leases', async () => {
    const calls=[];let mode='warming';
    const fixture=realSourceFixture((op,args,now)=>{
        if(op==='cameras.context')return {site_id:'victoria',camera_id:'den',status:'current'};
        if(op==='cameras.structuredContext')throw Error('no structured context');
        assert.equal(op,'cameras.video');calls.push(now);
        if(mode!=='live')throw Object.assign(Error(mode),{code:mode==='warming'?'preview_connecting':mode==='refused'?'owner_required':'preview_unavailable',status:mode==='refused'?403:503});
        return fragment(args);
    });
    const {f,run,timers}=fixture;
    const received=[], frames=[], drawer=f.acquireDrawer(), map=f.openMap(x=>frames.push(x));
    drawer.subscribe(v=>received.push([v.status,v.reason]));
    await run(4000);
    assert.deepEqual(calls,[0,250,750,1500,2500,3750]);
    await run(8500); assert.equal(calls.length,6,'bounded warmup exhausted');
    mode='live'; await run(8750); assert.equal(calls.at(-1),8750); assert.equal(fixture.urls,1);
    drawer.video.currentSrc=drawer.video.src; f.advance(); assert.ok(frames.at(-1)?.image);
    mode='outage'; await run(9000); assert.deepEqual(received.at(-1),['unavailable','preview_unavailable']); assert.equal(frames.at(-1),null);
    await run(13999); assert.equal(calls.at(-1),9000);
    mode='live'; await run(14000); assert.equal(calls.at(-1),14000); assert.equal(fixture.urls,2);
    f.env.document.hidden=true; f.env.document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(received.at(-1)[0],'paused'); await run(25000); assert.equal(calls.at(-1),14000);
    f.env.document.hidden=false; f.env.document.dispatchEvent(new Event('visibilitychange'));
    await run(25000); assert.equal(received.at(-1)[0],'live'); assert.equal(fixture.urls,3);
    const reopened=f.openMap(x=>frames.push(x)); assert.equal(f.videos.length,1); drawer.video.currentSrc=drawer.video.src;
    f.advance(); assert.ok(frames.at(-1)?.image);
    f.env.dispatchEvent(new Event('home:logout')); assert.equal(frames.at(-1),null); assert.equal(received.at(-1)[0],'disconnected');
    const callsAtLogout=calls.length; await run(35000); assert.equal(calls.length,callsAtLogout);
    mode='refused'; const next=f.acquireDrawer(); const auth=[]; next.subscribe(v=>auth.push(v.status));
    await run(35000); assert.equal(auth.at(-1),'refused'); const afterRefusal=calls.length;
    await run(45000); assert.equal(calls.length,afterRefusal);
    map.dispose(); reopened.dispose(); drawer.destroy(); next.destroy(); assert.equal(timers.size,0);
});

test('slow metadata and delta responses do not tear down a continuing decoder or qualify expired pictures', async () => {
    const requests=[], receipts=[], frames=[];
    let finishContext, finishDelta, finishNext;
    const fixture=realSourceFixture((op,args,now)=>{
        if(op==='cameras.context')return new Promise(resolve=>{finishContext=()=>resolve({site_id:'victoria',camera_id:'den',status:'current'});});
        if(op==='cameras.structuredContext')throw Error('no structured context');
        assert.equal(op,'cameras.video');
        requests.push({now,after:args.afterSequence});
        if(requests.length===1)return fragment(args,3); // first receipt expires at t=1000
        if(requests.length===2)return new Promise(resolve=>{finishDelta=()=>resolve(fragment(args,2));});
        if(requests.length===3)return new Promise(resolve=>{finishNext=()=>resolve({...fragment(args),fragments:[{sequence:3,data_base64:'AQI='}]});});
        return fragment(args);
    });
    const {f,run}=fixture, drawer=f.acquireDrawer(), map=f.openMap(x=>frames.push(x));
    drawer.subscribe(v=>receipts.push(v));
    await run(0);drawer.video.currentSrc=drawer.video.src;f.advance();assert.ok(frames.at(-1)?.image);
    await run(1100);
    assert.deepEqual(requests,[{now:0,after:undefined},{now:250,after:1}],'pending context did not starve media');
    assert.equal(receipts.at(-1).reason,'apartment_camera_media_stale');assert.equal(receipts.at(-1).video.status,'buffering');
    const held=frames.at(-1);assert.ok(held?.image);
    assert.equal(drawer.video.src,'blob:media1');f.advance();assert.equal(frames.at(-1),held);
    await run(2600);finishDelta();await run(2600); // 2s age + 2.35s in transit makes this delta too old to display
    assert.equal(requests.at(-1).after,undefined,'the next read selects a single latest fragment after the late batch');
    assert.equal(receipts.at(-1).status,'unavailable');f.advance();assert.equal(frames.at(-1),held);
    finishContext();finishNext();await run(2650);
    assert.equal(receipts.at(-1).status,'live');assert.equal(fixture.urls,1);
    f.advance();assert.ok(frames.at(-1)?.image);assert.notEqual(frames.at(-1),held);assert.equal(drawer.video.currentSrc,'blob:media1');
    map.dispose();drawer.destroy();assert.equal(fixture.timers.size,0);
});

test('warm cursor timeout, busy gateway and network loss retry without renewing the old receipt or resurrecting an auth refusal', async () => {
    const calls=[],states=[],frames=[];
    const fixture=realSourceFixture((op,args,now,{signal})=>{
        if(op==='cameras.context')return {site_id:'victoria',camera_id:'den',status:'current'};
        if(op==='cameras.structuredContext')throw Error('no structured context');
        assert.equal(op,'cameras.video');calls.push([now,args.afterSequence]);
        switch(calls.length){
            case 1:return fragment(args,.75);
            case 2:return new Promise((_,reject)=>signal.addEventListener('abort',
                ()=>reject(Object.assign(Error('aborted'),{code:'lab_unavailable'})),{once:true}));
            case 3:throw Object.assign(Error('busy'),{status:429,code:'lab_read_busy'});
            case 4:throw Object.assign(Error('network'),{code:'lab_unavailable'});
            case 5:return {...fragment(args),fragments:[{sequence:2,data_base64:'AQI='}]};
            default:throw Object.assign(Error('owner'),{status:403,code:'lab_session_required'});
        }
    });
    const {f,run}=fixture, drawer=f.acquireDrawer(), map=f.openMap(v=>frames.push(v));
    drawer.subscribe(v=>states.push(v));
    await run(0);drawer.video.currentSrc=drawer.video.src;f.advance();assert.ok(frames.at(-1)?.image);
    await run(3250);assert.equal(states.at(-1).video.status,'buffering');
    await run(4000);f.sample();assert.equal(frames.at(-1),null);
    await run(5999);
    assert.deepEqual(calls,[[0,undefined],[250,1],[4500,undefined],[5000,undefined]]);
    assert.equal(states.at(-1).reason,'apartment_camera_media_stale');assert.equal(fixture.urls,1);
    await run(6000);assert.deepEqual(calls.at(-1),[6000,undefined]);assert.equal(states.at(-1).status,'live');
    f.advance();assert.ok(frames.at(-1)?.image);assert.equal(fixture.urls,1);
    await run(6250);assert.equal(states.at(-1).status,'refused');assert.equal(frames.at(-1),null);
    await run(30000);assert.equal(calls.length,6);assert.equal(drawer.video.src,'');
    drawer.destroy();map.dispose();
});

test('cold video retries a lost initialization promptly twice, then returns to ordinary outage backoff', async () => {
    const calls=[],states=[];
    const fixture=realSourceFixture((op,args,now,{signal})=>{
        if(op==='cameras.context')return {site_id:'victoria',camera_id:'den',status:'current'};
        if(op==='cameras.structuredContext')throw Error('no structured context');
        assert.equal(op,'cameras.video');calls.push(now);
        if(calls.length===1)return new Promise((_,reject)=>signal.addEventListener('abort',
            ()=>reject(Object.assign(Error('network aborted'),{code:'lab_unavailable'})),{once:true}));
        if(calls.length===2||calls.length===3)throw Object.assign(Error('interrupted'),{code:'lab_upstream_interrupted',status:502});
        return fragment(args);
    });
    const {f,run}=fixture,drawer=f.acquireDrawer();
    drawer.subscribe(value=>states.push(value.status));
    await run(4000);assert.equal(states.at(-1),'connecting');assert.equal(fixture.urls,0);
    await run(4749);assert.deepEqual(calls,[0,4250]);
    await run(4750);assert.deepEqual(calls,[0,4250,4750]);assert.equal(states.at(-1),'unavailable');
    await run(9749);assert.equal(calls.length,3);
    await run(9750);assert.equal(calls.at(-1),9750);assert.equal(states.at(-1),'live');assert.equal(fixture.urls,1);
    drawer.destroy();assert.equal(fixture.timers.size,0);
});

const connectedFixture=createRequire(import.meta.url)('../../tools/fixtures/apartment-connected-view.json');
const testAvc=connectedFixture.camera;
const labBusy=()=>Object.assign(Error('lab_read_busy'),{status:429,code:'lab_read_busy'});
const hangUntilAborted=signal=>new Promise((_,reject)=>signal.addEventListener('abort',
    ()=>reject(Object.assign(Error('aborted'),{code:'lab_unavailable'})),{once:true}));

test('two starved capability reads request a room connection, retry promptly and latch across playback and leases',async()=>{
    let attempts=0;const starts=[];
    const fixture=realSourceFixture((op,args)=>{
        if(op==='cameras.video')return fragment(args);
        return {site_id:'victoria',camera_id:'den',status:'current'};
    },(_,at,{signal})=>{
        starts.push(at);
        if(++attempts<=2)return hangUntilAborted(signal);
        return {site_id:'victoria',live_videos:{den:true}};
    });
    const {f,run}=fixture,events=[],frames=[];
    f.env.addEventListener('home-den-camera-connection-pressure',e=>events.push(e.detail.waiting));
    const drawer=f.acquireDrawer(),map=f.openMap(v=>frames.push(v));
    await run(8999);assert.deepEqual(events,[]);assert.equal(fixture.urls,0);
    await run(9000);assert.deepEqual(starts,[0,5000,9000]);assert.deepEqual(events,[true]);
    assert.equal(cameraApi.isDenCameraConnectionPressured(f.env),true,'a late-mounting room can query demand');
    drawer.video.currentSrc=drawer.video.src;f.advance();assert.ok(frames.at(-1)?.image);
    drawer.destroy();assert.equal(cameraApi.isDenCameraConnectionPressured(f.env),true);
    map.dispose();assert.deepEqual(events,[true,false]);assert.equal(cameraApi.isDenCameraConnectionPressured(f.env),false);
    assert.equal(fixture.timers.size,0);
});

test('media timeout demand ignores detail timeouts, resets its streak on received responses and releases on scope loss',async()=>{
    for(const end of ['hidden','logout','site','refused','destroy']){
        let mode='timeout',selected='victoria',onSite;const events=[];
        const fixture=realSourceFixture((op,args,at,{signal})=>{
            if(op!=='cameras.video')return hangUntilAborted(signal);
            if(at===0||mode==='live')return args.afterSequence?{...fragment(args),fragments:[]}:fragment(args);
            if(mode==='busy')throw labBusy();
            if(mode==='refused')throw Object.assign(Error('owner'),{code:'lab_session_required',status:403});
            return hangUntilAborted(signal);
        });
        const {f,run}=fixture;
        f.env.HomeSpatialViewport={getSelectedSiteId:()=>selected,subscribe:fn=>{onSite=fn;return()=>{};}};
        f.env.addEventListener('home-den-camera-connection-pressure',e=>{events.push(e.detail.waiting);if(e.detail.waiting)mode='live';});
        const drawer=f.acquireDrawer();await run(4250);assert.deepEqual(events,[]);
        mode='busy';await run(4500);mode='timeout';await run(9000);assert.deepEqual(events,[],'429 breaks consecutive timeouts');
        await run(18000);assert.deepEqual(events,[true]);
        await run(18500);assert.equal(cameraApi.isDenCameraConnectionPressured(f.env),true);
        if(end==='hidden'){f.env.document.hidden=true;f.env.document.dispatchEvent(new Event('visibilitychange'));}
        if(end==='logout')f.env.dispatchEvent(new Event('home:logout'));
        if(end==='site'){selected='echo';onSite();}
        if(end==='refused'){mode='refused';await run(24000);}
        if(end==='destroy')drawer.destroy();
        assert.deepEqual(events,[true,false],end);assert.equal(cameraApi.isDenCameraConnectionPressured(f.env),false);
        drawer.destroy();await run(30000);assert.equal(fixture.timers.size,0);
    }
});

test('a newly yielded room connection can restart an expired decoder promptly once',async()=>{
    let resumed=false;const reads=[];
    const fixture=realSourceFixture((op,args,at,{signal})=>{
        if(op!=='cameras.video')return {site_id:'victoria',camera_id:'den',status:'current'};
        reads.push(at);
        if(at===0||resumed)return fragment(args);
        return hangUntilAborted(signal);
    });
    const {f,run}=fixture,states=[],frames=[],drawer=f.acquireDrawer(),map=f.openMap(v=>frames.push(v));
    f.env.addEventListener('home-den-camera-connection-pressure',e=>{resumed=e.detail.waiting;});
    drawer.subscribe(v=>states.push(v));await run(0);drawer.video.currentSrc=drawer.video.src;f.advance();
    assert.ok(frames.at(-1)?.image);await run(8000);f.sample();
    assert.equal(drawer.video.src,'');assert.equal(frames.at(-1),null);
    await run(8500);assert.deepEqual(reads,[0,250,4500,8500]);assert.equal(fixture.urls,2);
    assert.equal(states.at(-1).status,'live');f.sample();assert.equal(frames.at(-1),null);
    drawer.video.currentSrc=drawer.video.src;f.advance();assert.ok(frames.at(-1)?.image);
    map.dispose();drawer.destroy();
});

test('connection demand is tab-local and lasts until all pressured camera owners detach',async()=>{
    const fixture=realSourceFixture(()=>{},(_,at,{signal})=>hangUntilAborted(signal));
    const {f,run}=fixture,events=[];
    f.env.addEventListener('home-den-camera-connection-pressure',e=>events.push(e.detail.waiting));
    const owners=[0,1].map(()=>{
        const owner=f.source.create({env:f.env,siteId:'victoria',cameraId:'den'});
        owner.attachVideo(f.env.document.createElement('video'));owner.start();return owner;
    });
    await run(9000);assert.deepEqual(events,[true]);
    assert.equal(cameraApi.isDenCameraConnectionPressured(new EventTarget()),false);
    owners[0].destroy();assert.deepEqual(events,[true]);
    owners[1].attachVideo(null);assert.deepEqual(events,[true,false]);
    owners[1].destroy();await run(15000);assert.equal(fixture.timers.size,0);
});

test('cold gateway saturation backs off video, paces both detail reads together, then resumes normally',async()=>{
    const pictures=[],details=[];
    const fixture=realSourceFixture((op,args,now)=>{
        if(op==='cameras.video'){
            pictures.push(now);
            if(now<11750)throw labBusy();
            return fragment(args);
        }
        details.push([op,now]);
        if(op==='cameras.context')return {site_id:'victoria',camera_id:'den',status:'current'};
        return connectedFixture.qwen[0];
    });
    const drawer=fixture.f.acquireDrawer(),states=[];drawer.subscribe(v=>states.push(v));
    await fixture.run(11749);
    assert.deepEqual(pictures,[0,250,750,1750,3750,7750]);
    assert.equal(fixture.urls,0);assert.equal(states.at(-1).status,'connecting');
    const paced=details.filter(([,at])=>at>=1000);
    assert.ok(paced.length>=2&&paced.length<=3);
    assert.deepEqual(new Set(paced.map(([op])=>op)),new Set(['cameras.context','cameras.structuredContext']));
    assert.ok(paced.slice(1).every(([,at],i)=>at-paced[i][1]>=4000));
    assert.ok(states.at(-1).structuredContext?.latest);
    await fixture.run(11750);assert.equal(states.at(-1).status,'live');assert.equal(fixture.urls,1);
    await fixture.run(13000);assert.ok(details.some(([,at])=>at>=11750&&at<13000));
    drawer.destroy();assert.equal(fixture.timers.size,0);
});

test('repeated gateway busy keeps the existing decoder through its real receipt and buffering deadlines',async()=>{
    let available=false,refuse=false;
    const fixture=realSourceFixture((op,args,now)=>{
        if(op!=='cameras.video')return {site_id:'victoria',camera_id:'den',status:'current'};
        if(refuse)throw Object.assign(Error('owner'),{status:403,code:'lab_session_required'});
        if(now===0)return fragment(args,3.25); // 750ms live, then up to 4s retained.
        if(!available)throw labBusy();
        return {...fragment(args),fragments:[{sequence:2,data_base64:'AQI='}]};
    });
    const {f,run}=fixture,drawer=f.acquireDrawer(),frames=[],map=f.openMap(v=>frames.push(v)),states=[];
    drawer.subscribe(v=>states.push(v));await run(0);drawer.video.currentSrc=drawer.video.src;f.advance();
    const held=frames.at(-1);assert.ok(held?.image);
    await run(750);assert.equal(states.at(-1).video.status,'buffering');
    await run(3999);assert.equal(states.at(-1).reason,'apartment_camera_media_stale');
    f.sample();assert.equal(frames.at(-1),held);assert.equal(drawer.video.src,'blob:media1');
    available=true;await run(4000);assert.equal(states.at(-1).status,'live');assert.equal(fixture.urls,1);
    f.advance();assert.notEqual(frames.at(-1),held);
    available=false;await run(12000);f.sample();
    assert.equal(frames.at(-1),null);assert.equal(drawer.video.src,'');assert.equal(fixture.urls,1);
    refuse=true;await run(18000);assert.equal(states.at(-1).status,'refused');assert.equal(fixture.urls,1);
    map.dispose();drawer.destroy();assert.equal(fixture.timers.size,0);
});

function avcHead(index,extra={}) {
    return {...fragment({}),codec_mime:testAvc.codec_mime,init_base64:testAvc.init_base64,
        fragments:[testAvc.fragments[index]],...extra};
}
function gopSource(first,next) {
    const calls=[];let resolveHead;
    const fixture=realSourceFixture((op,args)=>{
        if(op==='cameras.context')return {site_id:'victoria',camera_id:'den',status:'current'};
        if(op==='cameras.structuredContext')throw Error('no structured context');
        calls.push(args);
        if(calls.length===1)return new Promise(resolve=>{resolveHead=()=>resolve(first);});
        if(calls.length===2)return next;
        return {...first,reset:false,init_base64:null,fragments:[]};
    });
    return {...fixture,calls,finishFirst:()=>resolveHead(),urlCount:()=>fixture.urls};
}

test('same-generation latest GOP waits for its append, the seek, and a newly presented frame',async()=>{
    const fixture=gopSource(avcHead(0),avcHead(2)),{f,run}=fixture;
    let mse,ranges=[],appends=0;
    const buffer=Object.assign(new EventTarget(),{updating:false,buffered:{
        get length(){return ranges.length;},start(i){return ranges[i][0];},end(i){return ranges[i][1];}},
        appendBuffer(){this.updating=true;appends++;},remove(){assert.fail('no obsolete interval to remove');}});
    f.env.MediaSource=class extends EventTarget {
        constructor(){super();mse=this;}
        static isTypeSupported(){return true;}
        addSourceBuffer(){return buffer;}
    };
    const drawer=f.acquireDrawer(),frames=[],states=[],map=f.openMap(frame=>frames.push(frame));
    drawer.subscribe(v=>states.push(v));
    await run(1300);fixture.finishFirst();await run(1300);
    assert.equal(fixture.urlCount(),1);assert.deepEqual(fixture.calls.map(x=>x.afterSequence),[undefined,undefined]);
    assert.equal(states.at(-1).reason,'apartment_camera_catching_up');
    drawer.video.currentSrc=drawer.video.src;f.advance();assert.equal(frames.length,0);
    mse.dispatchEvent(new Event('sourceopen'));assert.equal(appends,1); // init still queued
    const finish=()=>{buffer.updating=false;buffer.dispatchEvent(new Event('updateend'));};
    finish();assert.equal(appends,2); // dropped obsolete queued GOP, retained init
    drawer.video.dispatchEvent(new Event('timeupdate'));assert.equal(states.at(-1).status,'unavailable');
    ranges=[[0,1.645],[3.403,4.944]];finish();assert.ok(drawer.video.currentTime>=3.403);
    drawer.video.seeking=true;drawer.video.dispatchEvent(new Event('timeupdate'));
    assert.equal(states.at(-1).status,'unavailable');drawer.video.seeking=false;
    drawer.video.dispatchEvent(new Event('seeked'));assert.equal(states.at(-1).status,'live');
    f.sample();assert.equal(frames.length,0);f.advance();assert.ok(frames.at(-1)?.image);
    await run(1600);assert.equal(fixture.calls.at(-1).afterSequence,3);
    map.dispose();drawer.destroy();assert.equal(fixture.timers.size,0);
});

test('repeated latest GOP and empty deltas do not reinitialize or renew receipt freshness',async()=>{
    const first=avcHead(0,{receipt_age_seconds:2}),fixture=gopSource(first,avcHead(0));
    const drawer=fixture.f.acquireDrawer(),states=[];drawer.subscribe(v=>states.push(v));
    await fixture.run(1300);fixture.finishFirst();await fixture.run(1900);
    assert.equal(fixture.urlCount(),1);assert.deepEqual(fixture.calls.slice(0,3).map(x=>x.afterSequence),[undefined,undefined,1]);
    assert.equal(states.at(-1).status,'live');
    await fixture.run(2001);assert.equal(states.at(-1).video.status,'buffering');drawer.destroy();
});

test('changed initialization, config, generation, retrograde sequence and unsupported skips take full restart',async()=>{
    const ordinary=avcHead(2),nonIdr=Buffer.from(testAvc.fragments[2].data_base64,'base64');
    const trun=nonIdr.indexOf('trun');assert.ok(trun>0);nonIdr.writeUInt32BE(0x01010000,trun+16);
    for(const [first,last] of [
        [avcHead(0),{...ordinary,init_base64:'AQI='}],
        [avcHead(0),{...ordinary,codec_mime:'video/mp4; codecs="avc1.42c01e"'}],
        [avcHead(0),{...ordinary,generation:'a'.repeat(32)}],
        [avcHead(2),avcHead(0)],
        [avcHead(0),{...ordinary,fragments:[{sequence:3,data_base64:nonIdr.toString('base64')}]}],
        [avcHead(0),{...ordinary,fragments:[{sequence:3,data_base64:testAvc.fragments[0].data_base64}]}],
    ]){
        const fixture=gopSource(first,last),drawer=fixture.f.acquireDrawer();
        await fixture.run(1300);fixture.finishFirst();await fixture.run(1300);
        assert.equal(fixture.urlCount(),2);drawer.destroy();assert.equal(fixture.timers.size,0);
    }
});
