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

async function hoverProjectedRadar(page,sensor) {
  const selector=await sensor.getAttribute('data-scan-mark');
  // A projected glyph can still move by subpixels while a desktop pointer
  // remains inside it. Use the current screen center and check the real target
  // throughout the dwell instead of requiring identical frame rectangles.
  for(let attempt=0;attempt<6;attempt++) {
    const box=await page.waitForFunction(kind=>{
      const mark=document.querySelector('[data-scan-mark="'+kind+'"]');
      if(!mark || mark.hidden)return null;
      const rect=mark.getBoundingClientRect(), x=rect.x+rect.width/2, y=rect.y+rect.height/2;
      return mark.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    },selector);
    const point=await box.jsonValue();
    await box.dispose();
    await page.mouse.move(point.x,point.y);
    const held=await sensor.evaluate((mark,point)=>new Promise(resolve=>{
      const deadline=performance.now()+260;
      function measure(now) {
        if(!mark.matches(':hover') || !mark.contains(document.elementFromPoint(point.x,point.y)))return resolve(false);
        if(now>=deadline)return resolve(true);
        requestAnimationFrame(measure);
      }
      requestAnimationFrame(measure);
    }),point);
    if(held)return;
  }
  assert.fail('Pointer could not stay on the projected '+selector+' radar for its hover dwell');
}

function watchPulse(page) {
  return page.waitForFunction(()=>{
    const engine=window.__APT_ENGINE, root=engine.apartmentRoot, u=engine.denSwellUniforms;
    const fallback=root.getObjectByName('Illustrative pulse');
    const swell=u.uSwellOrigin.value.w>0 && u.uSwellRadii.value.x>.10 && u.uSwellGains.value.x>.02;
    if(!swell && !fallback?.visible)return false;
    const arrows=['den-pro-facing','den-pro-facing-occluded'].filter(name=>{
      const object=root.getObjectByName(name);
      for(let node=object;node;node=node.parent) if(!node.visible)return false;
      return !!object;
    });
    return {swell,fallback:!!fallback?.visible,arrows,origin:u.uSwellOrigin.value.toArray().slice(0,3),
      emitsOnce:u.uSwellRadii.value.y===-10,hasReturn:!!root.getObjectByName('den-air-echo-0')?.visible};
  }).then(value=>value.jsonValue());
}

function watchReturn(page, progress) {
  return page.waitForFunction(progress=>{
    const engine=window.__APT_ENGINE, root=engine.apartmentRoot, u=engine.denSwellUniforms;
    const wave=root.getObjectByName('den-air-echo-0');
    if(!(wave?.visible && wave.userData.progress>=progress))return false;
    return {position:wave.position.toArray(),face:u.uSwellAirFace.value.toArray().slice(0,3),
      contact:u.uSwellEcho0.value.toArray(),secondary:u.uSwellRadii.value.y,depth:wave.material.depthTest,
      curved:wave.geometry.getAttribute('position').array.some((value,i)=>i%3===2 && value<-.5)};
  },progress).then(value=>value.jsonValue());
}

for(const [width,height,mode] of [[1440,900,'installed'],[390,844,'virtual']]) {
  test('both registered Den radars share outgoing and curved return waves at '+width,async()=>{
    await withDen('den-scan-measured-radar-'+width,async({page,tray,replay,scene,checks,receipt})=>{
      await tray.getByRole('button',{name:'Close controls'}).click();
      if(mode==='virtual')await page.locator('.den-mode [data-value="virtual"]').click();
      await page.emulateMedia({reducedMotion:'no-preference'});
      const size=width===390?'phone':'desktop';
      const touch=size==='phone'?await page.context().newCDPSession(page):null;
      if(touch)await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
      const sources=['switch','pro'].map(kind=>({kind,sensor:page.locator(sceneSelectors[kind])}));
      const engage=async sensor=>{
        if(touch) {
          await sensor.click({trial:true});
          const box=await sensor.boundingBox();
          const point={x:box.x+box.width/2,y:box.y+box.height/2};
          await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
          await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        } else await hoverProjectedRadar(page,sensor);
      };
      const inspect=async sensor=>{
        await engage(sensor);
        await sensor.locator('small').filter({hasText:'Illustrative pulse'}).waitFor();
      };
      const stop=async()=>{
        await page.keyboard.press('Escape');
        if(!touch)await page.mouse.move(5,height/2);
        await page.waitForFunction(()=>{
          const engine=window.__APT_ENGINE;
          return engine.denSwellUniforms.uSwellOrigin.value.w===0 &&
            !engine.apartmentRoot.getObjectByName('den-air-echo-0')?.visible;
        });
      };
      const plate=scene.labels.find(label=>label.id==='l-den-inovelli-vzm32-sn-door-plate');
      assert.equal(plate.status,'suggested');
      assert.equal(plate.made_by,'system');
      const evidence=[];
      try {
        for(const {sensor} of sources)await sensor.waitFor({state:'visible'});
        assert.equal(await page.locator('[data-scan-label-id="l-den-unconfirmed-extra-sensor"]').count(),0);
        assert.deepEqual(await page.evaluate(()=>HomeDenLabelsView.registeredLabels(window.__APT_ENGINE).map(row=>row.id)),[
          'l-den-everything-presence-pro','l-oak-d-pro-optical-origin',
        ],'the mapped plate can illustrate a pulse without promoting general suggested labels');

        for(const {kind,sensor} of sources) {
          await inspect(sensor);
          const report=await watchPulse(page);
          const id=await sensor.getAttribute('data-scan-label-id');
          const label=scene.labels.find(row=>row.id===id);
          assert.ok(report.swell,kind+' uses the shared registered outgoing wave in an empty Den');
          assert.equal(report.fallback,false,kind+' does not layer the alternate shell over the sweep');
          assert.deepEqual(report.arrows,[],kind+' does not show the legacy facing arrow over the scan glyph');
          assert.deepEqual(report.origin,label.box.centre_m,kind+' emits from its own registered mount');
          assert.equal(report.hasReturn,false,'an empty Den does not produce an amber return');
          if(touch)assert.equal(report.emitsOnce,true,'one tap emits one outgoing wave');
          evidence.push({kind,empty:report});
          await stop();
        }
        await page.evaluate(()=>window.startAuthoredRadarBody());
        await page.waitForFunction(()=>HomeDenLiveView.graphBodies(window.__APT_ENGINE)?.length===1);

        for(const [index,{kind,sensor}] of sources.entries()) {
          await inspect(sensor);
          if(process.env.DEN_RADAR_CAPTURE==='1') {
            await page.waitForFunction(()=>{
              const engine=window.__APT_ENGINE, uniforms=engine.denSwellUniforms;
              const point=HomeDenLiveView.scanSwellContact(engine), origin=uniforms.uSwellOrigin.value;
              if(!point || origin.w===0)return false;
              const distance=Math.hypot(point.x-origin.x,point.y-origin.y,point.z-origin.z);
              return uniforms.uSwellRadii.value.toArray().some(radius=>Math.abs(radius-distance)<.12);
            });
            await page.screenshot({path:receipt.run+'/'+kind+'-blue-contact.png'});
          }
          const first=await watchReturn(page,.12), later=await watchReturn(page,.62);
          const distance=sample=>Math.hypot(...sample.position.map((axis,i)=>axis-sample.face[i]));
          assert.ok(first.depth && first.curved && first.contact[0]>.9 && first.contact[0]<2);
          assert.ok(distance(later)<distance(first)-.25,kind+' bends back toward the inspecting sensor');
          if(kind==='pro')assert.deepEqual(first.face,evidence[index].empty.origin);
          else assert.ok(Math.abs(Math.hypot(...first.face.map((axis,i)=>axis-evidence[index].empty.origin[i]))-.02)<.01);
          if(touch)assert.equal(later.secondary,-10,'a phone tap still has no second outgoing wave');
          evidence[index].return={first,later};
          if(process.env.DEN_RADAR_CAPTURE==='1')await page.screenshot({path:receipt.run+'/'+kind+'-amber-return.png'});
          if(index<sources.length-1)await stop();
        }
        await page.evaluate(()=>window.clearAuthoredRadarBody());
        await page.waitForFunction(()=>{
          const engine=window.__APT_ENGINE;
          return !HomeDenLiveView.graphBodies(engine)?.length &&
            !engine.apartmentRoot.getObjectByName('den-air-echo-0')?.visible;
        });
        checks.push({stage:'measured_air_return',size,mode,sources:evidence});
        if(!touch) {
          await stop();
          await page.route('**/api/apartment/v1/sites/victoria/**/registration',
            route=>route.fulfill({status:503,json:{error:'authored_registration_unavailable'}}));
          await page.evaluate(()=>window.__APT_ENGINE.overlay.setEquipmentRegistration(null));
          const {sensor}=sources[1];
          await engage(sensor);
          const description=await sensor.getAttribute('aria-describedby');
          await page.waitForFunction(id=>document.getElementById(id)?.textContent==='Pulse unavailable',description);
          const view=await page.evaluate(()=>{
            const engine=window.__APT_ENGINE, root=engine.apartmentRoot;
            return {registered:engine.getEquipmentCutawayRegistrationStatus().admitted,
              swell:engine.denSwellUniforms.uSwellOrigin.value.w>0,
              fallback:!!root.getObjectByName('Illustrative pulse')?.visible};
          });
          assert.deepEqual(view,{registered:false,swell:false,fallback:false});
          assert.equal(await sensor.getAttribute('aria-pressed'),'false');
          checks.push({stage:'unavailable_room_registration',...view});
        }
        assert.deepEqual(replay.commands,[]);
      } finally {await touch?.detach();}
    },{width,height,scene:{systemPlate:true},body:radarBodyPath,beforeOpen:installRadarBody});
  });
}

test('the registered blue radar sweep reaches the rendered Mesh while simulated lighting is on',async()=>{
  await withDen('den-lit-mesh-radar-pixels',async({page,tray,replay,receipt})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.getByRole('button',{name:'View',exact:true}).click();
    await page.getByRole('dialog',{name:'View',exact:true}).getByRole('button',{name:'Mesh',exact:true}).click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>{
      const engine=window.__APT_ENGINE;
      return engine.modes.mode==='mesh' && engine.modes.getMesh()?.visible && !engine.rig.isTweening();
    });
    await page.evaluate(async()=>{
      const engine=window.__APT_ENGINE;
      await engine.setLit(true);
      engine.setLitLook('eye');
    });
    await page.waitForFunction(()=>window.__APT_ENGINE.litState()?.active);

    const evidence=[];
    for (const kind of ['switch','pro']) {
      const sensor=page.locator(sceneSelectors[kind]);
      await hoverProjectedRadar(page,sensor);
      assert.equal((await watchPulse(page)).swell,true);
      const registered=await page.evaluate(()=>{
        const u=window.__APT_ENGINE.denSwellUniforms;
        return Object.fromEntries(Object.keys(u).filter(name=>/^uSwell(?:Origin|Floor|Wall\d|Gap\d)$/.test(name))
          .map(name=>[name,u[name].value.toArray()]));
      });
      await page.mouse.move(5,450);
      await page.keyboard.press('Escape');
      await page.waitForFunction(()=>window.__APT_ENGINE.denSwellUniforms.uSwellOrigin.value.w===0);
      const samples=await page.evaluate(registered=>{
        const e=window.__APT_ENGINE,u=e.denSwellUniforms;
        const keys=[...Object.keys(registered),'uSwellRadii','uSwellGains'];
        const saved=keys.map(name=>u[name].value.toArray());
        const canvas=document.createElement('canvas');canvas.width=500;canvas.height=313;
        const ctx=canvas.getContext('2d',{willReadFrequently:true});
        const render=()=>{
          e.renderer.render(e.scene,e.camera);
          ctx.clearRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(e.renderer.domElement,0,0,canvas.width,canvas.height);
          return ctx.getImageData(0,0,canvas.width,canvas.height).data;
        };
        try {
          const baseline=render();
          for(const [name,value] of Object.entries(registered))u[name].value.fromArray(value);
          u.uSwellRadii.value.set(1.8,2.6,-10,-10);u.uSwellGains.value.set(1,.8,0,0);
          const lit=render();
          let changed=0,blueShift=0;
          for(let i=0;i<lit.length;i+=4){
            const blueDelta=lit[i+2]-baseline[i+2];
            if(blueDelta>8 && blueDelta-(lit[i]-baseline[i])>10)changed++;
            blueShift=Math.max(blueShift,blueDelta-(lit[i]-baseline[i]));
          }
          return {changed,blueShift};
        } finally {keys.forEach((name,i)=>u[name].value.fromArray(saved[i]));}
      },registered);
      evidence.push({kind,...samples});
      receipt.litMeshRadarPixels=evidence;
      assert.ok(samples.changed>150 && samples.blueShift>16,JSON.stringify({kind,...samples}));
    }
    assert.deepEqual(replay.commands,[]);
  },{width:1440,height:900,scene:{systemPlate:true}});
});

test('both registered radars paint the blue crest on Installed and Virtual Cloud pixels',async()=>{
  await withDen('den-cloud-radar-pixels',async({page,tray,replay,receipt})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    await tray.waitFor({state:'hidden'});
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.getByRole('button',{name:'View',exact:true}).click();
    await page.getByRole('dialog',{name:'View',exact:true}).getByRole('button',{name:'Cloud',exact:true}).click();
    await page.keyboard.press('Escape');
    const evidence=[];
    for(const mode of ['Installed','Virtual']){
      await page.getByRole('button',{name:mode,exact:true}).click();
      await page.waitForFunction(installed=>{
        const engine=window.__APT_ENGINE;
        const copy=engine.scene.getObjectByName('apartment-points-xray')?.children[0];
        return engine.modes.mode==='points' && !engine.rig.isTweening() && copy &&
          (copy.material.defines.DEN_SCAN_LAYERS===1)===installed;
      },mode==='Installed');
      for(const kind of ['switch','pro']){
        await hoverProjectedRadar(page,page.locator(sceneSelectors[kind]));
        assert.equal((await watchPulse(page)).swell,true);
        const registered=await page.evaluate(()=>{
          const u=window.__APT_ENGINE.denSwellUniforms;
          return Object.fromEntries(Object.keys(u).filter(name=>/^uSwell(?:Origin|Floor|Wall\d|Gap\d)$/.test(name))
            .map(name=>[name,u[name].value.toArray()]));
        });
        await page.keyboard.press('Escape');
        await page.mouse.move(4,450);
        await page.waitForFunction(()=>window.__APT_ENGINE.denSwellUniforms.uSwellOrigin.value.w===0);
        const changed=await page.evaluate(async registered=>{
          const engine=window.__APT_ENGINE,u=engine.denSwellUniforms;
          const keys=[...Object.keys(registered),'uSwellRadii','uSwellGains'];
          const saved=keys.map(name=>u[name].value.toArray());
          const samples=[];
          try {
            const {pixels:rest}=await engine.captureFrame({scale:.6});
            for(const radius of [1.7,2.75,3.75,4.75]){
              // captureFrame draws synchronously once no camera pose needs settling.
              for(const [name,value] of Object.entries(registered))u[name].value.fromArray(value);
              u.uSwellRadii.value.set(radius,-10,-10,-10);u.uSwellGains.value.set(1,0,0,0);
              const {pixels}=await engine.captureFrame({scale:.6});
              let blue=0,peak=0;
              for(let i=0;i<rest.length;i+=4){
                const cast=colors=>colors[i+2]-.65*colors[i]-.35*colors[i+1];
                const shift=cast(pixels)-cast(rest);
                if(shift>10)blue++;
                peak=Math.max(peak,shift);
              }
              samples.push({radius,blue,peak});
            }
            return samples;
          } finally {keys.forEach((name,i)=>u[name].value.fromArray(saved[i]));}
        },registered);
        evidence.push({mode,kind,changed});
        receipt.cloudRadarPixels=evidence;
        assert.ok(changed.some(frame=>frame.blue>8 && frame.peak>13),JSON.stringify(evidence.at(-1)));
      }
    }
    assert.deepEqual(replay.commands,[]);
  },{width:1440,height:900,scene:{systemPlate:true}});
});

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
    const guide=scan.locator('.ds-virtual-geometry,.ds-virtual-pool-name,.ds-virtual-target');
    await hub.press('End');
    await page.waitForFunction(id=>{
      const down=window.__APT_ENGINE.overlay.virtualFixtureLayoutDescriptor(id)?.state.downward;
      return down?.on && down.brightness===1;
    },id);
    assert.equal(await guide.count(),0,'Down has no projected outline or aiming label');
    const downChannels=(await read()).state;
    await hub.press('ArrowLeft');await hub.press('ArrowRight');
    assert.deepEqual((await read()).state,downChannels,'direction keys cannot move the fixed downlight');
    await hub.press('Home');
    await page.waitForFunction(id=>window.__APT_ENGINE.overlay.virtualFixtureLayoutDescriptor(id)?.state.downward.on===false,id);
    assert.equal(await guide.count(),0,'Down Off leaves no guide on the receiving surface');
    await hub.press('Control+z');
    await page.waitForFunction(id=>window.__APT_ENGINE.overlay.virtualFixtureLayoutDescriptor(id)?.state.downward.on===true,id);
    assert.deepEqual((await read()).state.downward,downChannels.downward);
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
