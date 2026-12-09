import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {withDen} from '../tray-proof/app-shell.mjs';

const app=readFileSync(new URL('../../../app/src/home-app.jsx',import.meta.url),'utf8');
const source=app.slice(app.indexOf('function createDenChatSession('),app.indexOf('function HomeNormalApp('));
let seq=0;
const create=vm.runInNewContext('('+source.trim()+')',{window:{},setTimeout,clearTimeout,
  nextId:()=>String(++seq),fmtTime:()=>'10:42',normalizeChatEventText:text=>text,isRecentDuplicateEvent:()=>false});
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function entry(home,values=new Map()){
  const storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
  return create({home,storage,draftKey:'session.'+home,changed(){},clock:{setTimeout,clearTimeout}});
}
test('draft stays until acknowledgement, failed sends retain words and repeated client IDs dispatch once',async()=>{
  const store=new Map(),s=entry('victoria',store);
  let ctx,done,count=0;
  s.bind(async (_text,context)=>{count++;ctx=context;await new Promise(resolve=>done=resolve);},true,true);
  s.setDraft('Question A');const first=s.submit(s.draft,'a');assert.equal(s.submit(s.draft,'a'),first);
  await tick();assert.equal(s.draft,'Question A');assert.equal(s.events.length,0);
  ctx.fail();done();assert.equal(await first,false);await tick();
  assert.equal(s.phase,'failed');assert.equal(s.draft,'Question A');
  const second=s.submit(s.draft,'a');await tick();ctx.land();done();assert.equal(await second,true);
  assert.equal(s.draft,'');assert.equal(s.events[0].text,'Question A');assert.equal(count,2);await tick();
  s.setDraft('Draft lives through reload');s.dispose();
  const reload=entry('victoria',store),other=entry('echo',store);
  assert.equal(reload.draft,'Draft lives through reload');assert.equal(reload.events.length,0);assert.equal(other.draft,'');
  assert.equal(entry('victoria').draft,'');
  reload.setDraft('/token sample-secret');assert.ok(!JSON.stringify([...store]).includes('sample-secret'));
  reload.dispose();other.dispose();
});
test('queue stops only its active answer, preserves origin and ignores callbacks after authority loss',async()=>{
  const s=entry('victoria'),runs=[];
  const dispatch=(text,ctx)=>new Promise(resolve=>{runs.push({text,ctx,resolve});ctx.land();});
  s.bind(dispatch,true,true);s.setDraft('one');await s.submit('one');
  s.setDraft('two');await s.submit('two');assert.equal(runs.length,1);
  s.bind(dispatch,true,false);s.stop();runs[0].ctx.addEvent({kind:'home',text:'late'});runs[0].resolve();await tick();
  assert.equal(runs.length,1);assert.equal(s.events.some(e=>e.text==='late'),false);
  s.bind(dispatch,true,true);await tick();assert.equal(runs[1].text,'two');
  const ctx=runs[1].ctx;s.setDraft('private');s.dispose(true);ctx.addEvent({kind:'home',text:'late after logout'});
  runs[1].resolve();await tick();assert.equal(s.events.length,0);
});
test('transport deadlines separate an unaccepted draft from an acknowledged or stalled answer',async()=>{
  const deadlines=new Map(),runs=[];
  const clock={
    setTimeout(fn,delay){const key=Symbol();deadlines.set(key,{fn,delay});return key;},
    clearTimeout(key){deadlines.delete(key);},
  };
  const scope=create({home:'victoria',changed(){},clock});
  const nextDeadline=expected=>{
    assert.equal(deadlines.size,1);const [{fn,delay}]=deadlines.values();assert.equal(delay,expected);return fn;
  };
  scope.bind((text,ctx)=>new Promise(resolve=>runs.push({ctx,resolve})),true,true);
  scope.setDraft('Pending question');const unaccepted=scope.submit(scope.draft);await tick();
  nextDeadline(4000)();assert.equal(await unaccepted,false);assert.equal(scope.draft,'Pending question');
  runs[0].ctx.land();runs[0].resolve();await tick();assert.equal(scope.events.length,0);
  const accepted=scope.submit(scope.draft);await tick();runs[1].ctx.land();assert.equal(await accepted,true);
  nextDeadline(30000)();assert.equal(scope.events.at(-1).replyPhase,'noReply');assert.equal(scope.draft,'');
  runs[1].resolve();await tick();await scope.retry(scope.events.at(-1));await tick();
  const {ctx,resolve}=runs[2];ctx.partial();ctx.addEvent({kind:'home',text:'Partial words',streaming:true});
  const prior=nextDeadline(30000);ctx.partial();assert.notEqual(nextDeadline(30000),prior);
  nextDeadline(30000)();assert.equal(scope.events.at(-1).replyPhase,'cutOff');assert.equal(scope.events.at(-1).text,'Partial words');
  resolve();scope.dispose();
});
test('an interrupted Chat dim never offers to send the same relative action again',async()=>{
  const scope=entry('victoria');
  let calls=0,cancelled=false,finish;
  scope.bind(async (_text,ctx)=>{
    calls++;ctx.setCancel(()=>{cancelled=true;});ctx.markLightingSent();
    await new Promise(resolve=>{finish=resolve;});
  },true,true);
  assert.equal(await scope.submit('dim my lights in my den'),true);
  scope.stop();
  assert.ok(cancelled);
  assert.match(scope.events.at(-1).text,/may still finish/);
  assert.equal(await scope.retry(scope.events.at(-1)),false);
  assert.equal(calls,1);
  finish();scope.dispose();
});
for(const width of [1440,390])test(`Den Chat dims only the on lights on ${width===1440?'desktop':'phone'}`,async()=>{
  await withDen('den-chat-room-lighting-'+width,async ({page,tray,chatReplay,replay,writes,sockets})=>{
    const question=width===1440?'dim my lights in my den':'dim my ligths in my den';
    const wrongReply='The legacy assistant received the Den lighting request.';
    const expected='Dimmed 2 Victoria Den lights by up to 10 percentage points.';
    replay.lights[1].on=false;replay.lights[2].brightness_pct=1;replay.lights[3].brightness_pct=80;
    const warmth=replay.lights.map(row=>row.kelvin);
    chatReplay.respond(question,wrongReply);
    await tray.getByRole('tab',{name:/^Chat/}).click();
    const composer=page.locator('[data-den-chat-composer] textarea');
    await composer.fill(question);
    await page.getByRole('button',{name:'Send message'}).click();
    await tray.getByText(question,{exact:true}).waitFor();
    const expectedReply=tray.getByText(expected,{exact:true});
    await expectedReply.or(tray.getByText(wrongReply,{exact:true})).first().waitFor({timeout:10000});
    assert.deepEqual(chatReplay.runs,[]);
    assert.deepEqual(sockets.filter(({type})=>type==='assist_pipeline/run' || type==='call_service'),[]);
    assert.deepEqual(writes,[]);
    assert.deepEqual(replay.commands.map(({action,target,channel,value})=>({action,target,channel,value})),
      [{action:'apply',target:'area:all',channel:'dim',value:10}]);
    assert.deepEqual(replay.lights.map(row=>[row.on,row.brightness_pct]),[[true,30],[false,40],[true,1],[true,70]]);
    assert.deepEqual(replay.lights.map(row=>row.kelvin),warmth);
    assert.equal(await expectedReply.count(),1);
    assert.equal(await composer.inputValue(),'');
  },{width,height:width===1440?900:844,chat:true,relativeDim:true});
});
test('Home navigation during a real HA reply isolates transcripts and drafts; gateway account changes discard both',async()=>{
  await withDen('den-chat-scopes',async ({page,tray,chatReplay,homes,waitSite,tab,receipt})=>{
    async function victoriaChat() {
      const opener=page.getByRole('button',{name:'Controls',exact:true});
      if(!(await tray.isVisible()))await opener.click();
      await tray.getByRole('tab',{name:/^Chat/}).click();
      return page.locator('[data-den-chat-composer] textarea');
    }
    async function switchToEcho() {
      await page.getByRole('button',{name:'Victoria Den',exact:true}).click();
      await page.getByRole('menuitemradio',{name:/Echo/}).click();await waitSite('echo');await tab('Chat');
    }
    const first='Describe the authored first example.',second='Describe the authored second example.';
    chatReplay.respond(first,'Private reply for Victoria.',{hold:true});chatReplay.respond(second,'Second reply.');
    let field=await victoriaChat();await field.fill(first);
    await page.getByRole('button',{name:'Send message'}).click();
    await page.getByText(first,{exact:true}).waitFor();
    await field.fill('Victoria private draft');
    await switchToEcho();
    const echoField=page.locator('input[aria-label="Command input"]');
    assert.equal(await echoField.inputValue(),'');assert.equal(await page.getByText(first,{exact:true}).count(),0);
    await echoField.fill('Echo private draft');assert.equal(chatReplay.runs.length,1);
    chatReplay.runs[0].finish('Private reply for Victoria.');
    await homes().getByRole('button',{name:/Victoria/i}).click();await waitSite('victoria');
    field=await victoriaChat();
    await page.getByText('Private reply for Victoria.',{exact:true}).waitFor();assert.equal(await field.inputValue(),'Victoria private draft');
    await field.fill(second);await page.getByRole('button',{name:'Send message'}).click();
    await page.getByText('Second reply.',{exact:true}).waitFor();
    assert.equal(chatReplay.runs.length,2);
    assert.equal(chatReplay.runs[0].requestConversation,null);
    assert.equal(chatReplay.runs[1].requestConversation,chatReplay.runs[0].conversation);
    await field.fill('Draft after reload');
    const memory=await page.evaluate(()=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('home.den.chat.draft.v1.')));
    assert.ok(memory.some(([,v])=>v==='Draft after reload'));assert.ok(memory.some(([,v])=>v==='Echo private draft'));
    assert.ok(!JSON.stringify(memory).includes('Private reply'));
    await page.evaluate(()=>sessionStorage.setItem('home.den.chat.draft.v1.'+'0'.repeat(64)+'.echo','Previous authenticated account'));
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('.apt-home-shell[data-home-layout="unified"]').waitFor({timeout:45000});
    await page.locator('.apt-home-shell[data-den-design="on"]').waitFor({timeout:45000});
    await waitSite('victoria');field=await victoriaChat();await page.waitForFunction(()=>document.querySelector('[data-den-chat-composer] textarea')?.value==='Draft after reload');
    assert.equal(await page.getByText('Second reply.',{exact:true}).count(),0);
    assert.ok(!(await page.evaluate(()=>Object.values(sessionStorage))).includes('Previous authenticated account'));
    const otherTag='8'.repeat(64);
    await page.route('**/auth/status',route=>route.fulfill({json:{authenticated:true,authorityTag:otherTag}}));
    await page.evaluate(()=>window.HomeCameraQuery.validateAuthority());await page.waitForFunction(()=>document.querySelector('[data-den-chat-composer] textarea')?.value==='');
    assert.ok(!(await page.evaluate(()=>Object.values(sessionStorage))).includes('Draft after reload'));
    await field.fill('New account only');
    await page.route('**/auth/status',route=>route.fulfill({status:401,json:{authenticated:false}}));
    await page.evaluate(()=>window.HomeCameraQuery.validateAuthority());
    await page.locator('[data-den-chat-waiting]').filter({hasText:'Waiting for Home sign-in verification'}).waitFor();
    assert.equal(await page.locator('[data-den-chat-composer] textarea').count(),0);
    assert.ok(!(await page.evaluate(()=>Object.values(sessionStorage))).includes('New account only'));
    receipt.denChat={acceptedTurns:chatReplay.runs.map(r=>r.question),lateReplyStayedInVictoria:true,reloadDraftOnly:true,principalChangesCleared:true};
  },{width:1440,height:900,chat:true});
});
