import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {APP_SRC,loadBabel,loadPrecompiledRuntime,compileJsx} from '../../lib/precompiled-jsx.mjs';
import {serveControls} from '../controls-page.mjs';

const asset = p => readFile(new URL('../../../app/src/'+p,import.meta.url),'utf8');
const runtime=loadPrecompiledRuntime(), babel=loadBabel(APP_SRC,runtime);
const js=compileJsx(babel,runtime,'design-system/den-tray.jsx',await asset('design-system/den-tray.jsx')).code.split('\n//# sourceMappingURL=')[0];
const globals={window:{HomeDS:{},BaseUI:{}},React:{}};
vm.runInNewContext(js,globals);
const {layout,release}=globals.window.HomeDS.DenTray;
test('drawer geometry and projected sequential detents match the handoff',()=>{
  const g=layout(390,844);
  assert.deepEqual([g.band,g.full,g.half,g.height-g.half],['phone',68,363,481]);
  assert.deepEqual([layout(1440,900).width,layout(1180,820).width],[380,340]);
  assert.equal(layout(820,1180).tablet,true); assert.equal(layout(844,390).width,340);
  assert.equal(layout(390,844,47,34).half,410);assert.equal(layout(375,667,20).half,366.85);
  assert.equal(release(g,'half',315,-48,-.22),'full');assert.equal(release(g,'full',158,90,0),'full');
  assert.equal(release(g,'full',98,30,.4),'half'); assert.equal(release(g,'full',800,700,1),'half');
  assert.equal(release(g,'half',350,-13,-1),'half'); assert.equal(release(g,'half',780,417,0,true),'half');
});
const host = `(() => {
  function App() {
    const [open,setOpen]=React.useState(false),[tab,setTab]=React.useState('controls'),[page,setPage]=React.useState(null),[home,setHome]=React.useState('victoria');
    const h=React.createElement, refs=React.useRef(new Map());
    const host=(key)=>node=>{if(node)refs.current.set(key,node);};
    return h(React.Fragment,null,
      h(HomeDS.DenPlacePicker,{home,homes:[{id:'victoria',label:'Victoria'},{id:'echo',label:'Echo Park'}],rooms:[],
        pages:[{id:'setup',label:'Setup'},{id:'old',label:'Previous Home'}],onPlace:val=>setHome(val.home)}),
      h(HomeDS.DenTray,{open,onOpenChange:setOpen,tab,onTabChange:value=>{setTab(value);setPage(null);},showTrigger:true,
        page,onBack:()=>setPage(page?.kind==='why'?{kind:'light'}:null),backLabel:page?.kind==='why'?'Light':'Controls',
        legacyHostRef:host('legacy'),cameraHostRef:host('camera'),chatHostRef:host('chat'),chat:h('textarea',{'aria-label':'Chat draft'}),
        offline:true,offlineSince:'10:44',onRetry:()=>{},unread:true,chatMenuItems:[
          {id:'why',label:'Explain the last answer',onPress:()=>{window.__chatAction='why';}},
          {id:'copy',label:'Copy transcript',disabled:true,description:'No messages yet',onPress:()=>{window.__chatAction='copy';}}]},
        page?.kind==='light'?h('button',{onClick:()=>setPage({kind:'why'})},'Why'):page?.kind==='why'?h('p',null,'One reading'):
          h('div',null,h('button',{onClick:()=>setPage({kind:'light'})},'Light detail'),h('button',{onClick:()=>setPage({kind:'room-tools'})},'Room tools'))));
  }
  ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App));
})();`;
let browser;
test.before(async()=>{browser=await chromium.launch({args:['--disable-background-networking']});});
test.after(async()=>{await browser?.close();});
async function fixture(width,height,run) {
  const context=await browser.newContext({viewport:{width,height},hasTouch:true,serviceWorkers:'block',reducedMotion:'reduce'});
  const page=await context.newPage();const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.hostname!=='tray.invalid'){errors.push('External '+u.hostname);return route.abort();}
    if(u.pathname==='/') {
      const scripts=['react','react-dom','base-ui','lib/delivery','lib/button','lib/status'].map(n=>'<script src="/controls/'+n+'.js"></script>').join('');
      return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:black}</style><div id="root"></div>'+scripts});
    }
    const result=await serveControls(u);
    if(!result){errors.push(u.pathname);return route.abort();}
    return route.fulfill({contentType:result.type,body:result.body});
  });
  try {
    await page.goto('http://tray.invalid/');
    for(const css of ['design-system-tokens.css','design-system/controls.css','design-system/button.css','design-system/segmented.css','design-system/den-tray.css']){
      await page.addStyleTag({content:await asset(css)});
    }
    await page.addScriptTag({content:js});await page.addScriptTag({content:host});
    await run(page);assert.deepEqual(errors,[]);
  } finally {await context.close();}
}
for(const [width,height,expected] of [[1440,900,380],[1180,820,340],[390,844,390]]) {
  test('drawer focus, Back, tabs, private panel mounts and geometry at '+width,()=>fixture(width,height,async page=>{
    const trigger=page.getByRole('button',{name:'Controls',exact:true});
    await trigger.focus();await trigger.press('Enter');
    const popup=page.getByRole('dialog',{name:'Controls'});await popup.waitFor();
    const controls=popup.getByRole('tab',{name:'Controls'}), chat=popup.getByRole('tab',{name:/Chat/});
    await page.waitForFunction(()=>document.activeElement?.getAttribute('role')==='tab');
    assert.equal((await popup.boundingBox()).width,expected);
    if(width===390) {
      const grab=popup.getByRole('slider',{name:'Sheet height'});assert.equal((await popup.boundingBox()).y,363);
      await grab.press('End'); await page.waitForFunction(()=>document.querySelector('[data-detent=full]')?.getBoundingClientRect().y===68);
      await grab.press('Home');await grab.click();assert.equal(await grab.getAttribute('aria-valuetext'),'Full height');
    }
    await controls.focus();await page.keyboard.press('ArrowRight');assert.equal(await controls.getAttribute('aria-selected'),'true');
    await page.keyboard.press('Enter'); await popup.getByRole('textbox',{name:'Chat draft'}).fill('Keep this');
    assert.equal(await chat.getAttribute('aria-selected'),'true');await controls.click();
    await popup.getByRole('button',{name:'Light detail'}).click();
    assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Controls, back');
    await popup.getByRole('button',{name:'Why',exact:true}).click();
    assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Light, back');
    await page.keyboard.press('Escape');await popup.getByRole('button',{name:'Why',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Why');
    await page.keyboard.press('Escape');await popup.getByRole('button',{name:'Light detail'}).waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Light detail');
    await chat.click();assert.equal(await popup.getByRole('textbox').inputValue(),'Keep this');
    await popup.getByRole('button',{name:'Close controls'}).click();await popup.waitFor({state:'hidden'});
    assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
  }));
}
test('place menu supports keyboard radio selection and Previous Home',()=>fixture(1440,900,async page=>{
  const picker=page.getByRole('button',{name:'Victoria Den'});await picker.focus();await picker.press('ArrowDown');
  const menu=page.getByRole('menu');await menu.waitFor();
  assert.equal(await menu.getByRole('menuitemradio',{name:'Victoria'}).getAttribute('aria-checked'),'true');
  assert.ok(await menu.getByRole('menuitem',{name:'Previous Home'}).isVisible());
  await menu.getByRole('menuitemradio',{name:'Echo Park'}).click();
  await page.getByRole('button',{name:'Echo Park',exact:true}).waitFor();
}));

test('phone drags one detent per release and survives a portrait tablet rotation',()=>fixture(390,844,async page=>{
  const drawer=page.getByRole('dialog',{name:'Controls'}), handle=drawer.getByRole('slider',{name:'Sheet height'});
  await page.getByRole('button',{name:'Controls',exact:true}).click();
  await handle.waitFor();
  const drag=async travel=>{
    const b=await handle.boundingBox(), x=b.x+b.width/2, y=b.y+b.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x,y+travel,{steps:5});await page.mouse.up();
  };
  await drag(-160);assert.equal(await handle.getAttribute('aria-valuetext'),'Full height');
  await drag(310);assert.equal(await handle.getAttribute('aria-valuetext'),'Half height');
  await drawer.getByRole('tab',{name:/Chat/}).click();await drawer.getByRole('textbox').fill('Rotation draft');
  await page.setViewportSize({width:820,height:1180});await handle.waitFor();
  assert.equal(await drawer.getByRole('textbox').inputValue(),'Rotation draft');
  await page.setViewportSize({width:1180,height:820});await handle.waitFor({state:'detached'});
  assert.equal((await drawer.boundingBox()).width,340);assert.equal(await drawer.getByRole('textbox').inputValue(),'Rotation draft');
  await page.setViewportSize({width:390,height:844});await handle.waitFor();
  await drag(320);await drawer.waitFor({state:'hidden'});
}));

test('system Back consumes each detail and finally the open drawer',()=>fixture(390,844,async page=>{
  const drawer=page.getByRole('dialog',{name:'Controls'});
  await page.getByRole('button',{name:'Controls',exact:true}).click();
  await drawer.getByRole('button',{name:'Light detail'}).click();
  await drawer.getByRole('button',{name:'Why',exact:true}).click();
  await page.waitForFunction(()=>history.state?.denDrawer?.depth===3);
  await page.evaluate(()=>history.back());await drawer.getByRole('button',{name:'Why',exact:true}).waitFor();
  await page.evaluate(()=>history.back());await drawer.getByRole('button',{name:'Light detail'}).waitFor();
  await page.evaluate(()=>history.back());await drawer.waitFor({state:'hidden'});
  assert.equal(await page.getByRole('button',{name:'Controls',exact:true}).evaluate(el=>document.activeElement===el),true);
}));

test('Escape closes the innermost menu first and a held Escape pops only once',()=>fixture(1440,900,async page=>{
  const drawer=page.getByRole('dialog',{name:'Controls'});
  await page.getByRole('button',{name:'Controls',exact:true}).click();
  await drawer.getByRole('button',{name:'Light detail'}).click();
  await drawer.getByRole('button',{name:'Why',exact:true}).click();
  await page.getByRole('button',{name:'Victoria Den'}).click();
  await page.getByRole('menu').waitFor();await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({state:'hidden'});
  await drawer.getByText('One reading',{exact:true}).waitFor();
  await drawer.getByRole('button',{name:'Light, back'}).focus();
  await page.keyboard.down('Escape');await page.keyboard.down('Escape');await page.keyboard.up('Escape');
  await drawer.getByRole('button',{name:'Why',exact:true}).waitFor();
  assert.equal(await drawer.getByRole('button',{name:'Controls, back'}).isVisible(),true);
}));

test('Chat header menu exposes the existing actions, disabled reason and return focus',()=>fixture(390,844,async page=>{
  const drawer=page.getByRole('dialog',{name:'Controls'});
  await page.getByRole('button',{name:'Controls',exact:true}).click();
  assert.equal(await drawer.getByRole('button',{name:'Chat menu'}).count(),0);
  await drawer.getByRole('tab',{name:/Chat/}).click();
  const trigger=drawer.getByRole('button',{name:'Chat menu'});
  await trigger.focus();await trigger.press('Enter');
  const menu=page.getByRole('menu',{name:'Chat menu'});await menu.waitFor();
  assert.equal(await menu.getByRole('menuitem',{name:'Copy transcript'}).getAttribute('aria-disabled'),'true');
  assert.equal(await menu.getByRole('menuitem',{name:'Copy transcript'}).getAttribute('aria-description'),'No messages yet');
  await menu.getByRole('menuitem',{name:'Explain the last answer'}).click();
  await menu.waitFor({state:'hidden'});assert.equal(await page.evaluate(()=>window.__chatAction),'why');
  assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
}));

test('native touch list pull from its top and sidecar swipe dismiss',async ()=>{
  for(const [width,height] of [[390,844],[1180,820]]) {
    await fixture(width,height,async page=>{
      const drawer=page.getByRole('dialog',{name:'Controls'});
      await page.getByRole('button',{name:'Controls',exact:true}).click();await drawer.waitFor();
      const cdp=await page.context().newCDPSession(page);
      const list=drawer.getByRole('tabpanel',{name:'Controls'});
      const b=await list.boundingBox(), x=b.x+b.width*.2, y=b.y+100;
      const touch=async (type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,
        touchPoints:type==='touchEnd'?[]:[{x,y,id:1}]});
      await touch('touchStart',x,y);
      for (let i=1;i<=6;i++) await touch('touchMove',x+(width===390?0:35*i),y+(width===390?42*i:0));
      await touch('touchEnd');await drawer.waitFor({state:'hidden',timeout:2000});
      await cdp.detach();
    });
  }
});
