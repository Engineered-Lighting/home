// The lighting coordinator's section of the live den view (app/src/home-den-coordinator-panel.mjs): its words for
// den-live's coordinator state, and the settings it sends. The section itself, through the real gateway, is in
// tools/test-den-live-look-only-browser.mjs.
//   node --test tools/test-den-coordinator-panel.mjs
import test from 'node:test';
import { presenceProSignal } from '../app/src/home-den-coordinator-panel.mjs';

test('the room headline trusts fresh positive radar signals independently and never infers vacancy from slots', () => {
    const base = { source:'everything_presence_pro', status:'available', occupancy:null, static_presence:null,
        tracking_presence:null, active_target_count:null, active_slots_complete:false, observed_at:100 };
    const read = (fields={}, wallNow=101) => presenceProSignal({fresh:true,age_s:0,presence_pro:{...base,...fields}}, {wallNow});
    assert.equal(read({occupancy:true, active_target_count:1, active_slots_complete:true}).state,'occupied');
    assert.equal(read({active_target_count:1}).state,'occupied');
    assert.equal(read({occupancy:false, static_presence:true}).state,'occupied');
    assert.equal(read({tracking_presence:true}).state,'occupied');
    assert.equal(read({active_target_count:0, active_slots_complete:true}).state,'unknown');
    assert.equal(read({occupancy:false, active_target_count:0, active_slots_complete:true}).state,'clear');
    assert.equal(read({occupancy:true},115).state,'unavailable');
    assert.equal(read({active_target_count:4}).state,'unknown');
    assert.equal(presenceProSignal({fresh:true,age_s:0}),null);
});
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    SETTINGS, allLearnedLines, changedSettings, denOccupancy, handWarningWords, lightDecision, judgmentLines, learnedFromYouLines, learnedLines, lightName, manualWords, percent, physicalLightingLines, presenceProRows, planLines, reasonWords, situationWords, summaryWords, trialLines, whyLines,
} from '../app/src/home-den-coordinator-panel.mjs';

test('Presence Pro shows device-relative targets only for a current HA read and never grants wall occupancy', () => {
    const sample = { source: 'everything_presence_pro', status: 'available', coordinate_frame: 'sensor', observed_at: 200,
        occupancy: true, static_presence: true, tracking_presence: true, targets: [{ slot: 2, x_mm: -300, y_mm: 1220 }] };
    const physical = { fresh: true, age_s: 1, presence_pro: sample };
    const rows = presenceProRows(physical, { wallNow: 201 });
    assert.deepEqual(rows.slice(-2), [['Radar target 2', '0.30 m left · 1.22 m forward of sensor'], ['Home Assistant read', '1 s ago']]);
    assert.equal(denOccupancy(physical), 'unknown');
    assert.deepEqual(presenceProRows(physical, { wallNow: 215 }), [['Everything Presence Pro', 'Readings unavailable']]);
    assert.deepEqual(presenceProRows({ fresh: true, age_s: 0 }, { wallNow: 201 }), []);
    assert.equal(presenceProRows({ ...physical, presence_pro: { ...sample, coordinate_frame: 'room' } }, { wallNow: 201 })
        .some(([label]) => label.startsWith('Radar target')), false);
    const missing = { ...physical, presence_pro: { ...sample, observed_at: 202, targets: [], targets_complete: false,
        active_target_count: 2, active_slots_complete: false } };
    const incomplete = presenceProRows(missing, { wallNow: 203, previous: sample });
    assert.ok(incomplete.some(([label, value]) => label === 'Active radar targets' && value === 'At least 2'));
    assert.ok(incomplete.some(([label, value]) => label === 'Positions available' && value === '0 of at least 2 active targets'));
    assert.ok(incomplete.some(([label, value]) => label === 'Last read for slot 2' && value.includes('3 s ago')));
    assert.ok(!incomplete.some(([label]) => label === 'Radar target 2'));
    assert.ok(!presenceProRows(missing, { wallNow: 216, previous: sample }).some(([label]) => label.startsWith('Last read')));
});

test('a prior receipt cannot confirm the current proposed room change', () => {
    const info = { decision_id: 'new', mode: 'live', decision: 'adjust', reason: 'Light for the sketchbook.',
        targets: [{ area: 'front', on: true, kelvin: 3000, brightness: 128 }], receipt: { decision_id: 'old', status: 'applied' } };
    assert.deepEqual(judgmentLines(info), ['Proposal · Adjust the light', 'Light for the sketchbook.',
        'Proposed front · 50% · 3000 K', 'Physical result unconfirmed']);
    assert.equal(judgmentLines({ ...info, mode: 'shadow' })[0], 'Shadow proposal · Adjust the light');
    assert.ok(judgmentLines({ ...info, jev_shadow: {state: 'completed', decision_id: info.decision_id, scores: {hold: .72}} })
        .some(line => line.includes('72 out of 100')));
    assert.ok(judgmentLines({ ...info, focus: 'printer', spotlight: { surface: 'printer', status: 'submitted' } })
        .includes('Proposed spotlight on printer'));
    assert.deepEqual(judgmentLines({ ...info, receipt: { decision_id: 'new', status: 'accepted', confirmed_count: 2 } }).slice(-2),
        ['Accepted by Home Assistant', 'Confirmed by 2 bulbs']);
    assert.deepEqual(trialLines({ visits: 0, history_days: 14, modes: {} }), ['0 occupied visits in 14 days · review at 20 visits']);
});

test('mixed-room explanations keep the source for each activity and do not claim unconfirmed changes', () => {
    const result = lightDecision({ lighting_judgment: { last_completed: { decision_id: 'shared-visit', completed_at: 100,
        mode: 'live', decision: 'adjust', activity: 'shared room', targets: [],
        mixed_scene: { people: [{ zone: 'sofa', activity: 'napping', evidence_source: 'owner_report' },
            { zone: 'desk', activity: 'computer_work', evidence_source: 'desk_device' }] },
        area_needs: [{ area: 'sofa', direction: 'dim', reason: 'Someone is resting.' }] } } });
    assert.ok(result.evidence.includes('sofa · napping · owner report'));
    assert.ok(result.evidence.includes('desk · computer work · desk device'));
    assert.ok(result.evidence.includes('sofa · Someone is resting.'));
    assert.match(result.receipt, /No matching bulb readback/);
});

// Published by the workstation replay through the native Home Assistant receiver and simulated bulbs.
const sharedRoom = JSON.parse(readFileSync(new URL('./fixtures/den-mixed-room-decisions.json', import.meta.url)));

test('a subject-bound camera description is optional visual evidence only', () => {
    const state = structuredClone(sharedRoom.reading);
    const sofa = state.lighting_judgment.last_completed.mixed_scene.people.find(person => person.zone === 'sofa');
    const baseline = lightDecision(state);
    const description = 'sorting small washers';
    for (const [uncertainty, label] of [['clear', 'clear view'], ['limited', 'limited visibility']]) {
        sofa.visual_observation = {description, uncertainty};
        const model = lightDecision(state);
        const line = `sofa · Camera observation · ${description} · ${label}`;
        assert.ok(model.evidence.includes(line));
        assert.deepEqual({...model, evidence:model.evidence.filter(item => item !== line)}, baseline);
    }
    const bound = structuredClone(sofa);
    for (const patch of [
        {visual_observation:undefined}, {visual_observation:{description, uncertainty:'unclear'}},
        {visual_observation:{description:'x'.repeat(97), uncertainty:'clear'}},
        {visual_observation:{description:'', uncertainty:'clear'}}, {visual_observation:{description:'line\nbreak', uncertainty:'clear'}},
        {subject:null}, {observation_ids:[]}, {basis:['multiple_people_visible']},
    ]) {
        Object.assign(sofa, bound, patch);
        assert.ok(!lightDecision(state).evidence.some(row => row.includes('Camera observation')));
    }
});

test('two activities at the same sofa produce different headlines only after their own bulb readbacks', () => {
    const nap = lightDecision(sharedRoom.nap), reading = lightDecision(sharedRoom.reading);
    assert.equal(nap.value, 'Sofa softened for a nap · No desk change requested');
    assert.equal(reading.value, 'Sofa brightened for reading · No desk change requested');
    assert.match(nap.receipt, /2 of 2 bulb changes confirmed/);
    assert.equal(nap.sockets.filter(line => line.includes('no change requested')).length, 2);
    assert.equal(nap.sockets.filter(line => / · confirmed \d+%/.test(line)).length, 2);
    assert.ok(nap.evidence.some(line => line.includes('owner report')));
    assert.ok(reading.evidence.some(line => line.includes('vision')));
    assert.ok(nap.evidence.some(line => line.includes('old at decision')));
    const partial = lightDecision(sharedRoom.partialNap);
    assert.match(partial.value, /^Proposed to soften/);
    assert.match(partial.receipt, /1 of 2 bulb changes confirmed/);
    assert.equal(partial.sockets.filter(line => line.includes('unconfirmed')).length, 1);
    assert.match(lightDecision(sharedRoom.unconfirmedNap).receipt, /0 of 2 bulb changes confirmed/);
});

test('stale, shadow, extra or incomplete readbacks cannot turn a shared-room proposal into an outcome', () => {
    const state = structuredClone(sharedRoom.nap), decision = state.lighting_judgment.last_completed;
    const recorded = decision.receipt;
    decision.receipt = sharedRoom.reading.lighting_judgment.last_completed.receipt;
    assert.match(lightDecision(state).value, /^Proposed to soften/);
    assert.match(lightDecision(state).receipt, /0 of 2/);
    decision.receipt = structuredClone(recorded);
    const [first, second] = decision.socket_decisions.filter(row => row.disposition === 'change');
    const kept = decision.socket_decisions.find(row => row.disposition === 'keep');
    delete decision.receipt.confirmed_entities[first.entity].brightness;
    assert.equal(decision.receipt.bulb_outcomes[first.entity], 'confirmed', 'a recorded delivery status alone cannot supply a level');
    decision.receipt.confirmed_entities[kept.entity] = decision.receipt.confirmed_entities[second.entity];
    assert.match(lightDecision(state).receipt, /1 of 2/);
    decision.mode = 'shadow';
    const shadow = lightDecision(state);
    assert.match(shadow.value, /^Would soften/);
    assert.match(shadow.receipt, /no physical change requested/);
    assert.ok(!shadow.sockets.some(line => line.includes('confirmed')));
});

test('evidence-to-readback time requires matching confirmations for every changed bulb', () => {
    const timings = state => lightDecision(state).evidence.filter(line => line.startsWith('Qualified evidence to all bulb confirmations'));
    assert.deepEqual(timings(sharedRoom.unconfirmedNap), []);
    assert.deepEqual(timings(sharedRoom.partialNap), []);
    assert.deepEqual(timings(sharedRoom.nap), ['Qualified evidence to all bulb confirmations · 6 s']);
    assert.deepEqual(timings(sharedRoom.reading), ['Qualified evidence to all bulb confirmations · 2.21 s']);

    const partial = structuredClone(sharedRoom.partialNap);
    partial.lighting_judgment.last_completed.receipt.evidence_to_readback_ms =
        sharedRoom.nap.lighting_judgment.last_completed.receipt.evidence_to_readback_ms;
    assert.deepEqual(timings(partial), [], 'a duration alone cannot complete a partial receipt');
    const missing = structuredClone(sharedRoom.nap);
    delete missing.lighting_judgment.last_completed.receipt.evidence_to_readback_ms;
    assert.deepEqual(timings(missing), [], 'a complete result may have no recorded duration');
});

// The shapes den-live's coordinator_live.py serves, as tools/den-core's Coordinator makes them.
const DECISION = {
    decision_id: 'spot-1-1', version: 'decision/v3', actuation: 'virtual',
    situation: { activity: 'task', key: 'task/evening', people: 1 },
    spots: { F3: { job: { kind: 'task', who: 'e1-trk-1' }, on: true, level: 0.64 }, F2: { job: { kind: 'pre_aim', who: 'e1-trk-2' }, on: false, level: 0 },
        F4: { job: null, on: false, level: 0 }, F1: { job: { kind: 'accent', who: 'blue_print' }, on: true, level: 0.4 } },
    notes: [{ who: 'e1-trk-1', fixture: 'F1', reason: 'in_front_of_reader' }, { who: 'e1-trk-1', fixture: 'F4', reason: 'in_front_of_reader' },
        { who: 'e1-trk-2', fixture: 'F4', reason: 'in_front_of_reader' }, { who: 'e1-trk-1', fixture: 'F2', reason: 'pan_tilt_infeasible:tilt' },
        { who: 'shelf', fixture: null, reason: 'no_free_fixture' }],
    why: 'task/evening: F3 task for e1-trk-1, level 0.64; refused: F1 in_front_of_reader',
};

test('the situation reads in words', () => {
    assert.equal(situationWords(DECISION.situation), 'A close-up task, evening');
    assert.equal(situationWords('vacant/night'), 'Nobody is here, night');
    assert.equal(situationWords({ key: 'sitting/day', people: 2 }), 'Sitting, day · 2 people');
    assert.equal(situationWords('new_thing/day'), 'new thing, day', 'an activity Home has no words for still shows');
    assert.equal(situationWords(null), 'No decision yet');
});

test('"Why" names each spot\'s job, then each refusal, once', () => {
    const lines = whyLines(DECISION);
    assert.deepEqual(lines, [
        'Moving the virtual spots in Home',
        'F1 lights blue print, at 40%',
        'F2 points at you, dark, ready',
        'F3 lights the close-up task, at 64%',
        'F4 rests',
        "F1 not used: in front of you",
        "F2 not used: can't turn that far",
        'F4 not used: in front of you',
        'No spot: no free fixture',
    ]);
    assert.deepEqual(whyLines(null), ['No decision yet']);
    assert.deepEqual(whyLines({ actuation: 'shadow', spots: {}, notes: [] }),
        ['Watching only: nothing moves while it is off or a Stop holds', 'No change to the spots']);
    assert.equal(reasonWords('something_new'), 'something new');
});

test('the bulb plan and what it learned', () => {
    const plan = { service: 'den_lighting.coordinator_plan', data: { plan_id: 'plan-3', generation: 3, situation: 'task/evening',
        scenes: { 'light.reading_lamp': { on: true, brightness: 128, kelvin: 2700 }, 'light.ceiling': { on: false, brightness: null, kelvin: null } } } };
    assert.deepEqual(planLines(plan), ['ceiling: off', 'reading lamp: 50% · 2700 K']);
    assert.deepEqual(planLines({ service: 'den_lighting.coordinator_plan', data: { scenes: {} } }), ["None: the bulbs follow den_lighting's own rules"]);
    assert.deepEqual(planLines(null), ['No plan sent yet']);
    const learned = { 'task/evening': { 'light.reading_lamp': { on: true, brightness: 150, kelvin: 2900, n: 2, pending: null } },
        'gaming/night': { 'light.ceiling': { on: false, brightness: null, kelvin: null, n: 1 } } };
    assert.deepEqual(learnedLines(learned), ['Gaming, night · ceiling: off (1 change)', 'A close-up task, evening · reading lamp: 59% · 2900 K (2 changes)']);
    assert.deepEqual(learnedLines({}), ['Nothing yet']);
    // What the virtual spot and the room glow learned from the hand: den-live's learned_from_you, beside the bulbs' learned.
    const fromYou = { 'reading/evening': { spot: { lux_scale: .8, offset_m: .06, off: false, n: 2 }, room: { level: .3, cct_k: 2700, n: 1 } },
        'task/day': { spot: { off: true, n: 1 } } };
    assert.deepEqual(learnedFromYouLines(fromYou), ['reading, evening: spot aimed 6 cm off the page, 20% dimmer; room glow 30% · 2700 K. Learned from you (3 changes)',
        'A close-up task, day: spot off. Learned from you (1 change)']);
    assert.deepEqual(learnedFromYouLines(undefined), []);
    assert.deepEqual(allLearnedLines({ learned: {}, learned_from_you: fromYou }), learnedFromYouLines(fromYou));
    assert.deepEqual(allLearnedLines({ learned, learned_from_you: { 'task/day': fromYou['task/day'] } }),
        [...learnedLines(learned), 'A close-up task, day: spot off. Learned from you (1 change)']);
    assert.deepEqual(allLearnedLines({}), ['Nothing yet']);
    // den-live also keeps each situation's spot and room in learned, beside the bulbs: never read as bulbs.
    const both = { 'task/day': { ...fromYou['task/day'], 'light.ceiling': { on: false, n: 1 } } };
    assert.deepEqual(learnedLines(both), ['A close-up task, day · ceiling: off (1 change)']);
    assert.deepEqual(allLearnedLines({ learned: both }), ['A close-up task, day · ceiling: off (1 change)',
        'A close-up task, day: spot off. Learned from you (1 change)']);
    assert.deepEqual(allLearnedLines({ learned: both, learned_from_you: { 'task/day': fromYou['task/day'] } }),
        allLearnedLines({ learned: both }), 'one copy, whichever den-live sends');
    assert.equal(learnedFromYouLines({ 'reading/evening': { spot: { lux_scale: 1, offset_m: null, n: 1 } } })[0],
        'reading, evening: spot as it chose. Learned from you (1 change)');
    // A held spot whose beam crosses a head: den-live never cuts it, and Home says so.
    assert.equal(handWarningWords([{ label: 'Desk spot', warning: 'beam_through_head' }, { fixture_id: 'F1', warning: null }]),
        "Desk spot's beam crosses your eyes");
    assert.equal(handWarningWords([{ label: 'Desk spot', warning: 'beam_through_another_head' }]), "Desk spot's beam crosses someone's head");
    assert.equal(handWarningWords([{ label: 'Desk spot' }]), '');
    assert.equal(lightName('light.den_desk_lamp'), 'den desk lamp');
    assert.equal(percent(255), '100%'); assert.equal(percent(null), '');
});

test('the summary line', () => {
    assert.equal(summaryWords({ on: true, stopped: false, situation: DECISION.situation }), 'Lighting coordinator · On · A close-up task, evening');
    assert.equal(summaryWords({ on: false, stopped: true, situation: null }), 'Lighting coordinator · Off · Stop holds · No decision yet');
    assert.equal(summaryWords(null), 'Lighting coordinator');
    // The fixtures a person holds while the coordinator owns the spots, said plainly (the owner, 2026-11-14).
    const holds = [{ fixture_id: 'F3', label: 'Desk spot', learning: 'recorded' }, { fixture_id: 'F1', label: '', learning: 'unsupported' }];
    assert.equal(manualWords(holds.slice(0, 1)), "You're in control of Desk spot · the coordinator will learn from this");
    assert.equal(manualWords([{ ...holds[0], learning: 'pending' }]), "You're in control of Desk spot · the coordinator will learn from this");
    assert.equal(manualWords(holds), "You're in control of Desk spot and F1 · the coordinator will learn from this");
    assert.equal(manualWords([holds[1]]), "You're in control of F1", 'no promise to learn when den-live takes no change');
    assert.equal(manualWords([{ ...holds[0], learning: 'not_recorded' }]), "You're in control of Desk spot");
    assert.equal(manualWords([{ ...holds[0], resuming: true }]), "You're in control of Desk spot · waiting for Resume");
    assert.equal(manualWords([{ ...holds[0], resume_error: 'manual_conflict' }]), "You're in control of Desk spot · Resume failed. Try Resume again");
    assert.equal(manualWords([]), '');
    assert.equal(summaryWords({ on: true, stopped: false, situation: DECISION.situation }), 'Lighting coordinator · On · A close-up task, evening');
});

const physical = {
    fresh: true, age_s: 1, automatic: true, overlay_enabled: false, occupancy: 'on',
    occupancy_source: 'binary_sensor.inovelli_vzm32_sn_occupancy', vacancy_seconds: 180,
    hold_count: 2, held_lights: ['light.den_front_left', 'light.front_right'],
    last_paddle: { action: 'release_up', age_s: 3, entity_ids: ['light.den_front_left', 'light.front_right'] },
    last_output: { action: 'level_readback', source: 'wall_paddle', age_s: 2,
        on: true, brightness: 127, entity_ids: ['light.front_right'] },
};

test('only a fresh Inovelli reading establishes Den occupancy while the camera is silent', () => {
    assert.equal(denOccupancy(physical, { elapsed: 13.9 }), 'occupied');
    assert.equal(denOccupancy({ ...physical, occupancy: 'off' }), 'vacant');
    assert.equal(denOccupancy(physical, { elapsed: 14 }), 'unknown');
    assert.equal(denOccupancy(physical, { reachable: false }), 'unknown');
    for (const fields of [{ fresh: false }, { age_s: null }, { age_s: -1 }, { occupancy_source: 'camera' },
        { occupancy: 'unavailable' }]) assert.equal(denOccupancy({ ...physical, ...fields }), 'unknown');
    assert.equal(denOccupancy(undefined), 'unknown');
});

test('physical den lighting shows mmWave occupancy, manual holds, wall action and the bulb that reported', () => {
    assert.equal(summaryWords({ on: false, physical_lighting: physical }, true), 'Den lighting · Coordinator off · No decision yet');
    assert.deepEqual(physicalLightingLines(physical), [
        'Occupied · Inovelli mmWave', 'Automatic lighting on · 3 min vacancy delay', 'Manual hold · front left, front right',
        'Last wall action · Released upper paddle · 3 s ago', 'Bulb reported 50% · front right · wall switch · 2 s ago',
    ]);
    const commands = { ...physical, occupancy: 'off', hold_count: 0, held_lights: [], last_paddle: null,
        last_output: { action: 'turn_on', source: 'den_lighting', age_s: 0, brightness: 230, entity_ids: [
            'light.den_front_left', 'light.front_right', 'light.den_rear_left', 'light.den_rear_right'] } };
    assert.deepEqual(physicalLightingLines(commands), ['Vacant · Inovelli mmWave', 'Automatic lighting on · 3 min vacancy delay',
        'No manual holds', 'No recent wall action reported', 'On command · 90% requested · all four bulbs · den controller · just now']);
});

test('stale coordinator or HA reads never present cached presence or outputs as current', () => {
    assert.deepEqual(physicalLightingLines(undefined), []);
    assert.deepEqual(physicalLightingLines({ ...physical, fresh: false, age_s: null }), ['Home Assistant status unavailable']);
    assert.deepEqual(physicalLightingLines({ ...physical, fresh: false, age_s: 40 }), ['Status unavailable · Last update 40 s ago']);
    assert.deepEqual(physicalLightingLines(physical, { reachable: false, elapsed: 4 }), ['Status unavailable · Last update 5 s ago']);
    assert.deepEqual(physicalLightingLines(physical, { elapsed: 15 }), ['Status unavailable · Last update 16 s ago']);
    const unknown = { ...physical, occupancy_source: null, automatic: null, last_paddle: { action: 'off', age_s: 299 },
        last_output: { action: 'turn_off', source: 'den_lighting', age_s: 299 } };
    assert.deepEqual(physicalLightingLines(unknown, { elapsed: 3 }), ['Presence unavailable', 'Automatic lighting status unavailable',
        'Manual hold · front left, front right', 'No recent wall action reported', 'No recent bulb output reported']);
});

test('Save sends only the settings that changed, and only ones den-live has', () => {
    const current = { move_style: 'lit', move_dim_level: 0.3, pre_aim: true, shift_m: 0.1 };
    assert.deepEqual(changedSettings(current, { move_style: 'dim', move_dim_level: 0.3, pre_aim: false, shift_m: 0.1, invented: 1 }),
        { move_style: 'dim', pre_aim: false });
    assert.deepEqual(changedSettings(current, { ...current }), {});
});

test('every setting the coordinator has today has words', () => {
    // tools/den-core/den_coordinator.py SETTINGS, as of the coordinator's step 3.
    const core = ['move_style', 'move_dim_level', 'fade_in_s', 'fade_out_s', 'shift_m', 'shift_hold_s', 'phone_patience_s', 'pre_aim',
        'accent_level', 'follow_walkers'];
    assert.deepEqual(SETTINGS.map(row => row.key).sort(), [...core].sort());
    assert.deepEqual(SETTINGS.find(row => row.key === 'move_style').options.map(([value]) => value), ['lit', 'dim', 'dark']);
});


const field = JSON.parse(readFileSync(new URL('./fixtures/den-controls-recorded.json', import.meta.url), 'utf8'));

test('the sofa replay explains the recorded keep, including its uncertain location and missing readback', () => {
    const model = lightDecision(field.coordinator);
    assert.equal(model.value, 'Kept the scene');
    assert.equal(model.reason, field.coordinator.lighting_judgment.last_completed.reason);
    assert.match(model.receipt, /No matching bulb readback/);
    assert.ok(model.evidence.includes('Place · ambiguous'));
    assert.ok(model.evidence.includes('Activity · reading'));
    assert.deepEqual(model.sockets, ['Current manual control unavailable']);
    assert.equal(lightDecision(field.deskKeep).value, 'Kept the scene');
    assert.equal(lightDecision(field.deskAdjustment).receipt, 'Victoria accepted the plan · No matching bulb readback');
});

test('only a matching receipt can display the native levels in the generation 1324 replay', () => {
    const state = structuredClone(field.receiverProjection);
    const decision = state.lighting_judgment.last_completed;
    assert.equal(lightDecision(state).value, 'Adjusted · all four 100%');
    const receipt = lightDecision(state).receipt;
    for (const name of ['front left', 'front right', 'rear left', 'rear right']) assert.ok(receipt.includes(name + ' 100%'));
    // Drop three actually measured rows to replay a partial delivery. A count alone cannot name a bulb.
    const actual = decision.receipt.confirmed_entities['light.front_right'];
    decision.receipt.confirmed_entities = { 'light.front_right': actual };
    assert.equal(lightDecision(state).value, 'Adjusted · front right 100%');
    decision.receipt.decision_id = field.coordinator.lighting_judgment.last_completed.decision_id;
    assert.equal(lightDecision(state).value, 'Proposed a change');
    assert.equal(lightDecision(state).receipt, 'No matching bulb readback');
    state.lighting_judgment.last_completed = null;
    assert.equal(lightDecision(state).value, 'No recorded decision');
});

test('a separately observed current hold cannot confirm or rewrite the earlier physical decision', () => {
    const stale = lightDecision(field.holdCoordinator), fresh = lightDecision(field.holdCoordinator, { fresh: true });
    assert.match(fresh.sub, /Manual hold · front right, rear right/);
    assert.match(stale.sub, /No matching bulb readback/);
    assert.equal(stale.value, fresh.value);
    assert.equal(fresh.receipt, 'No matching bulb readback');
    assert.equal(fresh.since, '');
    assert.equal(fresh.reason, field.holdCoordinator.lighting_judgment.last_completed.reason);
});
