import assert from 'node:assert/strict';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';
import {sceneSelectors} from '../tray-proof/scene-replay.mjs';
import {encodeBodyFrame} from '../../../app/src/home-3d/apartment-body-frame.mjs';

const radarBodyPath='/authored-radar-body';
const radarPoints=[];
for(let row=0;row<56;row++) for(let col=0;col<28;col++) {
  const side=col/27-.5, width=row>48?.24:.48;
  radarPoints.push({key:radarPoints.length+1,xyz_m:[1.45+side*width,2.25-.04*Math.cos(side*5),.35+row*.024],
    normal:[-Math.SQRT1_2,Math.SQRT1_2,0]});
}
const {count,key,position_mm,normal,kind}=encodeBodyFrame({points:radarPoints}).points;
const radarFrame={count,key,position_mm,normal,kind};

async function installRadarBody({page,replay,scene}) {
  await page.addInitScript(({stream,body,revision,points})=>{
    const Base=window.EventSource, sockets=new Map();
    const now=()=> (performance.timeOrigin+performance.now())/1000;
    const emit=(socket,type,value)=>socket.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(value)}));
    window.EventSource=class extends EventTarget {
      constructor(url,options) {
        super();
        const path=new URL(url,location.href).pathname;
        if(path!==stream && path!==body) return new Base(url,options);
        sockets.set(path,this);this.readyState=1;
        // The producer sends its clock when the connection opens. Waiting for
        // the first test packet would charge the whole startup delay to its lease.
        const openedAt=now();
        queueMicrotask(()=>{
          if(this.readyState!==1) return;
          this.dispatchEvent(new Event('open'));
          if(path===body) emit(this,'body_clock',{server_ts:openedAt});
        });
      }
      close(){this.readyState=2;}
    };
    window.startAuthoredRadarBody=()=>{
      const track_id='authored-radar-person', association_revision=1, xy_m=[1.45,2.25];
      const scope={home:'den',content_revision:revision,mode:'rgb',run_id:'authored-radar',
        transform_id:'authored-transform',track_epoch:1};
      let seq=0,active=true;
      const publish=()=>{
        const camera=sockets.get(stream), depth=sockets.get(body);
        if(camera?.readyState!==1 || depth?.readyState!==1) return;
        const stamp=now();
        const timing={seq:++seq,capture_ts:stamp,expires_ts:stamp+(active?2:0)};
        emit(camera,'people',{...scope,...timing,schema:'den-live-people-1',site:'victoria',
          service_run_id:scope.run_id,camera_epoch:1,emitted_ts:stamp,
          perception_status:'fresh',presence:active?'present':'vacant',
          camera:{status:'ok'},health:{occupancy:{effective:active?'on':'off'}},
          tracks:active?[{state:'confirmed',position_basis:'stereo',association_status:'confident',current_obs_ids:['body'],
            track_id,association_revision,xy_m}]:[]});
        const frame={...scope,...timing,schema:'den-live-body-2',status:'ready',track_id,points,
          facing_deg:130,shoulder_midpoint_m:[1.45,2.25,1.48],pelvis_z_m:.84};
        emit(depth,'body_roster',{...scope,...timing,schema:'den-live-body-roster-1',
          people:active?[{status:'ready',track_id,association_revision,xy_m,frame}]:[]});
      };
      const timer=setInterval(publish,120);
      // A synchronous first packet would precede the clock if start runs in
      // the same task as a reconnect. The open microtask always runs first.
      queueMicrotask(publish);
      window.clearAuthoredRadarBody=()=>{active=false;setTimeout(()=>clearInterval(timer),700);};
    };
  },{stream:replay.runtime.stream,body:radarBodyPath,revision:scene.content_revision,points:radarFrame});
}

for(const [width,height] of [[1440,900],[390,844]]) {
  test('registered Den radar uses the tracked body and curved return at '+width,async()=>{
    await withDen('den-scan-measured-radar-'+width,async({page,tray,replay,checks,receipt})=>{
      await tray.getByRole('button',{name:'Close controls'}).click();
      await page.emulateMedia({reducedMotion:'no-preference'});
      await page.evaluate(()=>window.startAuthoredRadarBody());
      await page.waitForFunction(()=>HomeDenLiveView.graphBodies(window.__APT_ENGINE)?.length===1);
      const size=width===390?'phone':'desktop';
      const touch=size==='phone'?await page.context().newCDPSession(page):null;
      if(touch) await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
      const returnAt=async p=>(await page.waitForFunction(p=>{
        const engine=window.__APT_ENGINE, tree=engine.apartmentRoot, u=engine.denSwellUniforms;
        const wave=tree.getObjectByName('den-air-echo-0');
        if(!(wave?.visible && wave.userData.progress>=p)) return false;
        const contact=u.uSwellEcho0.value;
        return {position:wave.position.toArray(),origin:u.uSwellAirFace.value.toArray().slice(0,3),
          contact:contact.toArray(),secondary:u.uSwellRadii.value.y,depth:wave.material.depthTest,
          curved:wave.geometry.getAttribute('position').array.some((value,i)=>i%3===2 && value<-.5)};
      },p)).jsonValue();
      try {
        const sensor=page.locator(touch?sceneSelectors.pro:sceneSelectors.switch);
        if(touch) {
          await sensor.click({trial:true});
          const b=await sensor.boundingBox();
          const point={x:b.x+b.width/2,y:b.y+b.height/2};
          await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
          await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        } else await sensor.hover();
        await sensor.locator('small').filter({hasText:'Illustrative pulse'}).waitFor();
        if(process.env.DEN_RADAR_CAPTURE==='1') {
          await page.waitForFunction(()=>{
            const e=window.__APT_ENGINE, u=e.denSwellUniforms, p=HomeDenLiveView.scanSwellContact(e);
            const origin=u.uSwellOrigin.value;
            return origin.w>0 && p && u.uSwellRadii.value.x>=Math.hypot(p.x-origin.x,p.y-origin.y,p.z-origin.z);
          });
          await page.screenshot({path:receipt.run+'/blue-contact.png'});
        }
        const first=await returnAt(.12), later=await returnAt(.62);
        if(process.env.DEN_RADAR_CAPTURE==='1') await page.screenshot({path:receipt.run+'/amber-return.png'});
        const distance=sample=>Math.hypot(...sample.position.map((axis,i)=>axis-sample.origin[i]));
        assert.ok(first.depth && first.curved && first.contact[0]>.9 && first.contact[0]<2);
        assert.ok(distance(later)<distance(first)-.25,'the curved crest moves toward the inspecting sensor');
        if(touch) assert.equal(later.secondary,-10,'a phone tap produces one outgoing wave');
        await page.evaluate(()=>window.clearAuthoredRadarBody());
        await page.waitForFunction(()=>{
          const e=window.__APT_ENGINE;
          return !HomeDenLiveView.graphBodies(e)?.length && !e.apartmentRoot.getObjectByName('den-air-echo-0')?.visible;
        });
        checks.push({stage:'measured_air_return',size,first,later});
        assert.deepEqual(replay.commands,[]);
      } finally {await touch?.detach();}
    },{width,height,scene:true,body:radarBodyPath,beforeOpen:installRadarBody});
  });
}

test('registered Virtual edits survive coordinator playback, and the guarded lens uses the current room',async()=>{
  await withDen('den-registered-marks',async({page,tray,replay})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    await page.waitForFunction(()=>window.HomeDenLabelsView?.status().load==='ok',null,{timeout:20000});
    for(const selector of Object.values(sceneSelectors)) await page.locator(selector).waitFor({state:'visible',timeout:20000});
    const before=replay.commands.length;
    await page.locator('.den-mode [data-value="virtual"]').click();
    const hub=page.getByRole('button',{name:'04 Rear left, modeled fixture',exact:true});
    await hub.focus();await hub.press('Enter');
    const scan=page.locator('[data-virtual-fixture][data-editing=true]'),panel=scan.locator('[data-virtual-panel]');
    await panel.waitFor();assert.equal(await tray.isVisible(),false);
    const id=await scan.getAttribute('data-virtual-fixture');
    const read=()=>page.evaluate(id=>window.__APT_ENGINE.overlay.virtualFixtureLayoutDescriptor(id),id);
    const firstZone=await scan.getAttribute('data-family');
    await hub.press('ArrowRight');
    const number=Number((await scan.getAttribute('data-family')).slice(1));
    assert.equal(number,Number(firstZone.slice(1))%6+1);
    const level=async()=>{const z=(await read()).state.radials.find(z=>z.number===number);return Math.round(100*(z.on?z.brightness:0));};
    const original=await level(),key=original>=95?'ArrowDown':'ArrowUp';
    const changed=original+(key==='ArrowUp'?5:-5);
    await page.keyboard.down(key);assert.equal(await level(),original);
    await page.keyboard.press('Escape');await page.keyboard.up(key);assert.equal(await level(),original);
    await hub.press(key);assert.equal(await level(),changed);
    await scan.getByRole('button',{name:'Undo',exact:true}).click();assert.equal(await level(),original);
    await hub.focus();await hub.press('Control+Shift+z');assert.equal(await level(),changed);
    await panel.getByRole('button',{name:/Down, fixed/i}).click();
    const pool=scan.locator('.ds-virtual-pool');
    await page.waitForFunction(()=>document.querySelector('[data-editing=true] .ds-virtual-pool')?.getAttribute('d')?.length>1);
    const fixed=await pool.getAttribute('d');
    assert.equal(await scan.locator('.ds-virtual-target,.ds-virtual-ray').count(),0);
    const downChannels=(await read()).state;
    await hub.press('ArrowLeft');await hub.press('ArrowRight');
    assert.deepEqual((await read()).state,downChannels,'direction keys cannot move the fixed downlight');
    await hub.press('Home');
    await scan.getByText('Down · off',{exact:true}).waitFor();
    assert.equal(await pool.getAttribute('d'),fixed,'the positioning guide stays fixed even at zero');
    await hub.press('Control+z');
    await panel.getByRole('button',{name:/Spot, aimable spotlight/i}).click();
    const target=scan.getByRole('button',{name:'Spot aim, drag to move'});await target.focus();
    await hub.press('End');await target.focus();
    await page.waitForFunction(()=>document.querySelector('[data-editing=true] .ds-virtual-pool')?.getAttribute('d')?.length>1);
    const prior=(await read()).target;
    const start=await target.evaluate(el=>[el.style.getPropertyValue('--cx'),el.style.getPropertyValue('--cy')]);
    const parked=await pool.getAttribute('d');
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction(([x,y])=>{
      const pos=document.querySelector('[data-editing=true] .ds-virtual-target')?.style;
      return pos && (pos.getPropertyValue('--cx')!==x || pos.getPropertyValue('--cy')!==y);
    },start);
    assert.deepEqual((await read()).target,prior);
    const proposed=await pool.getAttribute('d');
    assert.notEqual(proposed,parked,'the outline previews the new surface before the model lands');
    await page.keyboard.press('Escape');await page.keyboard.up('ArrowRight');
    assert.deepEqual((await read()).target,prior);
    assert.equal(await pool.getAttribute('d'),parked,'cancel restores the previous footprint');
    await page.keyboard.down('ArrowRight');
    await page.keyboard.up('ArrowRight');
    const aimed=(await read()).target;assert.ok(aimed && aimed.normal[2]>.65);
    assert.equal(await pool.getAttribute('d'),proposed,'release lands the proposed footprint');
    // The room fits its active editor and authored scan. Pick empty space from
    // the current displayed surface instead of assuming a fixed desktop pixel missed.
    const empty=await page.evaluate(()=>{
      const e=window.__APT_ENGINE, box=e.renderer.domElement.getBoundingClientRect();
      for(let y=box.top+100;y<box.bottom-60;y+=24) for(const x of [box.left+28,box.right-28]) {
        if(!e.displaySurfaceHit(x,y))return {x,y};
      }
      return null;
    });
    assert.ok(empty,'the registered display has empty space beside the room');
    await target.hover();
    await page.mouse.down();
    await page.mouse.move(empty.x,empty.y,{steps:4});
    const outside=scan.getByText('Outside the den',{exact:true});
    await outside.waitFor();
    const guideCrossesLabel=await outside.evaluate(label=>{
      const ray=label.parentElement.querySelector('.ds-virtual-ray');
      const toViewport=d=>ray.getPointAtLength(d).matrixTransform(ray.getScreenCTM());
      return HomeDS.denScanFixtureGeometry.segmentHits(toViewport(0),toViewport(ray.getTotalLength()),label.getBoundingClientRect(),2);
    });
    assert.equal(guideCrossesLabel,false,'the invalid guide clears its warning label');
    await page.mouse.move(3,3,{steps:4});
    await page.waitForFunction(()=>{
      const r=document.querySelector('[data-editing=true] .ds-virtual-target')?.getBoundingClientRect();
      return r&&Math.hypot(r.x+r.width/2-3,r.y+r.height/2-3)<2;
    });
    assert.equal(await pool.getAttribute('d'),'','outside the room has no candidate receiving surface');
    await page.mouse.up();assert.deepEqual((await read()).target,aimed);
    await scan.getByRole('button',{name:'Undo',exact:true}).click();
    assert.deepEqual((await read()).target,prior);
    await hub.focus();await hub.press('Control+Shift+z');assert.deepEqual((await read()).target,aimed);
    await page.keyboard.down('Shift');await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('Shift');
    const next=(await read()).target;
    assert.ok(Math.abs(Math.hypot(...next.point.map((v,i)=>v-aimed.point[i]))-.25)<.02);
    await page.getByRole('button',{name:'Controls',exact:true}).click();
    const detail=tray.locator('[data-virtual-detail]');await detail.waitFor();
    assert.equal(await detail.getAttribute('data-fixture-id'),id);
    assert.equal(await detail.getByRole('button',{name:/Spot, aimable spotlight/i}).getAttribute('aria-pressed'),'true');
    await detail.getByRole('button',{name:'Undo',exact:true}).click();assert.deepEqual((await read()).target,aimed);
    // History returns to the editor where the nudge began. Reopen the tray and
    // verify that its Redo reaches the same shared history and landed point.
    await tray.waitFor({state:'hidden'});
    await panel.waitFor();
    await page.getByRole('button',{name:'Controls',exact:true}).click();
    await detail.waitFor();
    await detail.getByRole('button',{name:'Redo',exact:true}).click();assert.deepEqual((await read()).target,next);
    await tray.waitFor({state:'hidden'});
    // Exercise the same native presentation sink as the local coordinator stream.
    // Playback keeps its baseline current while the owner edits the isolated model.
    const saved=await read();
    const played=await page.evaluate(id=>{
      const overlay=window.__APT_ENGINE.overlay,scope=overlay.coordinatorSpotScope();
      const commands=scope.fixture_ids.map(fixture_id=>({fixture_id,on:true,level:.38,cct_k:3100,pan_deg:0,tilt_deg:40}));
      const applied=overlay.applyCoordinatorSpots(commands,scope.generation,{ambient:{level:.27,cct_k:3500}});
      const {radials,spotlight}=overlay.virtualFixtureInteractionDescriptor(id).state;
      return {applied,radial:radials[0].brightness,spot:spotlight.brightness,holds:overlay.virtualFixtureHandHolds().length};
    },id);
    assert.deepEqual(played,{applied:true,radial:.27,spot:.38,holds:0});
    assert.deepEqual(await read(),saved);
    await hub.focus();
    await page.locator('.den-mode [data-value="installed"]').click();
    await page.locator('[data-virtual-fixture]').first().waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(id=>{
      const overlay=window.__APT_ENGINE.overlay,d=overlay.virtualFixtureInteractionDescriptor(id);
      return {layout:overlay.virtualFixtureLayoutDescriptor(id),spot:d.state.spotlight.brightness,radial:d.state.radials[0].color_temp_kelvin};
    },id),{layout:null,spot:.38,radial:3500});
    const pro=page.locator(sceneSelectors.pro);
    await pro.focus();await page.keyboard.press('Enter');
    await pro.locator('small').filter({hasText:'Illustrative pulse'}).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await pro.getAttribute('aria-pressed'),'false');
    const beforeCamera=await page.evaluate(()=>window.__APT_ENGINE.camera.position.toArray());
    await page.locator(sceneSelectors.lens).focus();await page.keyboard.press('Enter');
    const cameraView=page.getByRole('region',{name:'OAK-D Pro camera view'});
    await cameraView.waitFor();
    await page.waitForFunction(()=>document.activeElement?.textContent.includes('Return to room'));
    assert.equal(await page.evaluate(()=>window.__APT_ENGINE.rig.inCameraPose()),false);
    assert.deepEqual(await page.evaluate(()=>window.__APT_ENGINE.camera.position.toArray()),beforeCamera);
    await page.keyboard.press('Escape');await cameraView.waitFor({state:'detached'});
    await page.waitForFunction(()=>document.activeElement?.matches('[data-scan-mark=lens]'));
    assert.equal(replay.commands.length,before);
    const labels=await page.evaluate(()=>({
      wrong:window.HomeDenLabelsView.registeredLabels({siteId:'victoria',contentRevision:'another-scan'}),
      verified:window.HomeDenLabelsView.registeredLabels(window.__APT_ENGINE).map(label=>label.id)}));
    assert.deepEqual(labels.wrong,[]);
    assert.equal(labels.verified.length,3);
  },{width:1440,height:900,scene:true,coordinatorPlayback:true});
});
