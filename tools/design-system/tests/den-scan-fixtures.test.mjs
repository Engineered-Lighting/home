import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {APP_SRC,loadBabel,loadPrecompiledRuntime,compileJsx} from '../../lib/precompiled-jsx.mjs';
import {withDen} from '../tray-proof/app-shell.mjs';

test('emitter-plane inverse recovers physical metres at a perspective tilt and fixture IDs require registered identity',async()=>{
  const source=await readFile(new URL('../../../app/src/design-system/den-scan-fixtures.jsx',import.meta.url),'utf8');
  const runtime=loadPrecompiledRuntime(),babel=loadBabel(APP_SRC,runtime);
  const context={React:{},window:{HomeDS:{}}};
  vm.runInNewContext(compileJsx(babel,runtime,'den-scan-fixtures.jsx',source).code,context);
  const {plane,fixtureKey,ringShape}=context.window.HomeDS.denScanFixtureGeometry;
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
  assert.equal(fixtureKey('victoria-den-proposed-fixture-01','installed'),null);
  assert.equal(fixtureKey('victoria-den-proposed-fixture-01','installed','victoria-den-mount-01'),'victoria-den-mount-01');
  assert.equal(fixtureKey('echo-den-mount-03-virtual-fixture','installed'),null);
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
    const undo=fixture.getByRole('button',{name:'Undo Rear right'});
    assert.equal(await undo.evaluate(el=>{
      const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      return r.width>=44 && r.height>=44 && [[-21,0],[21,0],[0,-21],[0,21]].every(([dx,dy])=>
        el.contains(document.elementFromPoint(x+dx,y+dy)));
    }),true);
    assert.ok(replay.commands.every(c=>c.target===socket && c.channel==='brightness'));
  },{width:1440,height:900,scene:true});
});
