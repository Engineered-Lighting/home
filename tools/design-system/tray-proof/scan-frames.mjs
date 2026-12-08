// Drive the production room. Synthetic services supply measurements and owner receipts.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {withDen} from './app-shell.mjs';
import {ownerRules} from './owner-rules.mjs';
import {previewFixtureDrag} from './fixture-gesture.mjs';

const batch=process.argv[2] || 'arrive';
const phase=process.env.DEN_GATE_PHASE || 'phase-4';
assert.ok(['phase-4','phase-5'].includes(phase));
const out=path.resolve('docs/design-system',phase,'frames');
await mkdir(out,{recursive:true});
const frames=[];
const phone=batch==='phone';
await withDen('den-scan-'+batch,async ({page,tray,replay,observations})=>{
  const close=async()=>{if(await tray.isVisible()) await tray.getByRole('button',{name:'Close controls'}).click();};
  const open=async()=>{if(!await tray.isVisible()) await page.getByRole('button',{name:'Controls',exact:true}).click();};
  const card=key=>page.locator('.ds-scan-card[data-role="'+key+'"]');
  const mark=n=>page.locator('.ds-scan-fixture[data-scan-id="victoria-den-mount-0'+n+'"] input');
  const sensor=key=>page.locator('[data-scan-mark="'+key+'"]');
  const mode=label=>page.getByRole('button',{name:label,exact:true}).click();
  async function snapshot(frame,outcome,capability='available',evidence){
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    await page.screenshot({path:path.join(out,frame+'.png'),animations:'disabled',caret:'hide'});
    frames.push({frame,outcome,capability,ownerRules:await ownerRules(page),observations:observations.count(),
      writes:replay.commands.map(({action,channel,value,target})=>({action,channel,value,target})),...(evidence?{evidence}:{})});
    await writeFile(path.join(out,batch+'.json'),JSON.stringify(frames,null,2)+'\n'); console.log(frame,outcome);
  }
  const confirm=async(which,fn)=>{
    const done=page.waitForResponse(resp=>resp.request().method()==='POST' && resp.url().endsWith('/installed-control') && resp.request().postDataJSON().target===replay.lights[which-1].id);
    await fn();const response=await done;assert.ok(response.ok());return response.json();
  };
  const roomOccupied=async occupied=>{
    observations.set({occupied});
    await card('occupancy').filter({hasText:occupied?/Occupied/i:/Empty/i}).waitFor();
  };
  await close(); await mark(3).waitFor(); await roomOccupied(false);
  if(batch==='arrive'){
    await card('occupancy').filter({hasText:/Empty/i}).waitFor(); await snapshot('sf1-1','Empty room from the explicit Frigate occupancy event');
    observations.set({occupied:true});await card('occupancy').filter({hasText:/Occupied/i}).waitFor();await snapshot('sf1-2','New same-scan occupied measurement');
    await page.setViewportSize({width:1180,height:820});await snapshot('sf1-3','1180 px arrival with five stations');
    await page.setViewportSize({width:390,height:844});await snapshot('sf1-4','390 px arrival');
    await page.setViewportSize({width:1440,height:900});observations.set({occupied:true,activity:'reading'});
    await card('activity').filter({hasText:/Reading/i}).waitFor();await snapshot('sf1-5','Fresh Qwen reading report');
    await mode('View');const view=page.getByRole('dialog',{name:'View',exact:true});
    const graph=view.getByRole('checkbox',{name:'Inference graph'});await graph.click();assert.ok(!await card('light').isVisible());
    await snapshot('s09-1','Turned off the graph from the five-layer View menu');
    await page.keyboard.press('Escape');await snapshot('s09-2','Room remains operable with graph hidden');
    await open();await tray.getByRole('button',{name:/^Latest decision.*open Light/}).click();await snapshot('s09-decision','Light decision reachable in Controls with graph off');
  }
  if(batch==='level'){
    const target=mark(3);await target.locator('..').hover();await snapshot('sf2-1','Projected rear-right label with current readback');
    const before=replay.commands.length,levelBefore=replay.lights[2].brightness_pct;
    const release=await previewFixtureDrag({page,slider:target,touch:false});
    assert.equal(replay.commands.length,before);assert.equal(replay.lights[2].brightness_pct,levelBefore);
    await snapshot('sf2-2',levelBefore+'% to 60% by catching the projected ring. No command before release.');
    const ok=await confirm(3,release);assert.equal(ok.status,'confirmed');
    assert.equal(replay.commands.length,before+1);assert.equal(replay.lights[2].brightness_pct,60);
    await page.getByRole('button',{name:'Undo Rear right'}).waitFor();await snapshot('sf2-3','Independent receipt at the room fixture');
    replay.failures.add(replay.lights[2].id);const pre=replay.lights[2].brightness_pct;
    const failed=await confirm(3,()=>target.press('ArrowRight'));assert.equal(failed.status,'unconfirmed');
    await page.getByRole('button',{name:'Try again Rear right'}).waitFor();assert.equal(replay.lights[2].brightness_pct,pre);
    await snapshot('sf2-4','Failed request retains last confirmed readback and exposes Try again');
    replay.failures.clear();await confirm(3,()=>page.getByRole('button',{name:'Try again Rear right'}).click());
    await roomOccupied(true);await open();await snapshot('sf7-1','Controls opened on all four fixtures');
    await card('light').click();await snapshot('sf7-2','Light detail shares the confirmed receiver change');
  }
  if(batch==='carry'){
    const row=n=>tray.locator('[data-fixture-id="victoria-den-mount-0'+n+'"]');
    const lights=()=>structuredClone(replay.lights.map(({id,on,brightness_pct,kelvin})=>({id,on,brightness_pct,kelvin})));
    const prefs=()=>structuredClone([...replay.preferences.values()]);
    const edit=async(n,axis,key)=>{
      const done=await confirm(n,()=>row(n).getByRole('slider',{name:axis==='kelvin'?'Warmth':'Brightness'}).press(key));
      assert.equal(done.status,'confirmed');assert.equal(done.receipts.length,1);
      assert.equal(done.receipts[0].socket,replay.lights[n-1].id);
      assert.equal(replay.commands.at(-1).channel,axis);
      return done;
    };
    const back=()=>tray.locator('.ds-den-back button').click();
    const activity=async()=>{
      await page.locator('.ds-den-place-button').click();
      await page.getByRole('menuitem',{name:'Activity',exact:true}).click();
    };
    const save=async(task,axis,index,receipt)=>{
      const held=lights(),originalPrefs=prefs(),id=replay.lights[index].id;
      const result=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/installed-control') &&
        r.request().postDataJSON().action==='remember');
      await tray.getByRole('button',{name:new RegExp('^Save for '+task+'(?:$|:)')}).click();
      const response=await result;assert.ok(response.ok());
      const confirmation=await response.json(),body=response.request().postDataJSON();
      assert.equal(confirmation.status,'saved');assert.equal(body.scope,'household');
      assert.equal(body.event_id,receipt.event_id);assert.equal(body.activity,task);
      const pref=replay.preferences.get(confirmation.preference_id);
      const channel=axis==='warmth'?'kelvin':'brightness',actual=receipt.receipts[0].actual;
      assert.deepEqual(pref,{id:confirmation.preference_id,axis,activity:task,levels:{[id]:{on:actual.on,[channel]:actual[channel]}}});
      assert.deepEqual(lights(),held);assert.equal(prefs().length,originalPrefs.length+1);
      for(const old of originalPrefs)assert.deepEqual(replay.preferences.get(old.id),old);
      return {reported:'resting',correction:task,axis,socket:id,scope:body.scope,channelReadback:actual[channel],levels:pref.levels};
    };
    replay.setActivity('resting');observations.set({occupied:true,activity:'resting'});
    await card('activity').filter({hasText:/Resting/i}).waitFor();
    await snapshot('s04-1','Fresh report says Resting before the owner corrects it');
    await open();
    const brightness=await edit(3,'brightness','ArrowRight');
    await activity();await tray.getByRole('button',{name:'Reading',exact:true}).click();
    await tray.getByRole('button',{name:'Save for reading'}).waitFor();
    assert.equal(prefs().length,0);
    await snapshot('s04-2','Rear-right brightness confirmed, owner selected Reading; no preference stored yet');
    const levelLesson=await save('reading','brightness',2,brightness);
    await snapshot('s04-3','Saved one Reading brightness lesson for the confirmed rear-right socket','available',levelLesson);
    await back();
    const warmth=await edit(3,'kelvin','ArrowLeft');
    await activity();await tray.getByRole('button',{name:'Working',exact:true}).click();
    const warmLesson=await save('working','warmth',2,warmth);
    await snapshot('s04-warmth','Saved a separate Working warmth lesson; the previous Reading lesson and bulb levels were preserved','available',warmLesson);
    await back();
    const initial=lights(),desk=await edit(2,'kelvin','ArrowLeft'),installed=lights();
    assert.notEqual(initial[1].kelvin,installed[1].kelvin);
    assert.deepEqual(installed,initial.map((light,i)=>i===1?{...light,kelvin:desk.receipts[0].actual.kelvin}:light));
    await snapshot('s11-1','Front-right desk bulb confirmed at '+installed[1].kelvin+' K','available',{installed});
    await close();await mode('Virtual');
    const spot=page.getByRole('button',{name:/03 .*modeled/i}).first();
    await spot.focus();const id=await spot.locator('xpath=ancestor::*[@data-scan-id][1]').getAttribute('data-scan-id');
    const read=()=>page.evaluate(id=>window.__APT_ENGINE.overlay.virtualFixtureInteractionDescriptor(id),id);
    const before=await read(),writes=replay.commands.length,persisted=prefs();
    await snapshot('s11-2','Virtual head selected; installed desk warmth retained','available',{deskKelvin:installed[1].kelvin});
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction(()=>window.__APT_ENGINE.apartmentRoot.getObjectByName('aim-proposal-ray')?.visible);
    await page.keyboard.up('ArrowRight');
    const after=await read();assert.notDeepEqual(after.target,before.target);assert.equal(after.physical_commands,false);
    assert.ok(after.target && after.target.normal[2]>.65);assert.deepEqual(lights(),installed);assert.deepEqual(prefs(),persisted);
    await snapshot('s11-3','Virtual 03 aimed at the registered Floor. This authored scan has no saved sofa surface.','available',
      {modelTarget:after.target,physicalCommands:after.physical_commands,installedWrites:replay.commands.length-writes});
    await mode('Installed');await open();await row(2).getByRole('slider',{name:'Warmth'}).waitFor();
    assert.equal(Number(await row(2).getByRole('slider',{name:'Warmth'}).getAttribute('aria-valuenow')),installed[1].kelvin);
    assert.equal(replay.commands.length,writes);assert.deepEqual(lights(),installed);assert.deepEqual(prefs(),persisted);
    await snapshot('s11-4','Installed desk warmth still reads '+installed[1].kelvin+' K; all four installed readbacks and both lessons are unchanged','available',
      {installed,installedWritesDuringVirtual:replay.commands.length-writes,lessons:persisted});
  }
  if(batch==='scene'){
    const start=replay.commands.length;
    await mode('Virtual');const selected=page.locator('.ds-scan-fixture[data-mode=virtual]').filter({has:page.locator('button[aria-label*="Rear right" i]')});
    const spot=selected.locator('[data-den-scan-device]'),id=await selected.getAttribute('data-scan-id');
    await spot.focus();await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().selectedId===id,id);
    const read=id=>page.evaluate(id=>window.__APT_ENGINE.overlay.virtualFixtureInteractionDescriptor(id),id);
    const original=await read(id);assert.equal(original.physical_commands,false);
    await snapshot('sf3-1','Registered modeled fixture 03 selected');
    const surface=await page.waitForFunction(async id=>{
      const e=window.__APT_ENGINE,c=e.renderer.domElement,rect=c.getBoundingClientRect();
      const src=performance.getEntriesByType('resource').map(x=>x.name).find(url=>url.includes('/apartment-aim-presentation.mjs'));
      if(!src)return false;
      const {describeAimHit}=await import(src),descriptor=e.overlay.virtualFixtureInteractionDescriptor(id);
      const limits=e.overlay.virtualFixturesReadback().fixtures.find(f=>f.fixture_id===id).limits;
      for(const y of [.53,.6,.67,.74,.81,.46,.39]) for(const x of [.52,.46,.58,.40,.64,.34,.70]) {
        const cx=Math.round(rect.left+x*rect.width),cy=Math.round(rect.top+y*rect.height);
        if(document.elementFromPoint(cx,cy)!==c)continue;
        const hit=e.displaySurfaceHit(cx,cy);
        if(!hit || hit.normal[2]<.65)continue;
        if(describeAimHit({descriptor,limits,hit,traceBeam:(a,b)=>e.traceBeam(a,b)}).valid)
          return {x:cx,y:cy,point:hit.point,name:hit.surfaceName||'registered floor'};
      }
      return false;
    },id,{timeout:18000}).then(handle=>handle.jsonValue());
    const box=await spot.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.waitForTimeout(180);
    await page.mouse.move(surface.x,surface.y,{steps:12});
    await page.waitForFunction(()=>window.__APT_ENGINE.apartmentRoot.getObjectByName('aim-proposal-ray')?.visible);
    await snapshot('sf3-2','Fixture 03 previews a reachable horizontal surface on the authored room mesh');
    await page.mouse.up();await page.waitForFunction(({id,point})=>{
      const target=window.__APT_ENGINE.overlay.virtualFixtureInteractionDescriptor(id).target;
      return target && Math.hypot(...target.point.map((n,i)=>n-point[i]))<.04;
    },{id,point:surface.point});
    const aimed=await read(id);assert.notDeepEqual(original.target,aimed.target);assert.equal(replay.commands.length,start);
    await snapshot('sf3-3','Fixture 03 accepted '+aimed.target.kind+' at '+aimed.target.point.map(v=>v.toFixed(2)).join(', ')+' m; no receiver commands');
    const radial=page.locator('.ds-scan-fixture[data-mode=virtual] button[aria-label*="Front right" i]');
    await radial.focus();const radialId=await radial.locator('xpath=ancestor::*[@data-scan-id][1]').getAttribute('data-scan-id');
    await page.locator('[data-apt-radial-start="hub"]').waitFor();
    const initialZones=(await read(radialId)).state.radials;
    const drag=await page.waitForFunction(id=>{
      const e=window.__APT_ENGINE,host=e.picking.getHost(),rect=host.getBoundingClientRect();
      const d=e.overlay.virtualFixtureInteractionDescriptor(id),hub=document.querySelector('[data-apt-radial-start="hub"]');
      const clip=e.camera.projectionMatrix.clone().multiply(e.camera.matrixWorldInverse).multiply(e.apartmentRoot.matrixWorld);
      const plane=window.HomeApartmentDirectional.createPlaneFrame({anchor:d.display_anchor_m,clipFromLocal:clip.elements,width:host.clientWidth,height:host.clientHeight});
      const at=(z,r)=>{const a=z.azimuth_deg*Math.PI/180,p=plane.project([r*Math.cos(a),r*Math.sin(a)]);return {x:rect.x+p.x,y:rect.y+p.y};};
      for(const z of d.state.radials)for(const radius of [.08,.14,.2,.24,.3]) {
        const from=at(z,radius);
        if(document.elementFromPoint(from.x,from.y)?.closest('[data-apt-radial-start]')!==hub)continue;
        return {from,to:at(z,1.29),cross:at(d.state.radials[z.number%6],.84)};
      }
      return false;
    },radialId).then(handle=>handle.jsonValue());
    await page.mouse.move(drag.from.x,drag.from.y);await page.mouse.down();
    await page.mouse.move(drag.to.x,drag.to.y,{steps:12});
    await page.mouse.move(drag.cross.x,drag.cross.y,{steps:12});await page.mouse.up();
    const zones=(await read(radialId)).state.radials;
    const changed=zones.filter((z,i)=>initialZones[i].brightness!==z.brightness || initialZones[i].on!==z.on);
    assert.ok(changed.length,'original six-zone gesture changes at least one modeled zone');
    await snapshot('sf4-1','Fixture 02 painted '+changed.map(z=>'zone '+z.number+' to '+Math.round(100*z.brightness)+'%').join(', ')+' using the projected composer');
    assert.equal(replay.commands.length,start);await mode('Installed');await roomOccupied(true);
    await sensor('switch').hover();await snapshot('sf5-1','Switch radar at its confirmed registered label');
    await page.waitForTimeout(200);await snapshot('sf5-2','Illustrative pulse in the room');
    await sensor('pro').hover();await snapshot('sf5-3','Presence Pro at its independent saved placement');
    await sensor('lens').hover();await snapshot('sf6-1','Lens projected from its saved label');
    await sensor('lens').click();await tray.getByText(/Camera viewpoint unavailable/).waitFor();
    await snapshot('sf6-2','Picture panel available. Existing Victoria camera-pose guard denies a viewpoint flight.','waiting for certified pose');
  }
  if(batch==='phone'){
    await roomOccupied(true);await snapshot('sf-phone','Occupied scan-first phone with closed sheet');await roomOccupied(false);
    const client=await page.context().newCDPSession(page);await client.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
    const touch=(type,points)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([x,y])=>({x,y,id:1}))});
    const before=replay.commands.length,levelBefore=replay.lights[2].brightness_pct;
    const release=await previewFixtureDrag({page,slider:mark(3),touch:true});
    assert.equal(replay.commands.length,before);assert.equal(replay.lights[2].brightness_pct,levelBefore);
    await snapshot('sf8-1','420 ms touch hold, contact zoom and ring pickup. Preview 60% before the lift.');
    const receipt=await confirm(3,release);assert.equal(receipt.status,'confirmed');
    assert.equal(replay.commands.length,before+1);assert.equal(replay.lights[2].brightness_pct,60);
    await roomOccupied(true);const s=await sensor('switch').boundingBox();await touch('touchStart',[[s.x+s.width/2,s.y+s.height/2]]);await page.waitForTimeout(430);
    await snapshot('sf8-2','Held the registered switch mark');await touch('touchEnd',[]);
    await open();await snapshot('sf8-3','Controls sheet half detent');
    await tray.getByRole('button',{name:/^Den camera,/}).click();await tray.getByText(/Camera viewpoint unavailable/).waitFor();
    await snapshot('sf8-4','Camera observation in the phone sheet; calibrated viewpoint unavailable','waiting for certified pose');
    await close();await roomOccupied(false);replay.failures.add(replay.lights[2].id);
    await confirm(3,()=>mark(3).press('ArrowRight'));await page.getByRole('button',{name:'Try again Rear right'}).waitFor();
    await snapshot('sf8-5','Unconfirmed phone change with its local retry');
  }
}, {width:phone?390:1440,height:phone?844:900,scene:true});
