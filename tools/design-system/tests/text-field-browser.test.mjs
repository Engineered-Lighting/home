
import assert from 'node:assert/strict';
import test from 'node:test';
import {withSpecimen} from '../proof-helpers.mjs';
import {recordClock} from './field-status-clock.mjs';

test('Composer retains a timed-out draft, retries its client id and owns the reply Undo',async()=>{
  await withSpecimen(async({page})=>{
    const {live,timing,tick,phase,save}=await recordClock(page,'text-field');
    const input=live.getByRole('textbox',{name:'Message'}), send=live.getByRole('button',{name:'Send message'});
    const spinner=send.locator('[data-icon=busy]'), outcome=page.getByLabel('Simulated outcome');
    const draft='Dim the den to 40%';
    await outcome.selectOption('timeout'); await input.fill(draft); await input.press('Enter');
    assert.ok(await input.getAttribute('readonly')!==null);
    await input.press('x');assert.equal(await input.inputValue(),draft);
    await tick(timing.busyDelay-1); assert.equal(await spinner.count(),0);
    await tick(1); assert.equal(await spinner.count(),1);
    await tick(timing.fail-timing.busyDelay-1); await phase('sending'); await tick(1); await phase('failed');
    assert.equal(await input.getAttribute('readonly'),null);
    assert.equal(await live.locator('.ds-field-message').innerText(),"Couldn't send");
    assert.equal(await live.locator('.ds-field [aria-live]').innerText(),"Couldn't send. Message kept.");
    assert.equal(await live.getByRole('button',{name:/Try again/}).count(),0);
    await outcome.selectOption('confirm'); await send.press('Enter');
    assert.equal(await live.locator('.ds-field-message').count(),0);
    await tick(timing.busyDelay); assert.equal(await spinner.count(),1);
    await tick(timing.busyHold-1); assert.equal(await spinner.count(),1);
    await tick(1); assert.equal(await input.inputValue(),'');
    assert.equal(await live.locator('[data-message-id]').count(),1);
    await tick(timing.busyDelay+timing.busyHold);
    const undo=live.getByRole('button',{name:'Undo'}); assert.equal(await undo.count(),1);
    await undo.focus(); await tick(timing.receipt+1); await phase('confirmed');
    await undo.press('Enter'); assert.ok(await input.evaluate(el=>el===document.activeElement));
    await tick(timing.busyDelay+timing.busyHold); await phase('restored');
    await tick(timing.note-1); await phase('restored'); await tick(1); await phase('idle');
    const ids=await page.evaluate(()=>HomeDSPreviewTrace.filter(e=>e.phase==='sending'&&!e.busy&&e.value?.kind==='message').map(e=>e.value.id));
    assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);assert.ok(ids[0]);
    await save();
  },{name:'text-field'});
});
test('Composer exposes listbox completion and focus, ignores composition, and associates field validation',async()=>{
  await withSpecimen(async({page})=>{
    const live=page.locator('[data-live]'), input=live.getByRole('textbox',{name:'Message'});
    await input.fill('/'); const list=live.getByRole('listbox',{name:'Commands'});
    await list.waitFor(); assert.equal(await list.getByRole('option').count(),6);
    await input.press('ArrowDown'); await input.press('ArrowDown');
    await live.locator('.ds-field [aria-live]').filter({hasText:'/cameras'}).waitFor({state:'attached'});
    assert.match(await live.locator('.ds-field [aria-live]').innerText(),/\/cameras.*3 of 6/);
    assert.ok(await input.evaluate(el=>document.getElementById(el.getAttribute('aria-activedescendant')).textContent.includes('/cameras')));
    await input.press('Tab'); assert.equal(await input.inputValue(),'/cameras '); assert.ok(await input.evaluate(el=>el===document.activeElement));
    await input.fill('/unknown');assert.equal(await live.getByText('No matching command',{exact:true}).first().isVisible(),true);
    await input.press('Escape');assert.equal(await input.getAttribute('aria-controls'),null);
    await input.fill('hello'); await input.dispatchEvent('keydown',{key:'Enter',keyCode:229,isComposing:true});
    assert.equal(await input.inputValue(),'hello'); assert.equal(await input.getAttribute('readonly'),null);
    await input.press('Shift+Enter'); assert.equal(await input.inputValue(),'hello\n');
    const invalid=page.locator('[data-case="Invalid"] input');
    assert.equal(await invalid.getAttribute('aria-invalid'),'true');
    assert.ok(await invalid.evaluate(el=>el.getAttribute('aria-describedby').split(' ').some(id=>document.getElementById(id)?.textContent==='Name in use')));
    const failed=page.locator('[data-case="Save failed"] input');
    assert.notEqual(await failed.getAttribute('aria-invalid'),'true');
    const mic=live.getByRole('button',{name:'Voice input'}); await mic.click(); assert.equal(await mic.getAttribute('aria-pressed'),'true');
    await input.press('Escape'); assert.equal(await mic.getAttribute('aria-pressed'),'false');
  },{name:'text-field'});
});
test('Phone return inserts a line, Send and Voice own separate 44px hits, offline preserves editable words',async()=>{
  await withSpecimen(async({page})=>{
    const live=page.locator('[data-live]'), input=live.getByRole('textbox',{name:'Message'});
    await input.fill('first');await input.press('Enter'); assert.equal(await input.inputValue(),'first\n');
    await input.fill('one\ntwo\nthree\nfour\nfive\nsix');
    await page.waitForTimeout(350);
    assert.equal((await input.boundingBox()).height,98);
    for(const name of ['Voice input','Send message']) {
      const button=live.getByRole('button',{name}); const box=await button.boundingBox();
      assert.equal(box.height,44); assert.equal(box.width,44);
    }
    await live.getByRole('checkbox',{name:'Offline'}).check(); assert.equal(await live.getByRole('button',{name:'Send message'}).isDisabled(),true);
    assert.ok(await input.isEditable());assert.equal(await live.locator('.ds-field-message').innerText(),'Offline since 10:12');
  },{name:'text-field',width:390});
});
test('Name validates edits, retries transport errors on Enter and skips unchanged blur commits',async()=>{
  await withSpecimen(async({page})=>{
    const {live,tick,timing,phase}=await recordClock(page,'text-field');
    await live.getByLabel('Example').selectOption('Name field');
    const input=live.getByRole('textbox',{name:'Name'});
    await input.fill('Front left');await input.press('Enter');assert.equal(await input.getAttribute('aria-invalid'),'true');
    await page.getByLabel('Simulated outcome').selectOption('fail');
    await input.fill('Reading lamp');await input.press('Tab');
    await tick(timing.busyDelay);assert.equal(await live.locator('.ds-field-message').innerText(),'Saving…');
    await tick(timing.busyHold);await phase('failed');
    assert.notEqual(await input.getAttribute('aria-invalid'),'true');
    assert.equal(await live.locator('.ds-field-message').innerText(),"Couldn't save");
    await page.getByLabel('Simulated outcome').selectOption('confirm');
    await input.press('Enter');await tick(timing.busyDelay+timing.busyHold);await phase('confirmed');
    assert.equal(await live.locator('.ds-field-message').count(),0);
    await input.press('Tab');await phase('confirmed');
    assert.equal(await page.evaluate(()=>HomeDSPreviewTrace.filter(e=>e.phase==='sending'&&!e.busy).length),2);
  },{name:'text-field',width:1180});
});
