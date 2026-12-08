import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { judgmentLines } from '../app/src/home-den-coordinator-panel.mjs';
import { openPanelFixture } from './den-panel-browser-fixture.mjs';

test('Fixture effects reads on demand, compares two alternatives from one snapshot and clears stale results', async t => {
    const browser = await chromium.launch({channel:'chromium',headless:true});
    t.after(() => browser.close());
    const page = await browser.newPage({viewport:{width:390,height:844}});
    await openPanelFixture(page);
    await page.evaluate(async () => {
        const {createCoordinatorPanel} = await import('/home-den-coordinator-panel.mjs');
        window.effectReads = [];
        function candidate(id, label, direction, basis) {
            const targets = {page:{brightness:{direction,basis,refs:[],reason:'Seat-level evidence only.'},
                warmth:{direction:'unknown',basis:'unknown',refs:[]},adequacy:{value:'unknown'}}};
            return {id,label,targets};
        }
        window.panel = createCoordinatorPanel({url:'/coordinator',sidePanel:true,fetchImpl:async (url, options) => {
            window.effectReads.push([url,options.method ?? 'GET']);
            if (window.failRead) throw Error('disconnected');
            return {ok:true,json:async()=>({schema:'den-fixture-effects-1',status:'available',room_state_id:{revision:42},
                comparison:{model:'den-fixture-response-1',candidates:[candidate('keep','Keep','unchanged','keep'),
                    candidate('raise:02:main','Raise socket 02','brighter','geometry'),
                    candidate('raise:03:main','Raise socket 03','brighter','witnessed')]}})};
        }});
        document.body.append(window.panel.decisionElement);
    });
    const effects = page.locator('[data-den-fixture-effects]');
    const receipt = page.locator('[data-den-decision] .den-decision-receipt');
    const originalReceipt = await receipt.textContent();
    assert.deepEqual(await page.evaluate(() => window.effectReads), []);
    await effects.locator('summary').first().click();
    await effects.getByText('Predicted effects · room snapshot 42').waitFor();
    const choice = effects.getByRole('combobox',{name:'Preview a change'});
    await choice.selectOption({label:'Raise socket 02'});
    await effects.getByText('Evidence for reader’s page').click();
    await effects.getByText(/Brightness · geometry/).waitFor();
    await choice.selectOption({label:'Raise socket 03'});
    await effects.getByText('Evidence for reader’s page').click();
    await effects.getByText(/Brightness · witnessed/).waitFor();
    await effects.getByText('Page lighting now · unknown').waitFor();
    assert.equal(await receipt.textContent(), originalReceipt);
    assert.deepEqual(await page.evaluate(() => window.effectReads), [['/coordinator/fixture-effects','GET']]);
    await page.evaluate(() => { window.failRead = true; });
    await effects.getByRole('button',{name:'Refresh comparison'}).click();
    await effects.getByText(/Couldn’t load fixture effects/).waitFor();
    assert.equal(await choice.isVisible(),false);
    await page.evaluate(() => window.panel.pause());
    assert.equal(await effects.getAttribute('open'),null);
});

test('fixture history stays bound to its decision while the live inspector advances', async t => {
    const browser = await chromium.launch({channel:'chromium',headless:true});
    t.after(() => browser.close());
    const page = await browser.newPage();
    await openPanelFixture(page);
    await page.evaluate(async () => {
        const {createFixtureEffects} = await import('/home-den-fixture-effects.mjs');
        const candidate = {id:'keep',label:'Keep the current light',targets:{}};
        const sample = hash => ({model:'den-fixture-response-1',snapshot_sha256:hash,candidates:[candidate]});
        window.currentId = 'decision-a';
        const data = {schema:'den-fixture-effects-1',status:'available',comparison:sample('current'),
            recorded:{decision_id:'decision-a',comparison:sample('archived')}};
        window.effects = createFixtureEffects(async()=>data,()=>window.currentId);
        document.body.append(window.effects.element);
    });
    await page.getByText('Fixture effects',{exact:true}).click();
    const basis = page.getByRole('combobox',{name:'Room snapshot'});
    await basis.selectOption({label:'When this decision was made'});
    const panel=page.locator('[data-den-fixture-effects]');
    assert.equal(await panel.getAttribute('data-snapshot'),'archived');
    await page.evaluate(() => { window.currentId='decision-b'; window.effects.decisionChanged(window.currentId); });
    assert.equal(await basis.isVisible(),false);
    assert.equal(await panel.getAttribute('data-snapshot'),'current');
    await page.getByRole('button',{name:'Refresh comparison'}).click();
    await page.getByText('Predicted effects for this snapshot').waitFor();
    assert.equal(await basis.isVisible(),false);
});

test('installed sofa gesture commits once on release, confirms bulbs separately, then learns or undoes in one tap', async t => {
    const browser = await chromium.launch({ channel: 'chromium', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await openPanelFixture(page);
    await page.evaluate(async () => {
        const { createCoordinatorPanel } = await import('/home-den-coordinator-panel.mjs');
        window.sofaCalls = []; window.now = 100; window.supported = false; window.unknownReply = false;
        window.sofa = { available:true, visit_id:'fixture-visit', mapping_revision:'4'.repeat(64), epoch:'wall-epoch',
            control_revision:2, activity:'napping', activities:['reading','napping'], preferences:[], sockets:[
                {id:'victoria-den-proposed-fixture-02', entity:'light.front_right', label:'Front right', brightness:150},
                {id:'victoria-den-mount-03-virtual-fixture', entity:'light.den_rear_right', label:'Rear right', brightness:170}] };
        const fetchImpl = async (url, options) => {
            const body = options.body && JSON.parse(options.body);
            window.sofaCalls.push({ url, body, csrf:new Headers(options.headers).get('x-home-den-live-csrf') });
            let data = { sofa_brightness_supported:window.supported };
            if (url.endsWith('/sofa-brightness')) {
                if (!body) data = structuredClone(window.sofa);
                else if (body.action === 'apply') {
                    await new Promise(resolve => { window.releaseApply = resolve; });
                    if (window.unknownReply) { window.unknownReply=false; throw Error('Readback connection interrupted'); }
                    const actual = Math.round(body.brightness_pct * 2.54);
                    data = { ...body, status:window.partial ? 'partial' : 'confirmed', can_learn:!window.partial,
                        receipts:window.sofa.sockets.map((row, i) => ({
                            entity:row.entity, status:window.partial && i===1 ? 'unconfirmed':'confirmed', brightness:actual, kelvin:3140 })) };
                    for (const [i,row] of window.sofa.sockets.entries()) if (!i || !window.partial) row.brightness=actual;
                    window.sofa.control_revision++;
                } else if (body.action === 'learn') {
                    const apply=window.sofaCalls.find(item=>item.body?.action==='apply' && item.body.event_id===body.event_id).body;
                    data = {status:'saved',preference_id:body.event_id,area:'sofa',activity:body.activity,brightness_pct:apply.brightness_pct};
                    window.sofa.preferences=[data];
                } else if (body.action === 'undo') { data={status:'removed',preference_id:body.preference_id}; window.sofa.preferences=[]; }
            }
            return {ok:true,status:200,json:async()=>data};
        };
        document.body.innerHTML = '<main class="apt-home-shell"><div class="apt-home-controls"><div id="target"></div><div class="apt-controls-content"><aside data-victoria-virtual-fixtures>Virtual fixture controls</aside></div></div></main>';
        window.panel = createCoordinatorPanel({url:'/coordinator', householdFeedback:true, sidePanel:true, sofaBrightness:true,
            clock:()=>window.now, fetchImpl});
        document.querySelector('#target').append(window.panel.sofaElement); window.panel.tick();
    });
    const surface = page.getByRole('region',{name:'Den socket controls'});
    const slider = page.getByRole('slider',{name:'Sofa brightness'});
    const simulated = page.getByText('Virtual fixture controls',{exact:true});
    const callCount = () => page.evaluate(() => window.sofaCalls.filter(x=>x.body).length);
    assert.equal(await surface.isVisible(), false);
    assert.equal(await page.evaluate(() => window.sofaCalls.some(x=>x.url.endsWith('/sofa-brightness'))),false);
    await page.evaluate(() => {window.supported=true; window.panel.pollNow();});
    await slider.waitFor();
    assert.equal(await simulated.isVisible(),false);
    await page.getByRole('button',{name:'Virtual sockets'}).click();
    assert.equal(await simulated.isVisible(),true);
    assert.equal(await slider.count(),0);
    await page.locator('input[aria-label="Sofa brightness"]').evaluate(el => {
        el.value='83'; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change'));
    });
    assert.equal(await callCount(),0);
    await page.getByRole('button',{name:'Installed sockets'}).click();
    await slider.waitFor();
    const box = await slider.boundingBox();
    await page.mouse.move(box.x + box.width*.65,box.y + box.height/2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width*.33,box.y + box.height/2,{steps:9});
    assert.equal(await callCount(),0);
    await page.mouse.up();
    await page.getByText('Waiting for both bulbs…').waitFor();
    assert.equal(await callCount(),1);
    assert.equal(await page.getByRole('button',{name:/Remember for/}).count(),0);
    await page.evaluate(() => window.releaseApply());
    await page.getByText('Both bulbs confirmed.').waitFor();
    const napping = page.getByRole('button',{name:'Remember for sofa naps'});
    assert.equal(await napping.isVisible(),true);
    assert.equal(await page.getByRole('button',{name:'Remember for sofa reading'}).count(),0);
    assert.equal(await page.getByRole('list',{name:'Bulb confirmations'}).getByRole('listitem').count(),2);
    const action = await page.evaluate(() => window.sofaCalls.find(x=>x.body).body);
    assert.deepEqual(Object.keys(action).sort(),['action','event_id','visit_id','mapping_revision','epoch','control_revision','brightness_pct'].sort());
    assert.equal(action.control_revision,2);
    assert.ok(action.brightness_pct<40 && action.brightness_pct>25);
    await napping.click();
    const undo=page.getByRole('button',{name:'Undo saved preference for sofa naps'});
    await undo.waitFor();
    assert.equal(await callCount(),2);
    const learn=await page.evaluate(()=>window.sofaCalls.filter(x=>x.body).at(-1).body);
    assert.deepEqual(learn,{action:'learn',event_id:action.event_id,visit_id:action.visit_id,mapping_revision:action.mapping_revision,activity:'napping'});
    await page.getByRole('button',{name:'Virtual sockets'}).click();
    await page.getByRole('button',{name:'Installed sockets'}).click();
    await undo.click();
    await page.getByText('Preference removed.').waitFor();
    assert.equal(await callCount(),3);
    assert.ok(await page.evaluate(()=>window.sofaCalls.filter(x=>x.body).every(x=>x.csrf==='1')));

    // A key-repeat adjustment is also one gesture. A lost receipt is retried with precisely the original command.
    await page.evaluate(()=>{window.sofa.activity='reading'; window.unknownReply=true; window.now+=4500; window.panel.tick();});
    await slider.focus();
    await page.keyboard.down('ArrowRight'); await page.keyboard.down('ArrowRight');
    assert.equal(await callCount(),3);
    await page.keyboard.up('ArrowRight');
    await page.getByText('Waiting for both bulbs…').waitFor();
    await page.evaluate(()=>window.releaseApply());
    await page.getByRole('button',{name:'Check last adjustment'}).click();
    await page.getByText('Waiting for both bulbs…').waitFor();
    const repeated=await page.evaluate(()=>window.sofaCalls.filter(x=>x.body?.action==='apply').slice(-2).map(x=>x.body));
    assert.deepEqual(repeated[0],repeated[1]);
    await page.evaluate(()=>{window.partial=true; window.releaseApply();});
    await page.getByText('Adjustment not confirmed by both bulbs.').waitFor();
    await page.getByText('Socket 03 · Rear right · unconfirmed',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:/Remember for/}).count(),0);

    // A paddle or remap during a drag must cancel it, even if more input arrives before release.
    const total=await callCount();
    await page.mouse.move(box.x+box.width*.5,box.y+box.height/2); await page.mouse.down();
    await page.evaluate(()=>{window.sofa.control_revision++; window.now+=4500; window.panel.tick();});
    await page.getByText('The lights changed. Adjust again from their current levels.').waitFor();
    await page.mouse.move(box.x+box.width*.7,box.y+box.height/2,{steps:4}); await page.mouse.up();
    assert.equal(await callCount(),total);
    await page.evaluate(()=>{window.sofa.sockets[1].entity=window.sofa.sockets[0].entity; window.now+=4500; window.panel.tick();});
    await page.getByText('Sofa controls unavailable.').waitFor();
    assert.equal(await slider.count(),0);
    await page.evaluate(()=>{window.sofa.sockets[1].entity='light.den_rear_right'; window.sofa.activity=null;
        window.partial=false; window.now+=4500; window.panel.tick();});
    await slider.waitFor();
    await slider.press('ArrowLeft');
    await page.getByText('Waiting for both bulbs…').waitFor();
    await page.evaluate(()=>window.releaseApply());
    await page.getByText('Both bulbs confirmed.').waitFor();
    assert.equal(await page.getByRole('button',{name:/Remember for/}).count(),0,
        'the bulbs confirmed the correction but the shared-room activity was unknown');
    assert.equal(await callCount(), total + 1);

    // The receiver can establish reading after the owner reports it. The prior adjustment
    // stays unattributed, and only a new correction in this context can become a preference.
    await page.evaluate(() => { window.sofa.activity='reading'; window.now+=4500; window.panel.tick(); });
    assert.equal(await page.getByRole('button',{name:/Remember for/}).count(),0);
    await slider.press('ArrowRight');
    await page.getByText('Waiting for both bulbs…').waitFor();
    await page.evaluate(()=>window.releaseApply());
    await page.getByText('Both bulbs confirmed.').waitFor();
    await page.getByRole('button',{name:'Remember for sofa reading'}).click();
    await page.getByRole('button',{name:'Undo saved preference for sofa reading'}).waitFor();
    assert.equal(await page.evaluate(()=>window.sofaCalls.filter(x=>x.body).at(-1).body.activity),'reading');
});


test('each targeted sofa bulb shows its own physical confirmation', () => {
    const a = 'light.den_front_left', b = 'light.den_rear_left';
    const was = { on:true, brightness:77, kelvin:2702 }, target = { on:true, brightness:140, kelvin:2702 };
    const lines = judgmentLines({ decision:'adjust', decision_id:'scene', mode:'live', targets:[{area:'sofa', ...target}],
        local_reading:{ status:'ready', location:'sofa', activity_source:'owner_report',
            sockets:{[a]:'victoria-den-proposed-fixture-02',[b]:'victoria-den-mount-03-virtual-fixture'},
            before:{[a]:was,[b]:was}, areas:{sofa:[a,b]} },
        receipt:{ decision_id:'scene', status:'accepted', confirmed_count:1, confirmed_entities:{[a]:target} } });
    assert.ok(lines.some(line => line.startsWith('You reported reading on the sofa')));
    assert.ok(lines.some(line => line.startsWith('Socket 02 · Front left') && line.includes('confirmed 55%')));
    assert.ok(lines.some(line => line.startsWith('Socket 03 · Rear left') && line.endsWith('unconfirmed')));
});

test('the Light inspector follows both occupied areas and their matching socket receipts', async t => {
    const replay = JSON.parse(readFileSync(new URL('./fixtures/den-mixed-room-decisions.json', import.meta.url)));
    const browser = await chromium.launch({ channel: 'chromium', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await openPanelFixture(page);
    await page.evaluate(async initial => {
        const { createCoordinatorPanel } = await import('/home-den-coordinator-panel.mjs');
        let state = initial;
        window.writes = [];
        const panel = createCoordinatorPanel({url:'/coordinator', sidePanel:true, householdFeedback:true,
            fetchImpl:async (url, options) => {
                if (options.method === 'POST') window.writes.push(url);
                return {ok:true, json:async () => structuredClone(state)};
            }});
        document.body.append(panel.decisionElement);
        window.showRoom = next => { state = next; panel.pollNow(); };
        panel.tick();
    }, replay.unconfirmedNap);
    const inspector = page.locator('[data-den-decision]');
    const headline = inspector.getByRole('heading', {level:2});
    const why = inspector.locator('details').filter({has:page.getByText('Why Qwen chose this', {exact:true})});
    const sockets = inspector.locator('details').filter({has:page.getByText('Sockets and who’s in control', {exact:true})});
    await why.locator('summary').first().click();
    await sockets.locator('summary').first().click();
    const show = state => page.evaluate(next => window.showRoom(next), state);
    const socket = number => sockets.getByRole('listitem').filter({hasText:new RegExp('^Socket ' + number + ' ·')});
    const receipt = inspector.locator('.den-decision-receipt');
    const proposed = /proposed to soften sofa for a nap.*no desk change requested/i;
    await headline.filter({hasText:proposed}).waitFor();
    await receipt.filter({hasText:'0 of 2 bulb changes confirmed'}).waitFor();
    assert.match(await why.innerText(), /sofa · napping · owner report/i);
    assert.match(await why.innerText(), /desk · computer work.*0 s old at decision/i);
    for (const id of ['01', '04']) {
        const row = await socket(id).innerText();
        assert.match(row, /desk · no change requested/i);
        assert.doesNotMatch(row, /confirmed/i);
    }

    await show(replay.partialNap);
    await receipt.filter({hasText:'1 of 2 bulb changes confirmed'}).waitFor();
    assert.equal(await why.getByText(/Qualified evidence to all bulb confirmations/).count(), 0);
    assert.match(await socket('02').innerText(), /requested 12% · unconfirmed/i);
    assert.match(await socket('03').innerText(), /requested 12% · confirmed 12%/i);
    assert.match(await headline.innerText(), proposed);
    await show(replay.nap);
    await headline.filter({hasText:/sofa softened for a nap.*no desk change requested/i}).waitFor();
    await why.getByText('Qualified evidence to all bulb confirmations · 6 s', {exact:true}).waitFor();
    assert.match(await receipt.innerText(), /2 of 2 bulb changes confirmed/i);

    // A real sofa reading proposal in the same seats, with the prior nap's receipt attached,
    // exercises the decision-id fence independently of entity names and the receiver status.
    const stale = structuredClone(replay.reading);
    stale.lighting_judgment.last_completed.receipt = replay.nap.lighting_judgment.last_completed.receipt;
    await show(stale);
    await inspector.getByText(stale.lighting_judgment.last_completed.reason, {exact:true}).first().waitFor();
    assert.match(await headline.innerText(), /proposed to brighten sofa for reading/i);
    assert.match(await receipt.innerText(), /0 of 2 bulb changes confirmed/i);
    assert.equal(await why.getByText(/Qualified evidence to all bulb confirmations/).count(), 0);
    for (const id of ['02', '03']) assert.match(await socket(id).innerText(), /requested 65% · unconfirmed/i);
    await show(replay.reading);
    await headline.filter({hasText:/sofa brightened for reading.*no desk change requested/i}).waitFor();
    assert.match(await why.innerText(), /book in hands.*book pages open/i);
    const deskAge = replay.reading.lighting_judgment.last_completed.mixed_scene.people
        .find(person => person.zone === 'desk').evidence_age_s;
    await why.getByText(`desk · computer work · desk work · evidence ${deskAge} s old at decision`, {exact:true}).waitFor();
    for (const id of ['02', '03']) assert.match(await socket(id).innerText(), /requested 65% · confirmed 65%/i);

    const washerObservation = structuredClone(replay.reading);
    const person = washerObservation.lighting_judgment.last_completed.mixed_scene.people.find(row => row.zone === 'sofa');
    person.visual_observation = {description:'sorting small washers', uncertainty:'limited'};
    const before = [await headline.innerText(), await receipt.innerText()];
    await why.locator('summary').first().click();
    await show(washerObservation);
    const phrase = why.getByText('sofa · Camera observation · sorting small washers · limited visibility', {exact:true});
    await phrase.waitFor({state:'attached'});
    assert.equal(await phrase.isVisible(), false);
    await why.locator('summary').first().click();
    await phrase.waitFor();
    assert.deepEqual([await headline.innerText(), await receipt.innerText()], before);
    await show(replay.reading);
    await phrase.waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(() => window.writes), []);
});

test('reading map keeps the recorded geometry, selectable lamps and matching receipts together', async t => {
    const browser = await chromium.launch({ channel: 'chromium', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
    await openPanelFixture(page);
    await page.evaluate(async () => {
        const { createCoordinatorPanel } = await import('/home-den-coordinator-panel.mjs');
        const front = 'light.front_right', rear = 'light.den_rear_right';
        const sockets = [['01', 'light.den_front_left', [0, 4]], ['02', front, [3, 4]],
            ['03', rear, [3, 0]], ['04', 'light.den_rear_left', [0, 0]]].map(([number, entity, xy_m]) => ({
            id: number === '03' ? 'victoria-den-mount-03-virtual-fixture' : 'victoria-den-proposed-fixture-' + number,
            entity, xy_m, verified: true, eligible: [front,rear].includes(entity),
            on: true, brightness: [front,rear].includes(entity) ? 76 : 204, kelvin: 3508 }));
        const spatial = { sockets, seat_xy_m: [2.9, 1.6], sofa_polygon_xy_m: [[2.6,1],[3.4,1],[3.4,3],[2.6,3]], desk_polygon_xy_m: [],
            basis: 'near_sofa_consensus', trail: [{xy_m:[3.3,1.52],age_s:2.1,sigma_m:.10}, {xy_m:[3.35,1.6],age_s:.1,sigma_m:.08}] };
        const target = {area:'socket_03', on:true, brightness:153, kelvin:3508};
        window.j = { decision_id:'reading-a', completed_at:1737500000, mode:'live', decision:'adjust', targets:[target],
            reason:'The rear sofa bulb is close to the reader and currently dim.', activity:'reading',
            local_reading:{spatial,sockets:{[front]:sockets[1].id,[rear]:sockets[2].id},
                areas:{socket_03:[rear],sofa:[front,rear]},activity_source:'vision',status:'ready',location:'sofa'},
            receipt:{decision_id:'earlier',confirmed_entities:{[rear]:target,[front]:target}} };
        window.layoutReads = 0;
        window.panel = createCoordinatorPanel({ url:'/coordinator', householdFeedback:true, fetchImpl: async (url, options) => {
            if (options.method === 'POST') throw Error('Map wrote to Home');
            if (url.endsWith('/hue-sockets')) {
                window.layoutReads++;
                return {ok:true,json:async()=>({ready:true,sockets:sockets.map(s=>({id:s.id,xy:s.xy_m,verified:true,entity:s.entity})),
                    sofa_xy:spatial.seat_xy_m})};
            }
            return {ok:true,json:async()=>({on:true,lighting_judgment:{mode:'live',status:'evaluating',last_completed:structuredClone(window.j)}})};
        }});
        document.body.style.background = '#191e20';
        document.body.append(window.panel.element);
        window.panel.tick();
    });
    await page.locator('.home-den-live-coordinator > summary').click();
    await page.getByText('Reading decision map', {exact:true}).click();
    const map = page.locator('.home-den-reading-map');
    await map.getByText(/dashed ring · 8 cm/).waitFor();
    assert.match(await map.locator('figcaption').textContent(),/Desk outline unavailable/);
    assert.doesNotMatch(await map.locator('figcaption').textContent(),/Sofa outline unavailable/);
    assert.equal(await map.locator('svg [data-socket]').count(),4);
    assert.equal(await map.locator('svg [data-reading-uncertainty]').count(),1);
    assert.equal(await page.evaluate(() => window.layoutReads),0);
    const front = map.getByRole('listitem').filter({hasText:'02 · Front right'});
    const rear = map.getByRole('listitem').filter({hasText:'03 · Rear right'});
    assert.match(await front.textContent(),/Observed 30%.*Eligible/);
    assert.doesNotMatch(await front.textContent(),/Proposed|Confirmed/);
    assert.match(await rear.textContent(),/Proposed 60%.*No confirmed reading/);
    await page.evaluate(() => { window.j.receipt.decision_id=window.j.decision_id; window.panel.pollNow(); });
    await rear.getByText(/Confirmed 60%/).waitFor();
    assert.doesNotMatch(await front.textContent(),/Confirmed/);
    assert.equal(await map.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    await page.evaluate(() => { window.j=null; window.panel.pollNow(); });
    await map.getByText(/Registered layout/).waitFor();
    assert.match(await map.locator('figcaption').textContent(),/Sofa outline unavailable/);
    assert.equal(await page.evaluate(() => window.layoutReads),1);
    assert.equal(await map.locator('svg [data-reading-uncertainty]').count(),0);
    assert.doesNotMatch(await map.textContent(),/Observed|Eligible|Confirmed|cm reported/);
    await page.evaluate(() => window.panel.pause());
    assert.equal(await map.isHidden(),true);
});

test('household comfort feedback is attached to the scene the user started rating', async t => {
    const browser = await chromium.launch({ channel: 'chromium', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await openPanelFixture(page);
    await page.evaluate(async () => {
        const { createCoordinatorPanel } = await import('/home-den-coordinator-panel.mjs');
        window.calls = []; window.currentId = 'decision-a';
        let reading = false, sofaActivity = null, revision = 0;
        let mapRevision = 1, assigned = false, verified = false;
        const response = async (url, options) => {
            const body = options.body && JSON.parse(options.body);
            window.calls.push({ url, body, csrf: new Headers(options.headers).get('x-home-den-live-csrf') });
            if (url.endsWith('/hue-sockets')) {
                const entity = 'light.den_front_left', socket = 'socket-03';
                let data;
                if (!body) data = { ready:true, revision:mapRevision, entities:{ [entity]:'Front left' },
                    sockets:[{id:socket, xy:[1,2], entity:assigned ? entity : null, verified}], sofa_xy:[1,1],camera_xy:[3,4] };
                else if (body.action === 'confirm') {
                    assigned = true; verified = body.token === 'verify-ticket'; mapRevision++;
                    data = {ok:true, verified};
                } else data = {ok:true, revision:mapRevision, token:body.action+'-ticket'};
                return {ok:true, status:200, json:async () => data};
            }
            if (url.endsWith('/feedback/report')) {
                sofaActivity = 'sofa_activity' in body ? body.sofa_activity : body.reading ? 'reading' : null;
                reading = sofaActivity === 'reading'; revision++;
            }
            const current_report = { reading, revision, visit_id: 'visit-a' };
            if (window.mixedReportSupported) current_report.sofa_activity = sofaActivity;
            const data = url.endsWith('/feedback/report') ? { ok: true, current_report }
                : url.endsWith('/feedback') && !body ? { ok: true, modes: {}, history_days: 14, visits: 1, current_report,
                recent: [{event_id: 'recent', kind: 'feedback', activity: 'computer_work', areas: ['desk'],
                    predicted: { activity: 'computer_work', areas: ['desk'] }, label: 'comfortable', note: ''}] }
                : body ? { ok: true } : { on: true, situation: 'sitting/day', lighting_judgment: {
                    mode: 'live', decision: null, decision_id: null, status: 'waiting', reason: 'Waiting for a fresh observation.',
                    last_completed: { mode: 'live', decision: 'keep', decision_id: window.currentId,
                        completed_at: 1780000000, reason: 'Sketching on paper.' } } };
            if (url === '/coordinator') data.physical_lighting = { fresh: true, age_s: 0,
                presence_pro: { source: 'everything_presence_pro', status: 'available', observed_at: Date.now()/1000,
                    occupancy: true, static_presence: true, tracking_presence: true, coordinate_frame: 'sensor',
                    targets_complete: false, targets: [{ slot: 1, x_mm: -550, y_mm: 1800 }] } };
            return { ok: true, status: 200, json: async () => data };
        };
        const panel = createCoordinatorPanel({ url: '/coordinator', householdFeedback: true, fetchImpl: response });
        document.body.append(panel.element); window.panel = panel; panel.tick();
    });
    await page.locator('.home-den-live-coordinator > summary').click();
    await page.getByText(/Last Qwen decision ·/).waitFor();
    await page.getByText('Radar target 1 · 0.55 m left · 1.80 m forward of sensor', { exact: true }).waitFor();
    await page.getByText('Target readings · Some slots unavailable', { exact: true }).waitFor();
    await page.getByText('Map Hue bulbs', {exact:true}).click();
    await page.getByRole('button', {name:'Identify front left'}).click();
    await page.getByRole('button', {name:'Socket 03, unassigned'}).click();
    await page.getByText('Assignment saved. Identify it from the socket to verify.').waitFor();
    assert.equal(await page.getByRole('button', {name:'Identify socket 03'}).isDisabled(),true);
    await page.getByText('The bulb is signalling.',{exact:false}).waitFor();
    await page.getByRole('button', {name:'Identify socket 03'}).click();
    assert.equal(await page.getByRole('button',{name:'Yes, this socket signalled'}).isEnabled(),true);
    await page.getByRole('button', {name:'Yes, this socket signalled'}).click();
    await page.getByText('Socket verified and available for local lighting.').waitFor();
    const mappingCalls = await page.evaluate(() => window.calls.filter(c => c.url.endsWith('/hue-sockets') && c.body));
    assert.deepEqual(mappingCalls.map(c => [c.body.action,c.body.revision]), [['identify',1],['confirm',1],['verify',2],['confirm',2]]);
    assert.equal(mappingCalls[1].body.token,'identify-ticket'); assert.equal(mappingCalls[3].body.token,'verify-ticket');
    assert.ok(mappingCalls.every(c => c.csrf==='1' && c.body.request_id));
    await page.getByText('Sketching on paper.').waitFor();
    await page.getByText('Coordinator now · Waiting for a fresh observation.').waitFor();
    await page.getByText('Household feedback and trial').click();
    await page.getByRole('button', { name: 'I’m reading on the sofa now' }).click();
    await page.getByText('Reading reported for this visit.').waitFor();
    let report = await page.evaluate(() => window.calls.find(row => row.url.endsWith('/report')).body);
    assert.equal(report.visit_id, 'visit-a');
    assert.equal(report.expected_revision, 0);
    assert.equal(report.reading, true);
    await page.getByRole('button', { name: 'End my sofa reading report' }).click();
    await page.getByText('Reading report ended.').waitFor();
    await page.evaluate(() => { window.mixedReportSupported = true; });
    await page.getByRole('button', { name: 'Refresh trial' }).click();
    await page.getByRole('button', { name: 'Someone is napping on the sofa' }).click();
    await page.getByText('Sofa nap reported for this visit.').waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls.filter(row => row.url.endsWith('/report')).at(-1).body.sofa_activity), 'napping');
    await page.getByRole('button', { name: 'End sofa nap report' }).click();
    await page.getByText('Sofa report ended.').waitFor();
    assert.equal(await page.evaluate(() => window.calls.filter(row => row.url.endsWith('/report')).at(-1).body.sofa_activity), null);
    await page.getByText('Correct this past rating').click();
    const past = page.locator('details').filter({ has: page.getByRole('button', {name:'Save corrected context'}) }).last();
    await past.getByLabel('What I was doing').fill('reading');
    await past.getByLabel('Where', {exact:true}).fill('sofa');
    await past.getByRole('button', { name: 'Save corrected context' }).click();
    await page.getByText('Saved the corrected activity and place.').waitFor();
    const repaired = await page.evaluate(() => window.calls.find(row => row.url.endsWith('/correct')).body);
    assert.deepEqual(repaired, { event_id: 'recent', expected: {activity:'computer_work', areas:['desk']},
        corrected: { activity:'reading', area:'sofa' } });
    await page.getByRole('button', { name: 'Too cool', exact: true }).click();
    await page.getByText(/Rating the decision to keep the current light at/).waitFor();
    await page.getByLabel('Optional lighting feedback note').fill('Keep the sketch easy to see');
    await page.evaluate(() => { window.currentId = 'decision-b'; window.panel.pollNow(); });
    await page.getByRole('button', { name: 'Save feedback' }).click();
    await page.getByText('Household feedback saved.').waitFor();
    const saved = await page.evaluate(() => window.calls.find(row => row.body?.label === 'too_cool'));
    assert.equal(saved.body.decision_id, 'decision-a');
    assert.equal(saved.body.note, 'Keep the sketch easy to see');
    assert.equal(saved.csrf, '1');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByText('Updated the household learning record.').waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls.find(row => row.url.endsWith('/undo')).body), { event_id: 'recent' });
});

test('recorded receipt and decision stay paired as a new observation arrives in the inspector', async t => {
    const archive = JSON.parse(readFileSync(new URL('./fixtures/den-controls-recorded.json', import.meta.url)));
    const browser = await chromium.launch({ channel: 'chromium', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await openPanelFixture(page);
    await page.evaluate(async archive => {
        const { createCoordinatorPanel } = await import('/home-den-coordinator-panel.mjs');
        window.reply = archive.receiverProjection;
        window.panel = createCoordinatorPanel({ url: '/coordinator', householdFeedback: true, sidePanel: true,
            fetchImpl: async (url, options) => {
                if (options.method === 'POST') throw Error('Inspecting the decision should be read-only');
                return { ok: true, json: async () => structuredClone(window.reply) };
            } });
        document.body.append(window.panel.decisionElement);
        window.panel.tick();
    }, archive);
    const decision = page.locator('[data-den-decision]');
    await decision.getByText(/Victoria confirmed/).first().waitFor();
    assert.match(await decision.innerText(), /100%/);
    await page.evaluate(reading => { window.reply = reading; window.panel.pollNow(); }, archive.coordinator);
    await decision.getByText(archive.coordinator.lighting_judgment.last_completed.reason, { exact: true }).waitFor();
    assert.match(await decision.innerText(), /No matching bulb readback/i);
    assert.doesNotMatch(await decision.innerText(), /100%|Victoria confirmed/i);
    const summaries = decision.locator('details');
    assert.ok(await summaries.count() >= 4);
    assert.equal(await decision.locator('details[open]').count(), 0, 'evidence starts one layer down');
});

test('the decision history follows the recorded sofa visit and a new decision retires an unfinished correction', async t => {
    const field = JSON.parse(readFileSync(new URL('./fixtures/den-controls-recorded.json', import.meta.url)));
    const browser = await chromium.launch({ channel: 'chromium', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await openPanelFixture(page);
    await page.evaluate(async field => {
        const { createCoordinatorPanel } = await import('/home-den-coordinator-panel.mjs');
        const recorded = structuredClone(field.coordinator);
        window.posts = [];
        window.panel = createCoordinatorPanel({ url: '/coordinator', householdFeedback: true, sidePanel: true,
            fetchImpl: async (url, options) => {
                if (options.method === 'POST') window.posts.push({url, body: JSON.parse(options.body)});
                return { ok: true, json: async () => structuredClone(recorded) };
            } });
        document.body.append(window.panel.decisionElement);
        window.showRecorded = item => { recorded.lighting_judgment.last_completed = item; window.panel.pollNow(); };
        window.showRecorded(field.readingHistory[0]);
    }, field);
    const inspector = page.locator('[data-den-decision]');
    for (const [index, decision] of field.readingHistory.entries()) {
        if (index) await page.evaluate(item => window.showRecorded(item), decision);
        await inspector.getByText(decision.reason, { exact: true }).waitFor();
        if (index === 1) {
            await inspector.getByRole('button', { name: 'I wasn’t reading', exact: true }).click();
            await inspector.getByLabel('What I was doing', { exact: true }).first().fill(field.readingHistory[0].activity);
        }
    }
    assert.equal(await inspector.locator(':scope > form').isVisible(), false);
    await inspector.getByText('Decision map and history', { exact: true }).click();
    const history = inspector.locator(':scope > details[open] > ul > li');
    assert.equal(await history.count(), 3);
    for (const [index, decision] of field.readingHistory.toReversed().entries()) {
        assert.ok((await history.nth(index).innerText()).includes(decision.reason));
    }
    assert.deepEqual(await page.evaluate(() => window.posts), []);
});
