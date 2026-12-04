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
    await field.fill(question);await field.press('Enter');
    await log.locator('.den-chat-owner').filter({hasText:question}).waitFor();
    await log.getByText('Waiting for a reply…',{exact:true}).waitFor();
    assert.equal(chatReplay.runs.length,1);
    chatReplay.runs[0].chunk('The rear right');
    await log.getByText('The rear right',{exact:true}).waitFor();
    await log.getByRole('button',{name:'Stop',exact:true}).click();
    await log.getByText('Stopped',{exact:true}).waitFor();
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
