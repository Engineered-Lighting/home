import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withSpecimen, evidenceDir } from '../proof-helpers.mjs';

export async function commandLifecycle(name, command, other) {
  await withSpecimen(async ({ page }) => {
    const section = page.locator('#' + name);
    const live = section.locator('[data-live]');
    const sender = live.getByRole('button', {name:command, exact:true});
    const second = live.getByRole('button', {name:other, exact:true});
    const action = prefix => live.getByRole('button', {name:new RegExp('^' + prefix)});
    const phase = key => page.waitForFunction(([name,key]) => document.getElementById(name).dataset.phase === key,[name,key]);
    const outcome = page.getByLabel('Simulated outcome');
    await page.evaluate(() => {
      window.HomeDSPreviewTrace = [];
      window.glyphEvents = [];
      const live = document.querySelector('[data-live]');
      let shown = false;
      new MutationObserver(() => {
        const visible = !!live.querySelector('[data-icon=busy]');
        if (visible !== shown) {
          shown = visible; window.glyphEvents.push({at:performance.now(), visible});
        }
      }).observe(live,{childList:true,subtree:true,attributes:true});
    });
    await sender.focus();
    await page.keyboard.down('Enter'); await page.keyboard.down('Enter'); await page.keyboard.up('Enter');
    await phase('sending');
    await live.locator('[data-icon=busy]').first().waitFor();
    await phase('confirmed');
    assert.match(await live.getByRole('status').innerText(), /confirmed|Noted/i);
    await action('Undo').focus(); await page.keyboard.press('Enter'); await phase('sending');
    assert.equal(await action('Undo').count(),0);
    assert.equal(await sender.evaluate(el=>el===document.activeElement),true);
    assert.equal(await live.locator('.ds-status').getAttribute('data-tone'),'default');
    await phase('restored');
    await outcome.selectOption('fail');
    await second.focus(); await page.keyboard.press('Space');
    await phase('failed');
    assert.match(await live.getByRole('alert').innerText(),/couldn.t/i);
    assert.equal(await live.locator('.ds-status').getAttribute('data-tone'),'wrong');
    await outcome.selectOption('confirm');
    await action('Try again').focus(); await page.keyboard.press('Enter'); await phase('sending');
    assert.equal(await action('Try again').count(),0);
    assert.equal(await second.evaluate(el=>el===document.activeElement),true);
    assert.equal(await live.locator('.ds-status').getAttribute('data-tone'),'default');
    await phase('confirmed');
    await outcome.selectOption('timeout');
    await sender.click(); await phase('failed');
    const trace = await page.evaluate(() => ({ events:window.HomeDSPreviewTrace, glyphs:window.glyphEvents, timing:HomeDS.readTiming() }));
    const starts=trace.events.filter(e=>e.phase==='sending'&&!e.busy);
    assert.equal(starts.length,5,'held Enter sends once');
    const start=starts[0].at, delay=trace.glyphs[0].at-start, hold=trace.glyphs[1].at-trace.glyphs[0].at;
    const last=trace.events.at(-1).at-starts.at(-1).at;
    assert.ok(delay >= trace.timing.busyDelay-12 && delay <= trace.timing.busyDelay+160, 'delayed painted glyph '+delay);
    assert.ok(hold >= trace.timing.busyHold-30 && hold <= trace.timing.busyHold+160, 'painted glyph hold '+hold);
    assert.ok(Math.abs(last-trace.timing.fail)<160, 'timeout '+last);
    const relative = events => events.map(({at,...rest})=>({ms:+(at-start).toFixed(1),...rest}));
    if (process.env.DS_RECORD !== '1') return;
    await mkdir(evidenceDir,{recursive:true});
    await writeFile(path.join(evidenceDir,name+'-lifecycle.json'),JSON.stringify({
      component:name, tokenMilliseconds:trace.timing, firstGlyphDelayMs:+delay.toFixed(1), firstGlyphHoldMs:+hold.toFixed(1),
      timeoutMs:+last.toFixed(1), events:relative(trace.events), paintedGlyphs:relative(trace.glyphs),
    },null,2)+'\n');
  },{name});
}

export async function verifyReceiptKeys(name, command, modifier) {
  await withSpecimen(async ({page})=>{
    await page.clock.install();
    const live=page.locator('[data-live]'), section=page.locator('#'+name);
    const sender=live.getByRole('button',{name:command,exact:true});
    await page.getByLabel('Response time').selectOption('100'); await sender.focus(); await page.keyboard.press('Enter');
    await page.clock.runFor(120);
    assert.equal(await section.getAttribute('data-phase'),'confirmed');
    const undo=live.getByRole('button',{name:/^Undo/}); await undo.focus();
    await page.clock.fastForward(8100); assert.equal(await section.getAttribute('data-phase'),'confirmed');
    await page.keyboard.press(modifier+'+Shift+z'); assert.equal(await section.getAttribute('data-phase'),'confirmed');
    await page.keyboard.press(modifier+'+z'); assert.equal(await section.getAttribute('data-phase'),'sending');
    await page.clock.runFor(120); assert.equal(await section.getAttribute('data-phase'),'restored');
    await page.clock.fastForward(4001); assert.equal(await section.getAttribute('data-phase'),'idle');
    assert.equal(await sender.evaluate(el=>el===document.activeElement),true);
  },{name});
}
