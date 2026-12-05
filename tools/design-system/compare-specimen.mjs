// Start the handoff's tools/serve3.ps1 with its render-site directory first.
// node tools/design-system/compare-specimen.mjs <handoff directory> <loopback board URL>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { serveSpecimen } from './serve-specimen.mjs';

const [handoff, boardAddress] = process.argv.slice(2);
assert(handoff && boardAddress, 'Expected a handoff directory and loopback UiFoundations.dc.html URL');
const boardURL = new URL(boardAddress);
assert.equal(boardURL.hostname, '127.0.0.1');
assert.equal(boardURL.protocol, 'http:');
const project = fileURLToPath(new URL('../../', import.meta.url));
const out = path.join(project, 'docs/design-system/phase-1');
await mkdir(out, { recursive: true });
const imported = await readFile(path.join(project, 'design-system/tokens.json'));
const authoritative = await readFile(path.join(handoff, 'components/tokens.json'));
assert(imported.equals(authoritative), 'Canonical tokens differ from the source package');
const tokens = JSON.parse(authoritative);
const spec = await readFile(path.join(handoff, 'components/specs/foundations.md'), 'utf8');
const roles = Object.keys(tokens.color.role).filter(name => tokens.color.role[name].steps);
const lines = spec.split(/\r?\n/);
const cells = line => line.trim().slice(1, -1).split('|').map(v => v.trim());
const section = lines.slice(lines.findIndex(line => line.startsWith('### 1.5 ')), lines.findIndex(line => line.startsWith('### 1.6 ')));
const roleTable = section.filter(line => /^\| `?(you|wrong|light|virtual)`? \|/.test(line)).map(cells);
const stepTable = section.filter(line => /^\| \d+ \|/.test(line)).map(cells);
assert.equal(stepTable.length, 12, 'Expected 12 documented ladder steps');
const checks = [];
function compare(category, name, expected, actual, board) {
  const pass = expected === actual && (board === undefined || expected === board);
  checks.push({ category, name, expected, actual, ...(board === undefined ? {} : { board }), pass });
}
function rgbHex(value) {
  const channels = value.match(/[\d.]+/g).slice(0, 3).map(Number);
  return '#' + channels.map(n => Math.round(n).toString(16).padStart(2, '0')).join('');
}
function contrast(fg, bg) {
  const lum = hex => hex.slice(1).match(/../g).map(c => parseInt(c,16)/255)
    .map(c => c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4)
    .reduce((sum, c, i) => sum + c*[0.2126,0.7152,0.0722][i], 0);
  const a = lum(fg), b = lum(bg);
  return Number(((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)).toFixed(2));
}

const errors = [];
const server = await serveSpecimen(0);
const browser = await chromium.launch();
const sourceOrigin = 'http://127.0.0.1:' + server.address().port;
const ctx = await browser.newContext({ viewport: { width: 1440, height: 850 }, deviceScaleFactor: 1 });
const fonts = { '/geist.woff2': 'geist-latin.woff2', '/geist-mono.woff2': 'geist-mono-latin.woff2' };
// The board references Google Fonts. Resolve the same families to Home's local,
// pinned Geist files so the comparison has no remote font or device dependency.
async function localAssets(route) {
  const url = new URL(route.request().url());
  if (url.hostname === 'fonts.googleapis.com') {
    await route.fulfill({ contentType: 'text/css', body: ['Geist','Geist Mono'].map((name,i) =>
      '@font-face{font-family:"'+name+'";font-style:normal;font-weight:100 900;src:url("'+boardURL.origin+Object.keys(fonts)[i]+'") format("woff2")}').join('\n') });
  } else if (url.origin === boardURL.origin && fonts[url.pathname]) {
    await route.fulfill({ contentType:'font/woff2', path:path.join(project,'app/src/vendor/fonts',fonts[url.pathname]) });
  } else if (url.origin === sourceOrigin || url.origin === boardURL.origin) {
    await route.continue();
  } else {
    throw new Error('Unexpected non-local request to ' + url.origin);
  }
}
await ctx.route('**/*', localAssets);
const board = await ctx.newPage(), sample = await ctx.newPage(), pair = await ctx.newPage();
for (const page of [board,sample]) page.on('pageerror', e => errors.push(e.message));
try {
  const [refResponse] = await Promise.all([board.goto(boardURL.href), sample.goto(sourceOrigin)]);
  const boardBytes = await refResponse.body();
  assert(boardBytes.equals(await readFile(path.join(handoff,'den-canvas/project/UiFoundations.dc.html'))), 'Preview must serve the authoritative board');
  await Promise.all([board.waitForSelector('#fx-h-colour'),sample.waitForFunction(()=>document.documentElement.dataset.ready === 'true')]);
  await Promise.all([board.evaluate(()=>document.fonts.ready),sample.evaluate(()=>document.fonts.ready)]);
  const swatches = await sample.locator('[data-swatch]').evaluateAll(nodes => Object.fromEntries(nodes.map(cell => {
    const style = getComputedStyle(cell);
    const color = cell.classList.contains('empty') ? null : cell.textContent ? style.color : style.backgroundColor;
    return [cell.dataset.swatch,color];
  })));
  const boardColors = await board.getByRole('heading',{name:/^Roles · 12/}).evaluate(h => {
    const values = {};
    for (const row of [...h.nextElementSibling.children].slice(1,5)) {
      const name = row.firstElementChild.innerText.split('\n')[0].toLowerCase();
      [...row.children[1].children].forEach((cell,i) => {
        const face=cell.firstElementChild, style=getComputedStyle(face);
        values[name+'.'+(i+1)] = face.innerText === '—' ? null : face.innerText === 'Aa' ? style.color : style.backgroundColor;
      });
    }
    return values;
  });
  const values = await sample.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return Object.fromEntries([...style].filter(k=>k.startsWith('--ds-')).map(k=>[k.slice(5),style.getPropertyValue(k).trim()]));
  });
  const glass = values['color-surface-glass-background'].match(/[\d.]+/g).map(Number);
  const glassWhite = rgbHex('rgb('+glass.slice(0,3).map(c => 255*(1-glass[3])+c*glass[3]).join(',')+')');
  const textRows = lines.filter(line => /^\| `text\.(strong|default|muted|disabled)` \|/.test(line)).map(cells);
  assert.equal(textRows.length, 4);
  for (const [head,expected,,...ratios] of textRows) {
    const name=head.slice(6,-1);
    const painted=rgbHex(await sample.locator('[data-text="'+name+'"]').evaluate(n=>getComputedStyle(n).color));
    compare('neutral text',name,expected,painted);
    const surfaces=['page','panel','raised','selected fill','glass over white'];
    const backgrounds=[values['color-surface-page'],values['color-surface-panel'],values['color-surface-raised'],values['color-ladder-step-3-over-panel'],glassWhite];
    backgrounds.forEach((bg,i)=>compare('neutral contrast',name+' / '+surfaces[i],parseFloat(ratios[i]),contrast(painted,bg)));
  }
  const alphas=lines.slice(lines.findIndex(l=>l.startsWith('### 1.1 ')),lines.findIndex(l=>l.startsWith('### 1.2 '))).filter(l=>/^\| \d+ \|/.test(l)).map(cells);
  assert.equal(alphas.length,8);
  for(const [step,alpha,hex,ratio] of alphas){
    const paint=rgbHex(await sample.locator('[data-ladder="'+step+'"]').evaluate(n=>getComputedStyle(n).backgroundColor));
    compare('alpha ladder',step+' opacity',parseFloat(alpha),Number(values['color-ladder-step-'+step+'-alpha']));
    compare('alpha ladder',step+' panel composite',hex,paint);
    compare('alpha ladder',step+' panel contrast',parseFloat(ratio),contrast(paint,values['color-surface-panel']));
  }
  for (const [i,name] of roles.entries()) {
    const expectedHex = roleTable.find(c=>c[0]==='`'+name+'`')[1];
    compare('role',name,expectedHex,values['color-role-'+name],rgbHex(boardColors[name+'.9']));
    for (const [j,row] of stepTable.entries()) {
      const key = name+'.'+(j+1);
      const value = row[i+2] === '= 9' ? expectedHex : row[i+2] === 'unused' ? null : row[i+2];
      compare('role step',key,value,swatches[key] && rgbHex(swatches[key]),boardColors[key] && rgbHex(boardColors[key]));
    }
    const ratios = roleTable.find(c=>c[0]===name);

    if (name==='light') {
      compare('contrast',name+' text use','not used as text',ratios[1]);
      continue;
    }
    const backgrounds = [values['color-surface-page'], values['color-surface-panel'], values['color-surface-raised'], rgbHex(swatches[name+'.3']), rgbHex(swatches[name+'.5']), glassWhite, values['color-surface-panel']];
    const labels=['Page','Panel','Raised','On step 3','On step 5','Glass over white','Step 8 as text on panel'];
    backgrounds.forEach((bg,index) => compare('contrast',name+' / '+labels[index],parseFloat(ratios[index+1]),
      contrast(index===6 ? rgbHex(swatches[name+'.8']) : expectedHex,bg)));
  }

  const boardSpace = await board.getByRole('heading',{name:/^Scale · 4 px/}).evaluate(h => Object.fromEntries([...h.nextElementSibling.children].map(cell=>[cell.innerText,getComputedStyle(cell.firstElementChild).width])));
  const boardRadii = await board.locator('#fx-h-radius').evaluate(h=>[...h.nextElementSibling.children].map(row=>getComputedStyle(row.firstElementChild).borderTopLeftRadius));
  for (const size of Object.values(tokens.space.scale)) {
    compare('space',String(size),size+'px',await sample.locator('[data-space="'+size+'"]').evaluate(el=>getComputedStyle(el).width),boardSpace[size]);
  }
  for (const [index,[name,token]] of Object.entries(tokens.radius).filter(([,value])=>value.value!==undefined).entries()) {
    compare('radius',name,token.value+'px',await sample.locator('[data-radius="'+name+'"]').evaluate(el=>getComputedStyle(el).borderTopLeftRadius),boardRadii[index]);
  }
  const boardType = await board.locator('#fx-h-type').evaluate(h=>[...h.nextElementSibling.children[0].children].slice(1).map(row=>{
    const sample = row.children[1];
    const examples = sample.children.length ? [...sample.querySelectorAll('span,kbd')].filter(el=>!el.children.length) : [sample];
    return examples.map(el => {
      const s=getComputedStyle(el);return [s.fontFamily.split(',')[0].replaceAll('"',''),s.fontSize,s.lineHeight,s.fontWeight,s.letterSpacing];
    });
  }));
  for(const [index,[name,type]] of Object.entries(tokens.type.styles).entries()) {
    for(const weight of type.weights||[type.weight]){
      const computed = await sample.locator('[data-type="'+name+'"][data-weight="'+weight+'"]').evaluate(el=>{
        const s=getComputedStyle(el);return [s.fontFamily.split(',')[0].replaceAll('"',''),s.fontSize,s.lineHeight,s.fontWeight,s.letterSpacing];
      });
      const metrics = name === 'id' ? tokens.type.styles.meta : type;
      const tracking = parseFloat(metrics.tracking)*parseFloat(metrics.size);
      const fields = [type.family==='mono'?'Geist Mono':'Geist',metrics.size,metrics.lineHeight,String(weight),tracking?Number(tracking.toFixed(4))+'px':'normal'];
      const reference=boardType[index].find(row=>row[3]===String(weight)&&row[1]===metrics.size);
      if(!reference) throw Error('Missing board type sample '+name+' '+weight);
      for(const [i,prop] of ['family','size','lineHeight','weight','tracking'].entries()){
        compare('type',name+' '+weight+' '+prop,fields[i],computed[i],reference[i]);
      }
    }
  }

  for (const [name,spring] of Object.entries(tokens.motion.spring)) {
    const authored = spring.alias ? tokens.motion.spring[spring.alias.split('.').at(-1)] : spring;
    const label = 'spring.'+name;
    const row = sample.locator('[data-motion="'+label+'"]');
    const caption = await board.locator('span').filter({hasText:new RegExp('^'+label.replace('.','\\.')+'$')}).first().evaluate(el=>el.nextElementSibling.textContent);
    const boardTime = Number((caption.match(/settles (\d+) ms/) || caption.match(/(\d+) ms/))[1]);
    const time = await row.locator('.marker').evaluate(el=>parseFloat(getComputedStyle(el).animationDuration)*1000);
    compare('spring duration',label,parseFloat(authored.duration),time,boardTime);
    const stops = authored.easing.slice(7,-1).split(',').map((stop,i,all)=>{
      const [value, at] = stop.trim().split(/\s+/);
      return {at:at?parseFloat(at)/100:i/(all.length-1),value:Number(value)};
    });
    const measured = await row.locator('.marker').evaluate((marker,stops)=>{
      const style=getComputedStyle(marker), ms=parseFloat(style.animationDuration)*1000;
      const animation=marker.animate([{transform:'translateX(0px)'},{transform:'translateX(100px)'}],{duration:ms,easing:style.animationTimingFunction,fill:'both'});
      animation.pause();
      const measured=stops.map(({at})=>{
        animation.currentTime=at*ms;
        return Number((new DOMMatrix(getComputedStyle(marker).transform).m41/100).toFixed(4));
      });
      animation.cancel();return measured;
    },stops);
    stops.forEach(({at,value},i)=>compare('spring sample',label+' @ '+Number((at*100).toFixed(2))+'%',value,measured[i]));
  }

  for(const [name,token] of [...Object.entries(tokens.motion.fade).map(([key,token])=>['fade.'+key,token]),...Object.entries(tokens.motion.timing)]) {
    const row=sample.locator('[data-motion="'+name+'"]');
    const caption=await board.locator('span').filter({hasText:new RegExp('^'+name.replace('.','\\.')+'$')}).first().evaluate(el=>el.nextElementSibling.textContent);
    const [ ,digits,unit]=caption.match(/([\d.]+)\s*(ms|s)\b/);
    const duration=await row.locator('.marker').evaluate(el=>parseFloat(getComputedStyle(el).animationDuration)*1000);
    compare('fade or timing duration',name,parseFloat(token.duration||token.value),duration,Number(digits)*(unit==='ms'?1:1000));
    if(token.easing)compare('fade easing',name,token.easing,await row.locator('.marker').evaluate(el=>getComputedStyle(el).animationTimingFunction),caption.includes(token.easing)?token.easing:caption);
  }
  for(const name of Object.keys(tokens.motion.curves)){
    compare('curve definition',name,tokens.motion.curves[name].easing,values['motion-curves-'+name+'-easing']);
  }

  async function checkRecipes(reduced) {
    const mode = reduced ? 'reduced recipe' : 'normal recipe';
    const test = (name, expected, actual) => compare(mode, name, expected, actual);
    const press = sample.locator('#press-sample');
    await press.scrollIntoViewIfNeeded();
    const rect = await press.boundingBox();
    await sample.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
    await sample.mouse.down();
    const pressed = await press.evaluate(el => {
      const s=getComputedStyle(el);
      return {duration:s.transitionDuration.split(',')[0],fill:s.backgroundColor,properties:s.transitionProperty};
    });
    test('press fill starts on the first frame','0s',pressed.duration);
    test('press fill', 'rgba(255, 255, 255, 0.1)', pressed.fill);
    test('press scale enabled', !reduced, pressed.properties.includes('transform'));
    await sample.mouse.up();
    test('release fade milliseconds',120,await press.evaluate(el=>1000*parseFloat(getComputedStyle(el).transitionDuration)));

    const detail = sample.locator('.push-detail');
    const offset = () => detail.evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).m41);
    test('closed push horizontal offset', reduced?0:32, await offset());
    await sample.locator('#push-sample').click();
    await detail.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
    test('open push horizontal offset',0,await offset());
    test('open detail exposed','false',await detail.getAttribute('aria-hidden'));
    const durations=() => detail.evaluate(el=>getComputedStyle(el).transitionDuration.split(',').map(s=>1000*parseFloat(s)));
    test('open push transition times',reduced?'200':'515,200',(await durations()).join(','));
    await sample.locator('#push-sample').click();
    await detail.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
    test('back restores original offset',reduced?0:32,await offset());
    test('back push transition times',reduced?'200':'515,120',(await durations()).join(','));

    const numbers=await sample.evaluate(()=>{
      const digits=document.querySelector('.digits');
      const before=document.querySelector('#number-sample').getAttribute('aria-label');
      document.querySelector('#number-change').click();
      const after=document.querySelector('#number-sample').getAttribute('aria-label');
      const motions={};
      const expectedCurves={width:'spring-control',transform:'spring-control',opacity:'fade-quick'};
      for(const animation of digits.getAnimations({subtree:true})){
        const effect=animation.effect, timing=effect.getTiming();
        const property=Object.keys(expectedCurves).find(key=>key in effect.getKeyframes()[0]);
        const css=getComputedStyle(document.documentElement).getPropertyValue('--ds-motion-'+expectedCurves[property]+'-easing').trim();
        const expected = new KeyframeEffect(null, [], {easing:css}).getTiming().easing;
        motions[property]={duration:timing.duration,matchingEasing:timing.easing===expected};
      }
      return {before,after,motions};
    });
    test('digits update',true,numbers.before!==numbers.after);
    if(reduced){
      test('reduced digits have no animated properties',0,Object.keys(numbers.motions).length);
    } else {
      for(const [prop,duration] of Object.entries({width:279,transform:279,opacity:120})){
        test('digits '+prop+' milliseconds',duration,numbers.motions[prop]?.duration);
        test('digits '+prop+' easing matches reference',true,numbers.motions[prop]?.matchingEasing);
      }
    }
    await sample.locator('#busy-change').click();
    const pulse=await sample.locator('#busy-sample').evaluate(el=>{
      const effect=el.getAnimations()[0].effect;
      const timing=effect.getTiming(),frames=effect.getKeyframes();
      return {from:Number(frames[0].opacity),to:Number(frames.at(-1).opacity),duration:timing.duration,
        alternating:timing.direction==='alternate'&&timing.iterations===Infinity,travels:frames.some(frame=>'transform' in frame)};
    });
    test('busy initial opacity',0.4,pulse.from);
    test('busy final opacity',1,pulse.to);
    test('busy milliseconds each way',1000,pulse.duration);
    test('busy alternates',true,pulse.alternating);
    test('busy travels',false,pulse.travels);
    await sample.locator('#busy-change').click();
    test('busy stops',0,await sample.locator('#busy-sample').evaluate(el=>el.getAnimations().length));
  }
  for (const reduced of [false,true]) {
    await sample.emulateMedia({reducedMotion:reduced?'reduce':'no-preference'});
    await checkRecipes(reduced);
    for (const button of await sample.locator('.motion-row button').all()) {
      await button.click();
      const result=await button.evaluate(el=>{
        const row=el.parentElement, effect=row.querySelector('.marker').getAnimations()[0]?.effect;
        return {name:row.dataset.motion,active:!!effect,travel:!!effect?.getKeyframes().some(k=>k.transform)};
      });
      compare('play '+(reduced?'reduced':'normal'),result.name,true,result.active);
      if(result.name.startsWith('spring.'))compare('travel '+(reduced?'reduced':'normal'),result.name,!reduced,result.travel);
    }
  }
  await sample.emulateMedia({reducedMotion:'no-preference'});
  await sample.reload();await sample.waitForFunction(()=>document.documentElement.dataset.ready==='true');
  const views=[
    ['palette','#colour','Colour'],['roles','#role-heading','Roles · 12'],['type','#type','Type'],['spacing','#space','Spacing and size'],['radius','#radius','Radius'],['springs','#motion','Motion'],['fades','#fade-heading','Fades ·'],['timing','#timing-heading','Delays and holds ·'],['recipes','#recipe-heading','Push, swipe back']
  ];
  const phone = await browser.newContext({
    ...devices['Pixel 7'], viewport:{width:390,height:844}, screen:{width:390,height:844}, deviceScaleFactor:1,
  });
  await phone.route('**/*',localAssets);
  const phoneBoard=await phone.newPage(), phoneSample=await phone.newPage();
  for(const page of [phoneBoard,phoneSample]) page.on('pageerror',e=>errors.push(e.message));
  await Promise.all([phoneBoard.goto(boardURL.href),phoneSample.goto(sourceOrigin)]);
  await Promise.all([phoneBoard.waitForSelector('#fx-h-colour'),phoneSample.waitForFunction(()=>document.documentElement.dataset.ready==='true')]);
  const phoneScale={
    board:await phoneBoard.evaluate(()=>visualViewport.scale),
    specimen:await phoneSample.evaluate(()=>visualViewport.scale),
    touch:await phoneSample.evaluate(()=>navigator.maxTouchPoints),
  };
  async function savePair(name,width,height,left,right) {
    await pair.setViewportSize({width:width*2,height:height+32});
    const panels=[['Published board',left],['Development specimen',right]];
    await pair.setContent('<html><body style="margin:0;display:flex;background:#0a0a0a;color:#ededed;font:13px system-ui">'+panels.map(([label,img])=>'<div><header style="height:32px;line-height:32px;padding-left:12px">'+label+' · '+width+' px</header><img style="display:block" alt="" src="data:image/png;base64,'+img.toString('base64')+'"></div>').join('')+'</body></html>');
    await pair.locator('img').evaluateAll(imgs=>Promise.all(imgs.map(i=>i.decode())));
    await pair.screenshot({path:path.join(out,'comparison-'+width+'-'+name+'.png')});
  }
  await Promise.all([phoneBoard.evaluate(()=>document.fonts.ready),phoneSample.evaluate(()=>document.fonts.ready)]);
  await savePair('overview',390,844,await phoneBoard.screenshot(),await phoneSample.screenshot());
  // A mobile browser fits the 1,440 px authored board at ~0.271x. Capture the
  // overview before zooming. The section plates use native CSS pixels on both sides.
  const mobileCDP=await phone.newCDPSession(phoneBoard);
  await mobileCDP.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});
  for(const width of [1440,390]){
    const height = width===390 ? 844 : 900;
    const reference = width===390 ? phoneBoard : board;
    const candidate = width===390 ? phoneSample : sample;
    if(width===1440) await Promise.all([reference.setViewportSize({width,height}),candidate.setViewportSize({width,height})]);
    compare('specimen layout',width+'px horizontal overflow',false,await candidate.evaluate(()=>document.documentElement.scrollWidth>innerWidth));
    for(const [name,selector,title] of views){
      const heading=reference.getByRole('heading',{name:new RegExp('^'+title)}).first();
      const images=[];
      for(const [el,view] of [[heading,reference],[candidate.locator(selector),candidate]]){
        await view.evaluate(()=>document.fonts.ready);
        const clip=await el.evaluate((node,{width,height})=>{
          const rect=node.getBoundingClientRect(), doc=document.documentElement;
          const left=rect.left+scrollX, top=rect.top+scrollY;
          const x=Math.min(doc.scrollWidth-width, Math.max(0,left>=width?left-16:0));
          const y=Math.min(doc.scrollHeight-height,Math.max(0,top-12));
          return {x:Math.floor(x),y:Math.floor(y),width,height};
        },{width,height});
        images.push(await view.screenshot({clip,fullPage:true}));
      }
      await savePair(name,width,height,...images);
    }
  }
  await phone.close();
  assert.deepEqual(errors,[],'Browser exceptions');
  const differences=checks.filter(c=>!c.pass);
  const result={boardSha256:createHash('sha256').update(boardBytes).digest('hex'),tokenSha256:createHash('sha256').update(authoritative).digest('hex'),browser:browser.version(),phoneScale,referencePhone:'390 × 844 touch emulation. The overview uses the initial page scale; section captures show the board and specimen at one CSS pixel per image pixel.',fonts:'Local Geist Latin and Geist Mono Latin on both sides',checks:checks.length,differences,measurements:checks};
  await writeFile(path.join(out,'comparison.json'),JSON.stringify(result,null,2)+'\n');
  console.log(checks.length+' measurements, '+differences.length+' differences. 19 paired screenshots saved.');
  if(differences.length){ console.error(differences); process.exitCode=1; }
} finally {
  await browser.close();
  server.close();
}
