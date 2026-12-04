import assert from 'node:assert/strict';
import test from 'node:test';
import {withSpecimen} from '../proof-helpers.mjs';
import {commandLifecycle, verifyReceiptKeys} from './command-proof.mjs';

test('choices holds a focused receipt and uses the platform undo chord',()=>verifyReceiptKeys('choices','Wrong lamp','Control'));
test('Choices traces saves, Undo/Retry focus, failures and timeout',()=>commandLifecycle('choices','Wrong lamp','Too dim'));
test('Choices supports required activity, offline focus, mixed layer checks and keyboard home selection',async()=>{
  await withSpecimen(async ({page})=>{
    const activity=page.getByRole('group',{name:'Activity'});
    const reading=activity.getByRole('button',{name:'Reading'}); await reading.click();
    await activity.getByRole('button',{name:'Reading',pressed:true}).waitFor();
    const offline=page.locator('.ds-choice-strip [aria-describedby]').first();
    assert.ok(await offline.getAttribute('aria-describedby'));
    const chip=offline.getByRole('button',{name:'Too dim'});
    await chip.focus(); await page.keyboard.press('Enter'); assert.equal(await chip.getAttribute('aria-pressed'),'false');
    assert.equal((await chip.boundingBox()).height,44);
    const mixed=page.getByRole('checkbox',{name:'Mixed layers'});
    assert.equal(await mixed.getAttribute('aria-checked'),'mixed'); await mixed.press('Space');
    await page.getByRole('checkbox',{name:'Mixed layers',checked:true}).waitFor();
    const home=page.getByRole('combobox',{name:'Home',exact:true});
    await home.focus(); await page.keyboard.press('ArrowDown'); await page.getByRole('listbox').waitFor();
    await page.waitForFunction(()=>document.activeElement.matches('[role=option]'));
    await page.keyboard.press('e');
    await page.waitForFunction(()=>document.activeElement.matches('[role=option]') && document.activeElement.textContent.includes('Echo Park'));
    await page.keyboard.press('Enter');
    await page.getByRole('listbox').waitFor({state:'hidden'});
    assert.match(await home.innerText(),/Echo Park/); await page.waitForFunction(()=>document.activeElement.matches('.ds-choice-trigger'));
    await home.press('ArrowDown'); await page.waitForFunction(()=>document.activeElement.matches('[role=option]'));
    await page.keyboard.press('Escape'); await page.waitForFunction(()=>document.activeElement.matches('.ds-choice-trigger'));
    await home.press('ArrowDown'); await page.waitForFunction(()=>document.activeElement.matches('[role=option]'));
    await page.keyboard.press('Tab'); await page.getByRole('listbox').waitFor({state:'hidden'});
    assert.equal(await home.evaluate(el=>el===document.activeElement),false);
  },{name:'choices',width:390});
});
