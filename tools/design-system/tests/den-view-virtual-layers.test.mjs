import assert from 'node:assert/strict';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';

test('View masks virtual illumination without losing sockets, editable values or the registered aim',async()=>{
  await withDen('den-view-virtual-layers',async({page,tray,replay})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    await page.locator('.den-mode [data-value="virtual"]').click();
    const hub=page.getByRole('button',{name:'04 Rear left, modeled fixture',exact:true});
    await hub.focus();await hub.press('Enter');
    const editor=page.locator('[data-virtual-fixture][data-editing=true]');
    const panel=editor.locator('[data-virtual-panel]');
    await panel.getByRole('button',{name:/Spot, aimable spotlight/i}).click();
    const id=await editor.getAttribute('data-virtual-fixture');
    const scene=()=>page.evaluate(id=>{
      const engine=window.__APT_ENGINE, d=engine.overlay.virtualFixtureLayoutDescriptor(id);
      const uniform=engine.pointsMaterial.uniforms;
      const mask=uniform.uDenAxes.value.map(v=>v.w);
      return {state:d.state,target:d.target,mask,sockets:document.querySelectorAll('.ds-virtual-hub').length,
        nativeVisible:engine.overlay.virtualFixturesReadback().visible,
        intensity:Number(document.querySelector('[data-virtual-fixture="'+id+'"] canvas').dataset.intensity)};
    },id);
    const before=await scene();
    assert.ok(before.nativeVisible && before.sockets>0 && before.intensity>0);
    const view=page.getByRole('button',{name:'View',exact:true});
    await view.click();
    const spot=page.getByRole('checkbox',{name:'Show virtual spotlights in 3D'});
    await spot.click();
    assert.equal(await spot.getAttribute('aria-checked'),'false');
    assert.equal(await editor.locator('.ds-virtual-target').isVisible(),false);
    assert.equal(await editor.locator('.ds-virtual-pool').getAttribute('d'),'');
    const hidden=await scene();
    assert.deepEqual([hidden.sockets,hidden.nativeVisible,hidden.state,hidden.target],[before.sockets,true,before.state,before.target]);
    assert.deepEqual(hidden.mask,before.mask.map((level,i)=>i%8===7?0:level));
    await spot.click();
    await editor.locator('.ds-virtual-target').waitFor();
    const lighting=page.getByRole('checkbox',{name:'Lighting',exact:true});
    await lighting.click();
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('canvas.ds-virtual-emitter')).every(canvas=>Number(canvas.dataset.intensity)===0));
    await lighting.click();
    const restored=await scene();
    assert.deepEqual([restored.state,restored.target,restored.mask],[before.state,before.target,before.mask]);
    assert.equal(replay.commands.length,0);
  },{width:1440,height:900,scene:true});
});
