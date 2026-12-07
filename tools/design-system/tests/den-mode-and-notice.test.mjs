import {deferred} from '../tray-proof/deferred.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { withDen } from '../tray-proof/app-shell.mjs';

test('an isolated lighting outage keeps the room live and restores actual readings without a write', async () => {
  await withDen('den-bridge-recovery', async ({page,tray,replay}) => {
    const endpoint=replay.runtime.installedControl;
    const previous=await page.evaluate(async url=>(await fetch(url)).json(),endpoint);
    const stale={...previous,available:false,reason:'fresh_receiver_required',targets:previous.targets.map(t=>({
      ...t,verified:false,available:false,reason:'verified_readbacks_required',channels:[],on:null,brightness_pct:null,kelvin:null
    }))};
    const routePattern='**/coordinator/installed-control';
    const disconnected=route=>{
      assert.equal(route.request().method(),'GET');
      return route.fulfill({json:stale});
    };
    await page.route(routePattern,disconnected);
    const group=tray.getByRole('group',{name:'All four',exact:true});
    await group.getByText(/^Bridge offline since/).waitFor();
    assert.equal(await group.getByRole('button',{name:'All off',exact:true}).isDisabled(),true);
    assert.equal(await tray.locator('.ds-den-fixture:not([data-detail]) .ds-status').count(),0);
    assert.equal(await page.locator('.ds-den-notice').count(),0);
    assert.equal(await page.evaluate(()=>window.HomeDS.DenScanBus.get().offline),false);
    await tray.getByRole('button',{name:'03 Rear right, details'}).click();
    const level=tray.getByRole('slider',{name:'Brightness',exact:true});
    assert.equal(await level.isDisabled(),true);
    assert.equal(await level.inputValue(),String(replay.lights[2].brightness_pct));
    await tray.getByText(/^Offline since/).waitFor();
    await page.getByText('Lighting bridge offline',{exact:true}).waitFor({state:'attached'});
    replay.lights[2].brightness_pct=65;
    replay.lights[2].kelvin=3000;
    await page.unroute(routePattern,disconnected);
    await tray.getByText(/^Last confirmed/).waitFor();
    assert.equal(await level.isEnabled(),true);
    assert.equal(await level.inputValue(),'65');
    assert.equal(await tray.getByRole('slider',{name:'Warmth',exact:true}).inputValue(),'3000');
    await page.getByText('Lighting bridge connected',{exact:true}).waitFor({state:'attached'});
    assert.deepEqual(replay.commands,[]);
  },{width:1440,height:900,scene:true});
});

for (const [width,height] of [[1440,900],[390,844]]) {
  test('each fixture mode remembers its detail and one outage notice owns retry at '+width, async () => {
    await withDen('den-mode-and-notice-'+width, async ({page,tray,replay,receipt}) => {
      const phone = width === 390;
      const open = page.getByRole('button',{name:'Controls',exact:true});
      const row = index => tray.locator('[data-fixture-id]').nth(index);
      const current = () => page.evaluate(() => {
        const {mode,page,selectedId} = window.HomeDS.DenScanBus.get();
        return {mode,detail:page?.kind ?? null,selectedId:selectedId ?? null};
      });
      async function switchMode(next, showTray = true) {
        if (phone && await tray.isVisible()) {
          await tray.getByRole('button',{name:'Close controls'}).click();
          await tray.waitFor({state:'hidden'});
        }
        await page.locator('.den-mode').getByRole('button',{name:next,exact:true}).click();
        await page.waitForFunction(mode => window.HomeDS.DenScanBus.get().mode === mode, next.toLowerCase());
        if (showTray && !(await tray.isVisible())) await open.click();
        await tray.waitFor({state:showTray?'visible':'hidden'});
      }

      await tray.getByRole('button',{name:'01 Front left, details',exact:true}).click();
      await tray.getByRole('heading',{name:'Front left',exact:true}).waitFor();
      const installed = await current();
      await switchMode('Virtual');
      const customName='03 Rear right fixture controls';
      const customDetail=tray.getByRole('group',{name:customName,exact:true});
      await tray.getByRole('button',{name:customName,exact:true}).click();
      await customDetail.getByRole('region',{name:'Fixture outputs'}).waitFor();
      const virtual = await current();
      assert.equal(virtual.detail,'fixture');
      assert.equal(virtual.selectedId,await customDetail.getAttribute('data-fixture-id'));
      assert.notEqual(virtual.selectedId,installed.selectedId);
      await switchMode('Installed');
      await tray.getByRole('heading',{name:'Front left',exact:true}).waitFor();
      assert.deepEqual(await current(),installed);
      await page.screenshot({path:path.join(receipt.run,'installed-detail-restored.png')});
      await switchMode('Virtual');
      await customDetail.waitFor();
      assert.deepEqual(await current(),virtual);
      await page.screenshot({path:path.join(receipt.run,'virtual-detail-restored.png')});

      await page.evaluate(() => {
        const region = document.querySelector('[data-den-connection-announcement]');
        window.__outageMessages = [];
        new MutationObserver(() => window.__outageMessages.push(region.textContent))
          .observe(region,{childList:true,subtree:true,characterData:true});
      });
      replay.setOffline(true);
      await switchMode('Installed');
      await tray.getByRole('button',{name:'Controls, back'}).click();
      const notice = tray.locator('.ds-den-notice');
      const retry = notice.getByRole('button',{name:'Try again: reconnect to Victoria'});
      await retry.waitFor();
      assert.equal(await tray.getByText(/Can’t reach Victoria/).count(),1);
      await page.screenshot({path:path.join(receipt.run,'single-outage-notice.png')});

      async function attempt(recovers) {
        const received = deferred(), release = deferred();
        const holdRead = async route => {
          received.resolve();
          await release.promise;
          await route.fallback();
        };
        await page.route('**/installed-control',holdRead);
        try {
          replay.setOffline(!recovers);
          await retry.focus();
          await retry.press('Enter');
          await received.promise;
          await notice.getByText('Reconnecting to Victoria…',{exact:true}).waitFor();
          assert.ok(await tray.getByRole('tab',{selected:true}).evaluate(el=>el===document.activeElement));
        } finally {
          release.resolve();
          await page.unroute('**/installed-control',holdRead);
        }
        if (recovers) {
          await notice.waitFor({state:'hidden'});
          assert.ok(await tray.getByRole('tab',{selected:true}).evaluate(el=>el===document.activeElement));
        } else {
          await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Try again: reconnect to Victoria');
        }
      }
      await attempt(false);
      await page.waitForFunction(() => {
        const words = document.querySelector('.ds-den-notice-text');
        const glyph = words?.querySelector('[data-icon=offline] path');
        const fault = 'rgb(255, 98, 95)';
        return glyph && getComputedStyle(words).color === fault && getComputedStyle(glyph).stroke === fault;
      });
      const faultInk = await notice.locator('.ds-den-notice-text').evaluate(el => getComputedStyle(el).color);
      assert.equal(faultInk,'rgb(255, 98, 95)');
      await page.screenshot({path:path.join(receipt.run,'failed-retry-focus.png')});
      await attempt(true);
      const messages = await page.evaluate(()=>window.__outageMessages);
      assert.deepEqual(messages,['Can’t reach Victoria','Reconnecting to Victoria','Can’t reach Victoria',
        'Reconnecting to Victoria','Connected to Victoria']);

      const nextVisit = 'synthetic-next-visit';
      const prior = await page.evaluate(async url => (await fetch(url)).json(),replay.runtime.installedControl);
      await page.route('**/installed-control',route => {
        assert.equal(route.request().method(),'GET');
        return route.fulfill({json:{...prior,visit_id:nextVisit}});
      });
      await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().fixtures.visitId === id,nextVisit);
      await switchMode('Virtual');
      await row(0).waitFor();
      const afterVisitChange = await current();
      assert.deepEqual(afterVisitChange,{mode:'virtual',detail:null,selectedId:null});

      // The custom hub requires activation. Focusing an Installed slider selects it immediately.
      await tray.getByRole('button',{name:'Close controls'}).click();
      await tray.waitFor({state:'hidden'});
      const hub=page.getByRole('button',{name:'03 Rear right, modeled fixture',exact:true});
      await hub.focus();
      assert.equal(await hub.getAttribute('aria-pressed'),'false');
      await hub.press('Enter');
      const scanEditor=page.getByRole('dialog',{name:'Socket 03 Rear right, in-room controls',exact:true});
      await scanEditor.waitFor();
      const virtualMark={mode:'virtual',detail:null,selectedId:virtual.selectedId};
      assert.deepEqual(await current(),virtualMark);
      await switchMode('Installed',false);
      const mark=page.locator('.ds-scan-fixture[data-mode="installed"] [data-den-scan-device]:visible').first();
      const id=await mark.evaluate(node=>node.closest('[data-scan-id]').dataset.scanId);
      await mark.focus();
      await page.waitForFunction(id=>window.HomeDS.DenScanBus.get().selectedId===id,id);
      const installedMark={mode:'installed',detail:null,selectedId:id};
      await switchMode('Virtual',false);
      await scanEditor.waitFor();
      assert.deepEqual(await current(),virtualMark);
      await open.click();
      await customDetail.waitFor();
      assert.deepEqual(await current(),virtual);
      await switchMode('Installed',true);
      assert.deepEqual(await current(),installedMark);
      assert.deepEqual(replay.commands,[]);
      receipt.layoutNavigation = {installed,virtual,afterVisitChange,virtualMark,installedMark,faultInk,announcements:messages,commands:replay.commands};
    },{width,height,scene:true});
  });
}
