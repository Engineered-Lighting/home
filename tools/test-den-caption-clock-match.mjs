import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createDenBodySiteHistory } from '../app/src/home-den-body-site.mjs';
import { createMeasuredCaptionAnchor } from '../app/src/home-3d/apartment-body-annotation-model.mjs';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/den-caption-cross-clock.json', import.meta.url)));
const { body, bodyClock, sourceClock } = fixture;
const events = fixture.people.map(row => row.event);
function replay(rows = events.slice(0, 3)) {
    const history = createDenBodySiteHistory();
    rows.forEach(event => history.observe(event));
    return (packet = body.packet, clock = bodyClock, source = sourceClock, now = body.at) =>
        history.match(packet, clock, source, now);
}

test('matched source time is causal throughout independent clock brackets, even if the host wall time changes', () => {
    const match = replay()(body.packet);
    assert.equal(match.at, events[1].frame.capture_mono);
    assert.deepEqual(match.xy, events[1].tracks[0].xy_m);
    assert.ok(match.maxAgeS > .25 && match.maxAgeS < .5);
    assert.ok(Math.abs(events[1].frame.capture_mono - body.packet.capture_ts) > 1e9);
    const adjustedWall = events.slice(0, 3).map(e => ({...e, frame: {...e.frame, capture_ts: e.frame.capture_ts - 3600}}));
    assert.deepEqual(replay(adjustedWall)(), match);
    assert.equal(replay(events.slice(2))(), null, 'closest or future RGB frame cannot prove causality');
    assert.deepEqual(replay([events[1], events[2], events[1]])(), match, 'out-of-order cache cannot replace a newer site');
});

test('insufficient timing, expired leases, or another epoch/transform cannot corroborate a body', () => {
    const match = replay();
    assert.equal(match(body.packet, bodyClock, null), null);
    assert.equal(match(body.packet, {...bodyClock, clockReceivedAt: bodyClock.clockReceivedAt + 500}), null);
    assert.equal(match(body.packet, {...bodyClock, runId: 'retired'}), null);
    assert.equal(match({...body.packet, capture_ts: body.packet.capture_ts + 3}), null);
    assert.equal(match(body.packet, bodyClock, sourceClock, body.at + 2100), null);
    for (const change of [{track_epoch: 4}, {transform_id: 'unregistered'}, {track_id: 'another'}]) {
        assert.equal(match({...body.packet, ...change}), null);
    }
});

test('certificates, identity continuity and unique observation support constrain both current and older sites', () => {
    const certified = structuredClone(events.slice(0, 3));
    for (const e of certified) for (const t of e.tracks) {
        t.room_position = {basis: 'measured', xy_m: t.xy_m, observed_mono: e.frame.capture_mono, segment: 1};
    }
    assert.equal(replay(certified)().at, events[1].frame.capture_mono);
    for (const change of [{basis: 'last_measured'}, {basis: 'unknown'}, {segment: 2}, {observed_mono: 0}]) {
        const rows = structuredClone(certified.slice(0, 3));
        Object.assign(rows[2].tracks[0].room_position, change);
        assert.equal(replay(rows)(), null);
    }
    for (const change of [{association_revision: 10}, {association_status: 'ambiguous'}, {sigma_m: .8}]) {
        const rows = structuredClone(events.slice(0, 3));
        Object.assign(rows[2].tracks[0], change);
        assert.equal(replay(rows)(), null);
    }
    const disputed = structuredClone(events.slice(0, 3));
    disputed[2].tracks.push({...disputed[2].tracks[0], track_id:'competing'});
    assert.equal(replay(disputed)(), null);
});

test('an earlier site allows normal walking but cannot justify a distant rebind or rehabilitate a contradicted sample', () => {
    const anchor = createMeasuredCaptionAnchor();
    const first = {measurementScope: 'same', trackId: 'one', captureTs: 50, centroid: [0, 0, .8]};
    const site = {at: 4000, xy: [0, 0], maxAgeS: .4};
    assert.deepEqual(anchor(first, site), first.centroid);
    const walking = {...first, captureTs: 50.31, centroid: [1.0, 0, .8]};
    assert.deepEqual(anchor(walking, site), walking.centroid);
    const jump = {...first, captureTs: 50.5, centroid: [4.3, 0, .8]};
    assert.equal(anchor(jump, site), null);
    assert.equal(anchor(jump, null), null);
    assert.equal(anchor(jump, null, true), null);
    assert.deepEqual(anchor({...jump, trackId:'independent'}, null), jump.centroid);
});
