import assert from 'node:assert/strict';
import {withDen} from './app-shell.mjs';

await withDen('den-shell-chat',async ({page,tray})=>{
  await page.locator('.ds-scan-card[data-role="light"]').click();
  await tray.getByRole('tab',{name:/^Chat/}).click();
  await tray.getByRole('button',{name:'Chat menu'}).click();
  await page.getByRole('menuitem',{name:'Explain the last answer'}).waitFor();
  await page.keyboard.press('Escape');
  const surface=page.locator('.apt-home-chat:visible');
  const composer=surface.locator('textarea:visible,input[placeholder]:visible').last();
  await composer.fill('A draft for the den');
  const hit=await composer.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===el;});
  assert.ok(hit,'tray does not cover the original composer');
  await tray.getByRole('tab',{name:'Controls'}).click();
  await tray.getByRole('tab',{name:/^Chat/}).click();
  assert.equal(await composer.inputValue(),'A draft for the den');
  console.log('Original conversation actions reachable, composer receives hits, draft survives the tab round trip.');
});
