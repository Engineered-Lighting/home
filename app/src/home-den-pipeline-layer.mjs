/* The room graph joins the den-live occupancy, camera, perception and activity stream to
 * the recorded real-light judgment. The applied virtual spotlight has its own branch.
 * The standalone geometry walkthrough keeps its measured walking-floor decision. */
import * as THREE from 'three';
import { FADE, latestAnswer, cameraAnswer, identityOf, lastSettledWalkingHold, observedPeopleLabel, observedPersonIds,
    previousWalkingHold, walkingPipelineCard } from './home-den-inference-model.mjs';
import { normalizeDenModelStages, denModelStageLabel, denModelAdmissionLabel, denModelReasonLabel, denSourceClockInterval,
    denIntentHintView } from './home-den-model-runtime.mjs';

const SVG = 'http://www.w3.org/2000/svg';
const WIRE_HOT_MS = 1100, STALE_S = 3, MEASURE_MS = 250, COMPACT_PX = 940, FIT_MS = 450, COMET_PX = 26;
// The sheet's height from before the person turned the pipeline on. It outlives a re-mount (the den view disposes and
// re-attaches this layer whenever the room leaves the screen), so a later "off" can still put it back.
let sheetBefore = null;
const stored = (key, fallback) => { try { const value = localStorage.getItem(key); return value == null ? fallback : value === 'on'; } catch (_) { return fallback; } };
const store = (key, on) => { try { localStorage.setItem(key, on ? 'on' : 'off'); } catch (_) {} };
const NODES = Object.freeze([
    { id: 'occupancy', role: 'Occupancy', system: 'Room sensors', input: 'From room sensors' },
    { id: 'camera', role: 'Camera', system: 'OAK-D Pro', input: 'From camera frames' },
    { id: 'perception', role: 'Perception', system: 'den-live', input: 'From Camera' },
    { id: 'qwen', role: 'Activity', system: 'Qwen', input: 'From Perception · Frigate gate' },
    { id: 'coordinator', role: 'Light', system: 'Lighting coordinator', input: 'From Activity' },
]);
const RAIL_WIRES = Object.freeze([['camera', 'perception'], ['perception', 'qwen'], ['qwen', 'coordinator']]);   // the camera's line; Frigate gates Qwen
const REASON = Object.freeze({ task: 'Lit for close-up work', pre_aim: 'Aimed, dark', waiting_for_task: 'Waiting for close-up work',
    waiting_for_tracking: 'Nobody tracked', task_released: 'Fading out', task_ending: 'Letting go: the task ended',
    standby: 'Standby: aimed at the page, dark', stopped: 'Stop holds', off: 'Automation off' });
const finite = value => typeof value === 'number' && Number.isFinite(value);
const ms = value => finite(value) ? `${Math.round(value)} ms` : '—';
const secs = value => finite(value) ? (value < 10 ? `${value.toFixed(1)} s` : `${Math.round(value)} s`) : '—';
const reported = value => value === true ? 'Yes' : value === false ? 'No' : 'Unknown';
const freshnessWord = value => value === 'fresh' ? 'Fresh' : value === 'stale' ? 'Stale' : 'Unknown';
const INTENT_REASONS = Object.freeze({ intent_hint_absent: 'No hint offered', malformed_intent_hint: 'Malformed hint',
    invalid_clock: 'Clock unavailable', future_intent_hint: 'Future hint declined', capture_lease_expired: 'Capture lease expired',
    invalid_control_cutoff: 'Control timing unavailable', newer_control: 'Newer control state',
    current_binding_changed: 'Person or source binding changed', newer_measured_stop: 'Newer measured stop',
    newer_measured_turn: 'Newer measured turn', awaiting_held_out_admission: 'Awaiting held-out admission',
    request_id_conflict: 'Request identity conflict', request_identity_unavailable: 'Request identity unavailable',
    invalid_request_identity: 'Invalid request identity', older_intent_hint: 'Older hint declined',
    older_intent_receipt: 'Older receipt declined', oversized_intent_receipt: 'Receipt too large',
    idempotent_retry: 'Original receipt retained' });
const own = (value, key) => value && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : undefined;
function runtimeOf(event, context = {}) {
    try {
        return normalizeDenModelStages(event?.health?.model_stages,
            { clock: context.sourceClock ?? null, receivedAt: context.receivedAt, now: context.now ?? context.receivedAt });
    } catch (_) { return null; } // Invalid optional metadata cannot interrupt legacy cards.
}
// The actual producer reports lighting_policy separately; its other model stages belong to perception.
const stageNode = stage => stage.role === 'lighting_policy' ? 'qwen' : 'perception';

function runtimeSummary(stages) {
    if (!stages.length) return '';
    const counts = new Map();
    for (const stage of stages) {
        const word = stage.admission_scope === 'bounded_trial' ? 'trial/evaluation'
                : stage.admission_scope === 'production' ? 'production admitted'
                    : stage.reason === 'planned' ? 'planned'
                        : stage.admission_scope === 'not_admitted' ? 'not admitted' : 'admission unknown';
        counts.set(word, (counts.get(word) || 0) + 1);
    }
    const stale = stages.filter(stage => stage.freshness === 'stale').length;
    const unknown = stages.filter(stage => stage.freshness === 'unknown').length;
    return [...counts].map(([word, count]) => `${count} ${word}`).join(' · ')
        + (stale ? ` · ${stale} stale` : unknown ? ` · freshness unknown` : '');
}

/* Public, bounded facts only. Ready/running/resident never implies that a result was consumed. */
export function pipelineModelRows(event, node = 'perception', context = {}) {
    const runtime = runtimeOf(event, context);
    if (!runtime) return event?.health?.model_stages != null ? [['Model metadata', 'Unavailable']] : [];
    const stages = runtime.stages.filter(stage => stageNode(stage) === node);
    const rows = [];
    for (const stage of stages) {
        rows.push(['Stage', `${stage.id} · ${stage.role.replace(/_/g, ' ')}`],
            ['Model ID', stage.model_id ?? 'Unknown'], ['Revision', stage.model_revision ?? 'Unknown'],
            ['Device', stage.device ?? 'Unknown'], ['Profile digest', stage.profile_digest ?? 'Unknown'], ['Configured', reported(stage.configured)],
            ['Provisioned', reported(stage.provisioned)], ['Loaded', reported(stage.loaded)],
            ['Lifecycle', denModelStageLabel(stage)], ['Freshness', freshnessWord(stage.freshness)],
            ['Observation reason', denModelReasonLabel(stage)],
            ['Admission', stage.reason === 'planned' ? `Planned · ${denModelAdmissionLabel(stage)}` : denModelAdmissionLabel(stage)],
            ['Work', `Queued ${stage.queued ?? 'unknown'} · running ${stage.running ?? 'unknown'}`],
            ['Result use', 'Not reported by model stage']);
    }
    if (!stages.length) rows.push(['Model stages', runtime.rejected_stages ? 'Unavailable' : 'Not reported']);
    return rows;
}

const INTENT_WORDS = Object.freeze({ continue: 'Continue', stop: 'Stop', turn_left: 'Turn left', turn_right: 'Turn right', unclear: 'Unclear' });
const HINT_DISPOSITIONS = Object.freeze({ advisory_only: 'Advisory only', ignored: 'Ignored', expired: 'Expired' });
const HINT_BINDING = Object.freeze({ bound: 'Bound · current frame and track', declined: 'Not bound · Den declined this binding',
    source: 'Not bound · source generation changed', frame: 'Not bound · camera frame changed',
    track: 'Not bound · track not current', association: 'Not bound · association changed', no_frame: 'Not bound · no current frame' });

/* Den's advisory hint (event.intent_hints) beside its motion-intent stage. Raw option scores are never shown,
 * and use stays the coordinator receipt's alone. Pure. */
export function pipelineHintRows(event, context = {}) {
    let view;
    try {
        view = denIntentHintView(event, { clock: context.sourceClock ?? null, receivedAt: context.receivedAt, now: context.now ?? context.receivedAt });
    } catch (_) { return [['Intent hint', 'Unavailable']]; }
    const stage = runtimeOf(event, context)?.stages.find(row => row.role === 'motion_intent') ?? null;
    if (!view && !stage) return [];
    const hint = view?.hint;
    if (!hint) {
        if (view?.rejected) return [['Intent hint', 'Unavailable']];
        // Den reports residency only from a current worker report, so null means no worker has answered.
        return [['Intent hint', !stage ? 'Waiting · model not reported' : stage.state === 'disabled' ? 'Off · model disabled'
            : stage.freshness === 'stale' ? 'Waiting · model report stale'
                : stage.loaded === true ? (stage.state === 'running' || stage.running > 0 ? 'None yet · model running' : 'None yet · model resident')
                    : stage.loaded === false ? 'Waiting · model not loaded' : 'Waiting · no worker report']];
    }
    const flag = hint.freshness === 'expired' ? 'Expired' : hint.binding !== 'bound' ? 'Not bound' : hint.freshness === 'unknown' ? 'Age unknown' : '';
    const age = hint.freshness === 'fresh' ? `${secs(hint.age_s)} old · expires in ${secs(hint.expires_in_s)}`
        : hint.freshness === 'expired' ? (finite(hint.age_s) ? `Expired · ${secs(hint.age_s)} old` : 'Expired') : 'Unknown';
    const reason = hint.reason && Object.hasOwn(INTENT_REASONS, hint.reason) ? INTENT_REASONS[hint.reason] : 'Not reported';
    return [['Intent hint', `${INTENT_WORDS[hint.intent]}${flag ? ` · ${flag}` : ''}`], ['Hint type', 'Advisory · uncalibrated'],
        ['Hint model', hint.model_revision.slice(0, 8)], ['Hint binding', HINT_BINDING[hint.binding]], ['Hint age', age],
        ['Disposition', `${HINT_DISPOSITIONS[hint.disposition]} · ${reason}`]];
}

/* Only the coordinator's contracted intent receipt supplies disposition/use.
 * Den's advisory event.intent_hints (pipelineHintRows) and motion consumption cannot promote semantic hints. */
export function pipelineIntentRows(spot, context = {}) {
    const path = own(spot, 'path_lighting');
    if (own(path, 'schema') !== 'den-path-lighting-1') return [['Intent receipt', 'Not reported'], ['Intent consumed', 'Unknown']];
    const rows = [];
    for (const [key, label] of [['intent', 'Intent'], ['intent_rejected', 'Declined hint']]) {
        const receipt = own(own(path, 'evidence'), key);
        if (receipt == null && key === 'intent_rejected') continue;
        const disposition = own(receipt, 'disposition');
        const valid = own(receipt, 'schema') === 'den.walking-intent/v1'
            && ['absent', 'ignored', 'expired'].includes(disposition)
            && own(receipt, 'selected') === false && own(receipt, 'consumed') === false
            && own(receipt, 'authority') === 'semantic_prior_only'
            && own(receipt, 'uncertainty') === 'uncalibrated_semantic_hint'
            && own(receipt, 'clock') === 'producer_monotonic';
        if (!valid) { rows.push([`${label} receipt`, 'Unavailable'], [`${label} consumed`, 'Unknown']); continue; }
        const reason = own(receipt, 'reason');
        rows.push([`${label} disposition`, { absent: 'Absent', ignored: 'Ignored', expired: 'Expired' }[disposition]],
            [`${label} reason`, typeof reason === 'string' && Object.hasOwn(INTENT_REASONS, reason) ? INTENT_REASONS[reason] : 'Not reported'],
            [`${label} consumed`, 'No · coordinator receipt']);
        let freshness = 'unknown';
        if (disposition !== 'absent') {
            const observed = own(receipt, 'observed_at'), produced = own(receipt, 'produced_at'), until = own(receipt, 'expires_at');
            const atReceive = denSourceClockInterval(context.sourceClock, context.receivedAt);
            const current = finite(context.now) && finite(context.receivedAt) && context.now >= context.receivedAt
                ? denSourceClockInterval(context.sourceClock, context.now) : null;
            if ([observed, produced, until].every(finite) && 0 <= observed && observed <= produced
                && produced < until && until <= observed + 10 && atReceive && current && produced <= atReceive.upper_mono) {
                if (current.lower_mono >= until) freshness = 'stale';
                else if (produced <= current.lower_mono && current.upper_mono < until) freshness = 'fresh';
            }
        }
        rows.push([`${label} freshness`, freshnessWord(freshness)]);
    }
    return rows;
}

// Older subjects can omit binding fields; every field a subject supplies must be verified on the track.
const subjectMatches = (subject, track) => typeof subject?.track_id === 'string' && subject.track_id.length > 0
    && subject.track_id === track.track_id
    && ['service_run_id', 'camera_epoch', 'association_revision'].every(key => subject[key] == null
        || (key === 'service_run_id' ? typeof subject[key] === 'string' && subject[key].length > 0
            : Number.isSafeInteger(subject[key]) && subject[key] >= 0) && subject[key] === track[key]);

/* The Perception popover uses the producer's model and request round-trip timings separately. Pure. */
function receivedTrackRows(event) {
    const tracks = event?.tracks;
    if (!Array.isArray(tracks)) return [['Received tracks', 'Waiting for a people packet']];
    if (!tracks.length) return [['Received tracks', 'None']];
    const counts = { confirmed: 0, coasting: 0, tentative: 0, unknown: 0 };
    let ambiguous = 0, reported = 0;
    for (const track of tracks) {
        counts[Object.hasOwn(counts, track?.state) ? track.state : 'unknown']++;
        if (['ambiguous', 'confident'].includes(track?.association_status)) reported++;
        if (track?.association_status === 'ambiguous') ambiguous++;
    }
    const rows = [['Received tracks', Object.entries(counts).filter(([, count]) => count)
        .map(([state, count]) => `${count} ${state}`).join(' · ')],
        ['Ambiguous associations', reported ? `${ambiguous} of ${reported} reported` : 'Unknown']];
    if (tracks.length === 1) {
        const track = tracks[0];
        rows.push(['Received posture', own({ sitting: 'Seated', standing: 'Standing', walking: 'Walking', lying: 'Lying down', unclear: 'Unclear' }, track?.posture) ?? 'Unknown'],
            ['Position source', own({ stereo: 'Stereo', plane: 'Floor plane', coast: 'Coasting estimate' }, track?.position_basis) ?? 'Unknown'],
            ['Position uncertainty (σ)', finite(track?.sigma_m) && track.sigma_m >= 0 ? `${(100 * track.sigma_m).toFixed(1)} cm` : 'Unknown']);
    }
    return rows;
}

export function pipelinePerceptionRows(event, context = {}) {
    const h = event?.health || {}, t = h.timings_ms || {};
    const timing = key => t[key] ? `${ms(t[key].p50)} p50 · ${ms(t[key].p95)} p95` : '—';
    const people = context.geometryDemo ? receivedTrackRows(event) : [['People', String(observedPersonIds(event).size)]];
    return [...people, ['Detector model', timing('detector_model')],
        ['Detector round trip', timing('detector_turnaround')], ['Lift', timing('lift')], ['Track', timing('track')],
        ['Behind', finite(h.lag_s_median) ? secs(h.lag_s_median + (h.transit_s_median || 0)) : '—'],
        ['Status', event?.perception_status ?? '—'], ...pipelineHintRows(event, context), ...pipelineModelRows(event, 'perception', context)];
}

function followsWalker(spot) {
    const path = spot?.path_lighting;
    return path?.schema === 'den-path-lighting-1' && path.mode === 'virtual' && path.fixture_job?.target_mode === 'follow';
}

/* What each card says, from one people event (sinceS seconds old) and the applied spot snapshot. Pure. */
export function pipelineCards(event, sinceS, spot, names = {}, context = {}) {
    const live = !!event && sinceS <= STALE_S;
    const h = event?.health || {}, q = h.qwen || null, t = h.timings_ms || {};
    const tracks = Array.isArray(event?.tracks) ? event.tracks : [];
    const dark = event?.camera?.why === 'too dark' || event?.mode === 'none';
    const cards = {};
    cards.camera = !event ? { state: 'off', value: 'No stream', sub: '' }
        : !live ? { state: 'attention', value: 'Stream stopped', sub: `no event for ${Math.floor(sinceS)} s` }
        : dark ? { state: 'attention', value: 'Too dark', sub: 'infrared is not on yet' }
        : { state: 'live', value: finite(h.fps_in) ? `${h.fps_in.toFixed(1)} fps` : 'Live',
            sub: finite(h.transit_s_median) ? `${ms(h.transit_s_median * 1000)} away` : '' };
    const occ = h.occupancy, pro = context.presencePro;
    const frigate = live ? occ?.effective : null;
    let occupancy = 'Unknown', evidence = '';
    if (pro?.state === 'occupied') {
        occupancy = 'Occupied';
        evidence = pro.count > 0 ? 'EP Pro · ' + (pro.exact ? '' : 'At least ') + pro.count + ' active' : 'EP Pro · Detected';
    } else if (frigate === 'on') {
        occupancy = 'Occupied'; evidence = 'Frigate · Detected';
    } else if (frigate === 'off') {
        occupancy = pro?.state === 'clear' ? 'Empty' : 'No one seen';
        evidence = pro?.state === 'clear' ? 'Radar and Frigate clear' : 'Frigate · No detection';
    } else if (pro?.state === 'clear') {
        occupancy = 'Radar clear'; evidence = 'EP Pro · Clear';
    } else if (!pro && !occ) occupancy = 'Not reported';
    cards.occupancy = { state: occupancy === 'Occupied' ? 'live' : occupancy === 'Not reported' ? 'off' :
        occupancy === 'Unknown' ? 'attention' : 'idle', value: occupancy, sub: evidence };
    cards.perception = !live ? { state: event ? 'attention' : 'off', value: event ? 'Stale' : '—', sub: '' }
        : { state: dark ? 'attention' : 'live', value: observedPeopleLabel(event),
            sub: finite(h.lag_s_median) ? `${secs(h.lag_s_median + (h.transit_s_median || 0))} behind` : '' };
    const answer = latestAnswer(event, sinceS);
    cards.qwen = answer?.source && live ? { state: 'live', system: 'Coordinator', value: answer.words,
            sub: answer.source, life: answer.life, evidence: answer.basis,
            cameraAnswer: answer.camera && [answer.camera.words, ...answer.camera.basis].join(' · ') }
        : !q ? { state: 'off', value: 'Not asked', sub: '' }
        : answer && live ? { state: 'live', value: answer.words, sub: `${Math.ceil(answer.left_s)} s left`, life: answer.life }
        : { state: q.state === 'unavailable' ? 'attention' : q.state === 'asking' ? 'live' : 'idle',
            value: q.state === 'asking' ? 'Asking' : q.state === 'unavailable' ? 'Not answering' : 'Off',
            sub: q.state === 'off' ? String(q.why || '').slice(0, 40) : `${finite(q.asks_per_min) ? q.asks_per_min : 0} a minute` };
    if (context.roomView !== undefined) {
        const room = context.roomView;
        const grants = room.people.filter(p => p.activity);
        function personLabel(p) {
            const sameZone = p.zone && room.people.filter(other => other.zone === p.zone).length;
            return sameZone === 1 ? p.zone : 'Person ' + (room.people.indexOf(p) + 1) + (p.zone ? ' · ' + p.zone : '');
        }
        const labels = grants.map(p => room.people.length > 1 ? personLabel(p) + ' · ' + p.activity.words : p.activity.words);
        const groups = room.groups || [];
        labels.push(...groups.map(g => g.action));
        if (room.workstation && !grants.length) labels.push('Desk input · actor uncertain');
        const first = grants[0]?.activity ?? room.workstation;
        const pictured = live && room.frame && room.id?.run_id === event?.service_run_id
            && room.frame.seq === event.seq && room.frame.camera_epoch === event.camera_epoch
            ? tracks.map(t => cameraAnswer(t, event, sinceS)).filter(Boolean) : [];
        const activityDetails = room.estimator ? [
            ...room.people.map(p => [personLabel(p), p.activity
                ? [p.changedFrom ? p.changedFrom + ' → ' + p.activity.words : p.activity.words,
                    p.activity.source, p.activity.visible !== p.activity.words && p.activity.visible,
                    ...p.activity.basis].filter(Boolean).join(' · ')
                : p.whyUnknown || 'Activity unknown']),
            ...groups.map(g => [g.people.map(personLabel).join(' + '),
                [g.action, 'Qwen shared view', g.uncertainty].filter(Boolean).join(' · ')]),
            ...(room.workstation ? [['Workstation', 'Desk input · actor uncertain']] : []),
        ] : [];
        cards.qwen = { system: room.estimator || 'Room estimator', state: labels.length ? 'live' : 'idle', activityDetails,
            value: labels.join(' / ') || 'Activity unknown', sub: first?.source || (groups.length ? 'Qwen shared view' : ''),
            evidence: [...grants.flatMap(p => p.activity.basis), ...(room.workstation ? ['Desk input · actor uncertain'] : [])],
            life: first?.life, roomStateId: room.id,
            cameraAnswer: pictured.map(a => [a.words, ...a.basis].join(' · ')).join(' / ') || null };
        const positions = room.people.map(p => p.position);
        const measured = positions.filter(p => p === 'measured').length;
        const predicted = positions.filter(p => p === 'predicted').length;
        cards.perception = { ...cards.perception, state: measured || predicted ? 'live' : 'idle',
            value: measured ? measured + (measured === 1 ? ' measured person' : ' measured people')
                : predicted ? 'Last known position' : 'No measured position',
            sub: predicted ? predicted + ' predicted' : '' };
        cards.occupancy = { state: room.occupancy === 'occupied' ? 'live' : 'idle',
            value: { occupied: 'Occupied', vacant: 'Empty', unknown: 'Unknown' }[room.occupancy], sub: 'Room estimator' };
    }
    if (context.geometryDemo || followsWalker(spot)) {
        // Den-live's 1.5 s perception window is measured from capture. A dark image has a capture timestamp even without stereo.
        const captureAge = finite(event?.capture_ts) && finite(event?.emitted_ts) ? event.emitted_ts - event.capture_ts : NaN;
        const cameraTooDark = context.cameraAdvanced && finite(sinceS) && sinceS >= 0 && captureAge >= 0
            && captureAge + sinceS < 1.5 && finite(context.spotReceivedAt) && finite(context.now)
            && context.now >= context.spotReceivedAt && context.now - context.spotReceivedAt <= STALE_S * 1000
            && event.perception_status === 'degraded' && event.mode === 'none'
            && event.camera?.status === 'ok' && event.camera.why === 'too dark';
        cards.simulated = walkingPipelineCard(spot, names, cameraTooDark);
    }
    else if (!spot) cards.simulated = { state: 'off', value: 'No snapshot', sub: '' };
    else {
        const rows = Array.isArray(spot.fixtures) ? spot.fixtures : [];
        const lit = rows.find(row => row.on === true && finite(row.level) && row.level > 0);
        const aimed = lit || rows.find(row => Array.isArray(row.target_m) && (row.reason === 'pre_aim' || row.reason === 'task'));
        const subject = spot.subject ? tracks.find(track => subjectMatches(spot.subject, track)) : null;
        const who = subject ? identityOf(subject, event, sinceS).name : spot.subject ? 'a track no longer seen' : 'no one';
        const name = aimed ? (names[aimed.fixture_id] || 'Spot') : '';
        cards.simulated = spot.stopped ? { state: 'attention', value: 'Stop', sub: 'every spot dark' }
            : lit ? { state: 'live', sub: `for ${who}`, fixture: name, why: REASON[lit.reason] || lit.reason,
                // while a level train runs, where it's heading: "40% → 79%"
                value: finite(lit.fade?.to) && Math.round(lit.fade.to * 100) !== Math.round(lit.level * 100)
                    ? `${Math.round(lit.level * 100)}% → ${Math.round(lit.fade.to * 100)}%` : `${Math.round(lit.level * 100)}%`,
                change: Object.hasOwn(FADE, lit.fade?.purpose) ? `${FADE[lit.fade.purpose]}${finite(lit.fade.duration_s) ? ` over ${lit.fade.duration_s} s` : ''}` : null }
            : aimed ? { state: 'idle', value: 'Aimed', sub: `dark, for ${who}`, fixture: name, why: REASON[aimed.reason] || aimed.reason }
            : { state: 'idle', value: 'Dark', sub: (REASON[rows[0]?.reason] || 'waiting').toLowerCase() };
        cards.simulated.target = (lit || aimed)?.target_m ?? null;
        const ambient = spot.ambient;   // the room glow (additive): {level, scale, cct_k}
        cards.simulated.ambient = ambient && finite(ambient.scale) ? `${Math.round(ambient.scale * 100)}% of the house${finite(ambient.cct_k) ? ` · ${ambient.cct_k} K` : ''}` : null;
    }
    const decision = context.lightDecision;
    cards.coordinator = context.geometryDemo ? cards.simulated : decision?.value
        ? { state: decision.state || 'live', value: decision.value, sub: decision.sub || '',
            statusWord: decision.state === 'attention' ? 'Failed' : '' }
        : { state: 'off', value: 'No recorded decision', sub: 'Real lights', statusWord: '' };
    const runtime = runtimeOf(event, context);
    for (const node of ['perception', 'qwen']) {
        if (runtime) {
            const stages = runtime.stages.filter(stage => stageNode(stage) === node);
            cards[node].modelStages = stages;
            cards[node].modelSummary = runtimeSummary(stages);
        } else if (event?.health?.model_stages != null) {
            cards[node].modelStages = [];
            cards[node].modelSummary = 'Model metadata unavailable';
        }
    }
    return cards;
}

export function attachDenPipeline({ engine, host, markers, names = () => ({}), reducedMotion = () => false, clock = () => performance.now(),
    getSourceClock = () => null, getRoomView = () => undefined, getLightDecision = () => null, getPresenceProRows = () => [], getPresenceProSignal = () => null, getBodyRoster = () => [],
    onOpenNode, toggle: ownToggle = true, geometryDemo = false } = {}) {
    const preferenceKey = geometryDemo ? 'home.den.geometry.pipeline' : 'home.den.pipeline';
    const camera = engine?.camera, parent = engine?.apartmentRoot, canvas = engine?.renderer?.domElement, doc = host?.ownerDocument;
    if (!camera || !parent || !canvas || !doc || typeof markers !== 'function') throw Error('den_pipeline_dependencies_required');
    const layer = doc.createElement('div');
    layer.className = 'home-den-pipeline';
    layer.dataset.denPipeline = '1';
    layer.dataset.geometry = geometryDemo ? '1' : '0';
    const wires = doc.createElementNS(SVG, 'svg');
    wires.setAttribute('class', 'home-den-pipeline-wires');
    wires.setAttribute('aria-hidden', 'true');
    const defs = `<defs><radialGradient id="home-den-pipeline-bloom"><stop offset="0" stop-color="var(--hg-ice)" stop-opacity=".55"/>`
        + `<stop offset="1" stop-color="var(--hg-ice)" stop-opacity="0"/></radialGradient>`
        + `<marker id="home-den-flow-arrow" viewBox="0 0 8 8" refX="8" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">`
        + `<polyline points="2,1 7,4 2,7" fill="none" stroke="#a1a1a1" stroke-width="1.2"/></marker></defs>`;
    const rail = doc.createElement('div');
    rail.className = 'home-den-pipeline-rail';
    rail.setAttribute('role', 'group');
    rail.setAttribute('aria-label', 'Inference graph');
    // The standalone geometry view has no Home side panel.
    const pop = doc.createElement('div');
    pop.className = 'home-den-pipeline-pop';
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.className = 'home-den-pipeline-toggle';
    toggle.textContent = 'Pipeline';
    toggle.title = 'Show how the den\u2019s data reaches the light';
    toggle.hidden = !ownToggle;   // the den's capsule carries the switch when it's there
    const legend = doc.createElement('p');
    legend.className = 'home-den-pipeline-legend';
    legend.textContent = 'Frigate gates visual activity';
    legend.hidden = true;
    layer.append(wires, rail, toggle, legend);
    if (!onOpenNode) layer.append(pop);
    host.appendChild(layer);

    const cards = new Map();
    const simulation = doc.createElement('div');
    simulation.className = 'home-den-pipeline-simulation';
    const simulationLabel = doc.createElement('span');
    simulationLabel.textContent = 'Simulated spot';
    const simulationValue = doc.createElement('strong');
    simulation.append(simulationLabel, simulationValue);
    // The rail mounts on the stage outside the apartment view. Its canvas belongs to the scoped camera owner.
    const cameraAccess = () => !!canvas.closest?.('[data-home-apartment-view="1"][data-oak-camera-access="1"]');
    let cameraHovered = false, cameraFocused = false, cameraPreview = false;
    function updateCameraPreview() {
        const active = (cameraHovered || cameraFocused) && on && cameraAccess();
        if (active === cameraPreview) return;
        cameraPreview = active;
        doc.defaultView.dispatchEvent(new CustomEvent('home-den-oak-preview', { detail: { source: 'pipeline', active } }));
    }
    for (const node of NODES) {
        const el = doc.createElement('button');
        el.type = 'button';
        el.className = 'home-den-pipeline-card';
        el.dataset.node = node.id;
        const top = doc.createElement('span'); top.className = 'home-den-pipeline-role';
        const sys = doc.createElement('span'); sys.className = 'home-den-pipeline-system'; sys.textContent = node.system;
        const badge = doc.createElement('span'); badge.className = 'home-den-pipeline-badge'; badge.textContent = node.role;
        top.append(badge, sys);
        el.title = node.role;
        const value = doc.createElement('span'); value.className = 'home-den-pipeline-value';
        const sub = doc.createElement('span'); sub.className = 'home-den-pipeline-sub';
        const stateWord = doc.createElement('b'); stateWord.className = 'home-den-pipeline-state';
        const subText = doc.createElement('span');
        sub.append(stateWord, subText);
        const input = doc.createElement('span');
        input.className = 'home-den-pipeline-input';
        input.textContent = node.input;
        el.append(top, value, sub, input);
        el.setAttribute('aria-expanded', 'false');
        if (!geometryDemo && node.id === 'coordinator') {
            const link = doc.createElement('span');
            link.className = 'home-den-pipeline-why';
            link.textContent = 'What it decided, and why ›';
            el.append(link);
        }
        if (node.id === 'camera') {
            el.addEventListener('pointerenter', event => { cameraHovered = event.pointerType !== 'touch'; updateCameraPreview(); });
            el.addEventListener('pointerleave', () => { cameraHovered = false; updateCameraPreview(); });
            el.addEventListener('pointercancel', () => { cameraHovered = false; updateCameraPreview(); });
            el.addEventListener('focus', () => { cameraFocused = el.matches(':focus-visible'); updateCameraPreview(); });
            el.addEventListener('blur', () => { cameraFocused = false; updateCameraPreview(); });
        }
        // Qwen's answer lives ANSWER_S at most: a hairline along the card's foot drains with it
        const life = node.id === 'qwen' ? doc.createElement('i') : null;
        if (life) { life.className = 'home-den-pipeline-life'; life.setAttribute('aria-hidden', 'true'); el.append(life); }
        el.addEventListener('click', event => {
            event.stopPropagation();
            if (onOpenNode) {
                onOpenNode(node.id, el);
            } else if (node.id === 'camera' && cameraAccess()) {
                open = null;
                renderPop();
                doc.defaultView.dispatchEvent(new CustomEvent('home-den-open-oak-camera'));
            } else {
                open = open === node.id ? null : node.id;
                renderPop();
            }
        });
        const station = doc.createElement('div');
        station.className = 'home-den-pipeline-station';
        station.append(el);
        if (node.id === 'coordinator' && !geometryDemo) station.append(simulation);
        rail.appendChild(station);
        cards.set(node.id, { el, sys, value, sub: subText, state: stateWord, life, node, changedAt: -Infinity });
    }
    const onKey = event => { if (event.key === 'Escape' && open) { open = null; renderPop(); } };
    const onDown = event => { if (open && !layer.contains(event.target)) { open = null; renderPop(); } };
    if (!onOpenNode) {
        doc.addEventListener('keydown', onKey);
        doc.addEventListener('pointerdown', onDown, true);
    }

    let latest = null, latestAt = 0, spot = null, spotAt = 0, model = {}, open = null, disposed = false, raf = null;
    let cameraAdvanced = false;
    let observedIds = new Set();
    let precedingHold = null, lastSettledHold = null;
    let lastDecisionId = null, lastAnswerAt = null, lastSpotKey = null, box = null, measuredAt = -Infinity, on = false, fit = null;
    const scanPreferenceKey = 'home.den.scanPipeline';
    const inScanLayout = () => !geometryDemo && !!host.closest('[data-den-design="on"]');
    let scanLayout = inScanLayout(), lastInsetSample = null;
    const preferenceForLayout = () => scanLayout ? scanPreferenceKey : preferenceKey;
    function chromeTop(c = canvas.getBoundingClientRect()) {
        const stage = host.closest('[data-den-design="on"]');
        let top = 0;
        for (const node of stage?.querySelectorAll('[data-apt-view-inset="top"]') ?? []) {
            if (layer.contains(node)) continue;
            const bounds = node.getBoundingClientRect();
            if (bounds.width && bounds.height && bounds.bottom > c.top && bounds.top < c.bottom)
                top = Math.max(top, Math.round(bounds.bottom - c.top + 12));
        }
        return top;
    }
    /* The room's top inset eases to the rail's bottom (on) or to 0 (off); the rest of the insets stay the shell's. */
    function insetTarget() {
        if (!on) return scanLayout ? chromeTop() : 0;
        const c = canvas.getBoundingClientRect(), r = rail.getBoundingClientRect();
        if (scanLayout) {
            const gate = cards.get('occupancy').el.getBoundingClientRect();
            return Math.max(chromeTop(c), Math.round(Math.max(r.bottom, gate.bottom) - c.top + 12));
        }
        const bracket = legend.hidden ? 0 : legend.getBoundingClientRect().bottom;
        return r.height > 0 ? Math.max(0, Math.round(Math.max(r.bottom, bracket) - c.top + 12)) : 0;
    }
    /* Home's sheet (a phone or tablet) covers the room's lower half. Turning the pipeline on asks the sheet down to peek
     * and keeps the height it found; turning it off puts that back only if the sheet still sits at peek. */
    const shell = () => host.closest('.apt-home-shell');
    const askSheet = detent => doc.defaultView?.dispatchEvent(new CustomEvent('home-sheet-detent', { detail: { detent } }));
    function lowerSheet() {
        const s = shell(), panel = s?.querySelector('.apt-home-panel');
        if (!s || !panel) return;
        const p = panel.getBoundingClientRect(), r = s.getBoundingClientRect();
        if (!(p.width >= r.width - 1 && p.top > r.top + 1)) return;   // a side column, not a sheet
        if (s.dataset.sheet && s.dataset.sheet !== 'peek') { sheetBefore = s.dataset.sheet; askSheet('peek'); }
    }
    function restoreSheet() {
        if (sheetBefore && shell()?.dataset.sheet === 'peek') askSheet(sheetBefore);
        sheetBefore = null;
    }
    function fitTo(target) {
        if (typeof engine.setViewInsets !== 'function') return;
        const from = engine.viewInsets?.()?.top ?? 0;
        fit = { from, target, start: clock(), duration: reducedMotion() ? 0 : FIT_MS };
    }
    function stepFit() {
        if (!fit) return;
        const u = fit.duration ? Math.min(1, (clock() - fit.start) / fit.duration) : 1, e = u * u * (3 - 2 * u);
        const insets = engine.viewInsets?.() || { top: 0, right: 0, bottom: 0, left: 0 };
        engine.setViewInsets({ ...insets, top: Math.round(fit.from + (fit.target - fit.from) * e) });
        if (u >= 1) fit = null;
    }
    function registerCompactGate() {
        // This card hangs outside its rail. The room's overlay observer must include it when refitting.
        const gate = cards.get('occupancy').el;
        if (on && layer.dataset.compact === '1') gate.dataset.aptViewInset = 'top'; else delete gate.dataset.aptViewInset;
    }
    function setOn(value, { remember = true } = {}) {
        on = value === true;
        if (!on) { cameraHovered = false; cameraFocused = false; updateCameraPreview(); }
        layer.dataset.on = on ? '1' : '0';
        toggle.setAttribute('aria-pressed', String(on));
        if (on) rail.dataset.aptViewInset = 'top'; else delete rail.dataset.aptViewInset;
        registerCompactGate();
        if (!on && !onOpenNode) { open = null; renderPop(); }
        // only the person's toggle moves the sheet: attaching with the stored state (remember false) never does
        if (remember && !scanLayout) { if (on) lowerSheet(); else restoreSheet(); }
        measuredAt = -Infinity;
        if (remember) store(preferenceForLayout(), on);
        // the rail's place is set in frame(); give it one frame before measuring where the room should start
        requestAnimationFrame(() => { if (!disposed) fitTo(insetTarget()); });
    }
    toggle.addEventListener('click', event => { event.stopPropagation(); setOn(!on); });
    const hot = new Map();   // wire id -> clock() when a record last went through it
    const heat = id => hot.set(id, clock());
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
        measuredAt = -Infinity;
        if (!disposed && on) fitTo(insetTarget());
    }) : null;
    resized?.observe(host);
    resized?.observe(rail);
    rail.addEventListener('scroll', () => { measuredAt = -Infinity; }, { passive: true });

    function measure() {
        if (box && clock() - measuredAt < MEASURE_MS) return box;
        const c = canvas.getBoundingClientRect(), h = host.getBoundingClientRect();
        const rel = r => ({ left: r.left - h.left, right: r.right - h.left, top: r.top - h.top, bottom: r.bottom - h.top, width: r.width, height: r.height });
        const chip = !onOpenNode && host.querySelector?.('[data-den-live-chip]')?.getBoundingClientRect();
        // A phone's sheet changes the room height independently of the viewport. Keep both rows within a
        // scrollable rail above the actual toolbar (or the open Layers dialog), leaving its hit area clear.
        const toolbar = onOpenNode && h.width < COMPACT_PX && host.querySelector?.('.apt-ui-room-toolbar');
        const toolbarRect = toolbar && toolbar.getBoundingClientRect();
        const dialogRect = toolbar && toolbar.querySelector('[role="dialog"]')?.getBoundingClientRect();
        const railBottom = toolbarRect?.height > 0 ? Math.min(toolbarRect.top, dialogRect?.height ? dialogRect.top : Infinity) - h.top : null;
        box = { canvas: rel(c), w: h.width, h: h.height, railBottom, chromeTop: scanLayout ? chromeTop(c) : 0,
            chip: chip && chip.width > 0 ? rel(chip) : null,
            cards: new Map([...cards].map(([id, c2]) => [id, rel(c2.el.getBoundingClientRect())])) };
        measuredAt = clock();
        return box;
    }
    const v = new THREE.Vector3();
    function project(p) {
        v.set(p[0], p[1], p[2]); parent.localToWorld(v); v.project(camera);
        const c = box.canvas;
        return { x: c.left + (v.x + 1) / 2 * c.width, y: c.top + (1 - v.y) / 2 * c.height, visible: v.z > -1 && v.z < 1 };
    }

    function render() {
        if (cameraPreview && !cameraAccess()) { cameraHovered = false; cameraFocused = false; updateCameraPreview(); }
        const since = latest ? (clock() - latestAt) / 1000 : Infinity;
        const lightDecision = geometryDemo ? null : getLightDecision();
        if (lightDecision?.id && lightDecision.id !== lastDecisionId) {
            if (lastDecisionId) heat('qwen>coordinator');
            lastDecisionId = lightDecision.id;
        }
        model = pipelineCards(latest, since, spot, names() || {}, { ...runtimeContext(), lightDecision,
            presencePro: getPresenceProSignal(), roomView: getRoomView() });
        const simulated = simulatedText();
        if (simulationValue.textContent !== simulated) simulationValue.textContent = simulated;
        for (const [id, c] of cards) {
            const m = model[id] || { state: 'off', value: '—', sub: '' };
            const system = m.system ?? c.node.system;
            if (c.sys.textContent !== system) c.sys.textContent = system;
            if (c.el.dataset.state !== m.state) c.el.dataset.state = m.state;
            if (c.value.textContent !== m.value) { if (c.value.textContent) c.changedAt = clock(); c.value.textContent = m.value; }
            const sub = m.sub || '';
            if (c.sub.textContent !== sub) c.sub.textContent = sub;
            const changed = m.state === 'live' && clock() - c.changedAt < 1500;
            const word = m.statusWord ?? (m.state === 'live' ? (changed ? 'Changed' : 'Current')
                : m.state === 'attention' ? 'Stale' : m.state === 'idle' ? 'Idle' : 'Unavailable');
            if (c.state.textContent !== word) c.state.textContent = word;
            if (c.el.dataset.changed !== String(changed)) c.el.dataset.changed = String(changed);
            const opensCamera = id === 'camera' && cameraAccess();
            if (opensCamera) c.el.dataset.oakCamera = '1';
            else if (c.el.dataset.oakCamera) delete c.el.dataset.oakCamera;
            const label = `${opensCamera && !onOpenNode ? 'Open live camera, ' : ''}${c.node.role}, ${system}: ${m.value}${m.statusWord ? `, ${m.statusWord}` : ''}${sub ? `, ${sub}` : ''}`;
            if (c.el.title !== label) c.el.title = label;
            if (c.el.getAttribute('aria-label') !== label) c.el.setAttribute('aria-label', label);
            if (c.life) {
                const life = m.state === 'live' && finite(m.life) ? m.life : 0;
                const width = `${(life * 100).toFixed(1)}%`;
                if (c.life.style.width !== width) c.life.style.width = width;
            }
        }
        if (open && !onOpenNode) renderPop();
    }
    function runtimeContext(kind = 'people') {
        let sourceClock = null;
        try { sourceClock = getSourceClock?.() ?? null; } catch (_) { /* unavailable clock stays unknown */ }
        return { sourceClock, receivedAt: kind === 'spot' ? spotAt : latestAt, now: clock(), geometryDemo, cameraAdvanced, spotReceivedAt: spotAt };
    }
    function setSelected(id) {
        open = cards.has(id) ? id : null;
        for (const [key, card] of cards) card.el.setAttribute('aria-expanded', String(key === open));
    }
    function simulatedText() {
        const branch = model.simulated;
        return [branch?.fixture, branch?.value].filter(Boolean).join(' · ') || 'No snapshot';
    }
    function nodeDetails(id) {
        const node = cards.get(id)?.node;
        if (!node) return null;
        return { ...node, system: model[id]?.system ?? node.system, value: model[id]?.value ?? '—', sub: model[id]?.sub || '',
            activityDetails: model[id]?.activityDetails || [],
            rows: popRows(id), simulated: simulatedText(), simulatedRows: id === 'coordinator' ? simulatedRows() : [] };
    }
    function renderPop() {
        setSelected(open);
        if (!open) { pop.hidden = true; return; }
        const c = cards.get(open), r = box?.cards.get(open);
        pop.hidden = false;
        const rows = popRows(open);
        if (pop._key !== JSON.stringify(rows)) {
            pop._key = JSON.stringify(rows);
            pop.textContent = '';
            const h = doc.createElement('p'); h.className = 'home-den-pipeline-pop-title'; h.textContent = `${c.node.role} · ${c.sys.textContent}`;
            const dl = doc.createElement('dl');
            for (const [k, val] of rows) { const dt = doc.createElement('dt'); dt.textContent = k; const dd = doc.createElement('dd'); dd.textContent = val; dl.append(dt, dd); }
            pop.append(h, dl);
        }
        if (layer.dataset.compact === '1') { if (pop.style.transform) pop.style.transform = ''; }   // docked along the room's foot (CSS)
        else if (r && box) {
            const left = Math.max(8, Math.min(box.w - 268, r.left));
            pop.style.transform = `translate(${Math.round(left)}px, ${Math.round(r.bottom + 8)}px)`;
        }
    }
    function popRows(id) {
        const e = latest, h = e?.health || {}, t = h.timings_ms || {}, q = h.qwen || {};
        const since = e ? (clock() - latestAt) / 1000 : null;
        const p = (k, x) => (t[k] ? `${ms(t[k].p50)} p50 · ${ms(t[k].p95)} p95` : '—');
        if (id === 'camera') return [['Frames in', finite(h.fps_in) ? `${h.fps_in.toFixed(2)} a second` : '—'], ['Fetch', p('fetch')], ['Transit', finite(h.transit_s_median) ? ms(h.transit_s_median * 1000) : '—'],
            ['Dropped', finite(h.dropped_per_min) ? `${h.dropped_per_min} a minute` : '—'], ['Mode', e?.mode ?? '—'], ['Last event', since == null ? '—' : `${secs(since)} ago`]];
        if (id === 'occupancy') {
            const rows = [['Frigate visual-ask gate', h.occupancy ? String(h.occupancy.effective) : 'not reported'],
                ['Frigate reason', String(h.occupancy?.why || '—')], ['Gates', 'whether den-live asks Qwen']];
            return [...rows, ...getPresenceProRows()];
        }
        if (id === 'perception') {
            const labels = { ready: 'Measured body', location: 'Measured floor position', unknown: 'Position uncertain' };
            const bodies = getBodyRoster().map((row, i) => [`Person ${i + 1}`, row.status === 'last_location'
                ? `Last measured position · ${Math.round(row.last_seen_age_s)} s ago` : labels[row.status]]);
            return [...bodies, ...pipelinePerceptionRows(e, runtimeContext())];
        }
        if (id === 'qwen') {
            const card = model.qwen;
            return [['Activity', card?.value ?? '—'],
                ...(card?.roomStateId ? [['Room snapshot', card.roomStateId.run_id + ' / ' + card.roomStateId.revision]] : []),
                ...(card?.system ? [['Evidence', [card.sub, ...card.evidence].filter(Boolean).join(' · ') || 'No current activity evidence'],
                    ['Qwen camera observation', card.cameraAnswer ?? 'No current observation']] : []),
                ['Qwen state', q.state ?? '—'], ['Why', q.why ?? '—'], ['Reply', secs(q.reply_s_median)],
                ['Asks', finite(q.asks_per_min) ? `${q.asks_per_min} a minute` : '—'], ...pipelineModelRows(e, 'qwen', runtimeContext())];
        }
        if (!geometryDemo) return [
            ['Real lights', model.coordinator?.value || 'No recorded decision'], ['Receipt', model.coordinator?.sub || '—'],
            ...(!onOpenNode && followsWalker(spot) ? [['Simulated spot', simulatedText()], ...simulatedRows()] : []),
        ];
        return simulatedRows();
    }
    function simulatedRows() {
        const rows = Array.isArray(spot?.fixtures) ? spot.fixtures : [];
        if (geometryDemo || followsWalker(spot)) return [
            ['Walking floor', model.simulated?.value ?? 'Awaiting decision'],
            ...(model.simulated?.walkingDetails ?? []),
            ...(precedingHold && precedingHold.reason !== lastSettledHold?.reason
                ? [['Previous hold', `${precedingHold.text} (${precedingHold.reason})`]] : []),
            ...(lastSettledHold && lastSettledHold.reason !== model.simulated?.settledHold?.reason
                ? [['Last hold at settled aim', `${lastSettledHold.text} (${lastSettledHold.reason})`]] : []),
            ...pipelineIntentRows(spot, runtimeContext('spot')),
        ];
        return [['Light', `${model.simulated?.value ?? '—'}${model.simulated?.fixture ? ` · ${model.simulated.fixture}` : ''}`], ['Why', model.simulated?.why ?? '—'], ['For', (model.simulated?.sub ?? '—').replace(/^for /, '')],
            ...(model.simulated?.change ? [['Change', model.simulated.change]] : []), ...(model.simulated?.ambient ? [['Room glow', model.simulated.ambient]] : []),
            ...rows.map(row => [names()?.[row.fixture_id] || 'Spot', `${row.on ? `${Math.round(row.level * 100)}%` : 'dark'} · ${String(row.reason).replace(/_/g, ' ')}`]),
            ...pipelineIntentRows(spot, runtimeContext('spot'))];
    }

    /* From a station's dot straight down its stem, past its words, then one easy curve to where the data lands. */
    function stem(from, at) {
        const x = from.x, y0 = from.bottom, y1 = from.bottom + 8, m = Math.max(24, (at.y - y1) * 0.55);
        return `M${x.toFixed(1)} ${y0.toFixed(1)} L${x.toFixed(1)} ${y1.toFixed(1)} C ${x.toFixed(1)} ${(y1 + m).toFixed(1)}, ${at.x.toFixed(1)} ${(at.y - m).toFixed(1)}, ${at.x.toFixed(1)} ${at.y.toFixed(1)}`;
    }
    function frame() {
        if (disposed) return;
        const scan = inScanLayout();
        if (scan !== scanLayout) {
            scanLayout = scan;
            setOn(stored(preferenceForLayout(), !scanLayout && Boolean(onOpenNode)), { remember: false });
        }
        const b = measure();
        const compact = b.w < COMPACT_PX;
        if (layer.dataset.compact !== (compact ? '1' : '0')) {
            layer.dataset.compact = compact ? '1' : '0';
            registerCompactGate();
            measuredAt = -Infinity;
        }
        // The room canvas owns the width; changing tabs or a hold cannot reserve a column of the graph.
        const top = Math.round(scanLayout ? b.chromeTop + b.canvas.top :
            (b.chip?.bottom ?? 0) + (ownToggle ? (toggle.offsetHeight || 30) + 22 : 14));
        if (rail.style.top !== `${top}px`) {
            rail.style.top = `${top}px`;
            measuredAt = -Infinity;
            if (on) requestAnimationFrame(() => { if (!disposed && on) fitTo(insetTarget()); });
        }
        const limit = b.railBottom === null ? '' : Math.max(0, Math.floor(b.railBottom - top - 8)) + 'px';
        if (rail.style.maxHeight !== limit) {
            rail.style.maxHeight = limit;
            measuredAt = -Infinity;
        }
        const scrollable = Boolean(limit && rail.scrollHeight > rail.clientHeight + 1);
        if ((rail.dataset.scrollable === '1') !== scrollable) rail.dataset.scrollable = scrollable ? '1' : '0';
        if (scanLayout && on && lastInsetSample !== b) {
            lastInsetSample = b;
            const target = insetTarget();
            if (fit?.target !== target && engine.viewInsets?.()?.top !== target) fitTo(target);
        }
        stepFit();
        if (!on) { if (wires._key !== 'off') { wires._key = 'off'; wires.textContent = ''; } raf = requestAnimationFrame(frame); return; }
        wires.setAttribute('viewBox', `0 0 ${Math.round(b.w)} ${Math.round(b.h)}`);
        const now = clock(), reduce = reducedMotion(), paths = [];
        const R = id => b.cards.get(id);
        const D = id => { const r = R(id); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null; };
        const heatOf = id => { const at = hot.get(id); return at == null ? 0 : Math.max(0, 1 - (now - at) / WIRE_HOT_MS); };
        const push = (id, d, kind, heatValue = heatOf(id)) => paths.push({ id, d, kind, heat: heatValue });
        for (const [a, z] of RAIL_WIRES) {
            if (compact || (geometryDemo && z === 'coordinator')) continue;
            const A = D(a), Z = D(z);
            if (A && Z) {
                const x1 = A.right, x2 = Z.left, k = Math.max(8, (x2 - x1) * 0.5);
                push(`${a}>${z}`, `M${x1.toFixed(1)} ${A.y.toFixed(1)} C ${(x1 + k).toFixed(1)} ${A.y.toFixed(1)}, ${(x2 - k).toFixed(1)} ${Z.y.toFixed(1)}, ${x2.toFixed(1)} ${Z.y.toFixed(1)}`, 'flow');

            }
        }
        if (geometryDemo && !compact) {
            const P = D('perception'), C = D('coordinator');
            if (P && C) {
                const y = Math.min(P.top, C.top) - 9;
                push('perception>coordinator', `M${P.x} ${P.top} Q${P.x} ${y} ${P.x + 9} ${y} H${C.x - 9} Q${C.x} ${y} ${C.x} ${C.top}`, 'flow');
            }
        }
        legend.hidden = compact;
        if (!compact) {
            const A = D('occupancy'), Z = D('qwen');
            const y = Math.max(...['occupancy', 'camera', 'perception', 'qwen'].map(id => R(id).bottom)) + 14;
            push('occupancy>qwen', `M${A.x} ${A.bottom} V${y} H${Z.x} V${Z.bottom}`, 'gate');
            legend.style.left = `${(A.x + Z.x) / 2}px`;
            legend.style.top = `${y}px`;
        }
        const live = latest && (now - latestAt) / 1000 <= STALE_S;
        if (live && b.canvas.width > 0) {
            parent.updateWorldMatrix(true, false); camera.updateMatrixWorld();
            const P = D('perception');
            for (const m of markers()) {
                if (!observedIds.has(m.track_id)) continue;
                const at = project([m.xy_m[0], m.xy_m[1], 0.02]);
                if (!at.visible || !P) continue;
                push(`perception>${m.track_id}`, stem(P, at), 'room', heatOf('perception>room'));
                paths.push({ id: `ring:${m.track_id}`, ring: at, kind: 'anchor', heat: heatOf('perception>room') });
            }
            const C = D('coordinator'), target = geometryDemo ? model.simulated?.target : null;
            if (C && Array.isArray(target)) {
                const at = project(target);
                if (at.visible) {
                    push('coordinator>light', stem(C, at), model.coordinator.state === 'live' ? 'light' : 'room');
                    paths.push({ id: 'target', ring: at, kind: model.coordinator.state === 'live' ? 'light' : 'anchor', heat: heatOf('coordinator>light') });
                }
            }
        }
        draw(paths, reduce, now);
        raf = requestAnimationFrame(frame);
    }
    function draw(paths, reduce, now) {
        const key = paths.map(p => `${p.id}:${p.d || `${Math.round(p.ring.x)},${Math.round(p.ring.y)}`}:${p.heat.toFixed(2)}`).join('|');
        if (wires._key === key) return;   // nothing moved and nothing cooled: leave the DOM alone
        wires._key = key;
        wires.innerHTML = defs;
        for (const p of paths) {
            if (p.ring) {
                if (p.kind === 'light') {
                    const halo = doc.createElementNS(SVG, 'circle');
                    halo.setAttribute('cx', p.ring.x.toFixed(1)); halo.setAttribute('cy', p.ring.y.toFixed(1)); halo.setAttribute('r', '14');
                    halo.setAttribute('class', 'home-den-pipeline-halo'); halo.style.setProperty('--heat', p.heat.toFixed(2));
                    wires.appendChild(halo);
                }
                const c = doc.createElementNS(SVG, 'circle');
                c.setAttribute('cx', p.ring.x.toFixed(1)); c.setAttribute('cy', p.ring.y.toFixed(1)); c.setAttribute('r', p.kind === 'light' ? '3.5' : '4');
                c.setAttribute('class', `home-den-pipeline-anchor is-${p.kind}`); c.style.setProperty('--heat', p.heat.toFixed(2));
                wires.appendChild(c);
                continue;
            }
            const path = doc.createElementNS(SVG, 'path');
            path.setAttribute('d', p.d); path.setAttribute('class', `home-den-pipeline-wire is-${p.kind}`);
            if (p.kind === 'flow') path.setAttribute('marker-end', 'url(#home-den-flow-arrow)');
            path.dataset.wire = p.id;
            path.style.setProperty('--heat', p.heat.toFixed(2));
            wires.appendChild(path);
            if (!reduce && p.heat > 0 && p.kind !== 'gate') {
                const len = path.getTotalLength?.() || 0, head = len * (1 - p.heat) * 1.15;
                if (len > 0 && head < len + COMET_PX) {
                    const comet = doc.createElementNS(SVG, 'path');
                    comet.setAttribute('d', p.d);
                    comet.setAttribute('class', `home-den-pipeline-comet is-${p.kind}`);
                    comet.setAttribute('stroke-dasharray', `${COMET_PX} ${Math.ceil(len + COMET_PX * 2)}`);
                    comet.setAttribute('stroke-dashoffset', (COMET_PX - head).toFixed(1));
                    comet.style.setProperty('--heat', p.heat.toFixed(2));
                    wires.appendChild(comet);
                }
            }
        }
    }
    render();
    setOn(stored(preferenceForLayout(), !scanLayout && Boolean(onOpenNode)), { remember: false });
    raf = requestAnimationFrame(frame);
    const tick = setInterval(() => { if (!disposed) render(); }, 500);   // ages tick over between events

    return {
        nodeDetails, setSelected,
        update(event, receivedAt = clock()) {
            if (disposed || !event || !Array.isArray(event.tracks)) return;
            // A reconnect can deliver the last cached packet. Wait for the camera itself to advance.
            cameraAdvanced = finite(latest?.capture_ts) && finite(event.capture_ts) && event.capture_ts > latest.capture_ts
                && event.service_run_id === latest.service_run_id && event.camera_epoch === latest.camera_epoch;
            latest = event; latestAt = receivedAt;
            observedIds = observedPersonIds(event);
            heat('camera>perception'); heat('perception>room');
            const q = event.health?.qwen, newest = event.tracks.map(t => t.activity?.at).filter(finite).sort((a, b) => b - a)[0];
            const answered = finite(newest) ? newest : finite(q?.last_reply_at) ? q.last_reply_at : null;
            if (answered != null && answered !== lastAnswerAt) { if (lastAnswerAt != null) heat('perception>qwen'); lastAnswerAt = answered; }
            render();
        },
        setSpot(value, receivedAt = clock()) {
            const walking = geometryDemo || followsWalker(value);
            if (walking) {
                precedingHold = previousWalkingHold(spot, value, precedingHold);
                lastSettledHold = lastSettledWalkingHold(spot, value, lastSettledHold);
                const proposal = value?.path_lighting?.fixture_job?.proposal;
                if (proposal?.decision_id && proposal.decision_id !== spot?.path_lighting?.fixture_job?.proposal?.decision_id
                    && ['registered_stereo_approach', 'registered_stereo_torso_approach'].includes(proposal.source_motion?.basis))
                    heat('perception>coordinator');
            } else { precedingHold = null; lastSettledHold = null; }
            spot = value || null;
            spotAt = receivedAt;
            const rows = Array.isArray(spot?.fixtures) ? spot.fixtures : [];
            const key = walking ? JSON.stringify([rows.filter(r => r.reason === 'walking_lead' && r.target_basis === 'walking_floor')
                .map(r => [r.fixture_id, r.last_move_trace_id, r.move_sequence]), spot?.appliedFloorPool?.level ?? 0])
                : JSON.stringify([spot?.stopped, spot?.subject?.request_id, rows.map(r => [r.on, Math.round((r.level || 0) * 20), r.reason, r.motion_phase])]);
            if (key !== lastSpotKey) { if (lastSpotKey != null) heat('coordinator>light'); lastSpotKey = key; }
            render();
        },
        clear() { latest = null; spot = null; precedingHold = null; lastSettledHold = null; render(); },
        setOn: value => setOn(value),
        status: () => ({ on, open, ...(model.qwen?.roomStateId ? { room_state_id: model.qwen.roomStateId } : {}), cards: Object.fromEntries(NODES.map(n => [n.id, { state: model[n.id]?.state ?? null, value: model[n.id]?.value ?? null, sub: model[n.id]?.sub ?? null,
            modelSummary: model[n.id]?.modelSummary ?? null, modelStages: model[n.id]?.modelStages ?? [] }])),
            simulated: model.simulated,
            wires: [...wires.querySelectorAll('path')].map(p => p.getAttribute('class').replace('home-den-pipeline-wire is-', '')) }),
        dispose() {
            if (disposed) return;
            cameraHovered = false; cameraFocused = false; updateCameraPreview();
            disposed = true;
            if (raf != null) cancelAnimationFrame(raf);
            clearInterval(tick); resized?.disconnect();
            if (on && typeof engine.setViewInsets === 'function') engine.setViewInsets({ ...(engine.viewInsets?.() || {}), top: chromeTop() });
            // the sheet stays where it is: hiding the room is not the person turning the pipeline off
            doc.removeEventListener('keydown', onKey); doc.removeEventListener('pointerdown', onDown, true);
            layer.remove();
        },
    };
}
