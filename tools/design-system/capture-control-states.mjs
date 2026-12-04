// Capture every gallery row and its complete published reference for offline review.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {withSpecimen,evidenceDir} from './proof-helpers.mjs';
import {names} from './controls-page.mjs';

const boardOrigin = new URL(process.env.DEN_BOARD_URL || 'http://127.0.0.1:55972').origin;
assert.equal(new URL(boardOrigin).hostname,'127.0.0.1');
const rows=[];
for (const name of names) {
  const record=JSON.parse(await readFile(path.join(evidenceDir,name+'-comparison.json')));
  await withSpecimen(async ({page,context})=>{
    const board=await context.newPage();
    const response=await board.goto(boardOrigin+'/'+record.board);
    assert.equal(createHash('sha256').update(await response.body()).digest('hex'),record.boardSha256);
    await board.evaluate(()=>document.fonts.ready);
    const filename=name+'-board.png';
    await board.screenshot({path:path.join(evidenceDir,filename),fullPage:true,animations:'disabled',caret:'hide'});
    for(const width of [1440,390]) {
      await page.setViewportSize({width,height:width===390?844:900});
      await page.reload();
      const sample=page.locator('#'+name+' [data-states]');
      await sample.waitFor();
      await page.evaluate(()=>document.fonts.ready);
      if(name==='text-field') await page.locator('[data-case="Commands"] textarea').focus();
      const file=name+'-gallery-'+width+'.png';
      await sample.screenshot({path:path.join(evidenceDir,file),animations:'disabled',caret:'hide'});
      rows.push({name,width,board:filename,specimen:file});
    }
  },{name,boardOrigin});
}
const options=names.map(n=>'<option>'+n+'</option>').join('');
const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Core control state galleries</title>'+
  '<style>*{box-sizing:border-box}body{margin:0;background:#111;color:#eee;font:15px system-ui}header,figure{margin:0;padding:12px}header,label{display:flex;align-items:center;gap:8px}header{flex-wrap:wrap}select{font:inherit}main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}figcaption{padding-bottom:8px}.pane{overflow:auto;height:calc(100dvh - 100px);border:1px solid #555}img{display:block}</style>'+
  '<header><label>Component <select id="component">'+options+'</select></label><label>Specimen width <select id="size"><option>1440</option><option>390</option></select></label></header>'+
  '<main><figure><figcaption>Published board · 1440 px canvas</figcaption><div class="pane"><img id="board" alt="Full reference board"></div></figure><figure><figcaption>Complete specimen state gallery</figcaption><div class="pane"><img id="sample" alt="All specimen states"></div></figure></main>'+
  '<script>const rows='+JSON.stringify(rows)+';const el=id=>document.getElementById(id);function refresh(){const r=rows.find(r=>r.name===el("component").value&&r.width===Number(el("size").value));el("board").src=r.board;el("sample").src=r.specimen;for(const pane of document.querySelectorAll(".pane"))pane.scrollTo(0,0)}el("component").onchange=el("size").onchange=refresh;refresh()</script></html>';
await writeFile(path.join(evidenceDir,'all-states.html'),html+'\n');
