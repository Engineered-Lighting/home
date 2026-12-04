// Compare the production room's real local HA text turn with the handoff's
// component rendering the same question, answer and observed timestamps.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';
import {withDen} from './app-shell.mjs';
import {openReference,boardSizes} from './authored-board.mjs';
import {comparePlate} from './compare-plate.mjs';
import {ownerRules} from './owner-rules.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const handoffRoot=process.env.DEN_HANDOFF;assert.ok(handoffRoot,'Set DEN_HANDOFF to the handoff directory');
const outputDir=path.join(root,'docs/design-system/phase-5/visual');await mkdir(outputDir,{recursive:true});
const question='What did the last room report say?',answer='The rear right is at 60%.';
const widths=process.argv[2]?[Number(process.argv[2])]:[1440,1180,390];
const type=['font-size','font-weight','line-height','letter-spacing','color'];
for(const width of widths) {
  const height=boardSizes[width],size=width===390?'phone':width===1180?'narrow':'desktop';
  await withDen('chat-transcript-plate-'+width,async ({page,tray,chatReplay})=>{
    await tray.getByRole('tab',{name:/^Chat/}).click();
    const field=tray.locator('[data-den-chat-composer] textarea'),log=tray.getByRole('log',{name:'Conversation'});
    await log.waitFor();assert.equal(await log.locator('[data-chat-message]').count(),0);
    chatReplay.respond(question,answer);
    await field.fill(question);
    if(width===390)await tray.getByRole('button',{name:'Send message'}).click();
    else await field.press('Enter');
    await log.locator('.den-chat-reply-text').filter({hasText:answer}).waitFor();
    assert.equal(chatReplay.runs.length,1);
    await field.blur();
    const actual=await log.evaluate(el=>({width:el.clientWidth,clock:el.querySelector('.den-chat-clock').textContent,
      thought:el.querySelector('summary')?.textContent?.match(/Thought for (\d+) s/)?.[1],
      links:[...el.querySelectorAll('.den-chat-links button')].map(b=>({label:b.textContent.replace(/\s*›\s*$/,'').trim(),target:'fixture'}))}));
    const messages=[{id:'clock',from:'time',time:actual.clock,text:actual.clock},{id:'owner',from:'you',time:actual.clock,text:question},
      {id:'reply',from:'qwen',time:actual.clock,text:answer,links:actual.links,
        ...(actual.thought==null?{}:{thoughtSeconds:Number(actual.thought),evidence:'Authored local HA reply.'})}];
    const view=await tray.locator('.den-chat').boundingBox();assert.ok(view);
    const ref=await openReference(page.context().browser(),{width,height,board:'UiChat',handoffRoot,fontsDir:path.join(root,'app/src/vendor/fonts'),
      probe:{width:actual.width,props:{part:'view',size,height:Math.round(view.height),'inset-start':width===390?16:15,messages}}});
    try {
      await ref.ready('.ch-qtx');
      assert.ok((await ref.page.locator('.ch-you').innerText()).endsWith(question));
      const both=(label,board,live,properties)=>({label,board,live,properties,boardOrigin:'.ch-log',liveOrigin:'.den-chat-viewport'});
      const checks=[
        both('Scroll surface','.ch-log','.den-chat-viewport',['width','height','overflow-y','scrollbar-width']),
        both('Text gutter','.ch-in','.den-chat-content',['padding-left','padding-right','padding-top','padding-bottom']),
        both('Time line','.ch-time','.den-chat-clock',['x','width','height',...type]),
        both('Owner bubble','.ch-you','.den-chat-owner',['x','width','height','background-color','border-radius','padding-top','padding-right','padding-bottom','padding-left',...type]),
        both('Reply','.ch-qt','.den-chat-reply-text',['x','width','height',...type])
      ];
      await comparePlate({reference:ref,livePage:page,outputDir,name:'chat-transcript-'+width,
        referenceClip:'.ch-log',liveClip:'.den-chat-viewport',checks,
        referenceLabel:'Authored Chat transcript',liveLabel:'Home with a local HA replay'});
      await writeFile(path.join(outputDir,'chat-transcript-'+width+'-owner.json'),JSON.stringify(await ownerRules(page),null,2)+'\n');
    }finally{await ref.close();}
  },{width,height,chat:true,scene:true});
}
