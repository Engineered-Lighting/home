import assert from 'node:assert/strict';
import test from 'node:test';
import {withSpecimen} from '../proof-helpers.mjs';
import {commandLifecycle, verifyReceiptKeys} from './command-proof.mjs';

test('segmented holds a focused receipt and uses the platform undo chord',()=>verifyReceiptKeys('segmented','Sofa','Meta'));
test('Segmented traces optimistic aim, readback, rollback, actions and timeout',()=>commandLifecycle('segmented','Sofa','Table'));
test('Segmented roves without activating, skips unavailable values and uses 44px track on phone',async()=>{
  await withSpecimen(async ({page})=>{
    const group=page.getByRole('group',{name:'Available aim',exact:true});
    const desk=group.getByRole('button',{name:'Desk'}), wall=group.getByRole('button',{name:'Wall'});
    await desk.focus(); await page.keyboard.press('ArrowRight');
    assert.equal(await wall.evaluate(el=>el===document.activeElement),true);
    assert.equal(await desk.getAttribute('aria-pressed'),'true');
    await page.keyboard.press('Enter'); assert.equal(await wall.getAttribute('aria-pressed'),'true');
    await page.keyboard.press('Enter'); assert.equal(await wall.getAttribute('aria-pressed'),'true');
    await page.keyboard.press('Home'); assert.equal(await desk.evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
    assert.equal(await wall.evaluate(el=>el===document.activeElement),true,'Tab re-enters at the chosen value');
    await desk.focus();
    const size=await group.boundingBox(); assert.equal(size.height,44);
    assert.equal(await group.locator('.ds-segment-pill').count(),1);
    await page.emulateMedia({reducedMotion:'reduce',forcedColors:'active'});
    await desk.press('Enter');
    assert.ok(await desk.evaluate(el=>el.matches(':focus-visible')));
  },{name:'segmented',width:390});
});
