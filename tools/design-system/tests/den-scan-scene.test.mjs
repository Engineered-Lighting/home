import assert from 'node:assert/strict';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';
import {sceneSelectors} from '../tray-proof/scene-replay.mjs';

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
