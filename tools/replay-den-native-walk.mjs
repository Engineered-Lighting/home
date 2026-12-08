// Reproduce the ordinary live-view controller and its actual canvas draw calls in an isolated browser.
// The input is a private, reduced incident fixture, never bundled with Home. Usage:
// node tools/replay-den-native-walk.mjs INPUT.json OUTPUT.json [SOURCE_TREE] [OPTIONS.json]
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const { chromium } = createRequire(import.meta.url)('playwright');
const [inputPath,outputPath,sourceTree,optionsPath] = process.argv.slice(2);
assert.ok(inputPath && outputPath,'Supply a private incident input and output path.');
const source = path.resolve(sourceTree || fileURLToPath(new URL('..',import.meta.url)), 'app/src');
const input = JSON.parse(await fs.readFile(inputPath));
const options = optionsPath ? JSON.parse(await fs.readFile(optionsPath)) : {};
const browser = await chromium.launch({channel:'chromium',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const digests = {}, origin = 'http://den-replay.test';
try {
    const results = [];
    for (const arm of options.arms || ['recorded','arrival','fresh']) {
        const context = await browser.newContext({serviceWorkers:'block',viewport:{width:1020,height:848}});
        try {
            const page = await context.newPage();
            page.on('pageerror',error=>console.error('Browser',error.message));
            page.on('console',entry=>{if(entry.type()==='warning'&&entry.text().includes('[den-live]'))console.error(entry.text());});
            await page.route('**/*',async route=>{
                const u = new URL(route.request().url());
                if (u.origin !== origin || route.request().method() !== 'GET') return route.abort();
                if (u.pathname==='/') {
                    const shell=options.ordinaryShell?'<div class="apt-home-shell"><main class="apt-home-stage" data-home-apartment-view="1" data-oak-camera-room="1" data-oak-preview-active="1"></main></div>':'<main></main>';
                    return route.fulfill({contentType:'text/html',body:'<style>html,body,main,.apt-home-shell{margin:0;width:100%;height:100%;position:relative;background:#111}</style>'+shell+'<script type="importmap">{"imports":{"three":"/vendor/three-0.180.0/three.module.js"}}</script>'});
                }
                if (!/^\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+\.m?js$/.test(u.pathname)) return route.fulfill({status:404});
                // Paths are relative to this selected checkout. No network access or publisher exists here.
                const requested=path.resolve(source,'.'+u.pathname);
                if(!requested.startsWith(source+path.sep))return route.abort();
                const bytes = await fs.readFile(requested);
                digests[u.pathname]=createHash('sha256').update(bytes).digest('hex');
                await route.fulfill({contentType:'text/javascript',body:bytes});
            });
            await page.goto(origin+(options.ordinaryShell?'/':'/?den-geometry=1'));
            const output = await page.evaluate(async ({input,arm,options})=>{
                const THREE=await import('three');
                const {createApartmentUiOverlayLayer}=await import('/home-3d/apartment-ui-overlay-bridge.mjs');
                const host=document.querySelector('main'),renderer=new THREE.WebGLRenderer({antialias:false});
                const [w,h]=input.camera.viewport;
                renderer.setSize(w,h);host.appendChild(renderer.domElement);
                const camera=new THREE.PerspectiveCamera(), scene=new THREE.Scene();
                camera.matrixAutoUpdate=false; camera.matrix.fromArray(input.camera.camera);
                camera.matrixWorld.copy(camera.matrix);camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
                camera.projectionMatrix.fromArray(input.camera.projection);camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
                const apartmentRoot=new THREE.Group(),overlayRoot=new THREE.Group();
                apartmentRoot.matrixAutoUpdate=false;apartmentRoot.matrix.fromArray(input.camera.room);
                apartmentRoot.add(overlayRoot);scene.add(apartmentRoot);apartmentRoot.updateMatrixWorld();
                const floor=new THREE.Mesh(new THREE.PlaneGeometry(9,9),new THREE.MeshBasicMaterial({color:0x222222}));
                apartmentRoot.add(floor);
                let overlay,now=0,lastPaint=0,word=null,dot=null,radarSeq=0;
                Object.defineProperty(performance,'now',{value:()=>now});
                const engine={apartmentRoot,camera,renderer,rendererBackend:'webgl',siteId:'victoria',contentRevision:input.scope.content_revision,
                    modes:{mode:'mesh',getMesh:()=>floor},picking:{getHost:()=>host},
                    createUiOverlayLayer(config){overlay=createApartmentUiOverlayLayer({...config,THREE,camera,apartmentRoot,overlayRoot,projectWorld:()=>null,pickSurface:()=>null});return overlay;}};
                window.__APT_ENGINE=engine;
                let bodySource,peopleSource;
                const connections=[];
                const sourceCounts={body:0,people:0};
                window.EventSource=class extends EventTarget {
                    constructor(url){super();this.url=url;this.readyState=1;this.started=now;
                        const kind=url==='/body'?'body':url==='/people'?'people':null;
                        if(!kind)throw Error('Unexpected stream: '+url);
                        this.generation=++sourceCounts[kind];
                        if(kind==='body')bodySource=this;else peopleSource=this;
                        connections.push({url,at:now,generation:this.generation});}
                    close(){this.readyState=2;}
                };
                const timers=new Map();let nextTimer=0;
                const install=(fn,delay,args,repeat)=>{ const id=++nextTimer;timers.set(id,{fn,args,at:now+delay,repeat});return id; };
                window.setTimeout=(fn,delay=0,...args)=>install(fn,delay,args,null);
                window.setInterval=(fn,delay=0,...args)=>install(fn,delay,args,delay);
                window.clearTimeout=window.clearInterval=id=>timers.delete(id);
                const fireTimers=()=>{ for(const [id,t] of [...timers])if(t.at<=now){
                    if(t.repeat===null)timers.delete(id);else t.at=now+t.repeat; t.fn(...t.args); } };
                const rawFetch=window.fetch.bind(window);
                window.fetch=(url,init)=>String(url).startsWith('/api/')?Promise.resolve(new Response('{}',{status:200,headers:{'Content-Type':'application/json'}})):
                    url==='/body'?Promise.resolve(new Response(null,{status:200})):rawFetch(url,init);
                window.HomeDenLive={home:'den',site:'victoria',stream:'/people',body:'/body',virtual:true,coordinator:'/api/den-live/v1/homes/den/coordinator/virtual'};
                if(options.ordinaryShell) {
                    localStorage.setItem('apt.victoria.keepBodyVisible','on');
                    localStorage.setItem('apt.victoria.bodyLayer','on');
                }
                const arc=CanvasRenderingContext2D.prototype.arc, fill=CanvasRenderingContext2D.prototype.fillText;
                CanvasRenderingContext2D.prototype.arc=function(x,y,r,...args){if(r===3&&this.canvas.className==='apt-body-labels')dot=[x,y];return arc.call(this,x,y,r,...args);};
                CanvasRenderingContext2D.prototype.fillText=function(s,...args){if(this.canvas.className==='apt-body-labels'&&['Someone','Last measured'].includes(s))word=s;return fill.call(this,s,...args);};
                await import('/home-den-live-view.mjs');
                for(let i=0;i<180&&!bodySource;i++){now+=16;fireTimers();await new Promise(requestAnimationFrame);}
                if(!bodySource||!peopleSource||!overlay)throw Error('Ordinary live-view controller did not mount: '+JSON.stringify({connections,overlay:!!overlay,status:window.HomeDenLiveView?.status()}));
                const boot=now,skew=options.sourceWallAheadS??2.15, rtt=options.clockBracketMs??50;
                const wall=()=>input.baseMs/1000+(now-boot)/1000+skew;
                const send=(s,type,p)=>s?.readyState===1&&s.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(p)}));
                function clock(s,body){
                    if(!s||s.readyState!==1||s.clock||now<s.started+rtt)return;
                    s.clock=true;s.dispatchEvent(new Event('open'));
                    if(body)send(s,'body_clock',{server_ts:wall()-rtt/2000});
                    else send(s,'source_clock',{schema:'den-source-clock-1',clock_domain:'producer_monotonic',server_mono:wall()-rtt/2000-input.bodyMinusPersonMono});
                }
                // Both streams received their own initial handshake; align them to independently declared test brackets.
                now=peopleSource.started+rtt;clock(peopleSource,false);now=boot;
                const schedule=input.events.map(e=>({...e,arrivalAt:e.at}));
                if(arm==='fresh'){
                    const bodies=schedule.filter(e=>e.type!=='people');
                    const window=input.timelyDelivery;
                    const anchors=bodies.map((e,i)=>e.type==='body'&&e.packet.status==='ready'&&e.seq>=window.firstBody&&e.seq<=window.lastBody?i:null).filter(i=>i!==null);
                    const first=anchors[0];
                    const target=i=>(bodies[i].packet.capture_ts-skew-input.baseMs/1000)*1000+(options.freshBodyDelayMs??230);
                    const shift=Math.max(0,(bodies[first-1]?.at??0)+.1-target(first));
                    // A control for timely delivery uses exactly the original channel order, captures and leases.
                    // Clear packets have no capture stamp. Their unknown send time is explicitly interpolated.
                    for(let j=1;j<anchors.length;j++){
                        const first=anchors[j-1],last=anchors[j],range=bodies[last].arrivalAt-bodies[first].arrivalAt;
                        for(let i=first;i<=last;i++){
                            const frac=range?(bodies[i].arrivalAt-bodies[first].arrivalAt)/range:(i-first)/(last-first);
                            bodies[i].at=target(first)+(target(last)-target(first))*frac+shift;
                        }
                    }
                    let lastPeopleAt=0;
                    for(const e of schedule)if(e.type==='people'){
                        if(e.packet.frame.capture_ts>=window.firstSourceTs&&e.packet.frame.capture_ts<=window.lastSourceTs)
                            e.at=(e.availableMono+input.bodyMinusPersonMono-skew-input.baseMs/1000)*1000+(options.freshSiteDelayMs??75);
                        e.at=lastPeopleAt=Math.max(lastPeopleAt,e.at);
                    }
                    for(let i=1;i<bodies.length;i++)if(bodies[i].at<bodies[i-1].at-.0001)throw Error('Body delivery order changed');
                }
                schedule.sort((a,b)=>a.at-b.at);
                const ready=input.events.filter(e=>e.type==='body'&&e.packet.status==='ready');
                const heads=[],probes=[];
                const catching=['catchup','cache-if-published','publication-bound'].includes(arm);
                const bounded=input.bodyClockJoin.publicationBounds;
                const lastClusterMember=ready.find(e=>e.seq===bounded.at(-1).following);
                function offerCache(source,body) {
                    if(!catching||source?.generation<=1||source?.readyState!==1||!source?.clock)return;
                    const current=wall();
                    const elapsed=now-boot;
                    const known=input.events.findLast(e=>e.type==='body'&&e.at<=elapsed);
                    // In this interval all consecutive stream sequences are ready singletons, within their
                    // original leases. Return the latest provably published member as one feasible timely delivery.
                    // The exact cached member might already be newer; we make no claim about historical HTTP delivery.
                    const bound=current<lastClusterMember.packet.capture_ts&&bounded.findLast(b=>b.upper<=current);
                    const guaranteed=bound&&ready.find(e=>e.seq===bound.seq&&e.packet.expires_ts>current);
                    // For the conservative arm original browser receipt bounds publication from above.
                    // A later original receipt only proves the source existed earlier in the hypothetical arm.
                    const selected=body?(arm==='publication-bound'&&guaranteed?guaranteed:
                        arm!=='cache-if-published'?(known?.packet.status==='ready'&&known.packet.capture_ts<=current&&current<known.packet.expires_ts?known:null):
                        ready.findLast(e=>e.packet.capture_ts+(options.cacheProcessingS??.15)<=current&&current<e.packet.expires_ts&&e.seq>=(known?.seq??-1)))
                        :input.availablePeople.findLast(e=>e.at<=current-input.bodyMinusPersonMono&&current-input.bodyMinusPersonMono-e.packet.frame.capture_mono<1.5);
                    if(!source.probed){source.probed=true;probes.push({at:elapsed,type:body?'body':'people',generation:source.generation,seq:selected?.packet.seq??null,
                        knownBodyHead:body?known?.seq:null,knownStatus:body?known?.packet.status:null,ageS:body&&selected?current-selected.packet.capture_ts:null});}
                    if(!selected||selected.packet.seq<=(source.lastHead??-1))return;
                    source.lastHead=selected.packet.seq;const type=body?'body':'people';send(source,type,selected.packet);
                    heads.push({at:elapsed,type,seq:source.lastHead,captureTs:body?selected.packet.capture_ts:selected.packet.frame.capture_ts,generation:source.generation,
                        publicationEvidence:body?(arm==='publication-bound'&&selected===guaranteed?'next distinct native submission, expanded one journal row':selected.at<=elapsed?'already received in original trace':'assumed processing before modeled receipt'):'journal available_mono',
                        ageS:body?current-selected.packet.capture_ts:current-input.bodyMinusPersonMono-selected.packet.frame.capture_mono});
                }
                let next=0;
                const rows=[];
                let lastKey=null,lastSample=-Infinity;
                const observedPaints=new Set(input.reference.map(row=>row.at));
                const ticks=new Set([...schedule.map(e=>Math.ceil(e.at)),...observedPaints]);
                if (Number.isFinite(options.vacantAtMs)) ticks.add(options.vacantAtMs);
                for(let t=0;t<=input.endMs-input.baseMs;t+=20)ticks.add(t);
                for(const t of [...ticks].sort((a,b)=>a-b)){
                    now=t+boot;fireTimers();await Promise.resolve();clock(bodySource,true);clock(peopleSource,false);
                    offerCache(peopleSource,false);offerCache(bodySource,true);
                    if((t%4000===100 || t===options.vacantAtMs) && options.occupancy!=='missing') {
                        // Occupancy-at-receipt is a test premise. The historical SSE radar packets were not retained.
                        const occupancy=t>=(options.vacantAtMs??Infinity)?'off':'on';
                        send(bodySource,'occupancy',{schema:'den-body-occupancy-1',home:'den',site:'victoria',source:'binary_sensor.inovelli_vzm32_sn_occupancy',
                            epoch:input.run,seq:++radarSeq,occupancy,sampled_ts:wall()-.05,expires_ts:wall()+14.95});
                    }
                    while(next<schedule.length&&schedule[next].at<=t){
                        const e=schedule[next++],s=e.type==='people'?peopleSource:bodySource;
                        if(catching&&s?.generation>1) {
                            // A late event queued on the retired HTTP stream cannot overwrite a fresh head.
                            // Only source-sequence-newer invalidations may displace the test cache.
                            if(e.type==='body'&&e.packet.status==='clear'&&e.seq>(s.lastHead??-1)){
                                s.lastHead=e.seq;send(s,e.type,e.packet);
                            }
                        }else send(s,e.type,e.packet);
                    }
                    if(arm==='recorded'?!observedPaints.has(t):t%20!==0)continue;
                    word=null;dot=null;overlay.update({nowMs:now,deltaSeconds:(now-lastPaint)/1000});lastPaint=now;
                    const s=window.HomeDenLiveView.status().body;
                    const location=s.people?.filter(p=>p.status==='location')||[];
                    const id=s.layer?.trackId||(word==='Someone'&&location.length===1?location[0].track_id:null);
                    const entry={at:t,word,dot:word?dot:null,mode:s.presentation,id,reason:s.reason,locations:location.map(v=>v.track_id),points:s.layer?.points||0};
                    const key=JSON.stringify([word,entry.dot,entry.mode,entry.id,entry.reason,entry.locations]);
                    if(arm==='recorded'||key!==lastKey||t-lastSample>=350){rows.push(entry);lastKey=key;lastSample=t;}
                }
                return {arm,rows,connections:connections.map(c=>({...c,at:c.at-boot})),probes,heads,frames:window.HomeDenLiveView.status().body.frames};
            },{input,arm,options});
            results.push(output);
        }finally{await context.close();}
    }
    await fs.writeFile(outputPath,JSON.stringify({inputSha256:createHash('sha256').update(await fs.readFile(inputPath)).digest('hex'),source,options,digests,results}));
    for(const r of results)console.log(r.arm,'frames',r.frames,'painted IDs',[...new Set(r.rows.filter(s=>s.word==='Someone').map(s=>s.id))],'held samples',r.rows.filter(s=>s.word==='Last measured').length);
    assert.ok(results.every(r=>r.rows.some(s=>s.word==='Someone')),'Recorded desk positive control failed');
}finally{await browser.close();}
