import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {APP_SRC,loadBabel,loadPrecompiledRuntime,compileJsx} from '../../lib/precompiled-jsx.mjs';
import {serveControls} from '../controls-page.mjs';
import {installReplay} from '../tray-proof/fixture-replay.mjs';

const assets = new URL('../../../app/src/',import.meta.url);
const read = path => readFile(new URL(path,assets),'utf8');
test('mounted fixture controls show confirmed readbacks, corrected Save, selective Undo, partials and focused retry',async()=>{
  const browser=await chromium.launch({args:['--disable-background-networking']});
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block',reducedMotion:'reduce'});
  try {
    const page=await context.newPage(), errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.hostname!=='fixture.invalid') {errors.push('unexpected '+url.hostname);return route.abort();}
      if(url.pathname==='/'){
        const scripts=['react','react-dom','base-ui','lib/delivery','lib/power-range-model','lib/button','lib/status',
          'lib/slider','lib/switch','lib/segmented'].map(s=>'<script src="/controls/'+s+'.js"></script>').join('');
        return route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#0b0b0b"><main id="root"></main>'+scripts+'</body></html>'});
      }
      const result=await serveControls(url);
      if(!result) {errors.push('unexpected '+url.pathname);return route.abort();}
      return route.fulfill({contentType:result.type,body:result.body});
    });
    const replay=await installReplay(page);
    // The receiver omits Kelvin and its writable channel when this tunable bulb is off.
    const firstLight=replay.lights[0], availableChannels=firstLight.channels, initialKelvin=firstLight.kelvin;
    Object.defineProperties(firstLight,{
      channels:{get(){return this.on ? availableChannels : ['power','brightness'];}},
      kelvin:{get(){return this.on ? initialKelvin : null;}}
    });
    await page.goto('https://fixture.invalid/');
    for(const name of ['design-system-tokens.css',...['controls','button','switch','slider','segmented','status','den-fixtures'].map(n=>'design-system/'+n+'.css')]){
      await page.addStyleTag({content:await read(name)});
    }
    const runtime=loadPrecompiledRuntime(),babel=loadBabel(APP_SRC,runtime);
    await page.addScriptTag({content:await read('design-system/den-fixture-client.js')});
    await page.addScriptTag({content:compileJsx(babel,runtime,'design-system/den-fixtures.jsx',await read('design-system/den-fixtures.jsx')).code});
    await page.addScriptTag({content:`function FixtureHost(){
      const [correction,correct]=React.useState(null),h=React.createElement;
      const fixtures=HomeDS.useDenFixtures({enabled:true,mode:'installed',activity:correction || 'resting',correction});
      return h(React.Fragment,null,h('button',{onClick:()=>correct('reading')},'Reading'),h(HomeDS.DenFixtureList,{fixtures}));
    } ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(FixtureHost));`});
    const row=page.getByRole('group',{name:'03 Rear right',exact:true});
    const slider=row.getByRole('slider',{name:'Brightness'});
    const catchUp=replay.holdInstalledReadback();
    try {
      await slider.focus();await slider.press('End');await row.getByRole('button',{name:/Undo: set/}).waitFor();
      assert.equal(replay.lights[2].brightness_pct,100);
      assert.equal(await slider.getAttribute('aria-valuenow'),'100');
    } finally {catchUp();}
    await slider.press('ArrowLeft');await row.getByRole('button',{name:/^Save for resting/}).waitFor();
    await page.getByRole('button',{name:'Reading',exact:true}).click();
    const save=row.getByRole('button',{name:/^Save for reading/});
    let releaseSave;
    const waiting=new Promise(resolve=>{releaseSave=resolve;});
    await page.route('**/installed-control',async route=>{
      if(route.request().method()==='POST' && route.request().postDataJSON().action==='remember') await waiting;
      await route.fallback();
    });
    try {
      await save.click();
      await save.locator('svg[data-icon=busy]').waitFor();
      assert.equal(await save.evaluate(el=>el===document.activeElement),true);
      assert.equal(await row.getByRole('button',{name:/Undo: set/}).count(),1);
      assert.equal(await row.getByText('Saving…',{exact:true}).count(),0);
    } finally {releaseSave();}
    const withdraw=row.getByRole('button',{name:/Undo: remove the reading/});await withdraw.waitFor();
    assert.equal(await withdraw.evaluate(el=>el===document.activeElement),true);
    await withdraw.click();await row.getByText('Removed',{exact:true}).waitFor();
    assert.equal(replay.lights[2].brightness_pct,99);
    replay.failures.add(replay.lights[3].id);
    const group=page.getByRole('group',{name:'All four',exact:true});
    const firstRow=page.getByRole('group',{name:'01 Front left',exact:true});
    const initialRowHeight=(await firstRow.boundingBox()).height;
    const off=group.getByRole('button',{name:'All off',exact:true});
    let allowReply;
    const held=new Promise(resolve=>{allowReply=resolve;});
    await page.route('**/installed-control',async route=>{
      if(route.request().method()==='POST') await held;
      await route.fallback();
    });
    try {
      await off.click();
      await off.locator('svg[data-icon=busy]').waitFor();
      assert.equal(await off.getAttribute('aria-busy'),'true');
      assert.equal(await group.getByRole('button',{name:'All on'}).getAttribute('aria-busy'),null);
      assert.equal(await page.locator('.ds-switch[data-state=asked][data-on=false][data-filled=true]').count(),4);
      assert.equal(await page.locator('.ds-switch-busy[data-busy=true]').count(),0);
      assert.equal(await group.getByRole('status').textContent(),'Sending All off…');
    } finally {allowReply();}
    await group.getByText(/3 of 4 off · Confirmed/).first().waitFor();
    await group.getByRole('button',{name:'Try again'}).waitFor();
    const lastWarmth=firstRow.getByRole('slider',{name:'Warmth, last confirmed'});
    assert.equal(await lastWarmth.isDisabled(),true);
    assert.match(await lastWarmth.getAttribute('aria-valuetext'),/3000 K, light off/);
    assert.equal((await firstRow.boundingBox()).height,initialRowHeight);
    assert.equal(await page.getByRole('group',{name:'04 Rear left',exact:true}).getByRole('switch').getAttribute('aria-checked'),'true');
    const retry=group.getByRole('button',{name:'Try again: turn rear left off',exact:true});
    const restore=group.getByRole('button',{name:/^Undo All off: restore/});
    assert.match(await restore.getAttribute('aria-label'),/Front left, Front right, Rear right/);
    let releaseRetry;
    const retryGate=new Promise(done=>{releaseRetry=done;});
    await page.route('**/installed-control',async route=>{
      if(route.request().method()==='POST') await retryGate;
      await route.fallback();
    });
    replay.failures.clear();
    try {
      await retry.click();
      await group.locator('.ds-status-words').filter({hasText:/^Sending to rear left…$/}).waitFor();
      assert.equal(await restore.getAttribute('aria-disabled'),'true');
      assert.equal(await off.evaluate(el=>el===document.activeElement),true);
      assert.equal(await off.getAttribute('aria-busy'),'true');
      assert.equal(await off.locator('svg[data-icon=busy]').count(),0);
      assert.equal(await retry.count(),0);
    } finally {releaseRetry();}
    await group.getByText(/All off · Confirmed/).first().waitFor();
    assert.equal(replay.commands.at(-1).target,replay.lights[3].id);
    assert.deepEqual(errors,[]);
  } finally { await context.close();await browser.close(); }
});
