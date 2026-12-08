import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openPanelFixture } from './den-panel-browser-fixture.mjs';

async function openControls(page) {
    await openPanelFixture(page);
    await page.evaluate(async () => {
        const { createInstalledControls } = await import('/home-den-installed-control.mjs');
        const ids = ['01','02','03','04'].map(n => 'victoria-den-mount-' + n);
        const row = (id, label) => ({id, label, sockets:[id], available:true, channels:['power','brightness','kelvin'],
            on:true, brightness_pct:30, kelvin:3500, min_kelvin:2200, max_kelvin:6500});
        window.inventory = {schema:'den-installed-control-1', available:true, visit_id:'v1', epoch:'e1',
            mapping_revision:'abc', control_revision:4, targets:ids.map((id,i) => row(id,['Front left','Front right','Rear right','Rear left'][i])),
            preferences:[]};
        inventory.targets.push({...row('area:sofa','Sofa'), sockets:[ids[1],ids[2]]});
        window.calls = []; window.result = 'confirmed'; window.now = 1;
        const fetchImpl = async (_url, opt) => {
            const b = opt.body && JSON.parse(opt.body);
            if (b) calls.push({b, opt});
            if (b?.action === 'apply') return Response.json({status:window.result, event_id:b.event_id,
                receipts:[{socket:b.target,status:window.result}], lesson:{area:'sofa',activity:'reading',label:'Remember for sofa reading'}});
            if (b?.action === 'remember') return Response.json({status:'saved', preference_id:'pref1'});
            if (b?.action === 'undo') return Response.json({status:'removed'});
            return Response.json(inventory);
        };
        document.body.innerHTML = '<div class="apt-home-controls"><div id="pane"></div><div class="apt-controls-content"><aside data-victoria-virtual-fixtures>Virtual lights</aside></div></div>';
        window.controls = createInstalledControls({url:'/control', csrf:'x-home-den-live-csrf', fetchImpl, clock:()=>now, writes:true});
        document.querySelector('#pane').append(controls.element);
        controls.update(true);
    });
}
for (const width of [390, 1280]) test('Installed corrections and reversible teaching at ' + width, async t => {
    const browser = await chromium.launch({channel:'chromium',headless:true}); t.after(() => browser.close());
    const page = await browser.newPage({viewport:{width,height:900}});
    await openControls(page);
    const root = page.getByRole('region',{name:'Den fixture controls'});
    await root.getByText('Socket 02 · Front right').waitFor();
    const value = root.getByRole('slider',{name:'Socket 02 · Front right brightness'});
    assert.equal(await page.getByText('Virtual lights').isVisible(),false);
    await root.getByRole('button',{name:'Virtual',exact:true}).click();
    assert.equal(await page.getByText('Virtual lights').isVisible(),true);
    assert.equal(await value.isVisible(),false);
    await root.getByRole('button',{name:'Installed',exact:true}).click();
    await value.focus(); await value.press('ArrowRight');
    await root.getByText('Victoria confirmed the adjustment.').waitFor();
    const captured = await page.evaluate(()=>calls[0]);
    assert.equal(captured.b.value,31); assert.equal(captured.b.target,'victoria-den-mount-02');
    assert.equal(captured.opt.headers['x-home-den-live-csrf'],'1');
    await root.getByRole('button',{name:'Remember for sofa reading'}).click();
    await root.getByRole('button',{name:'Undo',exact:true}).click();
    await root.getByText('Preference removed.').waitFor();
    assert.deepEqual(await page.evaluate(()=>calls.map(x=>x.b.action)),['apply','remember','undo']);
    await root.getByText('Adjust an area').click();
    await page.evaluate(()=>window.result='partial');
    await root.getByRole('button',{name:'Turn off Sofa',exact:true}).click();
    await root.getByText('Partially confirmed.').waitFor();
    assert.equal(await root.getByRole('button',{name:'Remember for sofa reading'}).count(),0);
    assert.equal(await page.evaluate(()=>calls.at(-1).b.target),'area:sofa');
    const overflow = await root.evaluate(el => el.scrollWidth > el.clientWidth + 1);
    assert.equal(overflow,false);
});

test('disabled controls, capability changes and a racing wall switch',async t => {
    const browser=await chromium.launch({channel:'chromium'}); t.after(()=>browser.close());
    const page=await browser.newPage(); await openControls(page);
    const slider=page.getByRole('slider',{name:'Socket 01 · Front left brightness'});
    await slider.waitFor();
    await slider.evaluate(el=>el.dispatchEvent(new PointerEvent('pointerdown')));
    await page.evaluate(()=>{inventory.control_revision++; now+=3000; controls.update(true);});
    await page.waitForTimeout(30);
    await slider.evaluate(el=>{el.value='45';el.dispatchEvent(new Event('change'));});
    await page.getByText('The room changed during your adjustment. Try again.').waitFor();
    assert.equal(await page.evaluate(()=>calls.length),0);
    await page.evaluate(()=>{inventory.targets[0].channels=['power']; inventory.available=false; now+=3000; controls.update(true);});
    await page.waitForFunction(()=>!document.querySelector('input[aria-label="Socket 01 · Front left brightness"]'));
    assert.equal(await page.getByRole('button',{name:'Turn off Socket 02 · Front right'}).isDisabled(),true);
});

test('the inspector identifies M4 proposals, valid ties and each socket',async t=>{
    const browser=await chromium.launch({channel:'chromium'}); t.after(()=>browser.close());
    const page=await browser.newPage(); await openPanelFixture(page);
    await page.evaluate(async()=>{
        const {createScenePolicy}=await import('/home-den-scene-policy.mjs'); window.reads=0;
        const panel=createScenePolicy(async()=>{reads++;return {schema:'den-scene-policy-1',status:'available',basis:'recorded_decision',
            ranking:{input_sha256:'test-snapshot',needs:[{person:'Person 2',zone:'sofa',activity:'reading',reason:'Book visible'}],
            selected_id:'a',tied_ids:['a','b'],reason:'One local step supports the reader.',
            candidates:[{id:'a',label:'Brighten socket 02',dispositions:['01','02','03','04'].map(n=>({socket:'vic-mount-'+n,disposition:n==='02'?'adjust':'keep'}))},
                {id:'b',label:'Brighten socket 03'}]}};}); document.body.append(panel.element); panel.update(true);
    });
    assert.equal(await page.evaluate(()=>reads),0);
    await page.getByText('Room proposal · M4').click();
    await page.getByText('At the recorded decision · Brighten socket 02').waitFor();
    await page.getByText('Also acceptable · Brighten socket 03').waitFor();
    await page.getByText('What each socket would do').click(); await page.getByText('Socket 02 · adjust').waitFor();
    assert.equal(await page.evaluate(()=>reads),1);
});

test('the open room proposal follows the planner and preserves the socket disclosure', async t => {
    const browser = await chromium.launch({channel:'chromium'});
    t.after(() => browser.close());
    const page = await browser.newPage();
    await openPanelFixture(page);
    await page.evaluate(async () => {
        const {createCoordinatorPanel} = await import('/home-den-coordinator-panel.mjs');
        window.now = 0; window.sceneReads = 0; window.slowRead = false;
        window.coordinatorState = {on:true, stopped:false, proposal_only:true, bulbs_on:false};
        window.proposal = {schema:'den-scene-policy-1', status:'available', basis:'current_room',
            ranking:{input_sha256:'first', selected_id:'keep', needs:[], candidates:[{id:'keep',
                label:'Keep the current light', dispositions:[{socket:'victoria-den-mount-01', disposition:'keep'}]}]}};
        window.panel = createCoordinatorPanel({url:'/coordinator', sidePanel:true, installedControls:true,
            householdFeedback:true, clock:() => now, fetchImpl:async (url, options) => {
                if (url === '/coordinator') return Response.json(coordinatorState);
                if (url !== '/coordinator/scene-policy') throw Error('Unexpected request ' + url);
                sceneReads++;
                const result = Response.json(proposal);
                if (slowRead) await new Promise(resolve => { window.finishRead = resolve; window.signal = options.signal; });
                return result;
            }});
        const viewport = document.createElement('div');
        viewport.id = 'inspector';
        viewport.style.cssText = 'height:200px;overflow:auto';
        viewport.append(panel.decisionElement);
        document.body.append(viewport);
        panel.tick();
    });
    await page.waitForFunction(() => panel.element.querySelector('[data-den-coordinator]').dataset.on === '1');
    const section = page.locator('[data-den-scene-policy]');
    const open = section.getByText('Room proposal · M4');
    const socketSummary = section.getByText('What each socket would do');
    const advance = ms => page.evaluate(ms => { now += ms; panel.tick(); }, ms);
    assert.equal(await page.evaluate(() => sceneReads), 0);
    await open.click();
    await section.getByText('Current room · Keep the current light').waitFor();
    await socketSummary.click();
    await section.getByText('Socket 01 · keep', {exact:true}).waitFor();
    await page.evaluate(() => {
        window.disclosure = document.activeElement;
        const inspector = document.querySelector('#inspector');
        inspector.scrollTop = 40;
        window.scrollPosition = inspector.scrollTop;
        proposal.basis = 'planner_decision';
        proposal.ranking.input_sha256 = 'desk-work';
        proposal.ranking.candidates[0] = {id:'keep', label:'Alternative setting',
            dispositions:[{socket:'victoria-den-mount-01', disposition:'change',
                target:{on:true, brightness:189, kelvin:3508}}]};
    });
    await advance(2000);
    await section.getByText('Recorded M4 proposal · Socket 01 · 74% · 3508 K').waitFor();
    const target = section.getByText('Socket 01 · change · 74% · 3508 K', {exact:true});
    await target.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement === disclosure && disclosure.parentElement.open), true);
    assert.equal(await page.evaluate(() => scrollPosition > 0 && document.querySelector('#inspector').scrollTop === scrollPosition), true);
    // A new observation with identical displayed facts leaves the reader's content in place.
    await target.evaluate(el => { window.originalLine = el; proposal.ranking.input_sha256 = 'new-cutoff'; });
    await advance(2000);
    await page.waitForFunction(() => document.querySelector('[data-den-scene-policy]').dataset.snapshot === 'new-cutoff');
    assert.equal(await target.evaluate(el => el === originalLine), true);
    assert.equal(await page.evaluate(() => sceneReads), 3);
    await open.click();
    await advance(2000);
    assert.equal(await page.evaluate(() => sceneReads), 3);
    await open.click();
    await target.waitFor();
    await page.evaluate(() => { panel.decisionElement.hidden = true; });
    await advance(2000);
    assert.equal(await page.evaluate(() => sceneReads), 4);
    await page.evaluate(() => { panel.decisionElement.hidden = false; slowRead = true; panel.refresh(); });
    await page.waitForFunction(() => !!window.finishRead);
    await page.evaluate(() => { coordinatorState.stopped = true; panel.pollNow(); });
    await section.getByText('Room planner is inactive.').waitFor();
    assert.equal(await page.evaluate(() => signal.aborted), true);
    await page.evaluate(() => { finishRead(); panel.pause(); });
    assert.equal(await section.evaluate(el => el.open), false);
    assert.equal(await target.isVisible(), false);
    assert.equal(await page.evaluate(() => sceneReads), 5);
});
