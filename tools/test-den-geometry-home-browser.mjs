// Browser regression for the geometry walkthrough, using authored equipment and packets on an isolated origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { authoredDocument } from './fixtures/apartment-home-shell-fixtures.mjs';
import Registration from '../app/src/home-equipment-registration.js';

test('the walking MOVE turns the Home head dark, then draws the selected pool on an opaque floor', {timeout: 90000}, async t => {
    const browser = await chromium.launch({headless: true, channel: 'chromium'});
    t.after(() => browser.close());
    const page = await browser.newPage({viewport: {width: 720, height: 540}});
    const binding = {content_revision: 'geometry-browser-r1', registration_version: 1, manifest_digest: 'a'.repeat(64),
        frame_digest: 'b'.repeat(64), canonical_collision_digest: 'c'.repeat(64)};
    const golden = JSON.parse(await fs.readFile(new URL('./den-live/fixtures/preview-f3.json', import.meta.url)));
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const modules = new Set(['home-den-live-view.mjs', 'home-den-model-runtime.mjs', 'home-den-live-qwen.mjs',
        'home-den-spot-playback.mjs', 'home-den-latency.mjs', 'home-den-pipeline-layer.mjs', 'home-den-inference-model.mjs',
        'home-den-body-site.mjs', 'home-den-stream-catchup.mjs',
        'home-apartment-aiming.js', 'home-den-fixtures.js',
        'home-3d/apartment-people-layer.mjs', 'home-3d/equipment-virtual-fixtures.mjs', 'home-3d/equipment-spotlight-visual.mjs',
        'home-3d/lighting-render-evidence.mjs', 'vendor/three-0.180.0/three.module.js', 'vendor/three-0.180.0/three.core.js']);
    const origin = 'http://geometry.test';
    await page.route('**/*', async route => {
        const url = new URL(route.request().url()), file = url.pathname.slice(1);
        if (url.origin !== origin) return route.abort();
        if (!file || file === 'room') return route.fulfill({contentType: 'text/html', body: '<link rel="stylesheet" href="/home-tokens.css"><style>body{margin:0;background:#20252a}main{position:relative}canvas{display:block}</style><main></main>'
            + '<script type="importmap">{"imports":{"three":"/vendor/three-0.180.0/three.module.js"}}</script>'});
        if (file === 'home-tokens.css') return route.fulfill({contentType:'text/css',body:await fs.readFile(new URL('../app/src/home-tokens.css',import.meta.url))});
        if (!modules.has(file)) return route.fulfill({status:404});
        return route.fulfill({contentType:'text/javascript', body:await fs.readFile(new URL('../app/src/' + file, import.meta.url))});
    });
    const startRoom = () => page.evaluate(async ({binding, equipment, golden}) => {
        const THREE = await import('three');
        const {createEquipmentVirtualFixtures} = await import('/home-3d/equipment-virtual-fixtures.mjs');
        const {createLightingRenderEvidence} = await import('/home-3d/lighting-render-evidence.mjs');
        const renderer = new THREE.WebGLRenderer({antialias:false, preserveDrawingBuffer:true});
        renderer.setSize(720, 470);
        document.querySelector('main').append(renderer.domElement);
        const scene = new THREE.Scene(), apartment = new THREE.Group();
        scene.background = new THREE.Color(0x20252a);
        scene.add(apartment);
        const floor = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({color:0x49515a}));
        // The real Victoria scan differs from canonical z=0 by more than five cm along part of the walking route.
        equipment.references.floor.offset_m = new URLSearchParams(location.search).has('den-geometry') ? -.031 : -.075;
        floor.position.set(2, 2, equipment.references.floor.offset_m); apartment.add(floor);
        const camera = new THREE.OrthographicCamera(-3.1,3.1,2.02,-2.02,.05,30);
        camera.up.set(0,0,1); camera.position.set(4.4,-5.5,6); camera.lookAt(2,2,.7);
        const fixture = createEquipmentVirtualFixtures(apartment, {binding});
        fixture.setDocument(equipment, {coordinator:true});
        const scope = fixture.coordinatorSpotScope(), id = scope.fixture_ids[0];
        const origin = fixture.interactionDescriptor(id).display_origin_m;
        const forward = fixture.interactionDescriptor(id).horizontal_world_reference;
        function angles([x,y,z]) {
            const dx=x-origin[0], dy=y-origin[1];
            return {pan_deg:Math.atan2(dx*forward[1]-dy*forward[0], dx*forward[0]+dy*forward[1])*180/Math.PI,
                tilt_deg:Math.atan2(origin[2]-z,Math.hypot(dx,dy))*180/Math.PI};
        }
        const evidence = createLightingRenderEvidence({renderer, monotonicMs:() => performance.now()});
        let presenting = false, seq = 0;
        function draw() {
            fixture.advancePresentation(performance.now());
            presenting = true;
            try {renderer.render(scene, camera);} finally {presenting = false;}
            evidence.afterRender();
        }
        window.__APT_ENGINE = {siteId:'victoria', contentRevision:binding.content_revision, sceneIdentity:{}, camera, renderer, apartmentRoot:apartment, modes:{mode:'mesh',getMesh:()=>floor},
            overlay:{coordinatorSpotScope:fixture.coordinatorSpotScope, applyCoordinatorSpots:fixture.applyCoordinatorSpots,
                walkingFloorReceiver:fixture.walkingFloorReceiver, virtualFixtureHandHolds:fixture.handHolds, virtualFixturesGroup:fixture.root},
            requestPresentationRenderEvidence:evidence.request, isPresentationFrame:() => presenting};
        localStorage.setItem('home.den.pipeline','on');
        window.HomeDenLive = {home:'den', site:'victoria', stream:'/authored-stream', virtual:true, pipeline:true};
        let source;
        window.EventSource = class extends EventTarget { constructor(){super(); source=this; this.readyState=1;} close(){} };
        await import('/home-den-live-view.mjs');
        const send = (type, data) => source.dispatchEvent(new MessageEvent(type, {data:JSON.stringify(data)}));
        const base = performance.now()/1000;
        send('spot_clock', {epoch:golden.snapshot.epoch, server_mono:base});
        send('source_clock', {schema:'den-source-clock-1',clock_domain:'producer_monotonic',server_mono:20});
        let nextObservation = 0;
        const producer = {service_run_id:'authored-geometry-run',camera_epoch:1}, registration = 'authored-registration';
        const people = tracks => {
            const capture = 20 + performance.now()/1000 - base - .04;
            send('people', {schema:'den-live-people-1',home:'den',seq:++nextObservation,mode:'rgb',...producer,
                content_revision:binding.content_revision,transform_id:registration,perception_status:'fresh',presence:tracks.length?'present':'absent',
                frame:{...producer,mode:'rgb',frame_id:nextObservation,transform_id:registration,scan_revision:binding.content_revision,
                    capture_mono:capture,capture_ts:1000+capture,arrival_mono:capture+.02},
                tracks:tracks.map(track=>({...track,...producer,association_revision:1,
                    association_status:track.position_basis==='stereo'?'confident':'ambiguous',
                    room_position:track.position_basis==='stereo'
                        ? {basis:'measured',xy_m:track.xy_m,observed_mono:capture,segment:1} : {basis:'unknown'}})),
                health:{model_stages:{schema:'den-model-stages-1',sampled_mono:20,stages:[{id:'detector',role:'detection',state:'running',
                    model_id:'Ultralytics/YOLO26s',observed_mono:19.9,valid_until_mono:24}]}}});
        };
        people([]);
        const robot = fixture.root.children[0].getObjectByName('robotic-spotlight-head');
        const target = [2,1.7,0];
        function apply(lit, point=target, from=null, floorOnly=false, declaredTarget=point, following=false) {
            const now = performance.now()/1000;
            const rows = Object.fromEntries(scope.fixture_ids.map(name => [name, {...golden.stopped_snapshot.fixtures.F3}]));
            rows[id] = {...golden.snapshot.fixtures.F3,...angles(point),reason:'walking_lead',target_basis:'walking_floor',target_m:declaredTarget,
                on:lit, level:lit ? .8:0, keep_lit_token:lit ? 7:null};
            if (from) {
                rows[id].motion_phase = 'moving';
                rows[id].glide = {shape:'scurve-7', start_mono:now, from_deg:Object.values(angles(from)),
                    to_deg:Object.values(angles(point)), limits:[4,16,128,16]};
            }
            const added = {};
            if (floorOnly) {
                const row=rows[id];
                row.output_surface='floor_pool_only'; row.evidence='registered_stereo_torso_approach';
                added.walking_floor_pool={schema:'den-virtual-floor-pool-1',output_surface:row.output_surface,evidence:row.evidence,
                    fixture_id:id,move_decision_id:row.move_decision_id,move_sequence:row.move_sequence,last_move_trace_id:row.last_move_trace_id,
                    level:.30,cct_k:2700,radius_m:.45,valid_until_mono:now+2};
            }
            const job = {reason:'walking_lead', proposal:{phase:lit || floorOnly ? 'light' : 'dark_move',
                authority:'virtual_only', fixture_id:id, decision_id:rows[id].move_decision_id}};
            if (floorOnly === 'follow') {
                job.target_mode = 'follow';
                rows[id].evidence = 'registered_stereo_floor_follow';
                // The motor remains pointed across the room. Only the virtual projector aims at the measured target.
                Object.assign(rows[id],angles([1,2,0]));
                Object.assign(added.walking_floor_pool,{schema:'den-virtual-floor-follow-1',evidence:rows[id].evidence,
                    center_m:declaredTarget,travel_radius_m:0,motion_model:'virtual_optics',optical_aim_deg:Object.values(angles(point))});
            }
            if (following) job.target_mode='follow';
            if (!lit && !floorOnly) job.hold_code = from ? 'awaiting_settled_joints' : 'awaiting_post_move_observation';
            send('spot_snapshot',{...golden.snapshot,...added,seq:++seq,sampled_mono:now,valid_until_mono:now+2,
                binding:{transform_id:'authored-registration',scan_revision:binding.content_revision,equipment_revision:scope.equipment_revision,
                    equipment_digest:scope.equipment_digest}, fixtures:rows, path_lighting:{schema:'den-path-lighting-1',mode:'virtual',
                    reason:'missing_or_stale_motion',fixture_job:job,virtual_beams:[{fixture_id:id,target_m:point}]}});
            draw();
        }
        const gl=renderer.getContext(), rendererInfo=gl.getExtension('WEBGL_debug_renderer_info');
        function pixels(point=target) {
            draw();
            const [w,h]=[renderer.domElement.width,renderer.domElement.height];
            const projected=new THREE.Vector3(...point).project(camera);
            const px=Math.floor((projected.x+1)*w/2), py=Math.floor((projected.y+1)*h/2);
            const bytes=new Uint8Array(5*5*4);
            gl.readPixels(px-2,py-2,5,5,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
            return [...bytes].filter((_,i)=>i%4!==3);
        }
        const furniture = new THREE.Mesh(new THREE.BoxGeometry(.6,.6,.18), new THREE.MeshBasicMaterial({color:0x997766}));
        furniture.position.set(...target); furniture.position.z = .10; apartment.add(furniture); furniture.visible=false;
        const originalFloorPosition=floor.position.clone();
        function surface(kind) {
            floor.position.copy(originalFloorPosition); floor.rotation.x = 0;
            floor.visible = kind !== 'hidden';
            floor.material.transparent = kind === 'translucent-floor'; floor.material.needsUpdate = true;
            floor.material.depthWrite = kind !== 'no-depth';
            floor.material.colorWrite = kind !== 'invisible-material';
            window.__APT_ENGINE.modes.mode = kind === 'other-view' ? 'points' : 'mesh';
            if(kind === 'raised') floor.position.z=.15;
            if(kind === 'wall'){ floor.position.set(...target);floor.rotation.x=Math.PI/2; }
            furniture.visible = kind === 'furniture' || kind === 'translucent-occluder';
            furniture.material.transparent = kind === 'translucent-occluder'; furniture.material.opacity=furniture.material.transparent ? .3 : 1;
            furniture.material.depthWrite = !furniture.material.transparent;
        }
        const floorT=(floor.position.z-origin[2])/(target[2]-origin[2]);
        const floorHit=target.map((n,i)=>origin[i]+(n-origin[i])*floorT);
        window.demoTest = {id, target, floorHit, apply, pixels, surface, people,
            follow:()=>apply(false,target,null,false,target,true),
            aboveFloor:()=>({volume:fixture.root.getObjectByName('modeled-aim-volume').visible,
                source:fixture.root.getObjectByName('modeled-aim-source-glow').visible,
                halo:fixture.root.getObjectByName('fixture-spot-glow')?.visible ?? false,
                head:robot.getWorldPosition(new THREE.Vector3()).toArray(),
                channel:fixture.root.getObjectByName('robotic-spotlight').userData.channel}), gpu:rendererInfo && gl.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL),
            head:()=>({visible:robot.visible,rotation:robot.quaternion.toArray()}),
            withoutPool:(point)=>{const pool=fixture.walkingFloorReceiver(id).mesh,visible=pool.visible;pool.visible=false;try{return pixels(point);}finally{pool.visible=visible;draw();}}};
        (function frame(){draw(); requestAnimationFrame(frame);})();
    }, {binding, equipment:{...authoredDocument(binding, Registration), digest:'d'.repeat(64)}, golden});
    await page.goto(origin + '/room?display=owner&worldZoom=on#den');
    await startRoom();
    const openWalk = page.getByRole('link',{name:'Open Den walkthrough'});
    assert.equal(await openWalk.count(),0,'the ordinary Den has no walkthrough link before a walking job arrives');
    const following = await page.evaluate(() => {
        const d=window.demoTest;
        const first=d.target, second=[first[0]-.75,first[1]-.1,first[2]];
        const gains=point=>{
            const lit=d.pixels(point),dark=d.withoutPool(point);
            return Math.max(...lit.map((value,i)=>value-dark[i]));
        };
        d.apply(false,first,null,'follow');
        const firstGain=gains(first);
        d.apply(false,second,null,'follow');
        return [firstGain,gains(second),gains(first)];
    });
    assert.ok(following[0]>30 && following[1]>30 && following[2]===0,
        'regular Home must light the current aim and clear the previous floor location: '+following);
    await page.evaluate(()=>window.demoTest.follow());
    await page.locator('[data-node="coordinator"]').click();
    const ordinaryDetails = page.locator('.home-den-pipeline-pop:not([hidden])');
    await ordinaryDetails.getByText('Floor hold reason',{exact:true}).waitFor();
    assert.equal(await ordinaryDetails.getByText('awaiting_post_move_observation',{exact:true}).count(),1);
    await page.getByRole('link',{name:'View following spotlight'}).waitFor();
    await page.evaluate(()=>window.demoTest.apply(false));
    await openWalk.waitFor({state:'visible'});
    await openWalk.click();
    await page.waitForURL(url=>url.searchParams.get('den-geometry')==='1');
    const destination=new URL(page.url());
    assert.equal(destination.pathname,'/room');
    assert.equal(destination.hash,'#den');
    assert.equal(destination.searchParams.get('display'),'owner');
    assert.equal(destination.searchParams.get('apartmentRedesign'),'1');
    assert.equal(destination.searchParams.get('worldZoom'),'off');
    await startRoom();
    await page.evaluate(()=>window.demoTest.apply(false));
    assert.equal(await openWalk.count(),0,'the walkthrough does not link to itself');
    const pipeline = page.getByRole('button',{name:'Pipeline',exact:true});
    assert.equal(await pipeline.getAttribute('aria-pressed'),'false');
    await pipeline.click();
    assert.equal(await pipeline.getAttribute('aria-pressed'),'true');
    const detector = await page.evaluate(() => window.HomeDenLiveView.status().pipeline.cards.perception.modelStages[0]);
    assert.equal(detector.model_id,'Ultralytics/YOLO26s');
    assert.equal(detector.freshness,'fresh');
    const observed = (id, xy, observation) => ({track_id:id, state:'confirmed', xy_m:xy, position_basis:'stereo', current_obs_ids:[observation]});
    const first = observed('first', [1.3,1.5], 'a'), next = observed('next', [1.6,1.7], 'b');
    const coast = {...first, position_basis:'coast', current_obs_ids:[]};
    async function checkPeople(tracks, expected, label) {
        await page.evaluate(rows => window.demoTest.people(rows), tracks);
        await page.waitForFunction(({expected,label}) => {
            const wires = [...document.querySelectorAll('path.home-den-pipeline-wire.is-room')].map(p=>p.dataset.wire)
                .filter(id=>id?.startsWith('perception>')).sort();
            return JSON.stringify(wires) === JSON.stringify(expected.map(id=>'perception>'+id).sort())
                && document.querySelector('.home-den-live-chip-facts').textContent.startsWith(label)
                && document.querySelector('[data-node="perception"] .home-den-pipeline-value').textContent===label;
        }, {expected,label});
    }
    await checkPeople([first], ['first'], '1 person');
    await checkPeople([coast,next], ['next'], '1 person');
    await checkPeople([next,{...next,track_id:'neighbor',current_obs_ids:['c']}], ['next','neighbor'], '2 people');
    await checkPeople([{...coast,state:'coasting'}], [], 'No current observation');
    await checkPeople([], [], 'No one');
    const before = await page.evaluate(() => {
        const d=window.demoTest, anchor=[1.2,1.4,0];
        d.apply(false,anchor);const before=d.head();
        d.apply(false,d.target,anchor);
        return before;
    });
    await page.waitForFunction(rotation => window.demoTest.head().rotation.some((v,i) => Math.abs(v-rotation[i])>.01), before.rotation);
    const dark = await page.evaluate(() => {
        const d=window.demoTest, status=window.HomeDenLiveView.status();
        return {after:d.head(), pixels:d.pixels(), forecast:status.forecast, spot:status.spot?.seq,
            status:status.banner, trace:window.HomeDenLatency.snapshot().entries.map(r=>[r.seq,r.phase,r.reason])};
    });
    assert.ok(before.visible && dark.after.visible, JSON.stringify({...dark,pixels:undefined,errors}));
    assert.notDeepEqual(before.rotation,dark.after.rotation);
    assert.equal(dark.forecast,null);
    const dir=process.env.HOME_DEN_GEOMETRY_EVIDENCE_DIR;
    if (dir) {await fs.mkdir(dir,{recursive:true});await page.locator('canvas').screenshot({path:path.join(dir,'authored-dark.png')});}
    await page.evaluate(()=>window.demoTest.apply(true));
    await page.waitForFunction(()=>window.HomeDenLatency.snapshot().entries.some(r=>r.floor_hit_m && r.phase==='gpu_completed'),null,{timeout:12000});
    const lit=await page.evaluate(()=>{const d=window.demoTest;return {id:d.id, target:d.floorHit, gpu:d.gpu, pixels:d.pixels(),
        withoutPool:d.withoutPool(), receipt:window.HomeDenLatency.snapshot().entries.find(r=>r.floor_hit_m && r.phase==='gpu_completed')};});
    assert.equal(lit.receipt.fixture_id,lit.id); assert.equal(lit.receipt.move_sequence,7);
    assert.equal(lit.receipt.move_decision_id,'spot-golden-7'); assert.equal(lit.receipt.pixels_observed,false);
    assert.ok(lit.receipt.floor_hit_m.every((n,i)=>Math.abs(n-lit.target[i])<1e-5));
    const brighter=(pixels,base)=>pixels.filter((n,i)=>n>base[i]+2).length;
    const againstDark=brighter(lit.pixels,dark.pixels), poolOnly=brighter(lit.pixels,lit.withoutPool);
    assert.ok(againstDark>=25 && poolOnly>=25, JSON.stringify({againstDark,poolOnly}));
    if(dir) {
        await page.locator('canvas').screenshot({path:path.join(dir,'authored-lit.png')});
        await fs.writeFile(path.join(dir,'authored-floor-pixels.json'),JSON.stringify({scope:'authored equipment and packets, Home WebGL canvas',
            gpu:lit.gpu,fixture:lit.id,roi:'5 x 5 RGB',brighter_channels_vs_dark:againstDark,
            brighter_channels_vs_same_frame_with_disc_hidden:poolOnly,receipt:lit.receipt},null,2));
    }
    await page.locator('.home-den-pipeline-card[data-node="coordinator"]').click();
    const held = await page.evaluate(() => {
        const d=window.demoTest;
        d.apply(false,d.target,[1.2,1.4,0]); d.apply(false);
        const pop=document.querySelector('.home-den-pipeline-pop:not([hidden])');
        return Object.fromEntries(Array.from(pop.querySelectorAll('dt'), term=>[term.textContent,term.nextElementSibling.textContent]));
    });
    assert.equal(held['Walking floor'],'Settled, floor dark');
    assert.equal(held['Floor hold reason'],'awaiting_post_move_observation');
    assert.equal(held['General path reason'],'missing_or_stale_motion');
    assert.match(held['Previous hold'],/awaiting_settled_joints/);
    assert.deepEqual(await page.evaluate(()=>window.demoTest.pixels()),dark.pixels);
    await page.evaluate(()=>window.demoTest.apply(false,window.demoTest.target,null,true));
    await page.waitForFunction(()=>window.HomeDenLatency.snapshot().entries.some(r=>r.output_surface==='floor_pool_only' && r.phase==='gpu_completed'),null,{timeout:12000});
    assert.equal(await page.locator('[data-node="coordinator"] .home-den-pipeline-value').textContent(),'Floor granted');
    const surfaces=await page.evaluate(()=>{
        const d=window.demoTest, observed={};
        for(const kind of ['floor','hidden','raised','wall','translucent-floor','no-depth','invisible-material','other-view','furniture','translucent-occluder']){
            d.surface(kind);
            const bytes=d.pixels(), base=d.withoutPool();
            observed[kind]=bytes.filter((v,i)=>v>base[i]+2).length;
        }
        d.surface('floor'); const state=d.aboveFloor();
        const center=d.pixels(), unlit=d.withoutPool();
        const meanGain=center.reduce((sum,channel,i)=>sum+(channel-unlit[i]),0)/center.length;
        for (const [label,point] of [['head',state.head],['above_patch',[d.target[0],d.target[1],1]],['outside_radius',[d.target[0]+.56,d.target[1],0]]]){
            const bytes=d.pixels(point), base=d.withoutPool(point);
            observed[label]=bytes.filter((v,i)=>v>base[i]+2).length;
        }
        return {observed,state,meanGain};
    });
    assert.ok(surfaces.observed.floor>=25, JSON.stringify(surfaces));
    assert.ok(surfaces.meanGain>90, 'the 30% walking pool should stand out against the scanned floor: '+surfaces.meanGain);
    assert.ok(Object.entries(surfaces.observed).every(([name,value])=>name==='floor' || value===0),JSON.stringify(surfaces));
    assert.equal(surfaces.state.channel.on,false); assert.equal(surfaces.state.channel.brightness,0);
    assert.ok(!surfaces.state.volume && !surfaces.state.source && !surfaces.state.halo);
    if(dir) {
        await page.locator('canvas').screenshot({path:path.join(dir,'authored-floor-only.png')});
        await fs.writeFile(path.join(dir,'authored-floor-only.json'),JSON.stringify({scope:'authored fixture, 5×5 pixel ROIs compared with same scene with just the pool hidden',
            gpu:lit.gpu,grant_radius_m:.45, ...surfaces},null,2));
    }
    const mismatched = await page.evaluate(() => {
        const d = window.demoTest;
        d.apply(false, d.target, null, true, [d.target[0]+.3,d.target[1],0]);
        const pixels = d.pixels(), without = d.withoutPool();
        return pixels.some((value, i) => value !== without[i]);
    });
    assert.equal(mismatched,false, 'a settled head on the wrong ray leaves the pool dark');
    await page.evaluate(()=>window.demoTest.apply(false,window.demoTest.target,null,true));
    await page.waitForFunction(()=>!window.HomeDenLiveView.status()?.spot?.appliedFloorPool);
    const afterExpiry=await page.evaluate(()=>{
        const d=window.demoTest;
        return {presented:d.pixels(),unlit:d.withoutPool()};
    });
    assert.deepEqual(afterExpiry.presented,afterExpiry.unlit,'an expired walking cue leaves the floor exactly dark');
    await pipeline.click();
    assert.equal(await pipeline.getAttribute('aria-pressed'),'false');
    assert.equal(await page.evaluate(() => localStorage.getItem('home.den.pipeline')),'on');
    assert.deepEqual(errors,[]);
});
