import assert from 'node:assert/strict';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';

test('Presence Pro inspection uses the local room, releases cleanly, and stays truthful when surfaces are unavailable',async()=>{
  await withDen('den-sensor-inspection',async({page,tray,replay})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    const pro=page.getByRole('button',{name:'Presence Pro',exact:true});
    const lens=page.getByRole('button',{name:'OAK-D Pro',exact:true});
    const scan=page.getByRole('group',{name:'Den scan',exact:true});
    await pro.waitFor();
    await page.waitForFunction(()=>window.__APT_ENGINE?.rig?.state && !window.__APT_ENGINE.rig.isTweening?.());
    // Closing the tray refits the room. Sample the registered mark after that
    // camera move so a stationary pointer stays on the same wall sensor.
    async function settledMark(){
      let before=null,still=0;
      for(let i=0;i<120;i++){
        const r=await pro.boundingBox();
        if(r && before && Math.hypot(r.x-before.x,r.y-before.y)<.05)still++;else still=0;
        if(still>=5)return;
        before=r;await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
      }
      assert.fail('projected sensor did not settle');
    }
    await settledMark();
    const brackets=()=>pro.locator('[data-part=brackets]').evaluateAll(async paths=>{
      await Promise.all(paths.flatMap(path=>path.getAnimations().map(a=>a.finished)));
      return paths.map(path=>[getComputedStyle(path).stroke,getComputedStyle(path).strokeWidth]);
    });
    const layer=page.locator('.den-scene-marks');
    const installedInk=[['rgba(0, 0, 0, 0.6)','3.5px'],['rgb(161, 161, 161)','1.5px']];
    assert.deepEqual(await brackets(),installedInk);
    await page.locator('.den-mode [data-value=virtual]').click();
    await layer.and(page.locator('[data-mode=virtual]')).waitFor();
    assert.deepEqual(await brackets(),[['rgba(0, 0, 0, 0.94)','4.5px'],['rgb(222, 222, 222)','1.5px']]);
    const sensorId=await pro.getAttribute('data-scan-label-id');
    await page.waitForFunction(id=>window.HomeDenLabelsView.looks()[id]?.ticks===false,sensorId);
    await page.locator('.den-mode [data-value=installed]').click();
    await layer.and(page.locator('[data-mode=installed]')).waitFor();
    assert.deepEqual(await brackets(),installedInk);
    await page.waitForFunction(id=>window.HomeDenLabelsView.looks()[id]?.ticks===true,sensorId);
    await settledMark();
    const playing=()=>pro.locator('small').waitFor({state:'visible'});
    const quiet=()=>pro.locator('small').waitFor({state:'hidden'});
    const focus=el=>el.evaluate(node=>node===document.activeElement);
    const grip=async()=>{
      await settledMark();
      return pro.evaluate(el=>{
        const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
        if(!el.contains(document.elementFromPoint(x,y)))throw new Error('Presence Pro is not reachable at its registered position');
        return {x,y};
      });
    };
    const pose=()=>page.evaluate(()=>{const rig=window.__APT_ENGINE.rig;return [rig.azimuthIndex(),rig.elevationIndex(),rig.zoomIndex()];});
    const home=await pose();
    await pro.hover();await playing();
    assert.equal(await page.locator('[data-role=occupancy]').getAttribute('data-lit'),'true');
    await page.mouse.move(6,90);await quiet();
    await scan.focus();
    for(let i=0;i<6;i++)await page.keyboard.press('n');
    assert.ok(await focus(pro),'N reaches Presence Pro from the room after four bulbs and the switch');
    await pro.press('Space');await playing();
    assert.match(await page.locator('.den-scene-marks [role=status]').innerText(),/Presence Pro pulse, illustrative\./);
    await page.keyboard.press('Escape');await quiet();
    assert.ok(await focus(pro),'Escape stops the illustrative cycle in place');
    assert.equal(await page.locator('.den-scene-marks [role=status]').innerText(),'Pulse stopped.');
    await pro.press('n');assert.ok(await focus(lens));await lens.press('p');assert.ok(await focus(pro));
    assert.deepEqual(await pose(),home);
    const view=page.getByRole('button',{name:'View',exact:true});
    await view.click();
    await page.getByRole('checkbox',{name:'Labelled surfaces'}).click();
    await page.keyboard.press('Escape');
    await pro.focus();await pro.press('Enter');
    assert.equal(await pro.getAttribute('aria-pressed'),'false');
    assert.equal(await page.locator('#den-scene-desc-pro').innerText(),'Pulse unavailable');
    assert.equal(await page.locator('.den-scene-marks [role=status]').innerText(),'Presence Pro. Pulse unavailable.');
    await view.click();
    const surfaces=page.getByRole('checkbox',{name:'Labelled surfaces'});
    await surfaces.click();
    assert.equal(await surfaces.getAttribute('aria-checked'),'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#den-scene-desc-pro').innerText(),'Plays an illustrative pulse');
    const session=await page.context().newCDPSession(page);
    const touch=(type,touchPoints)=>session.send('Input.dispatchTouchEvent',{type,touchPoints});
    try {
      await session.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
      await page.setViewportSize({width:390,height:844});
      await page.mouse.move(6,90);
      await page.waitForFunction(()=>document.querySelector('.ds-scan-rail')?.hasAttribute('data-phone'));
      // Let the browser schedule the complete tap. A driver round trip between
      // down and up can turn a tap into the 420 ms hold whose release stops it.
      await session.send('Input.synthesizeTapGesture',{...await grip(),gestureSourceType:'touch',duration:60});
      await playing();
      assert.equal(await page.locator('[data-role=occupancy]').getAttribute('data-lit'),'true');
      await quiet();await page.waitForFunction(()=>!document.querySelector('[data-scan-mark=pro] .den-scan-mark-name').hasAttribute('data-shown'));
      await touch('touchStart',[{id:1,...await grip()}]);await playing();
      await touch('touchEnd',[]);await quiet();assert.deepEqual(await pose(),home);
      const point=await grip(),finger=[{id:1,...point}];
      await touch('touchStart',finger);
      await touch('touchMove',[{id:1,x:point.x-65,y:point.y}]);await touch('touchEnd',[]);
      await quiet();assert.notEqual((await pose())[0],home[0],'moving before the hold gives the drag to the scan');
    } finally {await session.detach();}
    assert.deepEqual(replay.commands,[]);
  },{width:1440,height:900,scene:true});
});
