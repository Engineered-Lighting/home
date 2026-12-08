import assert from 'node:assert/strict';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';

test('scoped transcript opens blank, retains streamed words on Stop, and delegates earlier interactive turns',async()=>{
  await withDen('den-chat-transcript',async({page,tray,chatReplay,replay})=>{
    await tray.getByRole('tab',{name:/^Chat/}).click();
    const log=tray.getByRole('log',{name:'Conversation'}),field=tray.locator('[data-den-chat-composer] textarea');
    await log.waitFor();assert.equal(await log.locator('[data-chat-message]').count(),0);
    const question='What did the last room report say?',answer='The rear right is at 60%.';
    chatReplay.respond(question,answer,{hold:true});
    await log.evaluate(el=>{
      const times=window.chatWaitTimes={};
      const observer=new MutationObserver(()=>{
        const time=performance.now();
        if(el.querySelector('.den-chat-reply[aria-busy=true]'))times.started??=time;
        if(el.querySelector('.den-chat-wait'))times.shown??=time;
        else if(times.shown){times.hidden=time;observer.disconnect();}
      });
      observer.observe(el,{subtree:true,childList:true,attributes:true});
    });
    await field.fill(question);await field.press('Enter');
    await log.locator('.den-chat-owner').filter({hasText:question}).waitFor();
    await log.getByText('Waiting for a reply…',{exact:true}).waitFor();
    assert.equal(chatReplay.runs.length,1);
    const stop=log.getByRole('button',{name:'Stop',exact:true});
    await stop.focus();
    const focusedStop=await stop.elementHandle();
    chatReplay.runs[0].chunk('The rear right');
    await log.getByText('The rear right',{exact:true}).waitFor();
    assert.equal(await focusedStop.evaluate(button=>button===document.activeElement),true);
    const timing=await page.evaluate(()=>window.chatWaitTimes);
    assert.ok(timing.shown-timing.started>=195,JSON.stringify(timing));
    assert.ok(timing.hidden-timing.shown>=495,JSON.stringify(timing));
    assert.equal(await log.locator('.den-chat-reply').last().getAttribute('aria-busy'),'true');
    assert.equal(await log.getAttribute('aria-live'),'off');
    await stop.click();
    await log.getByText('Stopped',{exact:true}).waitFor();
    assert.equal(await log.locator('.den-chat-reply').last().getAttribute('aria-busy'),null);
    chatReplay.runs[0].finish();
    assert.ok(await log.getByText('The rear right',{exact:true}).isVisible());
    assert.equal(await log.getByText(answer,{exact:true}).count(),0);

    // Producer-shaped historical states that the real local fixture cannot
    // supply (outside-provider reply, chronology and a preserved action).
    await page.evaluate(()=>{
      const el=document.createElement('div');el.id='transcript-props-proof';
      el.style.cssText='position:fixed;top:0;left:0;z-index:100000;width:390px;height:320px;display:flex';
      document.body.append(el);const h=React.createElement;
      const events=[{id:'owner1',kind:'user',time:'10:01:00',text:'A question'},
        {id:'local',kind:'home',time:'10:01:02',text:'A reply'},
        {id:'owner2',kind:'user',time:'10:11:02',text:'A second question'},
        {id:'tool',kind:'tool',name:'fixture_read',time:'10:11:05',status:'ok',args:{omitted:'Private fixture payload'}},
        {id:'external',kind:'external',providerName:'OpenAI',convId:'event-r',thoughtMs:4000,text:'An outside reply',time:'10:11:06'},
        {id:'act',kind:'action',text:'Approve in Home',time:'10:11:10'},
        {id:'fault',kind:'home',replyPhase:'noReply',time:'10:11:12',text:''}];
      const groups=window.groupEventsBySpeaker(events),root=ReactDOM.createRoot(el);
      const record=x=>el.setAttribute('data-action',x);
      root.render(h(window.HomeDS.DenChatTranscript,{groups,sessionKey:'props',
        onRetry:e=>record('retry-'+e.id),onWhy:id=>record('why-'+id),
        receiptFor:e=>e.id==='local'?{text:'Confirmed 10:01',tone:'you',glyph:'check',action:'undo',onAction:()=>record('receipt-undo')}:null,
        renderRich:g=>h('button',{onClick:()=>record('rich-'+g.events[0].id)},g.events[0].text),
        getLinks:e=>e.id==='local'?[{label:'Light',page:{kind:'light'}}]:[],
        onNavigate:(p,t)=>record(p.kind+'-'+t.textContent.trim())}));
    });
    const surface=page.locator('#transcript-props-proof');
    await surface.getByText('From OpenAI',{exact:true}).waitFor();
    assert.deepEqual(await surface.locator('.den-chat-clock').allTextContents(),['10:01','10:11']);
    await surface.getByText('Thought for 4 s',{exact:false}).click();
    assert.ok(await surface.getByText('fixture_read · ok').isVisible());
    assert.equal(await surface.getByText('Private fixture payload').count(),0);
    await surface.getByRole('button',{name:/Routing and tools/}).click();assert.equal(await surface.getAttribute('data-action'),'why-event-r');
    await surface.getByRole('button',{name:'Approve in Home'}).click();assert.equal(await surface.getAttribute('data-action'),'rich-act');
    await surface.getByRole('button',{name:'Undo',exact:true}).click();assert.equal(await surface.getAttribute('data-action'),'receipt-undo');
    await surface.getByRole('button',{name:'Try again'}).click();assert.equal(await surface.getAttribute('data-action'),'retry-fault');
    await surface.getByRole('button',{name:'Light',exact:true}).click();assert.match(await surface.getAttribute('data-action'),/^light-Light/);
    assert.equal(replay.commands.length,0);
  },{width:1440,height:900,chat:true,scene:true});
});

test('phone Stop keeps its touch target outside the reply line, and Stopped starts at the text gutter',async()=>{
  await withDen('den-chat-stop-layout',async({page,tray,chatReplay,replay})=>{
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
    await tray.getByRole('tab',{name:/^Chat/}).click();
    const log=tray.getByRole('log',{name:'Conversation'}),field=tray.getByRole('textbox',{name:'Message'});
    for(const partial of ['', 'The rear right']){
      const question=partial?'Where is the rear lamp?':'What is the room activity?';
      chatReplay.respond(question,'A later answer',{hold:true});
      await field.fill(question);
      await tray.getByRole('button',{name:'Send message'}).click();
      const stop=log.getByRole('button',{name:'Stop',exact:true});
      await stop.waitFor();
      const run=chatReplay.runs.at(-1);
      if(partial){
        run.chunk(partial);
        await log.getByText(partial,{exact:true}).waitFor();
      }
      const hit=await stop.evaluate(button=>{
        const row=button.parentElement.getBoundingClientRect(),ink=button.getBoundingClientRect();
        const x=ink.left+ink.width/2,y=ink.top+ink.height/2+20;
        return {rowHeight:row.height,x,y,inTarget:button.contains(document.elementFromPoint(x,y))};
      });
      assert.equal(hit.rowHeight,24);assert.equal(hit.inTarget,true);
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:hit.x,y:hit.y}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      const stopped=log.getByText('Stopped',{exact:true}).last();
      await stopped.waitFor();
      const geometry=await stopped.evaluate(label=>({
        rowHeight:label.parentElement.getBoundingClientRect().height,
        indent:label.getBoundingClientRect().left-label.closest('.den-chat-reply').getBoundingClientRect().left
      }));
      assert.deepEqual(geometry,{rowHeight:partial?24:18,indent:0});
      run.finish();assert.equal(await field.evaluate(el=>el===document.activeElement),true);
    }
    assert.equal(chatReplay.runs.length,2);assert.equal(replay.commands.length,0);
  },{width:390,height:844,chat:true,scene:true});
});
