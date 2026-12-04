import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';
import { serveSpecimen } from './serve-specimen.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const evidenceDir = path.join(root, 'docs/design-system/phase-2');
export async function withSpecimen(run, {width = 1440, height = 900, name, boardOrigin, ...options} = {}) {
  const server = await serveSpecimen(0);
  let browser;
  try {
    browser = await chromium.launch({args:['--disable-background-networking']});
    const origin = 'http://127.0.0.1:' + server.address().port;
    const context = await browser.newContext({viewport:{width,height},deviceScaleFactor:1,hasTouch:width===390,serviceWorkers:'block',...options});
    const errors = [];
    context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
    context.on('response', response => {
      if (new URL(response.url()).origin === origin && response.status() >= 400)
        errors.push(response.status() + ' ' + new URL(response.url()).pathname);
    });
    await context.routeWebSocket('**/*', socket => { errors.push('Unexpected socket'); socket.close(); });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === boardOrigin && ['/geist.woff2','/geist-mono.woff2'].includes(url.pathname)) {
        const font = url.pathname.includes('mono') ? 'geist-mono-latin.woff2' : 'geist-latin.woff2';
        return route.fulfill({contentType:'font/woff2',body:await readFile(path.join(root,'app/src/vendor/fonts',font))});
      }
      if (url.origin === origin || url.origin === boardOrigin) return route.continue();
      if (url.hostname === 'fonts.googleapis.com') {
        return route.fulfill({contentType:'text/css',body:['Geist','Geist Mono'].map((family,i) =>
          '@font-face{font-family:"'+family+'";font-weight:100 900;src:url("'+(boardOrigin||origin)+'/'+(i?'geist-mono':'geist')+'.woff2") format("woff2")}').join('\n')});
      }
      errors.push('Unrecognized resource origin '+url.origin);
      return route.abort();
    });
    const page=await context.newPage();
    await page.goto(origin+'/controls'+(name?'?only='+encodeURIComponent(name):''));
    await page.locator(name?'section#'+name:'main section').first().waitFor({timeout:15000});
    await page.evaluate(()=>document.fonts.ready);
    const result=await run({page,origin,context,browser,errors});
    assert.deepEqual(errors, [], 'Browser exceptions or off-origin requests');
    return result;
  } finally { await browser?.close(); await new Promise(resolve=>server.close(resolve)); }
}
const atWidth = (value,width) => typeof value==='function' ? value(width) : typeof value==='object' && value ? (value[width] ?? value[width===390?'phone':'desktop']) : value;
async function measure(page, selector, property, pseudo) {
  return page.locator(selector).first().evaluate((el,{property,pseudo})=>{
    const box=el.getBoundingClientRect();
    if(property==='width'||property==='height') return +box[property].toFixed(2)+'px';
    return getComputedStyle(el,pseudo||null).getPropertyValue(property).trim();
  },{property,pseudo},{timeout:6000});
}
export async function boardComparison({name,board,boardSelector,specimenSelector,checks=[],notes=[],prepare}) {
  const boardOrigin=new URL(process.env.DEN_BOARD_URL || 'http://127.0.0.1:55972').origin;
  assert.equal(new URL(boardOrigin).hostname,'127.0.0.1','Use a loopback board preview');
  const boardFile=board.endsWith('.dc.html')?board:board+'.dc.html';
  const results={name,board:boardFile,notes,measurements:[],screenshots:[]};
  await mkdir(evidenceDir,{recursive:true});
  for(const width of [1440,390]) {
    const height=width===390?844:900;
    await withSpecimen(async ({page,context})=>{
      const ref=await context.newPage();
      await ref.setViewportSize({width:1440,height});
      const resp=await ref.goto(boardOrigin+'/'+boardFile);
      assert.ok(resp.ok(),'Published board reachable');
      const content=await resp.body();
      results.boardSha256=createHash('sha256').update(content).digest('hex');
      if(process.env.DEN_HANDOFF) assert.ok(content.equals(await readFile(path.join(process.env.DEN_HANDOFF,'den-canvas/project',boardFile))),'Published board equals canonical file');
      const refSel=atWidth(boardSelector,width), sampleSel=atWidth(specimenSelector,width)||'#'+name+' [data-states]';
      await ref.locator(refSel).first().waitFor(); await page.locator(sampleSel).first().waitFor();
      await Promise.all([ref.evaluate(()=>document.fonts.ready),page.evaluate(()=>document.fonts.ready)]);
      if(prepare) await prepare({page,board:ref,width});
      for(const c of checks) {
        if(c.width && c.width!==width) continue;
        const first=atWidth(c.boardSelector,width),second=atWidth(c.specimenSelector,width);
        const baseline=await measure(ref,first,c.property,c.pseudo);
        const actual=await measure(page,second,c.property,c.pseudo);
        results.measurements.push({width,label:c.label,property:c.property,board:baseline,specimen:actual,match:baseline===actual,boardSelector:first,specimenSelector:second});
      }
      // The published artboard is fixed at 1440 CSS px. Crop the anchored phone
      // specimen at native size rather than shrinking the entire artboard.
      async function nativeCrop(p,sel,w,h){
        const rect=await p.locator(sel).first().evaluate(el=>{const r=el.getBoundingClientRect();return {x:r.x+scrollX,y:r.y+scrollY,w:r.width,pageW:document.documentElement.scrollWidth,pageH:document.documentElement.scrollHeight}});
        const x=Math.min(Math.max(0,Math.round(rect.x+Math.min(rect.w,w)/2-w/2)),Math.max(0,rect.pageW-w));
        const y=Math.min(Math.max(0,Math.round(rect.y)-12),Math.max(0,rect.pageH-h));
        return p.screenshot({fullPage:true,clip:{x,y,width:w,height:Math.min(h,rect.pageH)},animations:'disabled',caret:'hide'});
      }
      const panels=await Promise.all([nativeCrop(ref,refSel,width,height),nativeCrop(page,sampleSel,width,height)]);
      const plate=await context.newPage();
      await plate.setViewportSize({width:width*2,height:height+32});
      await plate.setContent('<style>*{box-sizing:border-box}body{margin:0;display:flex;background:#090909;color:white;font:14px system-ui}figure{margin:0}figcaption{height:32px;padding:5px 12px}img{display:block}</style>'+panels.map((bytes,i)=>'<figure><figcaption>'+(i?'Home specimen':'Published '+board)+' · '+width+' px</figcaption><img src="data:image/png;base64,'+bytes.toString('base64')+'"></figure>').join(''));
      await plate.locator('img').evaluateAll(nodes=>Promise.all(nodes.map(n=>n.decode())));
      const output=name+'-'+width+'.png';
      await plate.screenshot({path:path.join(evidenceDir,output)});results.screenshots.push(output);
    },{width,height,name,boardOrigin});
  }
  results.differences=results.measurements.filter(m=>!m.match);
  await writeFile(path.join(evidenceDir,name+'-comparison.json'),JSON.stringify(results,null,2)+'\n');
  return results;
}
