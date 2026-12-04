import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withDen} from './app-shell.mjs';
import {openReference,boardSizes} from './authored-board.mjs';
import {comparePlate} from './compare-plate.mjs';
import {ownerRules} from './owner-rules.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url)),handoffRoot=process.env.DEN_HANDOFF;
assert.ok(handoffRoot,'Set DEN_HANDOFF to the extracted handoff.');
const outputDir=path.join(root,'docs/design-system/phase-5/visual');
await mkdir(outputDir,{recursive:true});
const draft='Can you dim the rear lights?',type=['font-size','line-height','letter-spacing','font-weight','color'];
const metric=(label,board,live,properties)=>({label,board,live,properties});

for(const width of process.argv[2]?[Number(process.argv[2])]:[1440,1180,390]){
  const height=boardSizes[width],phone=width===390,size=phone?'phone':width===1180?'narrow':'desktop';
  await withDen('den-chat-composer-plates-'+width,async({page,tray})=>{
    const browser=page.context().browser(),checks=[];
    await tray.getByRole('tab',{name:'Chat'}).click();
    const input=tray.getByRole('textbox',{name:'Message'}), menu=tray.getByRole('button',{name:'Chat menu'});
    await input.fill(draft);
    await input.evaluate(el=>el.blur());
    const compose='.ds-den-chat-compose';
    const paneWidth=Math.round((await page.locator(compose).boundingBox()).width);
    const cfg={board:'UiChat',handoffRoot,fontsDir:path.join(root,'app/src/vendor/fonts'),width,height};
    async function plate(part,props,refClip,liveClip,metrics){
      const reference=await openReference(browser,{...cfg,probe:{width:paneWidth,props:{part,size,'inset-start':phone?16:15,...props}}});
      try {
        await reference.ready(refClip);await page.mouse.move(0,0);await page.evaluate(()=>document.fonts.ready);
        const result=await comparePlate({reference,livePage:page,outputDir,name:'chat-'+part+'-'+width,
          referenceClip:refClip,liveClip,checks:metrics,liveLabel:'Mounted Chat · '+width});
        const audit=await ownerRules(page);
        await writeFile(path.join(outputDir,'chat-'+part+'-'+width+'-owner.json'),JSON.stringify(audit,null,2)+'\n');
        checks.push({part,differences:result.differences,pixels:result.pixels});
      }finally{await reference.close();}
    }
    const box=compose+' .ds-field-box', textarea=compose+' textarea', mic=compose+' .ds-field-tool:not(.ds-field-send)', send=compose+' .ds-field-send';
    await plate('view',{draft,height:phone?405:height-64,width:paneWidth},'.ch-cmp',compose,[
      metric('composer block','.ch-cmp',compose,['width','height','padding-top','padding-left','padding-right','padding-bottom']),
      metric('writing box','.tf-box',box,['width','height','border-radius','border-width','border-color','background-color','gap']),
      metric('draft','.tf-in',textarea,['width','height',...type,'padding-left','padding-top']),
      metric('voice','.tf-btn[aria-label="Voice input"]',mic,['width','height','color']),
      metric('send','.tf-btn[aria-label="Send message"]',send,['width','height','color'])]);
    await menu.click();
    const popup=page.getByRole('menu',{name:'Chat menu'});await popup.waitFor();
    const menuSelector='.ds-den-chat-menu';
    const empty=(await popup.getByRole('menuitem',{name:'Clear conversation'}).getAttribute('aria-disabled'))==='true';
    await plate('menu',{look:'open',empty},'.ch-menu',menuSelector,[
      metric('popup','.ch-menu',menuSelector,['width','height','border-radius','background-color','border-color','padding-top']),
      metric('Commands','.ch-mi:first-child',menuSelector+' [role="menuitem"]:first-child',['width','height',...type,'padding-left']),
      metric('rule','.ch-msep',menuSelector+' [role="separator"]',['height','background-color'])]);
    await popup.getByRole('menuitem',{name:'Commands',exact:true}).click();
    const detail='.ds-den-chat-commands';
    await page.locator(detail).waitFor();
    const appGroup=detail+' [role="group"]',boardGroup='.ch-detb [role="group"]';
    await plate('commands',{},boardGroup,appGroup,[
      metric('title','.ch-dt',detail+' h2',type),
      metric('group','.ch-dg',detail+' h3',[...type,'margin-top','margin-bottom']),
      metric('command row','.ch-cr:first-of-type',appGroup+' button:first-of-type',['width','height','padding-left','padding-top','grid-template-columns']),
      metric('name','.ch-cr:first-of-type .ch-crc',appGroup+' button:first-of-type span:first-child',type),
      metric('description','.ch-cr:first-of-type .ch-crd',appGroup+' button:first-of-type span:last-child',type)]);
    await writeFile(path.join(outputDir,'chat-controls-'+width+'-metrics.json'),JSON.stringify(checks,null,2)+'\n');
    console.log('Mounted chat controls and authored boards',width,checks.map(r=>[r.part,r.differences.length]));
  },{width,height,chat:true});
}
