import assert from 'node:assert/strict';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';

test('forced routes, rich approval and scripted playback stay in the originating conversation',async()=>{
  await withDen('den-chat-command-scope',async({page,tray,chatReplay,replay,receipt})=>{
    const ask='Describe the local test sample.',answer='The local test sample is quiet.';
    const outside='Describe the outside test sample.';
    chatReplay.respond(ask,answer,{hold:true});
    await page.evaluate(()=>{
      // Instrument the original card lifecycle selector without replacing its logic.
      const derive=window.deriveControlLifecycles;
      window.testCardInputs=[];
      window.deriveControlLifecycles=(events,now)=>{
        window.testCardInputs=events.map(e=>e.text);
        return derive(events,now);
      };
      // This deterministic external boundary has no transport or credentials.
      window.isExternalConfigured=()=>true;
      window.getExternalProvider=()=>({id:'openai'});
      window.askExternal=(text,hooks,signal)=>new Promise(resolve=>{
        window.testOutside={text,aborted:false};
        hooks.onChunk({delta:'Retained outside words'});
        signal.addEventListener('abort',()=>{
          window.testOutside.aborted=true;hooks.onError({code:'aborted'});resolve();
        },{once:true});
      });
    });
    await tray.getByRole('tab',{name:'Chat',exact:true}).click();
    const field=tray.locator('[data-den-chat-composer] textarea');
    const log=tray.getByRole('log',{name:'Conversation'});
    async function send(words) {
      await field.fill(words);
      await tray.getByRole('button',{name:'Send message'}).click();
    }
    async function armClear() {
      await tray.getByRole('button',{name:'Chat menu'}).click();
      await page.getByRole('menuitem',{name:'Clear conversation'}).click();
      await log.getByRole('button',{name:/confirm/i}).waitFor();
    }
    for(const spelling of ['/stacktoken','/stack-token']) {
      await field.fill(spelling+' synthetic-sensitive-value');
      assert.equal(await page.evaluate(()=>Object.values(sessionStorage).some(v=>v.includes('synthetic-sensitive-value'))),false);
    }
    await send('/local '+ask);
    await log.locator('[data-chat-kind="owner"]').filter({hasText:ask}).waitFor();
    assert.equal(chatReplay.runs.length,1);
    await log.getByRole('button',{name:'Stop',exact:true}).waitFor();
    chatReplay.runs[0].finish();
    await log.getByText(answer,{exact:true}).waitFor();
    assert.ok(await page.evaluate(q=>window.testCardInputs.includes(q),ask),'card lifecycles derive from the visible scoped events');
    await send('/ask '+outside);
    await log.locator('[data-chat-kind="owner"]').filter({hasText:outside}).waitFor();
    await log.getByText('Retained outside words',{exact:true}).waitFor();
    await log.getByRole('button',{name:'Stop',exact:true}).click();
    await log.getByText('Stopped',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.testOutside),{text:outside,aborted:true});

    const registry=await page.evaluate(()=>({
      implicit:window.HomeCameraQuery.resolve('show me the kitchen','victoria'),
      explicit:window.HomeCameraQuery.resolve('show me the LA kitchen','victoria'),
      legacy:window.HomeCameraQuery.resolve('show me the kitchen'),
    }));
    assert.match(registry.implicit.error,/Victoria/);
    assert.deepEqual(registry.explicit.targets,[{siteId:'echo',cameraId:'kitchen'}]);
    assert.deepEqual(registry.legacy,registry.explicit);
    await send('Look around');
    await log.getByText(/A camera scan is unavailable/).waitFor();
    await send('Which lights are on?');
    await log.getByText(/A complete light-state readout is unavailable/).waitFor();
    assert.equal(chatReplay.runs.length,1);

    await armClear();await log.getByRole('button',{name:/cancel/i}).click();
    await log.getByText('cancelled',{exact:true}).waitFor();
    await log.getByText(answer,{exact:true}).waitFor();
    await armClear();await log.getByRole('button',{name:/confirm/i}).click();
    await log.getByText(/type \/undo-clear/i).waitFor();
    assert.equal(await log.getByText(answer,{exact:true}).count(),0);
    await send('/undo-clear');await log.getByText(answer,{exact:true}).waitFor();

    await send('/demo');
    await log.getByText(/Demo conversation/).waitFor();
    await log.locator('[data-chat-kind="owner"]').filter({hasText:'Make the living room lights cooler.'}).waitFor();
    await log.getByRole('button',{name:'undo',exact:true}).first().click();
    await log.getByText(/undo failed/i).waitFor();
    await page.keyboard.press('Control+.');
    await log.getByText('Stopped',{exact:true}).nth(1).waitFor();
    const snapshot=await page.evaluate(()=>JSON.stringify(window.testCardInputs));
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(()=>JSON.stringify(window.testCardInputs)),snapshot,'scheduled speech and actions ceased on Stop');
    assert.equal(chatReplay.runs.length,1);
    assert.deepEqual(replay.commands,[]);
    assert.deepEqual(receipt.full_ui.writes,[]);
  },{width:1440,height:900,chat:true});
});
