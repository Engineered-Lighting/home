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
