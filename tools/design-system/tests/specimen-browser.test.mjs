import assert from 'node:assert/strict';
import test from 'node:test';
import {withSpecimen} from '../proof-helpers.mjs';

test('the combined specimen routes Undo to the newest receipt and leaves text editing alone', async () => {
  await withSpecimen(async ({page}) => {
    const button = page.locator('#button [data-live]').getByRole('button',{name:'All on',exact:true});
    const sw = page.locator('#switch [data-live]').getByRole('switch');
    const field = page.locator('#text-field [data-live] textarea');
    const phase = (name, value) => page.locator('#'+name+'[data-phase="'+value+'"]').waitFor();
    await page.getByLabel('Response time').selectOption('100');
    await button.press('Enter');
    await phase('button','confirmed');
    await sw.press('Space');
    await phase('switch','confirmed');
    await field.fill('unfinished draft');
    await field.press('Control+z');
    assert.equal(await page.locator('#switch').getAttribute('data-phase'),'confirmed');
    await button.focus();
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await page.locator('#switch').getAttribute('data-phase'),'confirmed');
    await button.focus();
    await page.keyboard.press('Control+z');
    await phase('switch','restored');
    assert.equal(await sw.evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('Meta+z');
    await phase('button','restored');
    assert.equal(await button.evaluate(el=>el===document.activeElement),true);
  });
});

test('all seven specimens fit the desktop, compact and phone viewports after a resize', async () => {
  await withSpecimen(async ({page}) => {
    assert.equal(await page.locator('.ds-spec-section > [data-live]').count(),7);
    for (const width of [1440,1180,390,1440]) {
      await page.setViewportSize({width,height:900});
      const size=width===390?'phone':'desktop';
      await page.waitForFunction(size=>[...document.querySelectorAll(
        '#switch [data-live] .ds-switch,#slider [data-live] .ds-slider,#text-field [data-live] .ds-field'
      )].every(e=>e.dataset.size===size),size);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    }
  });
});
