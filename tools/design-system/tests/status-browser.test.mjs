
import assert from 'node:assert/strict';
import test from 'node:test';
import {withSpecimen} from '../proof-helpers.mjs';
import {recordClock} from './field-status-clock.mjs';

test('Status holds and expires receipts, restores focus, announces both outcomes and exposes one retry',async()=>{
  await withSpecimen(async({page})=>{
    const {live,timing,tick,phase,save}=await recordClock(page,'status');
    const sender=live.getByRole('button',{name:'Set brightness to 60%'});
    const action=name=>live.getByRole('button',{name:new RegExp('^'+name)});
    const spinner=live.locator('[data-icon=busy]');
    const outcome=page.getByLabel('Simulated outcome');
    await sender.press('Enter');
    await phase('sending'); assert.equal(await spinner.count(),0);
    await tick(timing.busyDelay-1); assert.equal(await spinner.count(),0);
    await tick(1); assert.equal(await spinner.count(),1);
    await tick(timing.busyHold-1); await phase('sending');
    await tick(1); await phase('confirmed'); assert.equal(await spinner.count(),0);
    assert.equal(await live.getByRole('status').innerText(),'Confirmed 60%.');
    const undo=action('Undo');
    await undo.focus(); await tick(timing.receipt+1000); await phase('confirmed');
    await undo.press('Escape'); assert.ok(await sender.evaluate(el=>el===document.activeElement));
    await undo.press('Enter'); await phase('sending');
    assert.ok(await sender.evaluate(el=>el===document.activeElement)); assert.equal(await undo.count(),0);
    await tick(timing.busyDelay+timing.busyHold); await phase('restored');
    await tick(timing.note-1); await phase('restored'); await tick(1); await phase('idle');
    await outcome.selectOption('timeout'); await sender.press('Enter');
    await tick(timing.fail-1); await phase('sending'); await tick(1); await phase('failed');
    const retry=action('Try again'); assert.equal(await retry.count(),1);
    assert.match(await live.getByRole('status').innerText(),/couldn.t confirm 60%/i);
    await outcome.selectOption('confirm'); await retry.press('Space');
    assert.equal(await retry.count(),0); assert.ok(await sender.evaluate(el=>el===document.activeElement));
    await tick(timing.busyDelay+timing.busyHold); await phase('confirmed');
    await tick(timing.receipt-1); await phase('confirmed'); await tick(1); await phase('idle');
    await save();
  },{name:'status'});
});
test('Status inline action has a 44 by 44 phone target and legible picture faults',async()=>{
  await withSpecimen(async({page})=>{
    const live=page.locator('[data-live]');
    await live.getByRole('button',{name:'Set brightness to 60%'}).tap();
    const undo=live.getByRole('button',{name:/^Undo/});
    await undo.waitFor();
    const hit=await undo.evaluate(button=>{
      const ps=getComputedStyle(button,'::before'); const r=button.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
      return {width:parseFloat(ps.width),height:r.height,edges:[[-21,0],[21,0],[0,-21],[0,21]].map(([dx,dy])=>button.contains(document.elementFromPoint(x+dx,y+dy)))};
    });
    assert.ok(hit.width>=44);assert.equal(hit.height,44);assert.deepEqual(hit.edges,[true,true,true,true]);
    const picture=page.locator('[data-surface=picture]');
    assert.notEqual(await picture.locator('.ds-status-glyph').evaluate(e=>getComputedStyle(e).color),
      await picture.locator('.ds-status-words').evaluate(e=>getComputedStyle(e).color));
    await page.emulateMedia({reducedMotion:'reduce',forcedColors:'active'});
    assert.equal(await page.locator('[data-glyph=busy] svg').first().evaluate(e=>getComputedStyle(e).animationName),'ds-status-pulse');
  },{name:'status',width:390});
});
