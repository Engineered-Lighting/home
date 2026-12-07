import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {APP_SRC,loadBabel,loadPrecompiledRuntime,compileJsx} from '../../lib/precompiled-jsx.mjs';
import {serveControls} from '../controls-page.mjs';

const read=name=>readFile(new URL('../../../app/src/'+name,import.meta.url),'utf8');

test('virtual editor and drawer share per-output values, scope pointer and keyboard edits, and keep White preview explicit',async()=>{
  const browser=await chromium.launch({args:['--disable-background-networking']});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,reducedMotion:'reduce'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!=='https://fixture.invalid'){errors.push(url.href);return route.abort();}
      if(url.pathname==='/'){
        const scripts=['react','react-dom','base-ui','lib/delivery','lib/power-range-model','lib/button','lib/slider'].map(s=>'<script src="/controls/'+s+'.js"></script>').join('');
        return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#111;color:white"><main id="root"></main>'+scripts});
      }
      const result=await serveControls(url);
      if(!result){errors.push(url.href);return route.abort();}
      return route.fulfill({contentType:result.type,body:result.body});
    });
    await page.goto('https://fixture.invalid/');
    for(const name of ['design-system-tokens.css','design-system/controls.css','design-system/slider.css'])
      await page.addStyleTag({content:await read(name)});
    const runtime=loadPrecompiledRuntime(),babel=loadBabel(APP_SRC,runtime);
    await page.addScriptTag({content:await read('design-system/den-fixture-client.js')});
    for(const name of ['den-fixtures','den-virtual-controls']){
      const file='design-system/'+name+'.jsx';
      await page.addScriptTag({content:compileJsx(babel,runtime,file,await read(file)).code});
    }
    await page.evaluate(()=>{
      const h=React.createElement,id='victoria-den-mount-04-virtual-fixture';
      const output=()=>({on:true,brightness:.48,color_temp_kelvin:3300});
      const descriptor={generation:1,fixture_kind:'engineered_den_fixture_v1',spot_only:false,radial_zone_count:6,downward_zone_count:1,robotic_spotlight_count:1,
        state:{radials:Array.from({length:6},(_,i)=>({number:i+1,...output()})),downward:output(),spotlight:output()},
        color_temp_ranges:{radials:[2200,5000],downward:[2200,5000],spotlight:[2200,5000]},aim:{target:null,pan_deg:0,tilt_deg:90}};
      const room={siteId:'victoria',key:'local-fixture',lights:[{id}],readLayoutModeledLight:()=>structuredClone(descriptor),
        applyLayoutModeledPatch(ref,patch){
          for(const [family,payload] of Object.entries(patch)){
            if(family==='radials')for(const entry of payload)Object.assign(descriptor.state.radials[entry.number-1],entry);
            else Object.assign(descriptor.state[family],payload);
          }
          return {ok:true,state:structuredClone(descriptor.state)};
        },applyLayoutModeledAim(ref,aim){descriptor.aim={...aim};return {ok:true};}};
      const table={kind:'registered_mesh',point:[1,2,3],normal:[0,0,1]};
      const scene={aimPlaces:()=>[{name:'Table',hit:table}],namedAim:name=>name==='Table'?table:null,
        aimName:aim=>aim?'Table':'Floor'};
      const store=new HomeDS.denFixtures.FixtureStore({client:null,room:()=>room});store.setMode('virtual');
      window.customTest={store,id};
      function Host(){
        React.useSyncExternalStore(store.subscribe,store.versionOf);
        const [tray,show]=React.useState(false);
        const [width,setWidth]=React.useState(innerWidth);
        React.useLayoutEffect(()=>{const resize=()=>setWidth(innerWidth);addEventListener('resize',resize);return ()=>removeEventListener('resize',resize);},[]);
        const fixtures={size:width<=480?'phone':'desktop',history:key=>store.history(key),custom:key=>store.custom(key),byId:key=>store.byId(key)};
        return h(React.Fragment,null,h('button',{onClick:()=>show(!tray)},tray?'Back to scan':'Controls'),
          tray?h('div',{className:'ds-den-panel',style:{height:275,overflow:'auto'}},h(HomeDS.DenVirtualFixtureDetail,{fixtures,id,scene})):
          h(HomeDS.DenVirtualScanControls,{fixtures,id,scene,anchor:{x:width/2,y:450,width,height:innerHeight,gap:56}}));
      }ReactDOM.createRoot(document.getElementById('root')).render(h(Host));
    });
    const panel=page.locator('[data-virtual-panel]'),detail=page.locator('[data-virtual-detail]');
    await panel.waitFor({state:'attached'});
    assert.equal(await panel.isVisible(),false,'the editor waits for its measured layout');
    await page.addStyleTag({content:await read('design-system/den-virtual-controls.css')});
    await panel.waitFor();
    assert.deepEqual(await panel.boundingBox(),{x:67,y:303,width:256,height:91},'first visible frame is registered to the source');
    const get=key=>page.evaluate(k=>{const {store,id}=customTest,m=store.custom(id);return k==='history'?store.history(id).undo.length:k==='white'?m.white:m.outputs[m.selected][k];},key);
    await panel.getByRole('button',{name:/^Adjust Zone 2 warmth/}).press('Enter');
    const slider=panel.getByRole('slider',{name:'Zone 2 warmth'});
    await page.waitForFunction(()=>document.activeElement.matches('[data-virtual-panel] input[type=range]'));
    await page.keyboard.down('ArrowRight');
    assert.equal(await get('kelvin'),3400);await page.locator('button').filter({hasText:'Controls'}).first().focus();
    assert.equal(await get('kelvin'),3300);await page.keyboard.up('ArrowRight');
    await slider.focus();await slider.press('ArrowRight');
    assert.equal(await get('kelvin'),3400);assert.equal(await get('white'),false);
    await panel.getByRole('button',{name:'White preview'}).click();assert.equal(await get('white'),true);
    await panel.getByRole('button',{name:'Done'}).click();await page.getByRole('button',{name:'Controls',exact:true}).click();
    await detail.waitFor();assert.equal(await detail.getByRole('slider',{name:'Zone 2 warmth'}).inputValue(),'3400');
    assert.equal(await detail.getByRole('button',{name:'White preview'}).getAttribute('aria-pressed'),'true');
    await detail.getByRole('button',{name:/Change zone/}).click();await detail.getByRole('button',{name:/Zone 5, Rear,/}).click();
    assert.equal(await detail.getByRole('slider',{name:'Zone 5 warmth'}).inputValue(),'3300');
    await detail.getByRole('button',{name:/Down, fixed/}).click();
    const solo=detail.getByRole('switch',{name:'Solo this output'});
    const appearanceStart=await get('history');
    await detail.getByRole('button',{name:'White preview'}).focus();await page.keyboard.press('Tab');
    assert.ok(await solo.evaluate(el=>el===document.activeElement));
    await solo.press('Space');assert.equal(await solo.getAttribute('aria-checked'),'true');
    const soloHit=await solo.boundingBox();assert.ok(soloHit.width>=44 && soloHit.height>=44,'Solo on retains a full phone target');
    await detail.getByRole('button',{name:/Spot, aimable/}).click();assert.equal(await solo.getAttribute('aria-checked'),'true');
    await solo.press('Enter');assert.equal(await solo.getAttribute('aria-checked'),'false');
    await detail.getByRole('button',{name:/Down, fixed/}).click();assert.equal(await get('history'),appearanceStart);
    const level=detail.getByRole('slider',{name:'Downlight brightness'});await level.focus();await page.keyboard.down('ArrowRight');
    await detail.getByRole('button',{name:'White preview'}).focus();await page.keyboard.up('ArrowRight');
    assert.equal(await get('brightness'),49);
    await detail.getByRole('button',{name:'Undo',exact:true}).click();assert.equal(await get('brightness'),48);
    const range=detail.locator('.ds-slider-control').first(),box=await range.boundingBox(),y=Math.round(box.y+box.height/2);
    const cdp=await page.context().newCDPSession(page);
    const touch=(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:x==null?[]:[{x,y}]});
    const start=Math.round(box.x+box.width*.26),end=Math.round(box.x+box.width*.75);
    await touch('touchStart',start,y);assert.equal(await get('brightness'),48);
    await touch('touchMove',start+2,y);assert.equal(await get('brightness'),48);
    await touch('touchMove',end,y);assert.equal((await get('brightness'))%5,0);
    await touch('touchCancel');assert.equal(await get('brightness'),48);
    const oldHistory=await get('history');await touch('touchStart',start,y);await touch('touchMove',start,y+25);await touch('touchEnd');
    assert.equal(await get('brightness'),48);assert.equal(await get('history'),oldHistory);
    await detail.getByRole('button',{name:/Spot, aimable/}).click();
    const table=detail.getByRole('button',{name:'Aim at Table'}),floor=detail.getByRole('button',{name:'Aim at Floor'});
    assert.ok(await floor.isDisabled());assert.ok(await table.isEnabled());assert.equal(await table.getAttribute('tabindex'),'0');
    await table.press('Space');assert.equal(await table.getAttribute('aria-pressed'),'true');assert.ok(await detail.getByRole('button',{name:'Reset aim'}).isEnabled());
    await detail.getByRole('button',{name:'Reset aim'}).click();assert.equal(await table.getAttribute('aria-pressed'),'false');
    await detail.getByRole('button',{name:/Down, fixed/}).click();
    await page.getByRole('button',{name:'Back to scan'}).click();await panel.getByRole('button',{name:/Adjust Downlight brightness, 48%/}).waitFor();
    await panel.getByRole('button',{name:/Ring, six/}).click();await panel.getByRole('button',{name:/Adjust Zone 5 warmth, 3300 K/}).waitFor();
    const family=panel.getByRole('group',{name:'Output family'}),chooser=panel.getByRole('combobox');
    for(const width of [390,1440]){
      await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:width===390});
      await page.setViewportSize({width,height:width===390?844:900});
      await page.waitForFunction(w=>document.querySelector('.ds-vf-float').dataset.size===(w===390?'phone':'desktop'),width);
      const frame=await panel.boundingBox(),header=await family.boundingBox();
      assert.equal(frame.width,width===390?256:278);
      assert.equal(frame.height,width===390?91:67);
      assert.equal(frame.y+frame.height,394);
      const steady=async()=>{
        assert.deepEqual(await panel.boundingBox(),frame);
        assert.deepEqual(await family.boundingBox(),header);
      };
      for(let n=1;n<=6;n++){
        await chooser.click();
        const list=panel.getByRole('listbox');
        await list.locator(':focus').press('Home');
        for(let i=1;i<n;i++)await list.locator(':focus').press('ArrowRight');
        await steady();
        await list.locator(':focus').press('Enter');
        await panel.getByRole('button',{name:new RegExp('^Adjust Zone '+n+' brightness')}).waitFor();
      }
      await chooser.click();
      await panel.getByRole('listbox').locator(':focus').press('End');
      await panel.getByRole('option',{name:'Sweep zones'}).press('Space');
      await page.getByRole('button',{name:'Controls',exact:true}).click();
      await detail.getByRole('button',{name:'Sweep',exact:true}).waitFor();
      assert.equal(await detail.getByRole('button',{name:'Sweep',exact:true}).getAttribute('aria-pressed'),'true');
      await detail.getByRole('button',{name:'Single zone',exact:true}).click();
      await page.getByRole('button',{name:'Back to scan'}).click();
      for(const group of ['down','spot','ring']){
        await family.locator('[data-value="'+group+'"]').click();await steady();
        if(group==='spot'){
          await chooser.click();await steady();
          await panel.getByRole('option',{name:'Table',exact:true}).click();await steady();
        }
        for(const field of ['brightness','kelvin']){
          await panel.locator('[data-op="'+field+'"]').press('Enter');await steady();
          await page.waitForFunction(()=>document.activeElement.matches('[data-virtual-panel] input[type=range]'));
          assert.ok(await panel.locator('.ds-slider-label').evaluate(el=>el.scrollWidth<=el.clientWidth),'the exact value label fits');
          await page.keyboard.press('Escape');await steady();
          await page.waitForFunction(key=>document.activeElement.dataset.op===key,field);
        }
      }
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
