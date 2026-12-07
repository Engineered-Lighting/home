import assert from 'node:assert/strict';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';

test('Den scan keyboard navigation, camera bounds and help focus through the mounted room',async()=>{
  await withDen('den-scan-room-navigation',async({page,tray,replay})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    await tray.waitFor({state:'hidden'});
    const scan=page.getByRole('group',{name:'Den scan',exact:true});
    const view=page.getByRole('button',{name:'View',exact:true});
    const menu=page.getByRole('dialog',{name:'View',exact:true});
    const list=menu.locator('dl');
    const foot=menu.locator('.ds-scan-foot button');
    const focused=el=>el.evaluate(node=>node===document.activeElement);
    const pose=()=>page.evaluate(()=>{
      const rig=window.__APT_ENGINE.rig;
      return [rig.azimuthIndex(),rig.elevationIndex(),rig.zoomIndex()];
    });
    const tabOrder=[];
    for(let i=0;i<48 && !(await focused(scan));i++) {
      await page.keyboard.press('Tab');
      tabOrder.push(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName));
    }
    assert.ok(await focused(scan),'Tab order: '+tabOrder.join(' → '));
    const home=await pose();
    const input=await page.context().newCDPSession(page);
    for(const [width,height,touch] of [[1440,900,false],[390,844,true]]) {
      await input.send('Emulation.setTouchEmulationEnabled',{enabled:touch,maxTouchPoints:touch?2:1});
      await page.setViewportSize({width,height});
      await page.emulateMedia({reducedMotion:touch?'reduce':'no-preference'});
      await page.waitForFunction(phone=>document.querySelector('.ds-scan-rail')?.hasAttribute('data-phone')===phone,touch);
      await page.keyboard.down('?');
      await list.waitFor();
      await page.waitForFunction(()=>document.activeElement?.matches('.ds-scan-keys'));
      await page.keyboard.down('?');
      await page.keyboard.up('?');
      assert.equal(await list.locator('dt').count(),touch?5:14);
      assert.equal(await list.getAttribute('aria-label'),touch?'Gestures':'Gestures and keys');
      assert.ok(await focused(list),'holding the shortcut opens help once');
      for(const key of ['ArrowRight','ArrowUp','+','-'])await page.keyboard.press(key);
      assert.deepEqual(await pose(),home,'reading the list leaves the camera still');
      await page.keyboard.press('?');
      await list.waitFor({state:'hidden'});
      assert.ok(await focused(foot),'returning from the list focuses its disclosure');
      await page.keyboard.press('Escape');
      await menu.waitFor({state:'hidden'});
      assert.ok(await focused(view),'Escape from a shortcut-opened dialog returns to View');
      await page.keyboard.press('Enter');
      await menu.waitFor();
      await page.waitForFunction(()=>document.activeElement?.textContent==='Reset view');
      await page.keyboard.press('h');
      await menu.waitFor({state:'hidden'});
      assert.ok(await focused(scan));
      await page.keyboard.press('ArrowRight');
      assert.equal((await pose())[0],(home[0]+1)%8);
      await page.keyboard.press('ArrowUp');
      assert.equal((await pose())[1],home[1]+1);
      await page.keyboard.press('+');
      assert.equal((await pose())[2],home[2]+1);
      for(const key of ['ArrowLeft','ArrowDown','-'])await page.keyboard.press(key);
      assert.deepEqual(await pose(),home);
      for(let i=0;i<4;i++)await page.keyboard.press('-');
      assert.equal((await pose())[2],0);
      assert.ok(await scan.isVisible(),'the farthest zoom detent stays in the Den');
      await page.keyboard.press('h');
      assert.deepEqual(await pose(),home);
    }
    await input.detach();
    assert.deepEqual(replay.commands,[]);
  },{width:1440,height:900,scene:true});
});
