import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {APP_SRC,compileJsx,loadBabel,loadPrecompiledRuntime} from '../../lib/precompiled-jsx.mjs';
import {withDen} from '../tray-proof/app-shell.mjs';

const runtime=loadPrecompiledRuntime(), babel=loadBabel(APP_SRC,runtime);
const globals={window:{HomeDS:{denCompletedDecision:state=>state?.decision},BaseUI:{}},React:{}};
for(const name of ['den-tray','den-scan-graph']) {
  const src='design-system/'+name+'.jsx';
  vm.runInNewContext(compileJsx(babel,runtime,src,await readFile(new URL('../../../app/src/'+src,import.meta.url),'utf8')).code,globals);
}
const {geometry,values,readScene}=globals.window.HomeDS.denScanGraph;
test('graph spans keep five spaced cards, then a joined four station strip',()=>{
  for(const [w,h,open,left,width,folded] of [[1440,900,false,282,876,false],[1440,900,true,160,876,false],
    [1180,820,false,222,736,false],[1180,820,true,160,656,false],[390,844,true,12,366,true]]) {
    const rail=geometry(w,h,open);
    assert.deepEqual([rail.left,rail.width,rail.folded],[left,width,folded]);
  }
});
test('qualified camera, detection, activity ages, absent inputs and confirmed manual light',()=>{
  const now=150000;
  const replay={status:()=>({siteId:'victoria',mounted:true,stream:'open'}),graphObservations:()=>({
    age_s:1,people:0,occupied:false,camera_available:true,too_dark:false,qwen:'off',word:null})};
  const scene=readScene(now,replay);
  assert.deepEqual(Object.values(values({scene,now})).map(s=>s.text),['Empty','Live','No one','Not asked','—']);
  assert.deepEqual(Object.keys(readScene(now,{...replay,status:()=>({siteId:'echo',mounted:true})})),[]);
  assert.equal(values({scene:{occupancy:{},perception:{count:1,at:now}},now}).occupancy.text,'—');
  assert.equal(values({scene:{activity:{open:true}},now}).activity.text,'—');
  const brain={online:true,state:{schema:'activity-lighting-state-1',generated_at:now/1000,occupancy:{present:true,people_count:1},inputs:{occupancy_age_s:65}}};
  assert.equal(values({brain,now}).occupancy.text,'—');
  assert.equal(values({brain,now}).perception.text,'—');
  brain.state.inputs.occupancy_age_s=1;
  assert.equal(values({brain,now}).occupancy.source,'Lighting brain');
  scene.perception={count:2,at:now-11000};scene.activity={word:'reading',at:now-1000,open:true};
  assert.equal(values({scene,now}).perception.text,'2 people · 10 s');assert.equal(values({scene,now,joined:true}).perception.text,'10 s ago');
  assert.equal(values({scene,now}).activity.text,'Reading');assert.equal(values({scene,now:now+65000}).activity.text,'—');
  const fixtures={mode:'installed',rows:[{id:'test'}],receipt:()=>({op:'send',actual:{status:'confirmed'},delivery:{getState:()=>({phase:'confirmed'})}})};
  assert.equal(values({scene,now,fixtures}).light.tone,'you');
  assert.equal(values({scene,now,fixtures,correction:'working'}).activity.tone,undefined);
  const saved={op:'save',task:'working',preference:'confirmed-lesson',delivery:{getState:()=>({phase:'confirmed'})}};
  assert.equal(values({scene,now,fixtures:{...fixtures,receipt:()=>saved},correction:'working'}).activity.tone,'you');
  assert.equal(values({scene,now,fixtures:{...fixtures,mode:'virtual'}}).light.text,'—');
  assert.equal(values({scene,now,fixtures:{...fixtures,receipt:()=>({op:'send',actual:{status:'pending'}})}}).light.text,'—');
  assert.ok(Object.values(values({scene,now,offline:true,fixtures})).every(s=>s.text==='—'));
});
test('View exposes five actual layers, keyboard help, navigation, and the four phone roles',async ()=>{
  await withDen('scan-view-keyboard',async ({page,tray,replay,observations,checks})=>{
    checks.push({stage:'scan_controls_ready'});
    await tray.getByRole('button',{name:'Close controls'}).click();await tray.waitFor({state:'hidden'});
    const graph=page.getByRole('toolbar',{name:'Inference graph'});
    await graph.getByRole('button',{name:/Occupancy:/}).focus();await page.keyboard.press('ArrowRight');
    assert.match(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),/^Camera:/);
    await page.keyboard.press('End');assert.match(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),/^Light:/);
    await page.keyboard.press('Home');await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');
    await tray.waitFor();
    await page.waitForFunction(()=>window.HomeDS.DenScanBus.get().page?.kind==='perception');
    await page.keyboard.press('Escape');
    // Back restores focus on the next frame. Start the next owner's keyboard
    // action after that transition has actually returned to the station.
    await page.waitForFunction(()=>!window.HomeDS.DenScanBus.get().page &&
      document.activeElement?.getAttribute('aria-label')?.startsWith('Perception:'));
    checks.push({stage:'perception_focus_restored'});
    const trigger=page.getByRole('button',{name:'View',exact:true});
    await trigger.focus();await trigger.press('Enter');
    const menu=page.getByRole('dialog',{name:'View',exact:true});
    await menu.waitFor();await page.waitForFunction(()=>document.activeElement?.textContent==='Reset view');
    const zoom=menu.getByRole('button',{name:'Zoom in',exact:true});
    const zoomOut=menu.getByRole('button',{name:'Zoom out',exact:true});
    const detents=await page.evaluate(()=>window.__APT_ENGINE.rig.detentCount());
    const start=await page.evaluate(()=>window.__APT_ENGINE.rig.zoomIndex());
    for(let i=start+1;i<detents;i++) {
      await zoom.click();await page.waitForFunction(value=>window.__APT_ENGINE.rig.zoomIndex()===value,i);
    }
    await page.waitForFunction(()=>document.querySelector('[aria-label="Zoom in"]')?.getAttribute('aria-disabled')==='true');
    for(let i=detents-2;i>=0;i--) {
      await zoomOut.click();await page.waitForFunction(value=>window.__APT_ENGINE.rig.zoomIndex()===value,i);
    }
    await page.waitForFunction(()=>document.querySelector('[aria-label="Zoom out"]')?.getAttribute('aria-disabled')==='true');
    assert.equal(await page.evaluate(()=>window.__APT_ENGINE.rig.zoomIndex()),0);
    checks.push({stage:'zoom_detents_checked',detents});
    for(const label of ['Inference graph','Lighting','Body','Labelled surfaces','Show virtual spotlights in 3D']) {
      const layer=menu.getByRole('checkbox',{name:label});
      const before=await layer.getAttribute('aria-checked');await layer.click();
      assert.notEqual(await layer.getAttribute('aria-checked'),before,label+' changes');
      if(label==='Inference graph') assert.ok(!(await graph.isVisible()));
      await layer.click();
    }
    checks.push({stage:'five_layers_checked'});
    await menu.getByRole('button',{name:'Gestures and keys',exact:true}).press('Enter');
    await menu.getByLabel('Gestures and keys',{exact:true}).first().waitFor();
    await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});assert.equal(await trigger.evaluate(n=>n===document.activeElement),true);
    if(await tray.isVisible()) {await tray.getByRole('button',{name:'Close controls'}).click();await tray.waitFor({state:'hidden'});}
    observations.set({occupied:true,stale:true});
    await graph.getByRole('button',{name:'Camera: Offline'}).waitFor();
    await page.getByRole('status').filter({hasText:'Camera offline'}).waitFor({state:'attached'});
    observations.set({occupied:true,activity:'reading'});
    await graph.getByRole('button',{name:'Camera: Live'}).waitFor();
    await page.getByRole('status').filter({hasText:'Camera back'}).waitFor({state:'attached'});
    checks.push({stage:'offline_and_restored_notices_checked'});
    await page.setViewportSize({width:390,height:844});await page.waitForFunction(()=>document.querySelectorAll('.ds-scan-card').length===4);
    assert.equal(await graph.getByRole('button',{name:/Camera:/}).count(),0);
    await trigger.click();
    const graphLayer=menu.getByRole('checkbox',{name:'Inference graph'});await graphLayer.click();
    await graph.waitFor({state:'hidden'});
    for(const selector of ['.den-place','.ds-den-controls-corner']) {
      assert.equal(Math.round((await page.locator(selector).boundingBox()).y),12,selector+' moves immediately with reduced motion');
    }
    await graphLayer.click();await menu.getByRole('button',{name:'Gestures',exact:true}).click();
    await menu.getByText('Pinch',{exact:true}).waitFor();
    assert.equal(await menu.locator('kbd:visible').count(),0);
    assert.deepEqual(replay.commands,[]);
    checks.push({stage:'phone_gesture_help_checked'});
  },{width:1440,height:900,scene:true});
});
