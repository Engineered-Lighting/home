import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {APP_SRC,compileJsx,loadBabel,loadPrecompiledRuntime} from '../../lib/precompiled-jsx.mjs';
import {withDen} from '../tray-proof/app-shell.mjs';

const runtime=loadPrecompiledRuntime(), babel=loadBabel(APP_SRC,runtime);
const globals={window:{HomeDS:{},BaseUI:{}},React:{}};
for(const name of ['den-tray','den-detail','den-scan-fixtures','den-scan-scene','den-scan-graph']) {
  const src='design-system/'+name+'.jsx';
  vm.runInNewContext(compileJsx(babel,runtime,src,await readFile(new URL('../../../app/src/'+src,import.meta.url),'utf8')).code,globals);
}
const {geometry,values,readScene}=globals.window.HomeDS.denScanGraph;
for (const [width,height] of [[1440,900],[390,844]]) {
  test('the scan-first Controls keep the live lighting evidence reachable at '+width,async()=>{
    await withDen('den-live-evidence-'+width,async({page,tray,replay})=>{
      await page.waitForFunction(()=>!!window.HomeDenLiveView?.workspace()?.decisionElement);
      await tray.getByRole('button',{name:'Close controls',exact:true}).click();
      await tray.waitFor({state:'hidden'});
      await page.getByRole('button',{name:'Victoria Den',exact:true}).click();
      await page.getByRole('menuitem',{name:'Room tools',exact:true}).click();
      const evidence=tray.getByRole('button',{name:'Lighting evidence',exact:true});
      await evidence.click();
      await tray.getByRole('region',{name:'Lighting decision'}).locator('[data-den-decision]').waitFor();
      await tray.getByRole('button',{name:'Room tools, back',exact:true}).click();
      await evidence.waitFor();
      assert.deepEqual(replay.commands,[]);
    },{width,height,scene:true});
  });
}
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
test('a saved reading correction and the owner’s light have separate lifetimes',()=>{
  const now=150000, scene={camera:{at:now},activity:{word:'resting',at:now}};
  const fixtures={mode:'installed',rows:[{id:'03'}],ownerChange:()=>({channel:'brightness',value:55}),savedCorrection:()=>false};
  const read=()=>values({scene,now,fixtures,correction:'reading'});
  assert.equal(read().activity.text,'Reading');
  assert.equal(read().activity.observer,'Qwen');
  assert.equal(read().activity.tone,undefined);
  assert.equal(read().light.text,'Yours');
  fixtures.savedCorrection=task=>task==='reading';
  assert.equal(read().activity.tone,'you');
  fixtures.savedCorrection=()=>false;
  assert.equal(read().activity.tone,undefined);
  assert.equal(read().light.text,'Yours');
});
test('the strip and the folded phone use the completed decision’s confirmed result',()=>{
  const confirmed={decision_id:'den-1',status:'accepted',confirmed_count:1,
    confirmed_entities:{'light.den_rear_right':{on:true,brightness:140,kelvin:2700}}};
  const decision={mode:'live',decision:'adjust',decision_id:'den-1',receipt:confirmed};
  function reading(item,joined) {
    return values({joined,coordinator:{lighting_judgment:{status:'thinking',last_completed:item}}}).light.text;
  }
  for(const joined of [false,true]) {
    assert.equal(reading(decision,joined),'Adjusted');
    assert.equal(reading({...decision,receipt:{...confirmed,decision_id:'other'}},joined),'—');
    assert.equal(reading({...decision,receipt:{...confirmed,confirmed_entities:{}}},joined),'—');
    assert.equal(reading({...decision,mode:'shadow'},joined),'No change');
    assert.equal(reading({...decision,decision:'keep'},joined),'No change');
    assert.equal(reading({...decision,receipt:{...confirmed,status:'refused'}},joined),'Failed');
  }
  const scene={camera:{name:'OAK-D Pro',at:500,offline:true},activity:{open:true}};
  const desktop=values({scene,now:600,cameraOpen:true});
  assert.equal(desktop.camera.text,'OAK-D Pro');assert.equal(desktop.activity.text,'—');
  assert.equal(values({scene,now:600,joined:true,cameraOpen:true}).perception.text,'No video');
});
test('Den recording needs a confirmed session for this camera and takes its place on the right station',()=>{
  const {denRecording}=globals.window.HomeDS.denScanGraph;
  const session={state:'recording',site_id:'victoria',camera_id:'den'};
  const lab={mode:'real',siteId:'victoria',status:'ready',activeSession:session};
  assert.equal(denRecording(lab),true);
  assert.equal(denRecording({...lab,activeSession:{...session,state:'on'}}),true);
  assert.equal(denRecording({...lab,activeSession:{...session,camera_id:'another'},sessions:[session]}),true);
  assert.equal(denRecording({...lab,activeSession:{...session,state:'stopping'},sessions:[session]}),false);
  for(const override of [{state:'starting'},{state:'indeterminate'},{state:'completed'},{site_id:'echo'},{camera_id:'another'}])
    assert.equal(denRecording({...lab,activeSession:{...session,...override}}),false);
  for(const override of [{mode:'demo'},{siteId:'echo'},{status:'blocked'},{activeSession:null}])
    assert.equal(denRecording({...lab,...override}),false);
  const now=10000,scene={camera:{name:'OAK-D Pro',at:now,tooDark:true},perception:{count:1,at:now}};
  const read=(options={})=>values({scene,now,recording:true,...options});
  assert.equal(read().camera.text,'Recording');
  assert.equal(read({joined:true}).perception.text,'Recording');
  const viewing={joined:true,cameraOpen:true,pictureStatusVisible:true};
  assert.equal(read(viewing).perception.text,'1 person');
  assert.equal(read({...viewing,cameraHealth:{offline:true}}).perception.text,'1 person');
  const lostSource=readScene(now,{status:()=>({siteId:'victoria',mounted:true}),graphObservations:()=>({
    camera_failed:true,camera_available:false,people:1,people_age_s:4})});
  assert.equal(read({scene:lostSource}).perception.text,'1 person · 3 s');
  assert.equal(read({scene:lostSource,...viewing}).perception.text,'3 s ago');
  assert.equal(read({recording:false}).camera.text,'Too dark');
  assert.equal(read({cameraOpen:true}).camera.text,'OAK-D Pro');
  assert.equal(read({cameraOpen:true,cameraHealth:{offline:true}}).camera.text,'OAK-D Pro');
  assert.equal(read({cameraHealth:{offline:true}}).camera.text,'Offline');
  assert.equal(read({joined:true,cameraHealth:{offline:true}}).perception.text,'No video');
  assert.equal(read({cameraHealth:{at:now-3000}}).camera.text,'Offline');
  assert.equal(read({scene:{}}).camera.text,'—');
  assert.equal(read({offline:true}).camera.text,'—');
});
test('measured stems give way to devices, visible names and selected rings',()=>{
  const route=globals.window.HomeDS.denRouteStems, card={left:0,right:156,bottom:50};
  const head={x:60,y:240};
  const lines=(heads=[head],devices=[],labels=[],rings=[])=>route(card,heads,devices,labels,rings);
  const single=lines()[0];
  assert.deepEqual([single.start.x,single.start.y,single.end.x,single.end.y],[60,50,60,228]);
  assert.equal(lines([head],[{x:60,y:229}]).length,0);
  assert.equal(lines([head],[],[{left:0,right:156,top:80,bottom:100}]).length,0);
  assert.equal(lines([head],[],[],[[{x:40,y:135},{x:60,y:130},{x:80,y:135},{x:60,y:140}]]).length,0);
  const four=lines([0,1,2,3,4].map(i=>({x:60+i*40,y:300})));
  assert.equal(four.length,4);
  assert.ok(four.slice(1).every((line,i)=>line.start.x-four[i].start.x>=16 && line.end.x>four[i].end.x));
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
    const perception=graph.getByRole('button',{name:/^Perception:/});
    const light=graph.getByRole('button',{name:/^Light:/});
    const activity=graph.getByRole('button',{name:/^Activity:/});
    const current=kind=>page.waitForFunction(kind=>(window.HomeDS.DenScanBus.get().page?.kind || null)===kind,kind);
    async function stationKey(button) {
      await button.focus();
      await button.and(page.locator(':focus')).waitFor();
      await page.keyboard.press('Enter');
    }
    await page.keyboard.press('Escape');
    await tray.waitFor({state:'hidden'});
    await page.waitForFunction(()=>!window.HomeDS.DenScanBus.get().page &&
      document.activeElement?.getAttribute('aria-label')?.startsWith('Perception:'));
    checks.push({stage:'perception_focus_restored'});
    await stationKey(perception);await current('perception');
    await tray.getByRole('region',{name:'Perception',exact:true}).waitFor();
    await stationKey(light);await current('light');
    // A slow room paint can outlast a close and reopen. Resuming it must
    // leave focus on the control the owner has reached in the new drawer.
    const resumeFrames=await page.evaluateHandle(()=>{
      const nativeFrame=window.requestAnimationFrame, nativeCancel=window.cancelAnimationFrame;
      const frames=new Map();
      let ticket=0;
      window.requestAnimationFrame=callback=>{const id=--ticket;frames.set(id,callback);return id;};
      window.cancelAnimationFrame=id=>{if(id<0)frames.delete(id);else nativeCancel.call(window,id);};
      return ()=>{
        window.requestAnimationFrame=nativeFrame;
        window.cancelAnimationFrame=nativeCancel;
        const time=performance.now();
        for(const callback of frames.values())callback(time);
      };
    });
    const why=tray.getByRole('button',{name:'Why',exact:true});
    try {
      await page.keyboard.press('Escape');await tray.waitFor({state:'hidden'});
      await page.waitForFunction(()=>!window.HomeDS.DenScanBus.get().page &&
        document.activeElement?.getAttribute('aria-label')?.startsWith('Light:'));
      await stationKey(light);await current('light');
      await why.focus();
      await why.and(page.locator(':focus')).waitFor();
    } finally {
      await resumeFrames.evaluate(resume=>resume());
      await resumeFrames.dispose();
    }
    assert.ok(await why.evaluate(button=>document.activeElement===button),'delayed paint must not steal focus from Why');
    checks.push({stage:'light_focus_retained_after_delayed_paint'});
    for(const label of ['Why','Lights']) {
      await stationKey(tray.getByRole('button',{name:label,exact:true}));await current(label.toLowerCase());
      await stationKey(tray.getByRole('button',{name:'Light, back',exact:true}));await current('light');
    }
    await page.keyboard.press('Escape');await tray.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')?.startsWith('Light:'));
    await page.locator('.ds-den-controls-corner').getByRole('button',{name:'Controls',exact:true}).click();
    await tray.waitFor();await current(null);
    await stationKey(activity);await current('activity');
    await stationKey(light);await current('light');
    await stationKey(light);await current(null);assert.ok(await tray.isVisible());
    await tray.getByRole('button',{name:'Close controls'}).click();await tray.waitFor({state:'hidden'});
    const trigger=page.getByRole('button',{name:'View',exact:true});
    await trigger.focus();await trigger.press('Enter');
    const menu=page.getByRole('dialog',{name:'View',exact:true});
    await menu.waitFor();await page.waitForFunction(()=>document.activeElement?.textContent==='Reset view');
    assert.equal(await trigger.getAttribute('aria-expanded'),'true');
    assert.equal(await trigger.getAttribute('aria-controls'),await menu.getAttribute('id'));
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

test('scan looks keep the owner’s framing and Reset restores only the camera on desktop and phone',async ()=>{
  await withDen('scan-view-framing',async ({page,tray,replay,faults,stalled,victoria,assetPath})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    await tray.waitFor({state:'hidden'});
    const trigger=page.getByRole('button',{name:'View',exact:true});
    const menu=page.getByRole('dialog',{name:'View',exact:true});
    const scan=page.getByRole('group',{name:'Den scan',exact:true});
    const pose=()=>page.evaluate(()=>{
      const rig=window.__APT_ENGINE.rig;
      return [rig.azimuthIndex(),rig.elevationIndex(),rig.zoomIndex()];
    });
    for(const width of [1440,390]) {
      await page.setViewportSize({width,height:width===390?844:900});
      await trigger.click();await menu.waitFor();
      await menu.getByRole('button',{name:'Reset view'}).click();
      await menu.waitFor({state:'hidden'});
      await page.waitForFunction(()=>document.activeElement?.matches('[data-den-scan-room]'));
      const home=await pose();
      await trigger.click();await menu.waitFor();
      const body=menu.getByRole('checkbox',{name:'Body',exact:true});
      if(await body.isChecked()) await body.click();
      await menu.getByRole('button',{name:'Turn right'}).click();
      await menu.getByRole('button',{name:'Zoom in'}).click();
      const moved=await pose();
      assert.notEqual(home[0],moved[0]);assert.notEqual(home[2],moved[2]);
      if(width===1440) {
        const assets=['apartment.mobile.ply','apartment.ply','apartment.spz'].map(name=>assetPath(victoria,name));
        const photo=menu.getByRole('button',{name:'Photo',exact:true});
        const cloud=menu.getByRole('button',{name:'Cloud',exact:true});
        const photoAsset=response=>assets.includes(new URL(response.url()).pathname);
        await Promise.all([
          stalled.length ? Promise.resolve() : page.waitForResponse(response=>photoAsset(response)&&response.ok()),
          photo.click(),
        ]);
        await menu.getByRole('status').filter({hasText:'Loading Photo'}).waitFor({state:'attached',timeout:5000}).catch(async error=>{
          const state=await page.evaluate(()=>({m:window.__APT_ENGINE.modes.mode,debug:window.__APT_ENGINE.modes.debugInfo().splatSource,
            pressed:document.querySelector('.ds-scan-view-popup [aria-pressed=true]')?.textContent,
            status:document.querySelector('.ds-scan-view-popup [role=status]')?.textContent}));
          throw new Error('Photo loading '+JSON.stringify({state,assets,stalled:stalled.length}),{cause:error});
        });
        await cloud.click();
        await menu.locator('[data-value="points"][aria-pressed=true]').waitFor();
        for(const asset of assets)faults.set(asset,'fail');
        for(const response of stalled.splice(0))response.destroy();
        await page.waitForFunction(()=>window.__APT_ENGINE.modes.debugInfo().pendingLoads===0);
        await Promise.all([page.waitForResponse(response=>photoAsset(response)&&response.status()===404),photo.click()]);
        await menu.getByRole('status').filter({hasText:'Photo unavailable'}).waitFor({state:'attached'});
        assert.equal(await cloud.getAttribute('aria-pressed'),'true');
        assert.equal(await page.evaluate(()=>window.__APT_ENGINE.modes.mode),'points');
        assert.deepEqual(await pose(),moved);
        for(const asset of assets)faults.delete(asset);
        await photo.click();
        await page.waitForFunction(()=>window.__APT_ENGINE.modes.mode==='splat',null,{timeout:45000});
        await menu.locator('[data-value="splat"][aria-pressed=true]').waitFor();
      }
      for(const [name,mode] of [['Cloud','points'],['Photo','splat'],['Mesh','mesh']]) {
        const button=menu.getByRole('button',{name,exact:true});
        await button.click();
        await page.waitForFunction(look=>window.__APT_ENGINE.modes.mode===look,mode,{timeout:45000});
        await menu.locator('[aria-label="Scan look"] [data-value="'+mode+'"][aria-pressed="true"]').waitFor();
        await page.waitForFunction(()=>!document.querySelector('.ds-scan-view-popup [role="status"]')?.textContent);
        assert.equal(await button.getAttribute('aria-pressed'),'true');
        assert.deepEqual(await pose(),moved,width+' '+name+' preserves turn and zoom');
        assert.ok(await menu.isVisible());
      }
      await menu.getByRole('button',{name:'Reset view'}).press('Enter');
      await menu.waitFor({state:'hidden'});
      await page.waitForFunction(()=>document.activeElement?.matches('[data-den-scan-room]'));
      assert.deepEqual(await pose(),home);
      assert.equal(await page.evaluate(()=>window.__APT_ENGINE.modes.mode),'mesh');
      await trigger.click();assert.equal(await body.isChecked(),false);
      await menu.getByRole('button',{name:'Turn right'}).click();
      await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
      await scan.press('Home');assert.deepEqual(await pose(),home);
      await page.getByRole('status').filter({hasText:'View reset'}).waitFor({state:'attached'});
    }
    await trigger.click();
    const surfaceLayer=menu.getByRole('checkbox',{name:'Labelled surfaces',exact:true});
    const classicLayers=await page.evaluate(()=>window.HomeDenLabelsView?.layers?.());
    await surfaceLayer.click();
    assert.equal(await page.evaluate(()=>window.HomeDenLabelsView?.layers?.()?.surfaces),classicLayers?.surfaces);
    await page.reload({waitUntil:'domcontentloaded'});
    await trigger.waitFor({timeout:90000});
    await trigger.click();
    assert.equal(await surfaceLayer.isChecked(),false);
    assert.equal(await menu.getByRole('checkbox',{name:'Body',exact:true}).isChecked(),false);
    assert.equal(await menu.getByRole('checkbox',{name:'Inference graph',exact:true}).isChecked(),true);
    assert.deepEqual(replay.commands,[]);
  },{width:1440,height:900,scene:true,coldLooks:true});
});

function sampleRoomColors(page) {
  return page.evaluate(async()=>{
    const engine=window.__APT_ENGINE;
    const {meshSource,meshFallback}=engine.modes.debugInfo();
    let mappedMeshes=0;
    engine.modes.getMesh()?.traverse(node=>{if(node.isMesh && node.material.map)mappedMeshes++;});
    const {pixels}=await engine.captureFrame({scale:0.35});
    let visible=0,colored=0;
    for(let i=0;i<pixels.length;i+=4) {
      const hi=Math.max(pixels[i],pixels[i+1],pixels[i+2]);
      if(hi<40)continue;
      visible++;
      if(hi-Math.min(pixels[i],pixels[i+1],pixels[i+2])>12)colored++;
    }
    return {meshSource,meshFallback,mappedMeshes,visible,colored,fraction:colored/visible};
  });
}

function assertPhotographedMesh(sample) {
  assert.ok(!sample.meshFallback && sample.mappedMeshes>0 && sample.visible>300 && sample.fraction>0.25,
    JSON.stringify(sample));
}

test('Installed Mesh, Photo and the classic room retain the registered scan colors',async ()=>{
  await withDen('scan-view-mesh-material',async ({page,tray,replay,receipt})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    await tray.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'View',exact:true}).click();
    const menu=page.getByRole('dialog',{name:'View',exact:true});
    await menu.getByRole('checkbox',{name:'Lighting',exact:true}).click();
    async function choose(label,mode) {
      await menu.getByRole('button',{name:label,exact:true}).click();
      await page.waitForFunction(value=>window.__APT_ENGINE.modes.mode===value,mode);
      await menu.locator('[data-value="'+mode+'"][aria-pressed=true]').waitFor();
    }
    await choose('Photo','splat');
    const photo=await sampleRoomColors(page);
    await choose('Mesh','mesh');
    const mesh=await sampleRoomColors(page);
    await page.evaluate(()=>window.HomeDenLayout.set(false));
    await menu.waitFor({state:'hidden'});
    await page.waitForFunction(()=>!document.querySelector('.apt-home-shell[data-den-design=on]') && window.__APT_ENGINE.modes.mode==='mesh');
    const classic=await sampleRoomColors(page);
    receipt.meshMaterial={photo,mesh,classic};
    assertPhotographedMesh(mesh);
    assertPhotographedMesh(classic);
    assert.ok(photo.visible>300 && photo.fraction>0.25,JSON.stringify(photo));
    assert.deepEqual(replay.commands,[]);
  },{width:1440,height:900,scene:true});
});

for (const {width,height} of [{width:1440,height:900},{width:390,height:844}]) {
  test('Installed and Virtual Mesh keep recorded colors and Virtual lights still relight the room at '+width,async()=>{
    await withDen('scan-virtual-mesh-'+width,async({page,tray,replay,receipt})=>{
      const close = async () => {
        await tray.getByRole('button',{name:'Close controls'}).click();
        await tray.waitFor({state:'hidden'});
      };
      const menu=page.getByRole('dialog',{name:'View',exact:true});
      const opened=async()=>{
        await page.getByRole('button',{name:'View',exact:true}).click();
        await menu.waitFor();
      };
      const dismiss=async()=>{
        await page.keyboard.press('Escape');
        await menu.waitFor({state:'hidden'});
      };
      await close();
      await opened();
      const mesh=menu.getByRole('button',{name:'Mesh',exact:true});
      await mesh.click();
      await page.waitForFunction(()=>window.__APT_ENGINE.modes.mode==='mesh');
      const lighting=menu.getByRole('checkbox',{name:'Lighting',exact:true});
      if(await lighting.isChecked())await lighting.click();
      await dismiss();
      const installed=await sampleRoomColors(page);
      assertPhotographedMesh(installed);
      await page.getByRole('button',{name:'Virtual',exact:true}).click();
      await opened();
      assert.equal(await mesh.getAttribute('aria-pressed'),'true');
      assert.equal(await lighting.isChecked(),false);
      await dismiss();
      const virtual=await sampleRoomColors(page);
      assertPhotographedMesh(virtual);
      assert.equal(virtual.meshSource,installed.meshSource);
      await opened();
      await lighting.click();
      await dismiss();
      await page.getByRole('button',{name:'Controls',exact:true}).click();
      const group=tray.getByRole('group',{name:'All four',exact:true});
      async function allLights(on) {
        await group.getByRole('button',{name:on?'All on':'All off'}).click();
        await group.getByText(on?'All four on, in the model.':'All four off, in the model.',{exact:true}).waitFor();
        await page.waitForFunction(expected=>{
          const scan=window.HomeDS.DenScanBus.get();
          return scan.fixtures.rows.length===4 && scan.fixtures.rows.every(row=>{
            const state=window.__APT_ENGINE.overlay.virtualFixtureLayoutDescriptor(row.id)?.state;
            return state && [state.downward,state.spotlight,...state.radials].every(channel=>channel.on===expected);
          });
        },on);
      }
      await allLights(false);
      await page.evaluate(async()=>{
        const engine=window.__APT_ENGINE;
        const {pixels}=await engine.captureFrame({scale:0.35});
        window.__denMeshOffFrame={pixels,pose:[...engine.camera.matrixWorld.elements,...engine.camera.projectionMatrix.elements]};
      });
      await allLights(true);
      const response=await page.evaluate(async()=>{
        const engine=window.__APT_ENGINE;
        const {pixels}=await engine.captureFrame({scale:0.35});
        const {pixels:dark,pose}=window.__denMeshOffFrame;
        delete window.__denMeshOffFrame;
        const drift=Math.max(...[...engine.camera.matrixWorld.elements,...engine.camera.projectionMatrix.elements]
          .map((value,i)=>Math.abs(value-pose[i])));
        let sampled=0,brightened=0;
        for(let i=0;i<pixels.length;i+=4){
          const before=dark[i]+dark[i+1]+dark[i+2];
          const after=pixels[i]+pixels[i+1]+pixels[i+2];
          if(before<120)continue;
          sampled++;
          if(after-before>24)brightened++;
        }
        return {sampled,brightened,fraction:brightened/sampled,drift};
      });
      receipt.meshMaterial={installed,virtual,response};
      assert.ok(response.drift<1e-3 && response.sampled>300 && response.fraction>0.03,JSON.stringify(response));
      await close();
      assert.deepEqual(replay.commands,[]);
    },{width,height,scene:true});
  });
}
