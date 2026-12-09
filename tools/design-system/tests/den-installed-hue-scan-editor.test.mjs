import test from 'node:test';
import assert from 'node:assert/strict';
import {withDen} from '../tray-proof/app-shell.mjs';

const socket = n => 'victoria-den-mount-0' + n;

function roomLight(page) {
  return page.evaluate(() => {
    const u = window.__APT_ENGINE.pointsMaterial.uniforms;
    return u.uDenBulbs.value.map((bulb,i) => ({
      level: Math.round(bulb.w * 100 / (.85 * 2.4)),
      color: u.uDenColors.value[i].getHexString()
    }));
  });
}

async function phoneSocketPoint(page,target) {
  await page.locator('.apt-home-shell[data-den-drawer="closed"]').waitFor();
  await target.waitFor();
  // Closing the phone sheet changes the viewport before the 3D projection
  // lands. Wait for the same reachable position across consecutive frames.
  return target.evaluate(async el=>{
    const deadline=performance.now()+8000;
    let previous=null,still=0;
    while(performance.now()<deadline) {
      await new Promise(requestAnimationFrame);
      const box=el.getBoundingClientRect();
      const x=box.x+box.width/2,y=box.y+box.height/2;
      const key=box.x+','+box.y+','+box.width+','+box.height;
      if(box.width>0&&box.height>0&&el.contains(document.elementFromPoint(x,y))) {
        still=key===previous?still+1:1;
        if(still>=4)return {x,y};
        previous=key;
      } else {
        still=0;previous=null;
      }
    }
    throw new Error('Phone socket projection did not settle at a reachable position');
  });
}

test('a quick Hue brightness tap on phone settles the room light and glow at readback, including Undo', async () => {
  await withDen('hue-phone-tap-readback', async ({page,tray,replay}) => {
    const session=await page.context().newCDPSession(page);
    const id=socket(4);
    const fixture=page.locator('.ds-scan-fixture[data-scan-id="'+id+'"]');
    const panel=fixture.locator('[data-hue-panel]');
    async function touch({x,y}) {
      await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
    async function tap(target,fraction=.5) {
      await target.click({trial:true});
      const point=await target.evaluate((el,f)=>{
        const b=el.getBoundingClientRect();
        return {x:b.left+b.width*f,y:b.top+b.height/2};
      },fraction);
      await touch(point);
    }
    async function verifySettled(level,phase) {
      await page.waitForFunction(({id,level,phase})=>{
        const fx=window.HomeDS.DenScanBus.get().fixtures;
        return !fx.busy && fx.receipt(id)?.delivery.getState().phase===phase && fx.byId(id)?.brightness===level;
      },{id,level,phase});
      assert.equal(replay.lights[3].brightness_pct,level);
      await page.waitForFunction(({id,level})=>{
        const glow=document.querySelector('[data-scan-id="'+id+'"] .ds-scan-glow');
        return window.__APT_ENGINE.pointsMaterial.uniforms.uDenBulbs.value[3].w===level/100*.85*2.4 &&
          glow && !glow.hidden && Number(glow.style.getPropertyValue('--level'))===level/100 &&
          parseFloat(glow.style.getPropertyValue('--glow-size'))===16+56*level/100;
      },{id,level},{timeout:6000}).catch(async error=>{
        const rendered=await fixture.locator('.ds-scan-glow').evaluate(glow=>({
          intensity:window.__APT_ENGINE.pointsMaterial.uniforms.uDenBulbs.value[3].w,
          glow:glow.style.getPropertyValue('--level'),diameter:glow.style.getPropertyValue('--glow-size')
        }));
        throw new Error('Expected '+phase+' '+level+'%, rendered '+JSON.stringify(rendered),{cause:error});
      });
    }
    try {
      await session.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
      await tray.getByRole('button',{name:'Close controls'}).click();
      await touch(await phoneSocketPoint(page,fixture.locator('.ds-scan-mark')));
      await panel.waitFor();
      await tap(panel.locator('[data-op=brightness]'));
      await page.emulateMedia({reducedMotion:'no-preference'});
      const before=await roomLight(page);
      assert.equal(before[3].level,40);

      // A track tap previews and commits on the same touchend, without any touchmove.
      const catchUp=replay.holdInstalledReadback();
      try {
        await tap(panel.locator('.ds-slider-control'));
        await verifySettled(50,'confirmed');
        assert.equal(await panel.getByRole('slider').getAttribute('aria-valuenow'),'50');
      } finally {catchUp();}
      await tap(fixture.getByRole('button',{name:/^Undo /}));
      await verifySettled(40,'restored');
      assert.deepEqual(await roomLight(page),before);
      assert.deepEqual(replay.commands.map(c=>[c.target,c.channel,c.value]),[[id,'brightness',50],[id,'brightness',40]]);
    } finally {await session.detach();}
  },{width:390,height:844,scene:true});
});

for (const [width,height] of [[1440,900],[390,844]]) {
  test('Installed Hue scan editor previews and confirms each bulb independently at ' + width, async () => {
    await withDen('hue-in-scan-' + width, async ({page,tray,replay}) => {
      await tray.getByRole('button',{name:'Close controls'}).click();
      const bulb = n => page.locator('.ds-scan-fixture[data-scan-id="' + socket(n) + '"]');
      const hub = n => bulb(n).locator('.ds-scan-mark');
      const editor = n => bulb(n).locator('[data-hue-panel]');
      const panel = editor(3);
      const session = width===390 ? await page.context().newCDPSession(page) : null;
      if (session) await session.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
      const press = async (x,y) => {
        if (session) await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        else {await page.mouse.move(x,y);await page.mouse.down();}
      };
      const move = async (x,y) => {
        if (session) await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y}]});
        else await page.mouse.move(x,y);
      };
      const release = async () => {
        if (session) await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        else await page.mouse.up();
      };
      async function select(n) {
        const target=hub(n);
        if (!session) {await target.click();return;}
        const p=await phoneSocketPoint(page,target);
        await press(p.x,p.y);await release();
      }
      try {
        await select(3);await panel.waitFor();
        const anchor=await panel.boundingBox(),before=await roomLight(page);
        assert.equal(before[2].level,40);
        await panel.locator('[data-op=brightness]').click();
        const input=panel.getByRole('slider');
        await input.focus();assert.deepEqual(await panel.boundingBox(),anchor);
        const spacing=await panel.evaluate(el=>{
          const bounds=selector=>el.querySelector(selector).getBoundingClientRect();
          const label=bounds('.ds-slider-label'),track=bounds('.ds-slider-control'),value=bounds('.ds-slider-readout');
          return {label:label.width,value:value.width,beforeTrack:track.left-label.right,afterTrack:value.left-track.right,
            sameBaseline:label.top===value.top,headerAligned:bounds('.ds-vf-socket').left===label.left};
        });
        assert.deepEqual(spacing,{label:72,value:48,beforeTrack:8,afterTrack:8,sameBaseline:true,headerAligned:true});
        await page.keyboard.down('PageUp');await page.keyboard.down('PageUp');
        await page.waitForFunction(()=>Math.round(window.__APT_ENGINE.pointsMaterial.uniforms.uDenBulbs.value[2].w*100/(.85*2.4))===60);
        assert.equal(await input.getAttribute('aria-valuenow'),'60');
        const held=await roomLight(page);
        assert.deepEqual(held.filter((_,i)=>i!==2),before.filter((_,i)=>i!==2));
        assert.equal(replay.commands.length,0);assert.equal(replay.lights[2].brightness_pct,40);

        // Pause the synthetic receiver so a request cannot be mistaken for a readback.
        let acknowledge,received;
        const gate=new Promise(resolve=>{acknowledge=resolve;});
        const request=new Promise(resolve=>{received=resolve;});
        const hold=async route=>{
          if(route.request().method()==='POST'){received(route.request().postDataJSON());await gate;}
          await route.fallback();
        };
        await page.route('**/coordinator/installed-control',hold);
        try {
          await page.keyboard.up('PageUp');
          const packet=await Promise.race([request,page.waitForTimeout(4000).then(()=>{throw Error('No synthetic write after key release');})]);
          assert.equal(packet.target,socket(3));assert.equal(packet.channel,'brightness');assert.equal(packet.value,60);
          assert.equal(replay.lights[2].brightness_pct,40);
        } finally {acknowledge();}
        await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().fixtures.byId(id)?.brightness===60,socket(3),{timeout:6000});
        await page.unroute('**/coordinator/installed-control',hold);
        assert.deepEqual(replay.lights.map(l=>l.brightness_pct),[40,40,60,40]);
        await panel.getByRole('button',{name:'Done'}).click();
        await panel.locator('[data-op=kelvin]').click();await input.waitFor();
        assert.deepEqual(await panel.boundingBox(),anchor);

        const outside=panel.locator('.ds-slider-control');
        const rail=await outside.boundingBox(),x=rail.x+rail.width/2,y=rail.y+rail.height/2;
        await press(x-16,y);await move(x,y);
        await page.waitForFunction(()=>document.querySelector('[data-hue-panel] input')?.getAttribute('aria-valuenow')==='3300');
        await page.waitForFunction(hex=>window.__APT_ENGINE.pointsMaterial.uniforms.uDenColors.value[2].getHexString()!==hex,before[2].color);
        const warm=await roomLight(page);
        assert.equal(replay.commands.length,1);assert.equal(replay.lights[2].kelvin,3000);
        assert.deepEqual(warm.filter((_,i)=>i!==2),before.filter((_,i)=>i!==2));
        await release();
        await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().fixtures.byId(id)?.kelvin===3300,socket(3));
        assert.deepEqual(replay.commands.map(c=>[c.target,c.channel,c.value]),[[socket(3),'brightness',60],[socket(3),'kelvin',3300]]);
        assert.deepEqual(replay.lights.map(l=>l.kelvin),[3000,3000,3300,3000]);

        // Dropping keyboard ownership in the scan cancels the unfinished preview.
        await input.focus();await page.keyboard.down('ArrowRight');await page.keyboard.press('Shift+Tab');await page.keyboard.up('ArrowRight');
        await page.waitForFunction(hex=>window.__APT_ENGINE.pointsMaterial.uniforms.uDenColors.value[2].getHexString()===hex,warm[2].color);
        await input.focus();await page.keyboard.down('ArrowRight');await page.keyboard.press('Escape');await page.keyboard.up('ArrowRight');
        await panel.locator('[data-op=kelvin]').waitFor();assert.equal(replay.commands.length,2);
        assert.deepEqual(await panel.boundingBox(),anchor);
        await panel.locator('[data-op=kelvin]').press('Escape');await panel.waitFor({state:'hidden'});
        assert.equal(await bulb(3).locator('[data-den-scan-device]').evaluate(el=>el===document.activeElement),true);

        await select(4);const other=editor(4);await other.locator('[data-op=brightness]').click();
        const otherInput=other.getByRole('slider');await otherInput.focus();await otherInput.press('ArrowRight');
        await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().fixtures.byId(id)?.brightness===41,socket(4));
        assert.deepEqual(replay.lights.map(l=>l.brightness_pct),[40,40,60,41]);
        assert.equal(replay.commands.length,3);assert.equal(replay.commands[2].target,socket(4));
        const undo=bulb(4).getByRole('button',{name:/^Undo /});
        await undo.click();
        await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().fixtures.byId(id)?.brightness===40,socket(4));
        assert.deepEqual(replay.lights.map(l=>l.brightness_pct),[40,40,60,40]);
        assert.equal(await bulb(4).locator('[data-den-scan-device]').evaluate(el=>el===document.activeElement),true);

        // Capability comes from the selected receiver, even while the other bulbs are tunable.
        replay.lights[1].channels=['power','brightness'];
        replay.lights[1].min_kelvin=null;replay.lights[1].max_kelvin=null;
        await page.evaluate(()=>window.HomeDS.DenScanBus.get().fixtures.refresh());
        // This pose puts a sensor at 02's center. Focusing the socket is its keyboard entry.
        await bulb(2).locator('[data-den-scan-device]').focus();await editor(2).waitFor();
        assert.equal(await editor(2).locator('[data-op=brightness]').isEnabled(),true);
        assert.equal(await editor(2).locator('[data-op=kelvin]').count(),0);
        replay.lights[1].available=false;replay.lights[1].reason='read_only';
        await page.evaluate(()=>window.HomeDS.DenScanBus.get().fixtures.refresh());
        await page.waitForFunction(()=>!document.querySelector('[data-hue-panel] [data-op]:enabled'));
        assert.equal(replay.commands.length,4);
      } finally {await session?.detach();}
    },{width,height,scene:true});
  });
}

for (const [width,height] of [[1440,900],[390,844]]) {
  test('Installed Hue editor accepts real input with the Controls drawer open at ' + width, async () => {
    await withDen('hue-in-scan-open-controls-' + width, async ({page,tray,replay,receipt}) => {
      const phone=width===390;
      const session=phone ? await page.context().newCDPSession(page) : null;
      const tapPoint=async ({x,y})=>{
        if(!session){await page.mouse.click(x,y);return;}
        await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      };
      const pointOf=(el,fraction=.5)=>el.evaluate((node,f)=>{
        const rect=node.getBoundingClientRect();
        return {x:rect.left+rect.width*f,y:rect.top+rect.height/2};
      },fraction);
      try {
        if(session)await session.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
        if(!phone){
          // A detail in the open right drawer must not own other scan sockets.
          await tray.locator('[data-fixture-id="'+socket(4)+'"]').getByRole('button',{name:/details/}).click();
          await tray.getByRole('heading',{name:'Rear left',exact:true}).waitFor();
        }
        const hit=await page.evaluate(async exclude=>{
          const deadline=performance.now()+8000;
          let prior='',still=0;
          while(performance.now()<deadline){
            await new Promise(requestAnimationFrame);
            const tray=document.querySelector('.ds-den-tray[data-open=true]')?.getBoundingClientRect();
            if(!tray)continue;
            let reachable=null;
            for(const el of document.querySelectorAll('.ds-scan-fixture[data-mode=installed][data-can-level=true]:not([hidden]) .ds-scan-mark')){
              const id=el.closest('[data-scan-id]').dataset.scanId;
              if(id===exclude)continue;
              const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
              if(r.width && r.height && el.contains(document.elementFromPoint(x,y))){reachable={id,x,y};break;}
            }
            // A ready tray can precede the matching room projection. Require
            // successive painted hits before sending one real input event.
            const key=reachable && [reachable.id,reachable.x,reachable.y,tray.left,tray.top].join(',');
            still=key && key===prior?still+1:1;
            prior=key;
            if(reachable && still>=4){
              const events=[],lifetime=new AbortController();
              window.__hueScanTap={events,lifetime};
              const record=event=>events.push({type:event.type,
                id:event.target.closest?.('[data-scan-id]')?.dataset.scanId || null,pointer:event.pointerType,
                x:event.clientX,y:event.clientY});
              for(const event of ['pointerdown','pointerup','pointercancel'])document.addEventListener(event,record,{capture:true,signal:lifetime.signal});
              return reachable;
            }
          }
          throw Error('No reachable Installed Hue socket settled with Controls open');
        },phone?null:socket(4));
        const bulb=page.locator('.ds-scan-fixture[data-scan-id="'+hit.id+'"]');
        const panel=bulb.locator('[data-hue-panel]');
        await tapPoint(hit);
        const observed=await page.evaluate(()=>{
          const {events,lifetime}=window.__hueScanTap;lifetime.abort();delete window.__hueScanTap;return events;
        });
        receipt.hueOpenDrawerTap={planned:hit,events:observed};
        assert.deepEqual(observed.map(e=>[e.type,e.id,e.pointer]),[
          ['pointerdown',hit.id,phone?'touch':'mouse'],['pointerup',hit.id,phone?'touch':'mouse']]);
        await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().hueEditorId===id,hit.id);
        await panel.waitFor();
        const drawer=await tray.boundingBox(),editor=await panel.boundingBox();
        assert.ok(phone?editor.y+editor.height<drawer.y:editor.x+editor.width<drawer.x);
        if(!phone)assert.equal(await tray.getByRole('heading',{name:'Rear left',exact:true}).isVisible(),true);

        await tapPoint(await pointOf(panel.locator('[data-op=brightness]')));
        const track=panel.locator('.ds-slider-control');await track.waitFor();
        await tapPoint(await pointOf(track,.7));
        await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().fixtures.byId(id)?.brightness>40,hit.id);
        assert.equal(replay.commands.length,1);
        assert.equal(replay.commands[0].target,hit.id);
        assert.equal(replay.commands[0].channel,'brightness');
        const changed=replay.lights.find(light=>light.id===hit.id);
        assert.equal(changed.brightness_pct,replay.commands[0].value);
        assert.ok(replay.lights.filter(light=>light.id!==hit.id).every(light=>light.brightness_pct===40));
        assert.equal(await tray.isVisible(),true);

        const slider=panel.getByRole('slider');await slider.focus();await slider.press('Escape');
        await panel.locator('[data-op=kelvin]').waitFor();
        assert.equal(await tray.isVisible(),true);
        if(phone){
          const grip=tray.getByRole('slider',{name:'Sheet height'});
          await grip.press('End');
          await page.locator('.ds-den-tray[data-open=true][data-detent=full]').waitFor();
          await panel.waitFor({state:'hidden'});
          assert.equal(replay.commands.length,1);
          await grip.press('Home');
          await page.locator('.ds-den-tray[data-open=true][data-detent=half]').waitFor();
          await panel.waitFor();
        }
        await tapPoint(await pointOf(panel.locator('[data-op=kelvin]')));
        await panel.getByRole('slider').waitFor();
        await tapPoint(await pointOf(panel.locator('.ds-slider-control'),.5));
        await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().fixtures.byId(id)?.kelvin!==3000,hit.id);
        assert.deepEqual(replay.commands.map(c=>[c.target,c.channel]),[[hit.id,'brightness'],[hit.id,'kelvin']]);
        assert.equal(await tray.isVisible(),true);
        if(!phone){
          // A physical drawer click still belongs to the drawer while a room
          // slider is open. Same-tab selection returns the tray to its list.
          await tapPoint(await pointOf(tray.getByRole('tab',{name:'Controls'})));
          await tray.locator('[data-fixture-id="'+socket(1)+'"]').waitFor();
          assert.equal(replay.commands.length,2);
          await panel.getByRole('slider').press('Escape');
          await panel.locator('[data-op=brightness]').press('Escape');
          await panel.waitFor({state:'hidden'});

          const trayEdge=(await tray.boundingBox()).x;
          const visible=await page.evaluate(edge=>[...document.querySelectorAll('.ds-scan-fixture[data-mode=installed]:not([hidden]) .ds-scan-mark')]
            .flatMap(el=>{
              const rect=el.getBoundingClientRect(),x=rect.left+rect.width/2,y=rect.top+rect.height/2;
              return x>0 && y>0 && x<edge && rect.width && rect.height ? [{id:el.closest('[data-scan-id]').dataset.scanId,x}] : [];
            }).sort((a,b)=>a.x-b.x),trayEdge);
          assert.ok(visible.length>=2,'fixtures are exposed on both sides of the scan');
          for(const [index,{id}] of visible.entries()){
            const item=page.locator('.ds-scan-fixture[data-scan-id="'+id+'"]');
            const openPanel=item.locator('[data-hue-panel]');
            const reachable=await page.waitForFunction(key=>{
              const el=document.querySelector('[data-scan-id="'+key+'"] .ds-scan-mark');
              const r=el.getBoundingClientRect();
              for(const ox of [.5,.25,.75])for(const oy of [.5,.25,.75]){
                const x=r.left+ox*r.width,y=r.top+oy*r.height;
                if(el.contains(document.elementFromPoint(x,y)))return {x,y};
              }
              return false;
            },id);
            await tapPoint(await reachable.jsonValue());
            await openPanel.waitFor();
            const bounds=await openPanel.boundingBox();assert.ok(bounds.x+bounds.width<trayEdge);
            if(index===visible.length-1){
              await tapPoint(await pointOf(openPanel.locator('[data-op=brightness]')));
              const rightmostTrack=openPanel.locator('.ds-slider-control');await rightmostTrack.waitFor();
              await tapPoint(await pointOf(rightmostTrack,.85));
              await page.waitForFunction(key=>window.HomeDS.DenScanBus.get().fixtures.byId(key)?.brightness>=82,id);
              assert.equal(replay.commands.at(-1).target,id);
              assert.equal(replay.commands.at(-1).channel,'brightness');
              await openPanel.getByRole('slider').press('Escape');
            }
            await openPanel.locator('[data-op=brightness]').press('Escape');
            await openPanel.waitFor({state:'hidden'});
            assert.equal(await tray.isVisible(),true);
          }
          receipt.hueFixturesReachableWithDrawer=visible;
        }
      }finally{await session?.detach();}
    },{width,height,scene:true});
  });
}
