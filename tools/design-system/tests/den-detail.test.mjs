import {deferred} from '../tray-proof/deferred.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {APP_SRC,compileJsx,loadBabel,loadPrecompiledRuntime} from '../../lib/precompiled-jsx.mjs';
import {withSpecimen} from '../proof-helpers.mjs';
import {withDen} from '../tray-proof/app-shell.mjs';

test('Light and Why follow the completed judgment and its own receiver readback',async()=>{
  const runtime=loadPrecompiledRuntime(), file='design-system/den-detail.jsx';
  const source=await readFile(new URL('../../../app/src/'+file,import.meta.url),'utf8');
  const script=compileJsx(loadBabel(APP_SRC,runtime),runtime,file,source).code;
  await withSpecimen(async({page})=>{
    await page.addScriptTag({content:script});
    const result=await page.evaluate(()=>{
      const entity='light.den_rear_right', socket='victoria-den-mount-03';
      const decision={decision_id:'completed',decision:'adjust',activity:'Reading',reason:'The reader needed more light.',
        mode:'live',completed_at:'2025-12-04T10:31:04-08:00',targets:[{area:'socket_03',on:true,brightness:140,kelvin:2700}],
        local_reading:{location:'sofa',status:'ready',activity_source:'vision',timing:{visual_capture_to_judgment_ms:4000},
          areas:{socket_03:[entity]},sockets:{[entity]:socket},before:{[entity]:{on:true,brightness:102,kelvin:2700}}},
        receipt:{decision_id:'completed',status:'accepted',confirmed_count:1,confirmed_entities:{[entity]:{on:true,brightness:140,kelvin:2700}}}};
      const coordinator={situation:{zone:'desk',people:3},decision:{decision_id:'active-plan',actuation:'shadow'},
        lighting_judgment:{status:'waiting',mode:'live',last_completed:decision}};
      const box=document.body.appendChild(document.createElement('main'));box.id='decision-room-replay';
      const root=ReactDOM.createRoot(box);
      const rows=[{id:socket,number:'03',name:'Rear right',mode:'installed',on:true,brightness:55,kelvin:2700}];
      const earlier={...decision,decision_id:'earlier',decision:'keep',receipt:undefined,
        reason:'Light already suited reading.',completed_at:'2025-12-04T10:25:04-08:00'};
      const activityData={stations:{activity:{source:'Qwen',text:'Reading'}},
        observedActivity:{word:'reading',at:Date.now()-4000,basis:['seated_posture','book_in_hands','book_pages_open']}};
      const render=next=>root.render(React.createElement(HomeDS.DenDetail,{page:next,onNavigate:render,
        data:{activity:'working',coordinator,fixtures:{rows},history:[decision,earlier],...activityData}}));
      window.openActivityReplay=(basis,ageMs=4000)=>{
        Object.assign(activityData.observedActivity,{basis,at:Date.now()-ageMs});
        render({kind:'activity'});
      };
      window.openDecisionReplay=kind=>render({kind});render({kind:'light'});
      const {receipt,local_reading}=decision;
      const state=patch=>HomeDS.denDecisionOutcome({...decision,...patch}).state;
      return {
        adjusted:state({}),trial:state({mode:'shadow'}),proposed:state({receipt:{...receipt,status:'proposed'}}),
        acceptedOnly:state({receipt:{decision_id:'completed',status:'accepted',confirmed_count:0}}),
        mismatched:state({receipt:{...receipt,decision_id:'another'}}),failed:state({receipt:{...receipt,status:'refused'}}),
        partial:state({local_reading:{...local_reading,areas:{socket_03:[entity,'light.other']}}}),
        unknownArea:state({targets:[...decision.targets,{area:'unknown'}]}),
        malformed:state({receipt:{...receipt,confirmed_entities:{...receipt.confirmed_entities,'light.invalid':{brightness:'unknown'}}}}),
        expired:HomeDS.denCompletedDecision({...coordinator,lighting_judgment:{mode:'live',status:'waiting',last_completed:null}})
      };
    });
    assert.deepEqual(result,{adjusted:'adjusted',trial:'trial',proposed:'pending',acceptedOnly:'pending',
      mismatched:'pending',failed:'failed',partial:'pending',unknownArea:'pending',malformed:'pending',expired:null});
    const box=page.locator('#decision-room-replay');
    await box.getByRole('heading',{name:'Raised rear right to 55%'}).waitFor();
    await box.getByText('You were on the sofa at 10:31.').waitFor();
    await box.getByRole('button',{name:'Why',exact:true}).click();
    for(const fact of ['Reading, 4 s before','On the sofa','1, seated','The reader needed more light.']) await box.getByText(fact,{exact:true}).waitFor();
    assert.doesNotMatch(await box.innerText(),/working|desk/i);
    await box.getByText('Decision feedback is unavailable.').waitFor();
    const feedback=box.getByRole('button',{name:'Too dim'});
    assert.equal(await feedback.getAttribute('aria-disabled'),'true');
    await page.evaluate(()=>window.openDecisionReplay('lights'));
    await box.getByText('55% · 2700 K').waitFor();
    await page.evaluate(()=>window.openDecisionReplay('history'));
    assert.equal(await box.getByText(/55%/).count(),0);
    await box.getByRole('button',{name:/Kept the lighting scene/}).click();
    await box.getByText('Light already suited reading.').waitFor();
    await page.evaluate(()=>window.openActivityReplay(['seated_posture','book_in_hands','book_pages_open']));
    await box.getByRole('heading',{name:'Seated with an open book'}).waitFor();
    await box.getByText('Asked 4 s ago.').waitFor();
    assert.equal(await box.getByRole('button',{name:'Reading'}).getAttribute('aria-pressed'),'true');
    await page.evaluate(()=>window.openActivityReplay(['seated_posture']));
    await box.getByRole('heading',{name:'Reported reading'}).waitFor();
    await page.evaluate(()=>window.openActivityReplay(['seated_posture','book_in_hands','book_pages_open'],11000));
    await box.getByRole('heading',{name:'Waiting for an activity report'}).waitFor();
  },{name:'choices'});
});

test('detail setup requires two distinct witnessed tickets and separate receiver approval',async()=>{
  const runtime=loadPrecompiledRuntime(), file='design-system/den-detail.jsx';
  const source=await readFile(new URL('../../../app/src/'+file,import.meta.url),'utf8');
  const script=compileJsx(loadBabel(APP_SRC,runtime),runtime,file,source).code;
  await withSpecimen(async({page})=>{
    await page.addScriptTag({content:script});
    await page.evaluate(()=>{
      const box=document.body.appendChild(document.createElement('main'));
      box.id='socket-setup-fixture';
      const root=ReactDOM.createRoot(box), socket='victoria-den-mount-04', entity='light.den_rear_left';
      const map={revision:1,ready:true,sockets:[{id:socket,entity:null,verified:false},
        {id:'victoria-den-mount-01',entity:'light.den_front_left',verified:true}],entities:{[entity]:'Rear left','light.den_front_left':'Front left'}};
      window.setupCalls=[];
      let row={id:socket,number:'04',available:false,verified:false,reason:'verified_readbacks_required'};
      function render() {
        root.render(React.createElement(HomeDS.DenDetail,{page:{kind:'setup',fixtureId:socket},data:{hueMap:map,fixture:row},
          onHueAction:async (packet,revision)=>{
            if(revision!==map.revision)throw Error('Stale witness revision');
            window.setupCalls.push(packet);
            if(packet.action==='identify') return {ok:true,token:'first-witness',revision:map.revision};
            if(packet.action==='verify') return {ok:true,token:'second-witness',revision:map.revision};
            if(packet.action==='confirm'){
              const verified=packet.token==='second-witness';
              map.revision++; map.sockets[0]={id:socket,entity,verified};
              row={...row,verified,reason:verified?'receiver_operator_approval_required':'verified_readbacks_required'};
              render();
              return {ok:true,verified,revision:map.revision};
            }
            throw Error('Unexpected operation');
          }}));
      }
      window.reviseMap=()=>{map.revision++;render();};
      render();
    });
    const region=page.locator('#socket-setup-fixture');
    const identify=region.getByRole('button',{name:'Identify socket 04',exact:true});
    const yes=region.getByRole('button',{name:"Yes, it's blinking",exact:true});
    await identify.click();
    await region.getByRole('heading',{name:'Is the rear left light blinking?'}).waitFor();
    assert.ok(await yes.evaluate(el=>document.activeElement===el));
    await page.evaluate(()=>window.reviseMap());await identify.waitFor();
    assert.equal(await yes.count(),0);
    await identify.click();
    await region.getByRole('button',{name:"Yes, it's blinking"}).click();
    assert.deepEqual(await page.evaluate(()=>window.setupCalls),[
      {action:'identify',entity:'light.den_rear_left'},{action:'identify',entity:'light.den_rear_left'},
      {action:'confirm',socket:'victoria-den-mount-04',token:'first-witness'}]);
    assert.equal(await region.getByText(/Waiting for operator approval/).count(),0);
    await region.getByRole('button',{name:'Verify socket 04'}).click();
    await region.getByRole('button',{name:"Yes, it's blinking"}).click();
    await region.getByText(/Waiting for operator approval/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.setupCalls.slice(3)),[
      {action:'verify',socket:'victoria-den-mount-04'},{action:'confirm',socket:'victoria-den-mount-04',token:'second-witness'}]);
    assert.equal(await region.getByRole('button',{name:'Identify',exact:true}).count(),0);
    assert.equal(await region.getByRole('button',{name:'Replace device'}).count(),0);
    assert.equal(await region.getByText('Approval',{exact:true}).count(),1);
  },{name:'choices'});
});

test('dismissing a submitted optical check returns to Controls and reopening reads its actual result',async()=>{
  await withDen('den-replacement-dismiss-check',async({page,tray,replay})=>{
    const socket=replay.lights[3].id;
    replay.simulateReplacement(socket);
    const details=tray.getByRole('button',{name:'04 Rear left, details',exact:true});
    await details.click();await tray.getByRole('button',{name:'Replace device',exact:true}).click();
    await page.getByRole('dialog',{name:'Replace device',exact:true}).getByRole('button',{name:'Replace',exact:true}).click();
    await tray.getByRole('button',{name:'Identify socket 04',exact:true}).click();
    const received=deferred(),release=deferred();
    const pattern='**/hue-sockets';
    const pauseConfirmation=async route=>{
      const request=route.request();
      if(request.method()==='POST' && request.postDataJSON().action==='confirm'){
        received.resolve();await release.promise;
      }
      return route.fallback();
    };
    await page.route(pattern,pauseConfirmation);
    const answer=page.waitForResponse(res=>res.url().endsWith('/hue-sockets') && res.request().method()==='POST' &&
      res.request().postDataJSON().action==='confirm');
    try{
      await tray.getByRole('button',{name:"Yes, it's blinking",exact:true}).click();
      await received.promise;
      await tray.getByRole('button',{name:'Cancel checking view and return to Controls'}).click();
      await details.waitFor();
    } finally {release.resolve();}
    assert.equal((await answer).status(),200);
    await page.unroute(pattern,pauseConfirmation);
    await details.click();
    await tray.getByRole('button',{name:'Verify socket 04',exact:true}).waitFor();
    assert.equal(replay.map.sockets[3].entity,'light.den_rear_left');
    assert.equal(replay.map.sockets[3].verified,false);
    assert.equal(await tray.getByRole('switch',{name:'04 Rear left power'}).count(),0);
    assert.deepEqual(replay.commands.map(c=>c.action),['remove','identify','confirm']);
  },{width:1440,height:900,scene:true});
});
