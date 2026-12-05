import assert from 'node:assert/strict';
import test from 'node:test';
import {withSpecimen} from '../proof-helpers.mjs';
import {commandLifecycle, verifyReceiptKeys} from './command-proof.mjs';

test('button holds a focused receipt and uses the platform undo chord',()=>verifyReceiptKeys('button','All on','Control'));
test('Button traces painted requests, receipts, focus handoffs and timeout',()=>commandLifecycle('button','All on','All off'));
test('Group commands transfer one visible glyph and ignore a superseded reply',async()=>{
  await withSpecimen(async ({page})=>{
    await page.clock.install(); await page.getByLabel('Response time').selectOption('1000');
    const live=page.locator('[data-live]'), on=live.getByRole('button',{name:'All on',exact:true}), off=live.getByRole('button',{name:'All off',exact:true});
    await on.focus(); await page.keyboard.press('Enter'); await page.clock.runFor(250);
    assert.equal(await on.locator('[data-icon=busy]').count(),1);
    await off.focus(); await page.keyboard.press('Space');
    assert.equal(await on.locator('[data-icon=busy]').count(),0);
    assert.equal(await off.locator('[data-icon=busy]').count(),1);
    await page.clock.runFor(760); assert.equal(await live.getByRole('button',{name:/^Undo/}).count(),0);
    await page.clock.runFor(250); assert.match(await live.getByRole('status').innerText(),/All off, confirmed/);
    await off.press('Enter'); assert.equal(await page.locator('#button').getAttribute('data-phase'),'note');
    assert.equal(await live.getByRole('status').innerText(),'Already off');
  },{name:'button'});
});
test('A standalone Button holds its own busy glyph and draws Copy only after a successful callback',async()=>{
  await withSpecimen(async ({page})=>{
    await page.clock.install({time:new Date('2026-12-04T10:00:00Z')});
    await page.clock.pauseAt(new Date('2026-12-04T10:00:01Z'));
    await page.evaluate(()=>{
      const div=document.createElement('div'); document.body.append(div);
      const root=ReactDOM.createRoot(div);
      window.renderButtonProbe=busy=>ReactDOM.flushSync(()=>root.render(React.createElement(HomeDS.Button,{
        label:'Copy probe',behavior:'copy',busy, onPress:()=>new Promise((yes,no)=>{ window.writeSucceeded=yes; window.writeFailed=no; }),
      })));
      window.renderButtonProbe(false);
    });
    const button=page.getByRole('button',{name:'Copy probe'});
    const original=await button.boundingBox();
    await page.evaluate(()=>window.renderButtonProbe(true));
    assert.equal(await button.getAttribute('aria-busy'),'true');
    await page.clock.runFor(199); assert.equal(await button.locator('[data-icon=busy]').count(),0);
    await page.clock.runFor(2); assert.equal(await button.locator('[data-icon=busy]').count(),1);
    await page.evaluate(()=>window.renderButtonProbe(false));
    await page.clock.runFor(495); assert.equal(await button.locator('[data-icon=busy]').count(),1);
    await page.clock.runFor(6); assert.equal(await button.locator('[data-icon=busy]').count(),0);
    assert.equal((await button.boundingBox()).width,original.width);
    await button.press('Enter'); await page.evaluate(()=>window.writeFailed(new Error('simulated clipboard rejection')));
    assert.equal(await button.locator('[data-icon=check]').count(),0);
    await button.press('Enter'); assert.equal(await button.locator('[data-icon=check]').count(),0);
    await page.evaluate(()=>window.writeSucceeded()); await page.clock.runFor(20); await button.locator('[data-icon=check]').waitFor();
    assert.equal(await button.locator('[data-icon=check]').count(),1);
    await page.clock.fastForward(2501); assert.equal(await button.locator('[data-icon=copy]').count(),1);
  },{name:'button'});
});
test('Button exposes named links, focusable disabled Send, copy feedback and phone hits',async()=>{
  await withSpecimen(async ({page})=>{
    const pick=page.getByRole('button',{name:'Victoria Den'});
    await pick.click(); await page.getByRole('menu').waitFor(); assert.equal(await pick.getAttribute('aria-expanded'),'true');
    await page.keyboard.press('Escape'); await page.waitForFunction(()=>document.activeElement.matches('.ds-button[aria-haspopup=menu]'));
    assert.equal(await pick.getAttribute('aria-expanded'),'false');
    const send=page.getByRole('button',{name:'Send message'}); await send.focus();
    assert.equal(await send.evaluate(el=>el===document.activeElement && !el.disabled && el.getAttribute('aria-disabled')==='true'),true);
    const copy=page.getByRole('button',{name:'Copy entity id'}); const width=(await copy.boundingBox()).width;
    await copy.press('Enter'); await copy.locator('[data-icon=check]').waitFor();
    assert.equal((await copy.boundingBox()).width,width);
    assert.equal((await pick.boundingBox()).height,44);
    assert.ok(await page.getByRole('link',{name:'Den camera, Seated on the sofa, 4 s ago'}).isVisible());
  },{name:'button',width:390});
});
