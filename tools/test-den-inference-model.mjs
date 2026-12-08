import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANSWER_S, IDENTITY_STRONG, answerEvidence, answerOf, captionFor, detailFor, houseOf, identityOf, lastSettledWalkingHold, previousWalkingHold, qwenStatus, walkingPipelineCard } from '../app/src/home-den-inference-model.mjs';

const walkSpot = (reason, extra = {}) => ({ on: true, stopped: false, epoch: 'epoch1', site: 'victoria', home: 'den',
    generation: 1, binding: { equipment_digest: 'equip1', transform_id: 'tx1', scan_revision: 'scan1' },
    sampled_mono: 11, fixtures: [{ fixture_id: 'F02', on: false, level: 0, motion_phase: 'settled' }],
    path_lighting: { schema: 'den-path-lighting-1', mode: 'virtual', fixture_job: { reason } }, ...extra });

test('follow details name only the floor support the coordinator used', () => {
    const spot = walkSpot('walking_lead');
    const job = spot.path_lighting.fixture_job;
    job.target_mode = 'follow';
    const source = { basis: 'registered_stereo_floor_follow' };
    job.proposal = { authority: 'virtual_only', source_motion: source };
    for (const [support, expected] of [
        ['supported_ankles', 'Both ankles measured in stereo'],
        ['supported_shoulders_and_track', 'Stereo shoulders and the tracked position agree'],
        ['unknown', undefined],
    ]) {
        source.floor_support_basis = support;
        assert.equal(Object.fromEntries(walkingPipelineCard(spot).walkingDetails)['Floor position from'], expected);
    }
});

test('walking card shows this fixture decision, even with an unrelated ordinary light or stale model hint', () => {
    const ordinary = { fixture_id: 'F01', reason: 'task', on: true, level: 1 };
    for (const [reason, words] of [
        ['awaiting_stereo_approach', /two fresh stereo/], ['single_observed_walker_required', /one confirmed walker/],
        ['no_observed_walker', /no person in this frame/], ['walking_presence_unconfirmed', /confirm a person is present/],
        ['detected_person_without_track', /detected a person.*room position/],
        ['multiple_observed_walkers', /multiple candidates/], ['awaiting_follow_dispatch', /confirm its aim/],
        ['walker_seated', /one seated person/], ['walking_posture_unknown', /whether they are standing/],
        ['walking_input_not_fresh', /fresh camera frame/], ['awaiting_current_stereo', /current stereo measurement/],
        ['obstructed_walker_approach', /clearance/], ['dark_move_after_expiry', /expires before/],
        ['walking_yields', /activity or control/], ['not_approaching', /speed/],
    ]) {
        const s = walkSpot(reason, { fixtures: [ordinary] });
        s.path_lighting.evidence = { intent: { reason: 'model_resident', selected: false, consumed: false } };
        const card = walkingPipelineCard(s);
        assert.equal(card.value, 'Floor dark'); assert.match(card.sub, words);
        assert.equal(Object.fromEntries(card.walkingDetails)['Coordinator reason'], reason);
        assert.equal(Object.hasOwn(Object.fromEntries(card.walkingDetails), 'Input used'), false);
    }
    const s = walkSpot('walking_yields');
    s.path_lighting.reason = 'reading_active';
    assert.match(walkingPipelineCard(s).sub, /Seated or reading/);
    assert.match(walkingPipelineCard({ ...s, stopped: true }).sub, /Stop/);
    assert.equal(walkingPipelineCard(null).value, 'Awaiting decision');
    assert.equal(walkingPipelineCard({}).value, 'Awaiting decision');
});

test('walking proposals, accepted surface grants and the ordinary dark fixture have distinct meanings', () => {
    const s = walkSpot('walking_lead');
    const p = s.path_lighting.fixture_job.proposal = { authority: 'virtual_only', fixture_id: 'F02', phase: 'dark_move',
        source_motion: { basis: 'registered_stereo_torso_approach', torso_pair: 'hips', observed_mono: 10.7 } };
    const card = () => walkingPipelineCard(s, { F02: 'Den 02' });
    assert.equal(card().value, 'Floor dark');
    assert.equal(card().sub, 'No floor hold reported', 'a dark proposal alone says nothing about the actual joints');
    assert.equal(Object.fromEntries(card().walkingDetails)['Input used'], 'Registered stereo torso motion');
    assert.equal(Object.fromEntries(card().walkingDetails)['Proposal source age'], '300 ms');
    p.phase = 'light';
    s.walking_floor_pool = { fixture_id: 'F02', level: .3 };
    assert.equal(card().value, 'Floor dark', 'an unaccepted raw grant cannot light the graph');
    s.appliedFloorPool = { fixture_id: 'F01', level: .3 };
    assert.equal(card().value, 'Floor dark');
    s.appliedFloorPool = { fixture_id: 'F02', level: .3 };
    assert.equal(card().value, 'Floor granted'); assert.match(card().sub, /30%/);
});

test('settled dark floor reports the current light decision independently of the general path estimate', () => {
    const s = walkSpot('walking_lead'), job = s.path_lighting.fixture_job;
    s.path_lighting.reason = 'missing_or_stale_motion';
    job.proposal = { authority: 'virtual_only', fixture_id: 'F02', phase: 'dark_move', decision_id: 'dark-4' };
    Object.assign(s.fixtures[0], { reason: 'walking_lead', target_basis: 'walking_floor',
        last_move_trace_id: 'fixture-command-1', move_decision_id: 'dark-4' });
    job.hold_code = 'awaiting_settled_joints';
    s.fixtures[0].motion_phase = 'moving';
    assert.equal(walkingPipelineCard(s).value, 'Aiming dark');
    s.fixtures[0].motion_phase = 'settled';
    job.hold_code = 'insufficient_closing_distance';
    job.hold_details = { closing_m: .011, uncertainty_m: .042, owner_id: 'private' };
    const card = walkingPipelineCard(s), rows = Object.fromEntries(card.walkingDetails);
    assert.equal(card.value, 'Settled, floor dark');
    assert.match(card.sub, /approach.*uncertainty/);
    assert.equal(rows['Coordinator reason'], 'walking_lead');
    assert.equal(rows['Floor hold reason'], job.hold_code);
    assert.equal(rows['General path reason'], s.path_lighting.reason);
    assert.equal(rows['Distance gained toward patch'], '1 cm');
    assert.equal(rows['Position uncertainty'], '4 cm');
    assert.doesNotMatch(JSON.stringify(card), /owner_id|private/);
    const next = structuredClone(s);
    next.path_lighting.fixture_job.hold_code = 'late_outer_entry';
    next.path_lighting.fixture_job.hold_details = { entry_lead_s: .255, required_lead_s: .3 };
    const late = Object.fromEntries(walkingPipelineCard(next).walkingDetails);
    assert.equal(late['Time until predicted patch entry'], '255 ms');
    assert.equal(late['Lead time needed'], '300 ms');
    next.path_lighting.fixture_job.hold_code = 'crossing_after_observation_expiry';
    next.path_lighting.fixture_job.hold_details = { entry_lead_s: .54, lease_remaining_s: .41 };
    const waiting = walkingPipelineCard(next), evidence = Object.fromEntries(waiting.walkingDetails);
    assert.match(waiting.sub, /expires before the predicted crossing/);
    assert.equal(evidence['Floor hold reason'], 'crossing_after_observation_expiry');
    assert.equal(evidence['Time until predicted patch entry'], '540 ms');
    assert.equal(evidence['Time left on observation'], '410 ms');
    next.path_lighting.fixture_job.hold_code = 'walking_expired';
    assert.deepEqual(previousWalkingHold(s, next, null), { reason: job.hold_code, text: card.sub });
    const expired = walkSpot('walking_expired'), idle = walkSpot('awaiting_dark_anchor');
    const retained = lastSettledWalkingHold(s, expired, null);
    assert.equal(retained.reason, 'insufficient_closing_distance');
    assert.equal(lastSettledWalkingHold(expired, idle, retained), retained, 'walk back to the screen after the cue expires');
    assert.equal(lastSettledWalkingHold(expired, { ...idle, epoch:'new-epoch' }, retained), null);
    assert.equal(lastSettledWalkingHold(expired, { ...s, appliedFloorPool:{ fixture_id:'F02', level:.3 } }, retained), null);
    job.proposal.decision_id = 'queued-5';
    assert.equal(lastSettledWalkingHold(idle, s, retained), null, 'new attempt clears the previous settled hold');
    assert.equal(walkingPipelineCard(s).value, 'Floor dark', 'an earlier settled row cannot acknowledge a newer turn');
});

test('the floor hold is bounded and an accepted light grant takes precedence', () => {
    const s = walkSpot('walking_lead'), job = s.path_lighting.fixture_job;
    job.proposal = { authority: 'virtual_only', fixture_id: 'F02', phase: 'light' };
    job.hold_code = 'awaiting_floor_rise'; job.hold_details = {display_delay_s: Infinity, source: 'private'};
    assert.match(walkingPipelineCard(s).sub, /rise/);
    assert.doesNotMatch(JSON.stringify(walkingPipelineCard(s)), /Infinity|private/);
    s.appliedFloorPool = { fixture_id: 'F02', level: .2 };
    assert.equal(walkingPipelineCard(s).value, 'Floor granted');
    assert.equal(Object.hasOwn(Object.fromEntries(walkingPipelineCard(s).walkingDetails), 'Floor hold reason'), false);
    delete s.appliedFloorPool;
    job.hold_code = {code: 'invalid'};
    s.path_lighting.reason = 'an opaque untrusted string';
    assert.doesNotMatch(JSON.stringify(walkingPipelineCard(s)), /invalid|opaque/);
});

test('previous hold belongs only to a consecutive, same-room coordinator session', () => {
    const a = walkSpot('single_observed_walker_required'), b = walkSpot('dark_move_after_expiry');
    const previous = previousWalkingHold(a, b, null);
    assert.equal(previous.reason, 'single_observed_walker_required');
    assert.equal(previousWalkingHold(b, b, previous), previous);
    assert.equal(previousWalkingHold(b, walkSpot('walking_lead'), previous).reason, 'dark_move_after_expiry');
    for (const different of [null, { ...a, site: 'other' }, { ...a, epoch: 'other' }, { ...a, generation: 2 },
        { ...a, binding: { ...a.binding, scan_revision: 'other' } }, { ...a, path_lighting: null }]) {
        assert.equal(previousWalkingHold(b, different, previous), null);
    }
});

const T0 = 1794600000;
const track = (extra = {}) => ({ track_id: 'r7-e1-trk-3', state: 'confirmed', xy_m: [1.9, 3], sigma_m: .07, heading_deg: 196,
    near: 'on the sofa, beside the reading table', service_run_id: 'r7', camera_epoch: 1, association_revision: 2, ...extra });
const event = (tracks, extra = {}) => ({ schema: 'den-live-people-1', emitted_ts: T0 + 20, tracks,
    health: { qwen: { state: 'asking', why: null, last_reply_at: T0 + 17, reply_s_median: 1.6, asks_per_min: 28 } }, ...extra });
const reading = (at = T0 + 17, extra = {}) => ({ word: 'reading', close_up: true, at, ...extra });

test('an answer shows with its age and life, and goes the moment it expires', () => {
    const t = track({ activity: reading() }), e = event([t]);
    const a = answerOf(t, e, 0);
    assert.equal(a.words, 'Reading');
    assert.equal(a.age_s, 3);
    assert.equal(a.left_s, ANSWER_S - 3);
    assert.ok(Math.abs(a.life - 0.7) < 1e-9);
    assert.ok(answerOf(t, e, 6.9));
    assert.equal(answerOf(t, e, 7), null, 'at 10 s after the answer it is gone, with no debounce');
    assert.equal(answerOf(t, e, 30), null);
});

test("den-live's own valid_for_s can only shorten the answer, never lengthen it", () => {
    const short = track({ activity: reading(T0 + 17, { valid_for_s: 2 }) });
    assert.ok(answerOf(short, event([short]), 1.9));
    assert.equal(answerOf(short, event([short]), 2), null);
    const long = track({ activity: reading(T0 + 17, { valid_for_s: 60 }) });
    assert.equal(answerOf(long, event([long]), 7), null, 'never later than 10 s after the answer');
    for (const bad of [-1, NaN, Infinity, '5']) {
        const t = track({ activity: reading(T0 + 17, { valid_for_s: bad }) });
        assert.ok(answerOf(t, event([t]), 6), `ignores ${bad}`);
    }
});

test('the facts and basis appear only when den-live sends them, and an unknown word reads Unclear', () => {
    const t = track({ activity: reading(T0 + 17, { facts: { held_object: 'book', book_state: 'open' }, basis: ['book_in_hands', 'book_pages_open', 'head_down'] }) });
    const a = answerOf(t, event([t]));
    assert.equal(a.object, 'Book');
    assert.deepEqual(a.basis, ['book in hands', 'pages open', 'head down']);
    const today = answerOf(track({ activity: reading() }), event([]));
    assert.equal(today.object, null);
    assert.deepEqual(today.basis, []);
    const odd = track({ activity: { word: 'juggling', close_up: false, at: T0 + 19 } });
    assert.equal(answerOf(odd, event([odd])).words, 'Unclear');
});

test('the person caption explains the bound desk activity and preserves the separate camera observation', () => {
    const t = track({ activity: { word: 'resting', at: T0 + 19, basis: ['low_light_or_blur'] },
        effective_activity: { word: 'computer_work', source: 'desk_evidence', at: T0 + 5,
            valid_for_s: 4, basis: ['Recent computer input'] } });
    const e = event([t]);
    const c = captionFor({ event: e, track: t, sinceEventS: 2 });
    assert.equal(c.line.words, 'At a computer');
    assert.equal(c.line.detail, 'Desk evidence');
    assert.equal(c.answer.camera.words, 'Resting');
    assert.deepEqual(c.answer.camera.basis, ['low light or blur']);
    assert.equal(answerEvidence(c.answer), 'Desk evidence · Recent computer input');
    assert.equal(answerOf(t, e, 4), null, 'the expired coordinator result cannot expose the younger raw hypothesis');
    for (const invalid of [null, {...t.effective_activity, valid_for_s: Infinity}, {...t.effective_activity, source: 'constructor'},
        {...t.effective_activity, at: T0 + 200}, {...t.effective_activity, source: { toString: null, valueOf: null }}]) {
        assert.equal(answerOf({...t, effective_activity: invalid}, e), null);
    }
    assert.equal(answerOf(track({ activity: t.activity }), e).words, 'Resting', 'legacy packet');
});

test('identity: a strong household match names them, a weak one asks, a guest and no face never do', () => {
    const e = event([]);
    assert.deepEqual(identityOf(track(), e), { name: 'Someone', kind: 'unknown', strength: 'none', score: null, age_s: null });
    assert.equal(identityOf(track({ identity: { kind: 'household', label: 'Sam', score: IDENTITY_STRONG, at: T0 + 10 } }), e).name, 'Sam');
    const weak = identityOf(track({ identity: { kind: 'household', label: 'Sam', score: IDENTITY_STRONG - 0.01, at: T0 + 10 } }), e);
    assert.equal(weak.name, 'Sam?'); assert.equal(weak.strength, 'weak');
    assert.equal(identityOf(track({ identity: { kind: 'guest', score: .3, at: T0 + 15 } }), e).name, 'Guest');
    assert.equal(identityOf(track({ identity: { kind: 'household', label: 'Sam', score: null } }), e).name, 'Someone', 'no score, no name');
    assert.equal(identityOf(track({ identity: { kind: 'household', label: 'Sam', score: .95, at: T0 + 10 } }), e, 2).age_s, 12);
});

test('Qwen asks about the seated person: a standing guest gets their posture, never the answer line', () => {
    const sam = track({ seated: true, activity: reading() });
    const guest = track({ track_id: 'r7-e1-trk-4', seated: false, posture: 'walking', state: 'confirmed' });
    const e = event([sam, guest]);
    assert.equal(captionFor({ event: e, track: sam }).line.words, 'Reading');
    const g = captionFor({ event: e, track: guest });
    assert.equal(g.asked, false);
    assert.equal(g.line.words, 'Walking');
    // Today, with no seated flag: the only track is the one asked about.
    const only = track({});
    assert.equal(captionFor({ event: event([only]), track: only }).asked, true);
});

test("with no answer the line says what Qwen is doing, including why an answer wasn't theirs", () => {
    const e = event([track()]);
    assert.equal(qwenStatus(e.health.qwen, e).words, 'Waiting for Qwen');
    assert.equal(qwenStatus(e.health.qwen, e).detail, 'replied 3 s ago');
    assert.equal(qwenStatus({ ...e.health.qwen, inflight_since: T0 + 19.5 }, e).words, 'Asking Qwen…');
    assert.equal(qwenStatus({ ...e.health.qwen, last_outcome: { kind: 'unbound_two_people', at: T0 + 19 } }, e).words,
        "Can't tell whose answer: two people in view");
    assert.equal(qwenStatus({ ...e.health.qwen, last_outcome: { kind: 'unbound_two_people', at: T0 + 5 } }, e).words, 'Waiting for Qwen',
        'an old outcome stops explaining after 10 s');
    assert.equal(qwenStatus({ state: 'off', why: 'no one seated' }, e).words, 'Qwen off · no one seated');
    assert.equal(qwenStatus({ state: 'unavailable', why: "Qwen isn't answering" }, e).words, "Qwen unavailable · Qwen isn't answering");
});

test("the light line belongs to the spot's subject only, in the same epoch and revision", () => {
    const t = track();
    const spot = { stopped: false, subject: { track_id: t.track_id, camera_epoch: 1, association_revision: 2, request_id: 'ask-9' },
        fixtures: [{ fixture_id: 'F1', on: false, level: 0, reason: 'in_front_of_reader', target_m: null },
            { fixture_id: 'F3', on: true, level: .7, cct_k: 2700, reason: 'task', motion_phase: 'settled', target_m: [2, 2.7, .8] }] };
    assert.deepEqual(houseOf(t, spot, { F3: 'Spot 3' }), { words: 'Spot 3 · reading light', dark: false, level: .7, cct_k: 2700,
        fixture_id: 'F3', request_id: 'ask-9', moving: false });
    assert.equal(houseOf(track({ track_id: 'other' }), spot), null);
    assert.equal(houseOf(track({ camera_epoch: 2 }), spot), null, 'a new camera epoch is another person until bound again');
    assert.equal(houseOf(track({ association_revision: 3 }), spot), null);
    const dark = { ...spot, fixtures: [{ fixture_id: 'F3', on: false, level: 0, reason: 'pre_aim', target_m: [2, 2.7, .8] }] };
    assert.equal(houseOf(t, dark, { F3: 'Spot 3' }).words, 'Spot 3 aimed, dark');
    assert.equal(houseOf(t, { ...spot, stopped: true }).words, 'Stop is holding the spots');
    assert.equal(houseOf(t, null), null);
});

test('detail steps follow the zoom', () => {
    assert.equal(detailFor(0), 2); assert.equal(detailFor(.5), 1); assert.equal(detailFor(1), 0);
});

test('the house line names a running fade, and the new reasons have words', () => {
  const t = track();
  const crossfade = { stopped: false, subject: { track_id: t.track_id, camera_epoch: 1, association_revision: 2 },
    fixtures: [{ fixture_id: 'F4', on: true, level: .5, cct_k: 2700, reason: 'task', target_m: [2, 2.7, .8], fade: { from: 0, to: .8, purpose: 'crossfade_in' } }] };
  assert.equal(houseOf(t, crossfade, { F4: 'Spot 4' }).words, 'Spot 4 · taking over');
  const ending = { ...crossfade, fixtures: [{ ...crossfade.fixtures[0], reason: 'task_ending', fade: undefined }] };
  assert.equal(houseOf(t, ending, { F4: 'Spot 4' }).words, 'Spot 4 · letting go');
});

test('who: named by a face, carried as "Name?", Unknown for a face nobody labelled, Someone otherwise', () => {
  const e = event([]);
  assert.equal(identityOf(track({ who: { state: 'named', label: 'Sam', basis: 'face', labelable: false } }), e).name, 'Sam');
  const carried = identityOf(track({ who: { state: 'named', label: 'Sam', basis: 'carried' } }), e);
  assert.deepEqual([carried.name, carried.strength], ['Sam?', 'weak']);
  assert.equal(identityOf(track({ who: { state: 'unknown', label: null, basis: 'face', labelable: true } }), e).name, 'Unknown');
  assert.equal(identityOf(track({ who: { state: 'unconfirmed', label: null, basis: 'none' } }), e).name, 'Someone');
  assert.equal(identityOf(track({ who: { state: 'named', label: '', basis: 'face' } }), e).name, 'Someone', 'no label, no name');
});
