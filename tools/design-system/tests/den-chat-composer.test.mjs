import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {APP_SRC,loadBabel,loadPrecompiledRuntime,compileJsx} from '../../lib/precompiled-jsx.mjs';
import {serveControls} from '../controls-page.mjs';
import {withDen} from '../tray-proof/app-shell.mjs';

const src=new URL('../../../app/src/',import.meta.url);
const read=name=>readFile(new URL(name,src),'utf8');

async function withComposer(exercise) {
  const browser=await chromium.launch({args:['--disable-background-networking']});
  const context=await browser.newContext({reducedMotion:'reduce',serviceWorkers:'block'});
  const page=await context.newPage(),errors=[];
  try {
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.hostname!=='composer.invalid'){errors.push('Unexpected '+url.origin);return route.abort();}
      if(url.pathname==='/'){
        const scripts=['react','react-dom','base-ui','lib/delivery','lib/button','lib/status','lib/text-field'];
        return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><main id="root"></main>'+
          scripts.map(name=>'<script src="/controls/'+name+'.js"></script>').join('')+'</html>'});
      }
      const result=await serveControls(url);assert.ok(result,url.href);
      await route.fulfill({contentType:result.type,body:result.body});
    });
    await page.goto('https://composer.invalid');
    for (const name of ['design-system-tokens.css',...['controls','button','status','text-field','den-chat-composer'].map(n=>'design-system/'+n+'.css')])
      await page.addStyleTag({content:await read(name)});
    const runtime=loadPrecompiledRuntime(),babel=loadBabel(APP_SRC,runtime);
    const file='design-system/den-chat-composer.jsx';
    await page.addScriptTag({content:compileJsx(babel,runtime,file,await read(file)).code});
    const source=await read('home-app.jsx');
    const catalog=source.match(/const SLASH_CMDS = (\[[\s\S]*?\n\]);/);
    assert.ok(catalog,'Exercise the current app catalogue');
    await page.addScriptTag({content:'const catalogue='+catalog[1]+';'});
    await page.addScriptTag({content:`const h=React.createElement, DS=window.HomeDS; window.sent=[];window.presses=[];
      function Host(){
        const [draft,setDraft]=React.useState(''),[phase,setPhase]=React.useState('idle'),[detail,open]=React.useState(''),
          [phone,setPhone]=React.useState(false),[connected,setConnected]=React.useState(true),[voice,setVoice]=React.useState('inactive'),
          [voiceAvailable,setVoiceAvailable]=React.useState(true),[ready,setReady]=React.useState(true),
          [focus,request]=React.useReducer(n=>n+1,0);
        Object.assign(window,{setPhone,setConnected,setPhase,setDraft,setVoiceAvailable,setReady});
        const session={draft,setDraft,phase,key:'Victoria',ready,connected,submit:(text,id)=>{sent.push([text,id]);setPhase('sending');}};
        return h(React.Fragment,null,h(DS.DenChatMenu,{phone,onCommands:()=>DS.requestDenCommands(session,open,request),
          onCopy:()=>presses.push('copy'),onClear:()=>presses.push('clear-confirm')}),
          h('div',{hidden:!!detail},h(DS.DenChatComposer,{session,phone,focusRequest:focus,voice:{state:voice},voiceAvailable,
            onCommands:open,onMicToggle:pressed=>{presses.push(pressed);setVoice(pressed?'listening':'inactive');}})),
          detail&&h(DS.DenChatCommands,{commands:catalogue,scope:detail,phone,onPick:cmd=>{setDraft(DS.withDenCommand(cmd,draft));open('');request();}}));
      } ReactDOM.createRoot(document.querySelector('main')).render(h(Host));`});
    const input=page.getByRole('textbox',{name:'Message'}),menu=page.getByRole('button',{name:'Chat menu'});
    await input.waitFor();await exercise({page,input,menu});assert.deepEqual(errors,[]);
  } finally {await context.close();await browser.close();}
}

test('mounted Commands preserves draft contents, exposes six completions and the complete app catalogue',async()=>{
  await withComposer(async({page,input,menu})=>{
    async function commands(){await menu.click();await page.getByRole('menuitem',{name:'Commands',exact:true}).click();}
    await commands();
    assert.equal(await input.inputValue(),'/');
    await page.waitForFunction(()=>document.activeElement?.tagName==='TEXTAREA');
    const options=page.getByRole('option');
    assert.deepEqual(await options.locator('span:first-child').allTextContents(),['/recap','/why','/cameras','/mute','/clear','/help']);
    await input.press('Escape');assert.equal(await page.getByRole('listbox').count(),0);
    await input.fill('/mute  my  words\nplease');await commands();
    const list=page.getByRole('region',{name:'Commands'});
    assert.equal(await list.getByRole('button').count(),6);
    await list.getByRole('button',{name:/^\/why /}).click();
    assert.equal(await input.inputValue(),'/why  my  words\nplease');
    assert.ok(await input.evaluate(el=>el===document.activeElement));
    await input.fill('/help');await input.press('Control+Enter');
    const catalog=await page.evaluate(()=>catalogue.map(c=>c.cmd));
    assert.equal(await list.getByRole('button').count(),catalog.length);
    for(const cmd of catalog)assert.ok(await list.locator('button span:first-child').getByText(cmd,{exact:true}).count(),cmd);
    await list.getByRole('button',{name:/^\/why-light /}).click();assert.equal(await input.inputValue(),'/why-light ');
    await input.fill('/why-light kitchen');await input.press('Enter');assert.equal(await input.getAttribute('readonly'),'');
    assert.equal(await page.evaluate(()=>sent[0][0]),'/why-light kitchen');
    await page.evaluate(()=>setPhase('failed'));await page.getByText("Couldn't send",{exact:true}).waitFor();
    assert.equal(await input.inputValue(),'/why-light kitchen');await page.getByRole('button',{name:'Send message'}).click();
    const sends=await page.evaluate(()=>sent);assert.deepEqual(sends[0],sends[1]);
    // Exercise every other command through the normal entry point. The only destination
    // here is the recorded submit callback, including for administrative commands.
    const typed=catalog.filter(cmd=>cmd!=='/help').map(cmd=>cmd+' an argument');
    for(const text of typed){
      await page.evaluate(()=>setPhase('idle'));
      await input.fill(text);await input.press('Control+Enter');
    }
    assert.deepEqual(await page.evaluate(()=>sent.slice(2).map(call=>call[0])),typed);
  });
});

test('voice uses its supplied toggle, mobile return adds a line and offline slash commands still dispatch',async()=>{
  await withComposer(async({page,input,menu})=>{
    const mic=page.getByRole('button',{name:'Voice input'}),send=page.getByRole('button',{name:'Send message'});
    await mic.click();await page.getByRole('button',{name:'Voice input',pressed:true}).waitFor();
    await input.press('Escape');await page.getByRole('button',{name:'Voice input',pressed:false}).waitFor();
    assert.deepEqual(await page.evaluate(()=>presses),[true,false]);
    await page.evaluate(()=>{setVoiceAvailable(false);setPhone(true);});
    await page.locator('[data-den-chat-composer][data-phone=true] button:disabled[aria-label^="Voice disabled"]').waitFor();
    await input.fill('This');await input.press('Enter');await input.press('e');assert.equal(await input.inputValue(),'This\ne');
    assert.equal(await page.evaluate(()=>sent.length),0);
    await page.evaluate(()=>setConnected(false));await page.getByText('Offline',{exact:true}).first().waitFor();
    assert.equal(await send.getAttribute('aria-disabled'),'true');
    await input.fill('/clear');await send.click();await page.waitForFunction(()=>sent.length===1);
    assert.equal(await page.evaluate(()=>sent[0][0]),'/clear');
    await page.evaluate(()=>setPhase('idle'));await page.waitForFunction(()=>!document.querySelector('textarea').readOnly);
    await menu.focus();await menu.press('ArrowDown');
    await page.getByRole('menuitem',{name:'Commands'}).waitFor();
    await page.waitForFunction(()=>document.activeElement?.getAttribute('role')==='menuitem');
    await page.keyboard.press('End');
    await page.waitForFunction(()=>document.activeElement?.textContent==='Clear conversation');
    await page.keyboard.press('Enter');await page.waitForFunction(()=>presses.includes('clear-confirm'));
    assert.deepEqual(await page.evaluate(()=>presses),[true,false,'clear-confirm']);
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Chat menu',null,{timeout:1500});
  });
});

test('unverified session withholds its draft and controls until Home verifies it, including while offline',async()=>{
  await withComposer(async({page,input})=>{
    await input.fill('private previous-home draft');
    await page.evaluate(()=>{setReady(false);setConnected(false);});
    const waiting=page.locator('[data-den-chat-waiting]');
    await waiting.waitFor();
    assert.equal(await waiting.getAttribute('role'),'status');
    assert.equal(await waiting.textContent(),'Waiting for Home sign-in verification');
    assert.equal(await page.locator('textarea,[data-den-chat-composer]').count(),0);
    assert.equal(await page.getByRole('button',{name:/Send message|Voice input/}).count(),0);
    assert.equal(await page.evaluate(()=>document.body.textContent.includes('private previous-home draft')),false);
    await page.evaluate(()=>{setDraft('verified-home draft');setReady(true);});
    await input.waitFor();assert.equal(await input.inputValue(),'verified-home draft');
    await input.fill('edited offline');assert.equal(await input.inputValue(),'edited offline');
    assert.equal(await page.getByRole('button',{name:'Send message'}).getAttribute('aria-disabled'),'true');
    assert.deepEqual(await page.evaluate(()=>sent),[]);
  });
});

test('mounted phone Chat keeps the chosen detent, makes room for commands, and returns focus to the draft',async()=>{
  await withDen('den-chat-command-discovery',async({page,tray,replay,chatReplay})=>{
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true});
    async function tap(locator) {
      await locator.scrollIntoViewIfNeeded();
      const box=await locator.boundingBox();
      assert.ok(box,'The tapped control is visible');
      const point={x:box.x+box.width/2,y:box.y+box.height/2};
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
    async function sheetHeight(height) {
      await page.waitForFunction(expected=>Math.round(document.querySelector('.ds-den-tray').getBoundingClientRect().height)===expected,height);
    }
    const frame=tray.locator('.ds-den-panel-frame');
    const bottomFade=tray.locator('.ds-den-panel-frame[data-scroll-bottom="true"]');
    await bottomFade.waitFor();
    await tap(tray.getByRole('tab',{name:/^Chat/}));
    const field=tray.getByRole('textbox',{name:'Message'}),menu=tray.getByRole('button',{name:'Chat menu'});
    const menuCommand=page.getByRole('menuitem',{name:'Commands',exact:true});
    const send=tray.getByRole('button',{name:'Send message'}),sendAtRest=await send.boundingBox();
    await tap(menu);await tap(menuCommand);
    const list=tray.getByRole('listbox',{name:'Commands'});
    await list.waitFor();
    // The transcript and slash list own their fades. The tray must leave Send uncovered.
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.ds-den-panel-frame'),'::after').opacity==='0');
    assert.equal(await frame.getAttribute('data-scroll-bottom'),'false');
    assert.equal(await tray.getAttribute('data-detent'),'half');
    assert.equal(await list.getByRole('option').count(),6);
    assert.equal((await send.boundingBox()).x,sendAtRest.x);
    assert.equal(await list.getByRole('option',{name:'/why How the last reply was routed'}).count(),1);
    assert.equal(await list.getAttribute('data-fade'),'bottom');
    await list.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await page.waitForFunction(()=>document.querySelector('.ds-field-list')?.dataset.fade==='top');
    const focusStyle=()=>field.evaluate(el=>[document.activeElement===el,getComputedStyle(el).outlineStyle,
      getComputedStyle(el.closest('.ds-field-box')).outlineStyle]);
    assert.deepEqual(await focusStyle(),[true,'none','none']);

    // Model the published 390x844 sheet above a 336px keyboard while preserving the layout viewport.
    await page.evaluate(()=>{
      Object.defineProperty(window.visualViewport,'height',{configurable:true,value:508});
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await sheetHeight(316);
    const listTop=await list.locator('..').evaluate(el=>Math.round(el.getBoundingClientRect().top));
    const headerEnd=await tray.locator('.ds-den-head').evaluate(el=>Math.round(el.getBoundingClientRect().bottom));
    assert.equal(listTop,headerEnd);
    await field.press('Escape');await sheetHeight(214);
    await field.fill('One\nTwo\nThree\nFour');await sheetHeight(268);
    await tap(menu);await tap(menuCommand);
    const detail=tray.getByRole('region',{name:'Commands'});
    await detail.waitFor();assert.equal(await tray.getAttribute('data-detent'),'half');
    await bottomFade.waitFor();
    await tap(detail.getByRole('button',{name:'/why How the last answer was routed'}));
    await page.waitForFunction(()=>document.activeElement?.tagName==='TEXTAREA');
    assert.equal(await field.inputValue(),'/why One\nTwo\nThree\nFour');
    assert.deepEqual(await focusStyle(),[true,'none','none']);
    await field.fill('');
    await menu.focus();await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.activeElement?.getAttribute('role')==='menuitem');
    await page.keyboard.press('Enter');
    await list.waitFor();await sheetHeight(320);
    assert.deepEqual(await focusStyle(),[true,'none','solid']);
    await page.emulateMedia({forcedColors:'active'});
    assert.deepEqual(await focusStyle(),[true,'none','solid']);
    assert.equal(replay.commands.length,0);
    assert.equal(chatReplay.runs.length,0);
  },{width:390,height:844,chat:true,scene:true});
});
