
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {evidenceDir} from '../proof-helpers.mjs';

export async function recordClock(page,name) {
  const epoch=new Date('2026-12-04T10:41:00.000Z');
  await page.clock.install({time:epoch});
  await page.clock.pauseAt(new Date(+epoch+1000));
  await page.evaluate(()=>{
    window.HomeDSPreviewTrace=[];
    window.paintedStatus=[];
    const live=document.querySelector('[data-live]');
    let previous='';
    new MutationObserver(()=>{
      const snapshot=JSON.stringify({glyph:!!live.querySelector('[data-icon=busy]'),line:live.querySelector('.ds-status-words')?.textContent||'',
        action:live.querySelector('.ds-status-action')?.textContent||'',readonly:!!live.querySelector('textarea[readonly]')});
      if(snapshot!==previous){previous=snapshot;window.paintedStatus.push({at:performance.now(),...JSON.parse(snapshot)});}
    }).observe(live,{subtree:true,childList:true,characterData:true,attributes:true});
  });
  const timing=await page.evaluate(()=>HomeDS.readTiming());
  const live=page.locator('#'+name+' [data-live]');
  return {
    live,timing,
    tick:ms=>page.clock.runFor(ms),
    async phase(expected) { assert.equal(await page.locator('#'+name).getAttribute('data-phase'),expected); },
    async save() {
      if(process.env.DS_RECORD!=='1') return;
      const recorded=await page.evaluate(()=>({events:window.HomeDSPreviewTrace,paint:window.paintedStatus}));
      const start=recorded.events[0].at;
      for(const entries of Object.values(recorded)) for(const row of entries) {row.ms=+(row.at-start).toFixed(2);delete row.at;}
      await mkdir(evidenceDir,{recursive:true});
      await writeFile(path.join(evidenceDir,name+'-lifecycle.json'),JSON.stringify(
        {component:name,clock:'Playwright browser clock; native DOM mutations and host transitions',tokenMilliseconds:timing,...recorded},null,2)+'\n');
    }
  };
}
