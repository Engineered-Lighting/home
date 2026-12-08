import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openPanelFixture } from './den-panel-browser-fixture.mjs';

test('coordinator GET and JSON deadlines retry without renewing mmWave evidence or accepting retired responses', async t => {
    const browser = await chromium.launch({ headless: true, channel: 'chromium' });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await openPanelFixture(page);
    const results = await page.evaluate(async () => {
        const { createCoordinatorPanel } = await import('/home-den-coordinator-panel.mjs');
        let at = 0;
        const reads = [], snapshots = {};
        const panel = createCoordinatorPanel({ url: '/coordinator', lookOnly: true, clock: () => at,
            fetchImpl(_url, { signal }) {
                const deferred = Promise.withResolvers();
                reads.push({ signal, ...deferred });
                return deferred.promise;
            } });
        document.body.append(panel.element);
        const flush = () => new Promise(resolve => setTimeout(resolve, 0));
        const physical = (occupancy = 'on') => ({ physical_lighting: { fresh: true, age_s: 1, occupancy,
            occupancy_source: 'binary_sensor.inovelli_vzm32_sn_occupancy' } });
        const answer = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
        const tick = time => { at = time; panel.tick(); };
        const capture = name => {
            const state = panel.status();
            snapshots[name] = { kind: state.kind, occupied: panel.occupancy(), polls: state.polls, problem: state.problem,
                physical: panel.element.querySelector('[data-den-physical-lighting]').textContent, hidden: state.hidden };
        };
        tick(0);
        at = 350; reads[0].resolve(answer(physical())); await flush();
        tick(2000);
        tick(5999); capture('before deadline');
        tick(6000); capture('fetch timeout');
        const json = Promise.withResolvers();
        reads[2].resolve({ status: 200, ok: true, json: () => json.promise }); await flush();
        tick(10000); capture('JSON timeout');
        reads[3].resolve(answer(null, 502)); await flush();
        reads[1].resolve(answer(physical('off')));
        json.resolve(physical('off')); await flush();
        at = 13999; capture('inside original observation');
        at = 14000; capture('exact original deadline');
        tick(14000); reads[4].resolve(answer(physical('off'))); await flush(); capture('recovered');
        snapshots.aborted = [reads[1].signal.aborted, reads[2].signal.aborted];

        for (const status of [401, 403, 404, 501, 408, 429, 500, 502, 503, 504]) {
            panel.pollNow(); reads.at(-1).resolve(answer(physical())); await flush();
            panel.pollNow();
            // Error headers alone carry the authority outcome, even if the body never arrives.
            reads.at(-1).resolve({ ok: false, status, json: () => new Promise(() => {}) }); await flush();
            capture(status);
        }
        for (const [name, body] of [['sensor unknown', physical('unknown')], ['missing sensor', {}], ['invalid state', null]]) {
            panel.pollNow(); reads.at(-1).resolve(answer(physical())); await flush();
            panel.pollNow(); reads.at(-1).resolve(answer(body)); await flush();
            capture(name);
            panel.pollNow(); reads.at(-1).reject(new TypeError('network unavailable')); await flush();
            capture(name + ' then network error');
        }
        panel.pause(); capture('paused');
        return snapshots;
    });

    assert.deepEqual(results.aborted, [true, true]);
    assert.equal(results['before deadline'].polls, 2);
    for (const [name, polls] of [['fetch timeout', 3], ['JSON timeout', 4], ['inside original observation', 4]]) {
        assert.equal(results[name].polls, polls, name);
        assert.equal(results[name].kind, 'unreachable', name);
        assert.equal(results[name].occupied, 'occupied', name);
        assert.match(results[name].physical, /Status unavailable/, name);
    }
    assert.equal(results['exact original deadline'].occupied, 'unknown');
    assert.equal(results.recovered.kind, 'running');
    assert.equal(results.recovered.occupied, 'vacant');
    assert.match(results[401].problem, /Sign in/);
    assert.match(results[403].problem, /denied/);
    for (const status of [401, 403, 404, 501]) assert.equal(results[status].occupied, 'unknown', String(status));
    for (const status of [404, 501]) assert.equal(results[status].hidden, true);
    for (const status of [408, 429, 500, 502, 503, 504]) {
        assert.equal(results[status].occupied, 'occupied', String(status));
        assert.equal(results[status].kind, 'unreachable', String(status));
        assert.match(results[status].physical, /Status unavailable/);
    }
    for (const name of ['sensor unknown', 'missing sensor', 'invalid state']) {
        assert.equal(results[name].occupied, 'unknown', name);
        assert.equal(results[name + ' then network error'].occupied, 'unknown', name);
    }
    assert.equal(results.paused.occupied, 'unknown');
});
