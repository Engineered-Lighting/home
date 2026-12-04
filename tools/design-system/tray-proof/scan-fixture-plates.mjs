import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withDen} from './app-shell.mjs';
import {openReference,boardSizes} from './authored-board.mjs';
import {comparePlate} from './compare-plate.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const handoffRoot=process.env.DEN_HANDOFF;
assert.ok(handoffRoot,'Set DEN_HANDOFF to the extracted design handoff.');
const out=path.join(root,'docs/design-system/phase-4/fixtures');
await mkdir(out,{recursive:true});
const exact=(label,board,live,properties)=>({label,board,live,properties});
const type=['color','font-size','font-weight','line-height','letter-spacing'];
const fixture='.ds-scan-fixture[data-scan-id="victoria-den-mount-03"]';
const checks=[];
// A transparent crop guide preserves the board's native CSS pixel scale.
async function crop(page,selector,key,w,h,dy=0) {
  const anchor=page.locator(selector);await anchor.scrollIntoViewIfNeeded();
  await anchor.evaluate((el,{key,w,h,dy})=>{
    const box=el.getBoundingClientRect(),guide=document.createElement('div');
    const left=Math.max(0,Math.min(innerWidth-w,box.x+box.width/2-w/2));
    guide.dataset.proofClip=key;
    Object.assign(guide.style,{position:'absolute',left:(scrollX+left)+'px',top:(scrollY+box.y+box.height/2+dy-h/2)+'px',
      width:w+'px',height:h+'px',pointerEvents:'none',background:'transparent'});
    document.body.append(guide);
  },{key,w,h,dy});
  return '[data-proof-clip="'+key+'"]';
}
for(const width of process.argv[2]?[Number(process.argv[2])]:[1440,1180,390]) {
  const height=boardSizes[width];
  await withDen('den-scan-fixture-proof-'+width,async({page,tray,replay})=>{
    const config={width,height,handoffRoot,fontsDir:path.join(root,'app/src/vendor/fonts')};
    const browser=page.context().browser();
    const marker=await openReference(browser,{...config,board:'ScanFirst',probe:{width,props:{
      scene:'level-03-sent',device:width===390?'phone':'desktop',animate:'false'}}});
    const label=marker;
    try {
      await tray.getByRole('button',{name:'Close controls'}).click();
      const slider=page.getByRole('slider',{name:'03 Rear right',exact:true});
      await slider.focus();
      await marker.ready('.sf-label .usl-l span:has-text("Rear right")');
      await page.evaluate(()=>document.fonts.ready);
      const m=await marker.page.evaluate(()=>{
        const glyphs=[...document.querySelectorAll('.sf-stage div[aria-hidden=true]')].filter(e=>{
          const s=getComputedStyle(e);return s.width==='9px' && s.height==='13px';});
        const glyph=glyphs[2];
        if(!glyph)return null;glyph.dataset.proofMark='on';
        return {size:[glyph.offsetWidth,glyph.offsetHeight]};
      });
      assert.ok(m,'Authored installed fixture glyph');const boardMark='[data-proof-mark]';
      for(let i=0;i<4;i++)await page.keyboard.down('ArrowUp');
      await page.keyboard.up('ArrowUp');
      const action=page.locator(fixture+' [data-scan-receipt-action="undo"]');
      await action.waitFor();await action.focus();assert.equal(replay.lights[2].brightness_pct,60);
      const refClip=await crop(marker.page,boardMark,'fixture',100,88);
      const liveClip=await crop(page,fixture+' .ds-scan-glyph','fixture',100,88);
      const marks=await comparePlate({reference:marker,livePage:page,outputDir:out,name:'scan-fixture-'+width,
        referenceLabel:'ScanFirst / UiScanFixture · '+width,referenceClip:refClip,liveClip,checks:[
          exact('installed glyph body',boardMark,fixture+' .ds-scan-glyph',['width','height'])],
        liveLabel:'Mounted room · registered replay · '+width});
      checks.push({width,part:'fixture',differences:marks.differences});
      const target=await label.page.evaluate(()=>{
        for(const el of document.querySelectorAll('.usl-l')){
          const children=[...el.querySelectorAll('span:not(.sc-interp),button')];
          const find=t=>children.find(x=>x.textContent.trim()===t);
          const name=find('Rear right'),words=find('Confirmed 60%'),id=find('03'),action=children.find(x=>x.textContent.trim()==='Undo');
          if(!name || !words || !id || !action || Math.abs(name.getBoundingClientRect().height-18)>.5)continue;
          const glyph=el.querySelector('svg.usl-g');
          if(!glyph)continue;
          for(const [key,e] of Object.entries({name,words,id,action,glyph}))e.dataset.proofLabel=key;
          return true;
        }
        return false;
      });assert.ok(target,'Authored receipt at native size');
      const liveTag=await crop(page,fixture+' .ds-scan-label-name','label',235,56,8);
      const refTag=await crop(label.page,'[data-proof-label=name]','label',235,56,8);
      const labels=await comparePlate({reference:label,livePage:page,outputDir:out,name:'scan-label-'+width,
        referenceClip:refTag,liveClip:liveTag,checks:[
          exact('receipt name','[data-proof-label=name]',fixture+' .ds-scan-label-name',type),
          exact('socket identifier','[data-proof-label=id]',fixture+' .ds-scan-label-name > span',type),
          exact('confirmed level','[data-proof-label=words]',fixture+' .ds-scan-label-words',type),
          exact('undo','[data-proof-label=action]',fixture+' [data-scan-receipt-action]',type),
          exact('receipt glyph','[data-proof-label=glyph]',fixture+' .ds-scan-label-icon svg',['width','height'])
        ],referenceLabel:'ScanFirst / UiScanLabel · '+width,liveLabel:'Mounted room · registered replay · '+width});
      checks.push({width,part:'label',differences:labels.differences});
      console.log('Fixture and label captured',width);
    }finally{await marker.close();}
  },{width,height,scene:true});
}
await writeFile(path.join(out,'scan-fixture-metrics'+(process.argv[2]?'-'+process.argv[2]:'')+'.json'),JSON.stringify(checks,null,2)+'\n');
