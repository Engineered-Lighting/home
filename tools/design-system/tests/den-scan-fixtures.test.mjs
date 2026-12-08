import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {APP_SRC,loadBabel,loadPrecompiledRuntime,compileJsx} from '../../lib/precompiled-jsx.mjs';
import {withDen} from '../tray-proof/app-shell.mjs';

test('Installed paints registered lights on the room, restores Virtual picks, and clears stale illumination on disconnect',async()=>{
  await withDen('den-installed-scene-light',async({page,tray,replay})=>{
    const fixtures=page.locator('.ds-scan-fixture[data-mode=installed]');
    const ambient=()=>page.evaluate(()=>window.__APT_ENGINE.pointsMaterial.uniforms.uDenScanBase.value.toArray());
    await page.waitForFunction(()=>window.__APT_ENGINE?.pointsMaterial.uniforms.uDenBulbs.value.every(p=>p.w>0));
    assert.deepEqual(await ambient(),[-1,-1,-1],'Installed keeps its own scan exposure');
    assert.deepEqual(await page.evaluate(()=>{const rig=window.__APT_ENGINE.rig;
      return [rig.azimuthIndex(),rig.elevationIndex(),rig.zoomIndex()];}),[1,0,1]);
    const registered=await page.evaluate(()=>{
      const {pointsMaterial,overlay,renderer}=window.__APT_ENGINE;
      const u=pointsMaterial.uniforms, models=overlay.virtualFixturesReadback().fixtures;
      return {dim:u.uDenDim.value,lights:u.uDenBulbs.value.map(p=>p.toArray()),
        fixtureIds:models.map(f=>f.fixture_id),
        anchors:models.map(f=>overlay.virtualFixtureInteractionDescriptor(f.fixture_id).display_anchor_m),
        colors:u.uDenColors.value.map(c=>c.getHexString()),
        visible:overlay.virtualFixturesGroup.visible,picks:overlay.virtualFixturePickObjects().length,
        bodies:models.map(f=>overlay.markersById.get(f.mount_id)?.body.visible),
        spot:overlay.scanSpotReceiver(),spotGain:u.uDenSpot.value.w,
        registeredSpot:models.find(f=>f.mount_id==='victoria-den-mount-03').state.spotlight,
        shaderErrors:renderer.info.programs.filter(p=>p.diagnostics?.runnable===false).length};
    });
    assert.equal(registered.dim,.6);assert.equal(registered.visible,false);assert.equal(registered.picks,0);
    assert.equal(registered.shaderErrors,0);assert.deepEqual(registered.bodies,[false,false,false,false]);
    assert.ok(registered.spot?.origin.every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(...registered.spot.direction)-1)<1e-6);
    assert.equal(registered.spot.level,registered.registeredSpot.brightness);
    assert.ok(Math.abs(registered.spotGain-registered.spot.level*1.6*1.92)<1e-6);
    for(const [i,[x,y,z,w]] of registered.lights.entries()){
      const [ax,ay,az]=registered.anchors[i];
      assert.deepEqual([x,y,z],[ax,ay,az-.1]);
      assert.ok(Math.abs(w-.85*2.4*replay.lights[i].brightness_pct/100)<1e-6);
      assert.equal(registered.colors[i],'ffe3be');
    }
    assert.equal(await fixtures.locator('.ds-scan-pool').count(),0);
    assert.equal(await fixtures.locator('.ds-scan-glow').count(),4);
    const glyph=await fixtures.first().locator('.ds-scan-glyph').boundingBox();
    assert.deepEqual([glyph.width,glyph.height],[9,13]);
    assert.ok(Number.isInteger(glyph.x) && Number.isInteger(glyph.y));
    await tray.getByRole('button',{name:'Close controls'}).click();
    await page.locator('.den-mode [data-value=virtual]').click();
    await page.waitForFunction(()=>window.__APT_ENGINE.overlay.virtualFixturesGroup.visible &&
      window.__APT_ENGINE.overlay.virtualFixturePickObjects().length>=4);
    const virtualMarks=page.locator('.ds-scan-fixture[data-mode=virtual],.ds-virtual-scan[data-virtual-fixture]');
    assert.deepEqual(await ambient(),[.48,.49,.50],'entering Virtual selects Graphite');
    assert.equal(registered.fixtureIds.length,4);
    for(const id of registered.fixtureIds) {
      await page.locator('[data-scan-id="'+id+'"] [data-den-scan-device]').waitFor({state:'attached'});
    }
    assert.deepEqual(await virtualMarks.evaluateAll(elements=>elements.map(el=>el.dataset.scanId).sort()),registered.fixtureIds.toSorted());
    await page.locator('.den-mode [data-value=installed]').click();
    await page.setViewportSize({width:390,height:844});
    await page.waitForFunction(()=>window.__APT_ENGINE.pointsMaterial.uniforms.uDenDim.value===.45);
    assert.deepEqual(await ambient(),[-1,-1,-1],'leaving Virtual restores Installed on phone');
    const lightLayer=page.getByRole('checkbox',{name:'Lighting',exact:true});
    await page.getByRole('button',{name:'View',exact:true}).click();
    const modelLayer=page.getByRole('checkbox',{name:'Show virtual spotlights in 3D'});
    await modelLayer.click();
    await page.waitForFunction(()=>window.__APT_ENGINE.overlay.scanSpotReceiver()===null &&
      window.__APT_ENGINE.pointsMaterial.uniforms.uDenSpot.value.w===0);
    assert.equal(await fixtures.locator('.ds-scan-glow').count(),4);
    await modelLayer.click();
    await page.waitForFunction(()=>window.__APT_ENGINE.pointsMaterial.uniforms.uDenSpot.value.w>0);
    await lightLayer.click();
    await page.waitForFunction(()=>window.__APT_ENGINE.pointsMaterial.uniforms.uDenDim.value===0);
    assert.equal(await fixtures.locator('.ds-scan-glow').count(),0);
    assert.equal(await fixtures.locator('.ds-scan-pool').count(),0);
    await lightLayer.click();await page.keyboard.press('Escape');
    await page.waitForFunction(()=>window.__APT_ENGINE.pointsMaterial.uniforms.uDenBulbs.value.every(p=>p.w>0));
    // The installed receiver can stop reporting while the room coordinator and scan stay online.
    const last=await page.evaluate(async url=>(await fetch(url)).json(),replay.runtime.installedControl);
    const stale={...last,available:false,reason:'fresh_receiver_required',targets:last.targets.map(row=>({...row,
      verified:false,available:false,reason:'verified_readbacks_required',channels:[],on:null,
      brightness_pct:null,kelvin:null,min_kelvin:null,max_kelvin:null}))};
    const installedRoute='**/coordinator/installed-control';
    const expiredReceiver=route=>{
      assert.equal(route.request().method(),'GET');
      return route.fulfill({json:stale});
    };
    await page.route(installedRoute,expiredReceiver);
    await page.evaluate(()=>window.HomeDS.DenScanBus.get().fixtures.refresh());
    await page.waitForFunction(()=>{
      const scan=window.HomeDS.DenScanBus.get(), uniforms=window.__APT_ENGINE.pointsMaterial.uniforms;
      return !scan.offline && scan.fixtures.connection==='offline' && uniforms.uDenDim.value===.45 &&
        uniforms.uDenBulbs.value.length===4 && uniforms.uDenBulbs.value.every(p=>p.w===0) && uniforms.uDenSpot.value.w===0;
    });
    assert.equal(await fixtures.locator('input[aria-disabled=true]').count(),4);
    assert.equal(await fixtures.locator('.ds-scan-glow').count(),0);
    await page.unroute(installedRoute,expiredReceiver);
    await page.evaluate(()=>window.HomeDS.DenScanBus.get().fixtures.refresh());
    await page.waitForFunction(()=>{
      const scan=window.HomeDS.DenScanBus.get(), uniforms=window.__APT_ENGINE.pointsMaterial.uniforms;
      return !scan.offline && scan.fixtures.connection==='online' && uniforms.uDenDim.value===.45 &&
        uniforms.uDenBulbs.value.every(p=>p.w>0) && uniforms.uDenSpot.value.w>0;
    });
    assert.equal(await fixtures.locator('input[aria-disabled=true]').count(),0);
    replay.setOffline(true);await page.evaluate(()=>window.HomeDS.DenScanBus.get().fixtures.refresh());
    await page.waitForFunction(()=>window.HomeDS.DenScanBus.get().offline && window.__APT_ENGINE.pointsMaterial.uniforms.uDenDim.value===0 &&
      window.__APT_ENGINE.pointsMaterial.uniforms.uDenBulbs.value.every(p=>p.w===0));
    assert.equal(await fixtures.count(),4);assert.equal(await fixtures.locator('.ds-scan-glow').count(),0);
    assert.equal(await page.evaluate(()=>window.__APT_ENGINE.pointsMaterial.uniforms.uDenSpot.value.w),0);
    assert.equal(await fixtures.locator('input[aria-disabled=true]').count(),4);
    assert.equal(await fixtures.locator('.ds-scan-ring:visible').count(),0);
    assert.equal(replay.commands.length,0);
  },{width:1440,height:900,scene:true});
});

test('registered fixture geometry preserves the tilted projection, identity and phone receipt targets',async()=>{
  const source=await readFile(new URL('../../../app/src/design-system/den-scan-fixtures.jsx',import.meta.url),'utf8');
  const runtime=loadPrecompiledRuntime(),babel=loadBabel(APP_SRC,runtime);
  const context={React:{},window:{HomeDS:{}}};
  vm.runInNewContext(compileJsx(babel,runtime,'den-scan-fixtures.jsx',source).code,context);
  const {plane,fixtureKey,ringShape,placeScanLabel}=context.window.HomeDS.denScanFixtureGeometry;
  const anchor=[1,2,2.4],z=2.28;
  const projection=([x,y,z])=>({x:(600+120*x+30*y)/(1+.08*y),y:(340+16*x+89*y-110*z)/(1+.08*y)});
  const metric=plane(projection,anchor,z),center=metric.screen(0,0);
  for(const [u,v] of [[0,0],[.87,-.54],[-1.2,1.1],[.14,.14]]){
    const actual=projection([anchor[0]+u,anchor[1]+v,z]),p=metric.screen(u,v),ground=metric.local(p.x,p.y);
    assert.ok(Math.hypot(p.x-actual.x,p.y-actual.y)<1e-8);
    assert.ok(Math.hypot(ground.x-u,ground.y-v)<1e-8);
  }
  assert.equal(ringShape(metric,.01,center,6.5).outline,true);
  assert.equal(ringShape(metric,1.2,center,6.5).outline,false);
  const clipped=p=>{const projected=projection(p);return projected.x<=center.x+.05 ? projected : null;};
  const edge=plane(clipped,anchor,z);
  assert.ok(Math.abs(edge.screen(-.9,.1).x-projection([anchor[0]-.9,anchor[1]+.1,z]).x)<1e-8);
  assert.equal(fixtureKey('victoria-den-proposed-fixture-01','installed'),null);
  assert.equal(fixtureKey('victoria-den-proposed-fixture-01','installed','victoria-den-mount-01'),'victoria-den-mount-01');
  assert.equal(fixtureKey('echo-den-mount-03-virtual-fixture','installed'),null);

  // The compact editor blocks the space above Rear right. A nearby bulb and
  // sensor block the centered Undo below it, leaving a safe slot to the left.
  const receipt=placeScanLabel({
    anchor:{x:189,y:254,left:141,right:237,top:231,bottom:278},
    safe:{left:12,right:378,top:125,bottom:792},
    blocks:[{left:67,right:323,top:129,bottom:226}],
    targets:[{x:62,y:306,radius:22},{x:271,y:310,radius:22},{x:277,y:312,radius:18},
      {x:193,y:378,radius:22},{x:299,y:361,radius:18}],
    lines:[[{x:146,y:269},{x:232,y:269}]],priority:3,coarse:true,statusOnly:true,
    measure:{id:16,name:58,words:72,action:22,glyph:'check'},
  });
  assert.equal(receipt?.form,'status');
  assert.equal(receipt.side,'below');
  assert.equal(receipt.hit.right-receipt.hit.left,44);
  assert.equal(receipt.hit.bottom-receipt.hit.top,44);
  assert.ok(receipt.hit.right < 271-22);

  // Crossing a subpixel boundary during a ring redraw must not reject a
  // mathematically full-size hit and restart the hidden receipt's settle time.
  for(const bottom of [478.8450869789188,478.8450869978851]) {
    const projected=placeScanLabel({
      anchor:{x:195,y:442,left:132,right:258,top:408,bottom},
      safe:{left:12,right:378,top:68,bottom:832},blocks:[],
      targets:[{x:53,y:362,radius:22},{x:299,y:384,radius:22}],lines:[],
      priority:3,coarse:true,statusOnly:false,
      measure:{id:15,name:53,words:84,action:30,wordStart:-12,glyph:'check'},
    });
    assert.ok(projected?.hit);
    assert.ok(Math.abs(projected.hit.bottom-projected.hit.top-44)<1e-9);
  }
});

test('mounted room controls select, preview, cancel, send, recover focus, and retry only the originating socket',async()=>{
  await withDen('den-scan-fixture-input',async({page,tray,replay})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    const slider=page.getByRole('slider',{name:'03 Rear right',exact:true});
    const fixture=page.locator('.ds-scan-fixture[data-scan-id="victoria-den-mount-03"]');
    const line=fixture.locator('.ds-scan-label-sub'),socket=replay.lights[2].id;
    await slider.focus();
    assert.equal(await page.locator('.ds-den-tray[data-open=true]').count(),0);
    const initial=replay.commands.length;
    // A confirmed or failed receipt can render before its authoritative
    // readback refresh releases the fixture store for the next owner action.
    async function waitForNextAction(level) {
      await page.waitForFunction(({socket,level})=>{
        const fixtures=window.HomeDS.DenScanBus.get().fixtures;
        return !fixtures.busy && fixtures.byId(socket)?.brightness===level;
      },{socket,level});
    }
    async function changeMappingWhileHeld(input,key) {
      await input.focus();await page.keyboard.down(key);
      replay.map.revision++;
      await page.evaluate(()=>HomeDS.DenScanBus.get().fixtures.refresh());
      // The periodic read may supersede this explicit refresh. Wait for the
      // replacement mapping to reach the widget before releasing the held key.
      await page.waitForFunction(({socket,revision})=>
        window.HomeDS.DenScanBus.get().fixtures.captureGesture(socket)?.fence.mapping_revision===revision,
        {socket,revision:String(replay.map.revision)});
      await page.keyboard.up(key);
    }
    await changeMappingWhileHeld(slider,'ArrowUp');
    assert.equal(replay.commands.length,initial);
    // A mapping change can replace the focused mark. Start the next gesture
    // deliberately on the control rendered for the newly reported identity.
    await slider.focus();
    await page.keyboard.down('ArrowUp');await line.getByText('40 → 45%').waitFor();
    assert.equal(replay.commands.length,initial);
    await page.keyboard.press('Escape');await page.keyboard.up('ArrowUp');
    assert.equal(replay.commands.length,initial);
    await slider.press('ArrowUp');await line.getByText('Confirmed 45%').waitFor();
    assert.equal(replay.commands.at(-1).target,socket);
    await waitForNextAction(45);
    await fixture.getByRole('button',{name:'Undo Rear right'}).click();
    await line.getByText('Restored 40%').waitFor();
    assert.equal(await slider.evaluate(el=>document.activeElement===el),true);
    await waitForNextAction(40);
    replay.failures.add(socket);
    await slider.focus();await page.keyboard.down('ArrowUp');
    await line.getByText('40 → 45%').waitFor();await page.keyboard.up('ArrowUp');
    const retry=fixture.getByRole('button',{name:'Try again Rear right'});
    await retry.waitFor();assert.equal(replay.lights[2].brightness_pct,40);
    await waitForNextAction(40);
    replay.failures.delete(socket);await retry.click();await line.getByText('Confirmed 45%').waitFor();
    assert.equal(await slider.evaluate(el=>document.activeElement===el),true);
    const stage=page.locator('[data-den-scan-room]');
    await stage.focus();await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'01 Front left');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await stage.evaluate(el=>el===document.activeElement),true);
    await stage.focus();await page.keyboard.press('n');
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'01 Front left');
    await page.keyboard.press('n');assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'02 Front right');
    await page.keyboard.press('p');assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'01 Front left');
    await stage.focus();await page.keyboard.press('p');
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'OAK-D Pro');
    await page.getByRole('button',{name:'Controls',exact:true}).click();
    await tray.getByRole('tab',{name:'Controls'}).click();
    const trayRow=tray.locator('[data-fixture-id="'+socket+'"]');replay.failures.add(socket);
    const beforeHold=replay.commands.length;
    await changeMappingWhileHeld(trayRow.getByRole('slider',{name:'Brightness'}),'ArrowRight');
    assert.equal(replay.commands.length,beforeHold);
    await trayRow.getByRole('slider',{name:'Brightness'}).press('ArrowRight');
    await trayRow.getByRole('button',{name:/Try again/}).waitFor();assert.equal(await retry.count(),0);
    await tray.getByRole('button',{name:'Close controls'}).click();await retry.waitFor();
    await waitForNextAction(45);
    replay.failures.delete(socket);await retry.click();await line.getByText('Confirmed 46%').waitFor();
    assert.equal(await slider.evaluate(el=>document.activeElement===el),true);
    await page.setViewportSize({width:390,height:844});
    await page.waitForFunction(()=>document.querySelector('.ds-scan-fixture[data-size=phone] .ds-scan-mark')?.offsetWidth===44);
    const hit=await fixture.locator('.ds-scan-mark').boundingBox();
    assert.equal(hit.width,44);assert.equal(hit.height,44);
    await fixture.getByRole('button',{name:'Undo Rear right'}).waitFor();
    // On resize, the mark's CSS changes before the scene reprojects and lays out its receipt label.
    await page.waitForFunction(async id=>{
      const reachable=()=>{
        const el=document.querySelector('[data-scan-id="'+id+'"] [data-scan-receipt-action=undo]');
        if(!el)return false;
        const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
        return r.width>=44 && r.height>=44 && [[-21,0],[21,0],[0,-21],[0,21]].every(([dx,dy])=>
          el.contains(document.elementFromPoint(x+dx,y+dy)));
      };
      if(!reachable())return false;
      await new Promise(requestAnimationFrame);
      return reachable();
    },socket);
    assert.ok(replay.commands.every(c=>c.target===socket && c.channel==='brightness'));
  },{width:1440,height:900,scene:true});
});
