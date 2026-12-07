import test from 'node:test';
import assert from 'node:assert/strict';
import {withDen} from '../tray-proof/app-shell.mjs';

test('one scan announcement per direct adjustment outcome, including the prior readback on failure', async () => {
  await withDen('den-scan-receipt-voice', async ({page,tray,replay}) => {
    await tray.getByRole('button',{name:'Close controls'}).click();
    const slider=page.getByRole('slider',{name:'03 Rear right',exact:true});
    const output=page.locator('[data-den-scan-announcer]');
    const mount='victoria-den-mount-03';
    const hear=text=>page.waitForFunction(expected=>document.querySelector('[data-den-scan-announcer]').textContent===expected,text);
    await slider.focus();
    assert.equal(await output.count(),1,'all four fixtures share one live region');
    assert.equal(await output.innerText(),'');
    await output.evaluate(el=>{
      window.__scanVoiceLog=[];
      new MutationObserver(()=>{if(el.textContent)window.__scanVoiceLog.push(el.textContent);})
        .observe(el,{childList:true,characterData:true,subtree:true});
    });
    await page.keyboard.down('ArrowUp');
    assert.equal(await output.innerText(),'');
    assert.equal(replay.commands.length,0);
    await page.keyboard.press('Escape');
    await page.keyboard.up('ArrowUp');
    await hear('Cancelled, nothing sent');
    assert.equal(replay.commands.length,0);
    replay.failures.add(mount);
    await slider.press('ArrowUp');
    await hear('03 Rear right couldn’t confirm 45%. Last confirmed 40%.');
    assert.equal(replay.commands.length,1);
    replay.failures.delete(mount);
    await page.getByRole('button',{name:'Try again Rear right'}).click();
    await hear('03 Rear right, confirmed 45%');
    await page.getByRole('button',{name:'Undo Rear right'}).click();
    await hear('03 Rear right restored to 40%');
    assert.equal(replay.commands.length,3);
    // Receipts intentionally stay put while their label is under the pointer.
    await page.mouse.move(12,100);
    await page.waitForFunction(()=>!document.querySelector('[data-den-scan-announcer]')?.textContent,null,{timeout:12000});
    assert.deepEqual(await page.evaluate(()=>window.__scanVoiceLog),[
      'Cancelled, nothing sent','03 Rear right, sending 45%',
      '03 Rear right couldn’t confirm 45%. Last confirmed 40%.','03 Rear right, sending 45%',
      '03 Rear right, confirmed 45%','03 Rear right, sending 40%','03 Rear right restored to 40%'
    ]);
    assert.equal(await slider.evaluate(el=>el===document.activeElement),true);
  });
});
