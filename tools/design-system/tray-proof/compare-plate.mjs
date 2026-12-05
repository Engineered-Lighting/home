import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const geometry = ['x','y','width','height'];
const bytes = dataURL => Buffer.from(dataURL.split(',')[1], 'base64');
const hash = data => createHash('sha256').update(data).digest('hex');

async function measured(page, selector, relativeTo, properties, pseudo) {
  const locator = page.locator(selector);
  assert.equal(await locator.count(), 1, 'Choose one DOM element for ' + selector);
  return locator.evaluate((el, {relativeTo, properties, pseudo}) => {
    const origin = relativeTo ? document.querySelector(relativeTo)?.getBoundingClientRect() : {x:0,y:0};
    if (!origin) throw Error('Missing measurement origin ' + relativeTo);
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) throw Error('Empty measurement ' + el.tagName);
    const style = getComputedStyle(el, pseudo || undefined);
    const rect = {x:box.x-origin.x, y:box.y-origin.y, width:box.width, height:box.height};
    return Object.fromEntries(properties.map(key => [key,
      Object.hasOwn(rect,key) ? rect[key] : style.getPropertyValue(key).trim()]));
  }, {relativeTo, properties, pseudo});
}

async function capture(page, selector) {
  const options = {animations:'disabled',caret:'hide',scale:'css'};
  if (!selector) return page.screenshot(options);
  const target = page.locator(selector);
  assert.equal(await target.count(), 1, 'Choose one crop for ' + selector);
  return target.screenshot(options);
}

// clip selectors, when supplied, crop each source at its authored native CSS pixel size.
// Geometry is recorded before automatic element scrolling during the crop.
export async function comparePlate({reference, livePage, outputDir, name, referenceClip, liveClip,
  checks = [], samples = [], referenceLabel, liveLabel = 'App with fake backend'}) {
  assert.match(name,/^[a-zA-Z0-9_-]+$/);
  assert.ok(checks.length, 'At least one matched board/app element is required');
  assert.deepEqual(reference.errors, []);
  const measurements = [];
  for (const check of checks) {
    const properties = check.properties || geometry;
    const [expected, actual] = await Promise.all([
      measured(reference.page,check.board,check.boardOrigin,properties,check.pseudo),
      measured(livePage,check.live,check.liveOrigin,properties,check.pseudo),
    ]);
    for (const property of properties) {
      measurements.push({label:check.label,property,board:expected[property],live:actual[property],
        match:expected[property]===actual[property],boardSelector:check.board,liveSelector:check.live});
    }
  }
  const [board,live] = await Promise.all([capture(reference.page,referenceClip),capture(livePage,liveClip)]);
  const plate = await reference.context.newPage();
  let pixels;
  try {
    await plate.setContent('<style>*{box-sizing:border-box}body{margin:0;background:#181818;color:#fff;font:14px system-ui}main{display:flex;align-items:start;width:max-content}figure{margin:0}figcaption{height:34px;padding:8px 12px}img{display:block}</style><main></main>');
    pixels = await plate.evaluate(async ({board,live,labels,samples}) => {
      const images = await Promise.all([board, live].map(async (data,index) => {
        const figure = document.createElement('figure'), caption = document.createElement('figcaption');
        const image = new Image();
        caption.textContent = labels[index]; image.src = 'data:image/png;base64,' + data;
        figure.append(caption,image); document.querySelector('main').append(figure);
        await image.decode(); return image;
      }));
      const width = Math.max(...images.map(i=>i.width)), height = Math.max(...images.map(i=>i.height));
      const sources = images.map(image => {
        const canvas = Object.assign(document.createElement('canvas'),{width,height});
        const ctx = canvas.getContext('2d',{willReadFrequently:true});
        ctx.drawImage(image,0,0); return ctx.getImageData(0,0,width,height).data;
      });
      const diff = Object.assign(document.createElement('canvas'),{width,height});
      const ctx = diff.getContext('2d'), result = ctx.createImageData(width,height);
      let changed = 0, left = width, top = height, right = -1, bottom = -1;
      for(let y=0; y<height; y++) for(let x=0; x<width; x++) {
        const i = (y*width+x)*4;
        const a = sources[0], b = sources[1];
        const insideA = x<images[0].width && y<images[0].height, insideB = x<images[1].width && y<images[1].height;
        const different = insideA !== insideB || a[i]!==b[i] || a[i+1]!==b[i+1] || a[i+2]!==b[i+2] || a[i+3]!==b[i+3];
        if (different) {
          changed++; left=Math.min(left,x); top=Math.min(top,y); right=Math.max(right,x); bottom=Math.max(bottom,y);
          result.data[i]=255; result.data[i+1]=42; result.data[i+2]=120;
        } else {
          const gray = Math.round((a[i]+a[i+1]+a[i+2])/12);
          result.data[i]=result.data[i+1]=result.data[i+2]=gray;
        }
        result.data[i+3]=255;
      }
      ctx.putImageData(result,0,0);
      const picked = samples.map(({label,x,y,liveX=x,liveY=y})=>{
        const sample = (n,sx,sy) => {
          if (![sx,sy].every(Number.isInteger) || sx<0 || sy<0 || sx>=images[n].width || sy>=images[n].height)
            throw Error('Pixel sample outside image: '+label);
          const i = (sy*width+sx)*4; return Array.from(sources[n].slice(i,i+4));
        };
        const board=sample(0,x,y), live=sample(1,liveX,liveY);
        return {label,x,y,liveX,liveY,board,live,match:board.every((v,i)=>v===live[i])};
      });
      return { boardSize:[images[0].width,images[0].height],liveSize:[images[1].width,images[1].height],
        changedPixels:changed, comparedPixels:width*height, changedBounds:changed?{left,top,right,bottom}:null,
        samples:picked,heat:diff.toDataURL('image/png') };
    }, {board:board.toString('base64'),live:live.toString('base64'),labels:[referenceLabel||reference.board,liveLabel],samples});
    await mkdir(outputDir,{recursive:true});
    const prefix = path.join(outputDir,name);
    await plate.locator('main').screenshot({path:prefix+'-plate.png',scale:'css'});
    await Promise.all([writeFile(prefix+'-board.png',board),writeFile(prefix+'-live.png',live),writeFile(prefix+'-diff.png',bytes(pixels.heat))]);
    delete pixels.heat;
    const report = {name,reference:reference.board,probe:reference.probe,viewport:reference.size,authoredFiles:reference.hashes,
      crops:{board:referenceClip||'viewport',live:liveClip||'viewport'},
      sha256:{board:hash(board),live:hash(live)},measurements,differences:measurements.filter(m=>!m.match),pixels};
    await writeFile(prefix+'.json',JSON.stringify(report,null,2)+'\n');
    assert.deepEqual(reference.errors, []);
    return report;
  } finally { await plate.close(); }
}
