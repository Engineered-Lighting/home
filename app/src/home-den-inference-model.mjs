/* What the den's live caption says for one tracked person: pure, no DOM, no network (home-den-inference-caption.mjs
 * draws it). The design is direction A of docs/design/den-inference/SPEC.md: a caption beside the person with who
 * they are, their current activity and how long the evidence stays good, what they hold, what Qwen saw,
 * and what the light is doing for them.
 *
 * The rules, so the caption never claims more than the data holds:
 * - Qwen's answer shows only while it's good: at most ANSWER_S (10 s, contract 3) after it was given, and no longer
 *   than its own activity.valid_for_s when den-live sends one. Its age is den-live's own clock (the event's emitted_ts
 *   less the answer's at) plus how long ago this page got the event, as home-den-live-qwen.mjs counts it. An expired
 *   answer goes at once: there's no debounce on expiry.
 * - The facts carry no confidence. In its place the caption shows Qwen's visible_basis ("book in hands, pages open"),
 *   when den-live sends it.
 * - Qwen asks about a seated person only. A track says so with seated (contract 2, planned); until then, the track with
 *   the answer, or the only track, is the one asked about.
 * - Who someone is comes from the track's who {state, label, basis} (the face work's field for den-live-people-1):
 *   named by a face reads the name, a name carried over a track reset reads "Name?" until a face confirms it, a face
 *   that matches nobody labelled reads "Unknown", and anything else (no clear face yet, night, side-on) "Someone".
 *   Never a face image. The older draft shape identity {kind, label, score} still reads, with IDENTITY_STRONG.
 * - The light line belongs to a person only when the spot snapshot's subject names their track, in the same camera
 *   epoch and association revision.
 * Fields den-live doesn't send yet (identity, activity.facts, activity.basis, activity.valid_for_s,
 * health.qwen.last_outcome, health.qwen.inflight_since, seated) are read when present and ignored otherwise. */

export const ANSWER_S = 10;
/* A render marker can outlive its track. Only the newest people packet can establish an observed person.
 * Earlier producers reported confirmed/coasting state without per-frame observation IDs. */
export function observedPersonIds(event) {
    const ids = new Set(), observations = new Set();
    if (!Array.isArray(event?.tracks) || (event.perception_status != null && event.perception_status !== 'fresh')) return ids;
    for (const track of event.tracks) {
        if (track?.state !== 'confirmed' || track.position_basis === 'coast' || !track.track_id) continue;
        if (Object.hasOwn(track, 'current_obs_ids')) {
            const current = track.current_obs_ids;
            if (!Array.isArray(current) || !current.length || !current.every(id => typeof id === 'string' && id.length)) continue;
            const signature = JSON.stringify([...new Set(current)].sort());
            if (observations.has(signature)) continue;
            observations.add(signature);
        }
        ids.add(track.track_id);
    }
    return ids;
}

export function observedPeopleLabel(event) {
    const count = observedPersonIds(event).size;
    if (!count) return event?.tracks?.length ? 'No current observation' : 'No one';
    return count === 1 ? '1 person' : `${count} people`;
}

export const IDENTITY_STRONG = 0.8;   // placeholder until the face model's own threshold is chosen
const ACTIVITY = Object.freeze({ reading: 'Reading', hobby: 'Close-up hobby', phone_use: 'Using a phone',
    computer_work: 'At a computer', resting: 'Resting', transition: 'Settling in', other: 'Something else', unclear: 'Unclear' });
const OBJECT = Object.freeze({ book: 'Book', phone: 'Phone', cup: 'Cup', craft: 'Craft', other: 'Something' });
const BASIS = Object.freeze({ person_visible: 'person in view', no_person_visible: 'no one in view',
    multiple_people_visible: 'two people in view', subject_partly_out_of_frame: 'partly out of view', seated_posture: 'seated',
    standing_posture: 'standing', lying_or_reclined: 'reclined', moving_between_frames: 'moving', still_between_frames: 'still',
    book_in_hands: 'book in hands', book_pages_open: 'pages open', book_closed: 'book closed', phone_in_hands: 'phone in hands',
    phone_screen_toward_face: 'screen toward face', cup_in_hands: 'cup in hands', hands_on_keyboard: 'hands on keys',
    hands_on_mouse: 'hand on mouse', hands_resting: 'hands resting', head_down: 'head down',
    head_toward_monitor_side: 'head toward screen', eyes_closed: 'eyes closed', low_light_or_blur: 'low light or blur' });
const OUTCOME = Object.freeze({ unbound_two_people: "Can't tell whose answer: two people in view",
    unbound_person_changed: 'Answer dropped: the person changed', failed: "Qwen didn't answer" });
export const REASON = Object.freeze({ task: 'reading light', pre_aim: 'aimed, dark, ready', task_released: 'fading out',
    task_ending: 'letting go', standby: 'standby, dark', stopped: 'Stop is holding', off: 'automation off' });
/* What a running fade is doing (the light direction's fade.purpose, additive in den-virtual-spots-1). */
export const FADE = Object.freeze({ fade_in: 'rising', fade_out: 'letting go', crossfade_in: 'taking over',
    crossfade_out: 'handing over', dip: 'dipping to move', level: 'adjusting' });
const POSTURE = Object.freeze({ sitting: 'Seated', standing: 'Standing', walking: 'Walking', lying: 'Lying down' });

const finite = value => typeof value === 'number' && Number.isFinite(value);
const words = (text, max = 80) => (typeof text === 'string' ? text : '').replace(/\s+/g, ' ').trim().slice(0, max);
const own = (object, key) => object != null && typeof object === 'object' && Object.hasOwn(object, key) ? object[key] : undefined;

// Fixture decisions reported independently of the general path estimate.
const WALK_HOLD = Object.freeze({
    awaiting_geometry: 'Waiting for the first geometry decision',
    awaiting_dark_dispatch: 'Waiting for the dark turn to be confirmed',
    awaiting_settled_joints: 'Waiting for the coordinator’s settle check',
    awaiting_post_move_observation: 'Waiting for a stereo measurement captured after the turn was commanded',
    awaiting_confident_pair: 'Both stereo measurements must confidently identify the same walker',
    insufficient_closing_distance: 'The measured approach is smaller than its position uncertainty',
    awaiting_floor_rise: 'Waiting for the floor light to rise',
    walking_yields: 'Another activity or control has priority',
    single_observed_walker_required: 'Need one confirmed walker',
    no_observed_walker: 'The camera found no person in this frame',
    detected_person_without_track: 'The camera detected a person and is waiting for a room position',
    walking_presence_unconfirmed: 'Waiting for the camera to confirm a person is present',
    multiple_observed_walkers: 'The tracker has multiple candidates. Waiting for a single walker',
    awaiting_follow_dispatch: 'Waiting for the virtual fixture to confirm its aim',
    awaiting_confident_walker: 'Waiting for a confident stereo position for the walker',
    awaiting_current_stereo: 'Waiting for a current stereo measurement of the person',
    walker_seated: 'The camera sees one seated person. Waiting for them to stand',
    walking_posture_unknown: 'The camera sees one person and is checking whether they are standing',
    walking_input_not_fresh: 'Waiting for a fresh camera frame',
    awaiting_stereo_approach: 'Waiting for two fresh stereo positions',
    missing_stereo_torso: 'Need stereo hips or shoulders',
    not_approaching: 'Walking speed is outside the approach range',
    outside_approach: 'The current path misses the patch',
    obstructed_walker_approach: 'The approach lacks clearance',
    obstructed_patch: 'The floor patch or its light path is obstructed',
    aiming_at_walker: 'The spotlight is turning toward the walker',
    follow_beam_off_floor: 'The beam has not reached clear floor',
    obstructed_follow_target: 'There is too little clear floor around the walker',
    dark_move_after_expiry: 'Tracking expires before the fixture can settle',
    late_outer_entry: 'The earliest predicted entry is before the floor can light',
    crossing_after_observation_expiry: 'The observation expires before the predicted crossing. Waiting for a newer measurement',
    late_or_unseen_crossing: 'No timely crossing of the patch is predicted',
    awaiting_dark_anchor: 'Waiting for the fixture to settle at its dark starting point',
    unbound_virtual_fixture: 'Fixture or room registration does not match',
    walking_registration_changed: 'The registered aim changed',
    walking_lineage_changed: 'The track, room binding or control timing changed',
    walking_subject_changed: 'The tracked walker changed',
    source_already_used: 'Waiting for a newer walking observation',
    no_walking_move: 'The proposed aim matches the current aim',
    footprint_exceeds_bound: 'The light footprint is too large',
    beam_near_head: 'The beam would pass too close to a head',
    unreachable_target: 'The fixture cannot reach the patch',
    approach_expired: 'The approach window expired',
    walking_expired: 'The walking observation expired',
    unsupported_walking_horizon: 'The track cannot predict far enough ahead',
    invalid_walking_evidence: 'The walking observation could not be verified',
});

function decisionCode(value) {
    return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : null;
}

function floorHold(job) {
    // Older producers report a specific rejection in reason, but walking_lead covers both dark turns and light.
    return decisionCode(own(job, 'hold_code')) ?? (job?.reason === 'walking_lead' ? null : decisionCode(own(job, 'reason')));
}

const HOLD_MEASUREMENTS = [
    ['closing_m', 'Distance gained toward patch', 100, 'cm'],
    ['uncertainty_m', 'Position uncertainty', 100, 'cm'],
    ['cross_track_m', 'Distance of predicted path from patch center', 100, 'cm'],
    ['patch_radius_m', 'Patch radius', 100, 'cm'],
    ['entry_lead_s', 'Time until predicted patch entry', 1000, 'ms'],
    ['required_lead_s', 'Lead time needed', 1000, 'ms'],
    ['remaining_s', 'Settle wait remaining', 1000, 'ms'],
    ['lease_remaining_s', 'Time left on observation', 1000, 'ms'],
    ['display_delay_s', 'Time needed to show light', 1000, 'ms'],
];

/** Describe the applied walkthrough snapshot. Only playback's accepted grant establishes a drawable pool. */
export function walkingPipelineCard(spot, names = {}, cameraTooDark = false) {
    const path = own(spot, 'path_lighting');
    const job = path?.schema === 'den-path-lighting-1' && path.mode === 'virtual' ? own(path, 'fixture_job') : null;
    const reason = decisionCode(own(job, 'reason'));
    if (!reason) {
        return { state: 'off', value: 'Awaiting decision', sub: spot ? 'No walking decision reported' : 'Waiting for a spot snapshot',
            walkingDetails: [] };
    }
    const proposal = reason === 'walking_lead' && own(job, 'proposal')?.authority === 'virtual_only' ? job.proposal : null;
    const source = own(proposal, 'source_motion'), basis = own(source, 'basis');
    const input = basis === 'registered_stereo_floor_follow' ? 'Current stereo body position and direction of travel'
        : basis === 'registered_stereo_torso_approach' ? 'Registered stereo torso motion'
        : basis === 'registered_stereo_approach' ? 'Registered stereo motion' : null;
    const row = Array.isArray(spot.fixtures) && spot.fixtures.find(f => f.fixture_id === proposal?.fixture_id);
    const pool = spot.appliedFloorPool;
    const hold = floorHold(job);
    const leaseLeft = own(job.hold_details, 'lease_remaining_s');
    let state = 'idle', value = 'Floor dark';
    let settledHold = null;
    let sub = own(WALK_HOLD, hold) ?? (hold ? 'See the reported floor hold' : 'No floor hold reported');
    if (hold === 'walking_expired' && finite(leaseLeft) && leaseLeft > 0)
        sub = 'The observation expires before the floor can light';
    if (spot.stopped) sub = 'Stop is active';
    else if (spot.on === false) sub = 'Automation is off';
    else if (cameraTooDark && spot.on === true && reason === 'walking_input_not_fresh' && hold === reason)
        sub = 'The Den is too dark for the live camera to track a walker';
    else if (job.target_mode === 'follow' && pool?.center_m && row?.fixture_id === pool.fixture_id) {
        const holding = pool.tracking_state === 'holding_last_observation';
        state = 'live'; value = holding ? 'Holding last aim' : 'Following';
        sub = holding ? 'Keeping the last floor position briefly while the camera reacquires the walker'
            : pool.placement === 'nearby_clear_floor' ? 'Using the nearest clear floor beside the walking path'
            : 'Aiming the floor light from the current walking track';
    }
    else if (hold === 'walking_yields' && path.reason === 'reading_active') sub = 'Seated or reading activity has priority';
    else if (proposal?.phase === 'dark_move') {
        if (row?.reason === 'walking_lead' && row.target_basis === 'walking_floor' && row.last_move_trace_id
            && proposal.decision_id && row.move_decision_id === proposal.decision_id) {
            if (row.motion_phase === 'moving') value = 'Aiming dark';
            else if (row.motion_phase === 'settled') {
                value = 'Settled, floor dark';
                if (hold) settledHold = {reason: hold, text: sub, fixture: row.fixture_id, decision: proposal.decision_id};
            }
        }
    } else if (proposal?.phase === 'light') {
        if (row && pool?.fixture_id === row.fixture_id && finite(pool.level) && pool.level > 0 && pool.level <= 1) {
            state = 'live'; value = 'Floor granted'; sub = `Virtual floor pool at ${Math.round(pool.level * 100)}%`;
        } else if (!hold) sub = 'Light proposed, waiting for an accepted floor grant';
    }
    const details = [['Walking decision', sub], ['Coordinator reason', reason]];
    if (hold && state !== 'live') {
        details.push(['Floor hold reason', hold]);
        for (const [key, label, scale, unit] of HOLD_MEASUREMENTS) {
            const measurement = own(job.hold_details, key);
            if (finite(measurement) && Number.isSafeInteger(Math.round(measurement * scale))) {
                details.push([label, `${Math.round(measurement * scale)} ${unit}`]);
            }
        }
    }
    const pathReason = decisionCode(own(path, 'reason'));
    if (pathReason) details.push(['General path reason', pathReason]);
    if (proposal?.fixture_id && row) details.push(['Walking fixture', words(own(names, row.fixture_id), 80) || row.fixture_id]);
    if (input) {
        details.push(['Input used', input]);
        if (basis === 'registered_stereo_floor_follow') {
            const support = own(source, 'floor_support_basis');
            if (support === 'supported_ankles') details.push(['Floor position from', 'Both ankles measured in stereo']);
            if (support === 'supported_shoulders_and_track') details.push(['Floor position from', 'Stereo shoulders and the tracked position agree']);
        }
        if (basis === 'registered_stereo_floor_follow' && finite(source.heading_lead_m))
            details.push(['Requested lead along movement', `${Math.round(100 * source.heading_lead_m)} cm`]);
        if (source.torso_pair === 'hips' || source.torso_pair === 'shoulders') details.push(['Stereo joints', source.torso_pair]);
        if (finite(spot.sampled_mono) && finite(source.observed_mono) && spot.sampled_mono >= source.observed_mono)
            details.push(['Proposal source age', `${Math.round((spot.sampled_mono - source.observed_mono) * 1000)} ms`]);
    }
    return { state, value, sub, walkingDetails: details, settledHold };
}

function sameWalkingSession(before, after) {
    return before?.path_lighting?.mode === 'virtual' && after?.path_lighting?.mode === 'virtual'
        && before.path_lighting.fixture_job && after.path_lighting.fixture_job && after.epoch && after.binding
        && ['epoch', 'site', 'home', 'generation'].every(key => before[key] === after[key])
        && ['equipment_digest', 'transform_id', 'scan_revision'].every(key => before.binding?.[key] === after.binding[key]);
}

/** Keep one preceding hold while consecutive applied snapshots still describe the same room and controller. */
export function previousWalkingHold(before, after, previous) {
    if (!sameWalkingSession(before, after)) return null;
    const reason = floorHold(before.path_lighting.fixture_job), next = floorHold(after.path_lighting.fixture_job);
    if (reason === next) return previous;
    if (previous?.reason === next) previous = null;
    if (!reason) return previous;
    const prior = walkingPipelineCard(before);
    return prior.state !== 'live' && prior.walkingDetails.length ? { reason, text: prior.sub } : previous;
}

/** A walker can inspect the last reported hold after returning to the screen, even across idle updates. */
export function lastSettledWalkingHold(before, after, saved) {
    if (!sameWalkingSession(before, after) || after.appliedFloorPool) return null;
    if (before.path_lighting.fixture_job.proposal?.phase === 'dark_move') {
        saved = walkingPipelineCard(before).settledHold ?? saved;
    }
    const proposal = after.path_lighting.fixture_job.proposal;
    if (proposal) {
        const darkDecision = proposal.phase === 'light' ? proposal.dark_decision_id : proposal.decision_id;
        if (saved?.fixture !== proposal.fixture_id || saved?.decision !== darkDecision) return null;
    }
    return saved;
}

/* Who: { name, kind: household | guest | unknown, strength: strong | weak | none, score, age_s }. */
export function identityOf(track, event, sinceEventS = 0) {
    const who = own(track, 'who');
    if (who && typeof who === 'object') {
        if (who.state === 'named' && words(who.label, 40)) {
            const carried = who.basis === 'carried';
            return { name: carried ? `${words(who.label, 40)}?` : words(who.label, 40), kind: 'household', strength: carried ? 'weak' : 'strong',
                score: null, age_s: null, basis: carried ? 'carried' : 'face' };
        }
        if (who.state === 'unknown') return { name: 'Unknown', kind: 'unknown', strength: 'none', score: null, age_s: null, basis: 'face', labelable: who.labelable === true };
        return { name: 'Someone', kind: 'unconfirmed', strength: 'none', score: null, age_s: null, basis: 'none' };
    }
    const id = own(track, 'identity');
    const age = id && finite(id.at) && finite(event?.emitted_ts) ? Math.max(0, event.emitted_ts - id.at + Math.max(0, sinceEventS)) : null;
    if (id && id.kind === 'household' && words(id.label, 40) && finite(id.score)) {
        const strong = id.score >= IDENTITY_STRONG;
        return { name: strong ? words(id.label, 40) : `${words(id.label, 40)}?`, kind: 'household', strength: strong ? 'strong' : 'weak',
            score: id.score, age_s: age };
    }
    if (id && id.kind === 'guest') return { name: 'Guest', kind: 'guest', strength: 'none', score: finite(id.score) ? id.score : null, age_s: age };
    return { name: 'Someone', kind: 'unknown', strength: 'none', score: null, age_s: null };
}

/* Preserve the time-limited camera observation alongside any coordinator interpretation. */
export function cameraAnswer(track, event, sinceEventS) {
    const a = own(track, 'activity');
    if (!a || typeof a.word !== 'string' || !finite(a.at) || !finite(event?.emitted_ts)) return null;
    const since = Math.max(0, sinceEventS);
    const age = Math.max(0, event.emitted_ts - a.at + since);
    const ownLeft = finite(a.valid_for_s) && a.valid_for_s >= 0 ? a.valid_for_s - since : Infinity;
    const left = Math.min(ANSWER_S - age, ownLeft);
    if (!(left > 0)) return null;
    const facts = own(a, 'facts') || {};
    const basis = Array.isArray(a.basis) ? a.basis.filter(token => typeof token === 'string').slice(0, 6).map(token => BASIS[token] || token.replace(/_/g, ' ')) : [];
    return { word: a.word, words: Object.hasOwn(ACTIVITY, a.word) ? ACTIVITY[a.word] : 'Unclear', close_up: a.close_up === true,
        age_s: age, left_s: left, life: Math.max(0, Math.min(1, left / ANSWER_S)), at: a.at,
        object: Object.hasOwn(OBJECT, facts.held_object) ? OBJECT[facts.held_object] : null, basis,
        request_id: typeof a.request_id === 'string' ? a.request_id : null };
}

function activitySource(a) {
    if (a?.source === 'interaction_memory') {
        if (!['phone_use', 'reading'].includes(a.word) || typeof a.current_task !== 'boolean') return null;
        return a.current_task ? 'Visual evidence' : 'Last seen on this person';
    }
    if (!['computer_work', 'unclear'].includes(a?.word)) return null;
    if (a.source === 'desk_evidence') return 'Desk evidence';
    if (a.source === 'visual_evidence') return 'Visual evidence';
    return null;
}

export function answerOf(track, event, sinceEventS = 0, roomAnswer) {
    if (roomAnswer !== undefined) return roomAnswer;
    const camera = cameraAnswer(track, event, sinceEventS);
    if (!track || !Object.hasOwn(track, 'effective_activity')) return camera;
    const a = track.effective_activity;
    const source = activitySource(a);
    if (!source || !finite(event?.emitted_ts) || !finite(a.at)
        || a.at > event.emitted_ts || !finite(a.valid_for_s) || !finite(sinceEventS)) return null;
    const since = Math.max(0, sinceEventS), left = a.valid_for_s - since;
    if (left <= 0) return null;
    const age = Math.max(0, event.emitted_ts - a.at + since);
    return { word: a.word, words: ACTIVITY[a.word], source, camera,
        close_up: false, object: null, request_id: null, at: a.at, age_s: age, left_s: left, life: left / (age + left),
        basis: Array.isArray(a.basis) ? a.basis.slice(0, 6).map(text => words(text)).filter(Boolean) : [] };
}

export function latestAnswer(event, sinceEventS = 0) {
    let latest = null;
    for (const track of Array.isArray(event?.tracks) ? event.tracks : []) {
        const a = answerOf(track, event, sinceEventS);
        if (a && (!latest || a.at > latest.at)) latest = a;
    }
    if (latest) return latest;
    const desk = event?.workstation_activity;
    if (desk?.source !== 'desk_input' || desk.word !== 'computer_work' || event.perception_status !== 'fresh'
        || event.tracks?.length !== 1 || event.tracks[0]?.position_basis !== 'coast'
        || !finite(event.emitted_ts) || !finite(desk.at) || desk.at > event.emitted_ts
        || !finite(desk.valid_for_s) || desk.valid_for_s <= 0 || desk.valid_for_s > 1.5
        || !finite(sinceEventS) || sinceEventS < 0 || sinceEventS >= desk.valid_for_s) return null;
    const age = event.emitted_ts - desk.at + sinceEventS, left = desk.valid_for_s - sinceEventS;
    return { word: desk.word, words: ACTIVITY[desk.word], source: 'Desk input', at: desk.at,
        age_s: age, left_s: left, life: left / (age + left), camera: null,
        basis: ['Recent mouse or keyboard input at the desk while the camera briefly lost track'] };
}

export function answerEvidence(answer) {
    if (!answer?.basis.length) return '';
    return (answer.source ? answer.source + ' · ' : 'Qwen saw ') + answer.basis.join(' · ');
}

const roomRun = /^[A-Za-z0-9._-]{1,128}$/;
const estimators = Object.freeze({m1: 'M1 baseline', m2_temporal: 'M2 temporal', m2_targeted: 'M2 targeted'});
const unknownReason = Object.freeze({
    unmeasured_subject: 'Waiting for a measured position', no_bound_activity: 'No activity attributed yet',
    evidence_expired: 'The previous observation expired', conflicting_evidence: 'The available observations disagree',
});
export function validRoomSnapshot(value) {
    return value?.schema === 'den-room-state-1' && typeof value.run_id === 'string' && roomRun.test(value.run_id)
        && Number.isSafeInteger(value.revision) && value.revision > 0 && finite(value.as_of_mono) && value.as_of_mono >= 0
        && Array.isArray(value.people) && value.people.length <= 32
        && value.people.every(p => typeof p?.track_id === 'string' && p.track_id.length > 0 && p.track_id.length <= 256)
        && new Set(value.people.map(p => p.track_id)).size === value.people.length;
}

/* Interpret grants on the producer's clock. A cached room snapshot can arrive long after it was issued. */
export function recentActivityChanges(previous, next, history = new Map()) {
    const changes = new Map();
    if (!previous?.estimator || previous.estimator !== next?.estimator || next.run_id !== previous.run_id
        || next.revision !== previous.revision + 1 || next.geometry_revision !== previous.geometry_revision) return changes;
    for (const person of next.people) {
        const current = person.activity;
        if (!current?.current_task || current.expires_mono <= next.as_of_mono || person.position_basis !== 'measured') continue;
        const old = previous.people.find(p => p.track_id === person.track_id && p.association_revision === person.association_revision);
        if (!old || old.position_basis !== 'measured') continue;
        const entry = history.get(person.track_id);
        if (old.activity?.current_task && old.activity.expires_mono > previous.as_of_mono
            && Object.hasOwn(ACTIVITY, old.activity.word) && Object.hasOwn(ACTIVITY, current.word)
            && old.activity.word !== current.word) {
            const action = ['other','hobby'].includes(old.activity.word) && words(old.activity.visible_action, 160);
            changes.set(person.track_id, {from: action || ACTIVITY[old.activity.word], until: next.as_of_mono + 30});
        } else if (entry && entry.until > next.as_of_mono) changes.set(person.track_id, entry);
    }
    return changes;
}

export function roomSnapshotView(value, nowMono, changes = new Map()) {
    const view = { id: null, frame: null, occupancy: 'unknown', people: [], groups: [], workstation: null };
    if (!validRoomSnapshot(value)) return view;
    view.id = { run_id: value.run_id, revision: value.revision };
    if (Object.hasOwn(estimators, value.estimator)) {
        view.id.estimator = value.estimator;
        view.estimator = estimators[value.estimator];
    }
    if (!finite(nowMono) || nowMono < value.as_of_mono) return view;
    if (finite(value.frame?.capture_mono) && value.frame.capture_mono <= value.as_of_mono
        && nowMono - value.frame.capture_mono < 1.5) view.frame = value.frame;
    if (finite(value.occupancy_expires_mono) && nowMono < value.occupancy_expires_mono
        && ['occupied', 'vacant'].includes(value.occupancy)) view.occupancy = value.occupancy;
    const activity = a => {
        if (!a || !Object.hasOwn(ACTIVITY, a.word) || !finite(a.observed_mono) || a.observed_mono < 0
            || a.observed_mono > value.as_of_mono || !finite(a.expires_mono) || nowMono >= a.expires_mono) return null;
        const age = nowMono - a.observed_mono, left = a.expires_mono - nowMono;
        const sources = { desk_input: 'Desk input', desk_evidence: 'Desk evidence', raw_vision: 'Qwen vision',
            qwen_targeted: 'Qwen targeted view', qwen_ordinary: 'Qwen room view',
            visual_evidence: 'Visual evidence', interaction_memory: a.current_task ? 'Visual evidence' : 'Last seen on this person' };
        const visible = words(a.visible_action, 160);
        const inferred = visible && ['other', 'hobby'].includes(a.word) ? visible : ACTIVITY[a.word];
        const remembered = view.id.estimator?.startsWith('m2_') && a.current_task === false;
        return { word: a.word, words: remembered ? 'Last seen · ' + inferred : inferred, visible,
            source: Object.hasOwn(sources, a.source) ? sources[a.source] : 'Room estimator',
            at: a.at, age_s: age, left_s: left, life: left / (age + left), camera: null,
            basis: Array.isArray(a.basis) ? a.basis.slice(0, 6).map(text => Object.hasOwn(BASIS, text)
                ? BASIS[text] : words(text).replaceAll('_', ' ')).filter(Boolean) : [] };
    };
    for (const p of value.people) {
        const located = finite(p.observed_mono) && p.observed_mono <= value.as_of_mono
            && finite(p.expires_mono) && nowMono < p.expires_mono;
        view.people.push({ track_id: p.track_id, association_revision: p.association_revision,
            position: located && ['measured', 'predicted'].includes(p.position_basis) ? p.position_basis : 'unknown',
            zone: located ? words(p.zone, 48) || null : null, activity: activity(p.activity),
            changedFrom: changes.get(p.track_id)?.until > nowMono ? changes.get(p.track_id).from : null,
            whyUnknown: Object.hasOwn(unknownReason, p.unknown_reason) ? unknownReason[p.unknown_reason] : null });
    }
    for (const group of Array.isArray(value.groups) ? value.groups.slice(0, 16) : []) {
        if (!finite(group?.observed_mono) || group.observed_mono < 0 || group.observed_mono > value.as_of_mono
            || !finite(group.expires_mono) || group.expires_mono <= nowMono || !Array.isArray(group.members)
            || group.members.length < 2 || group.members.length > view.people.length) continue;
        const people = group.members.map(m => view.people.find(p => p.position === 'measured'
            && Number.isSafeInteger(m?.association_revision) && m.association_revision === p.association_revision
            && m.track_id === p.track_id));
        const action = words(group.visible_action, 160);
        if (action && people.every(Boolean) && new Set(people).size === people.length)
            view.groups.push({ action, people, uncertainty: words(group.uncertainty, 64) });
    }
    view.workstation = activity(value.workstation_activity);
    return view;
}

/* The house line: what the spot is doing for this track, from the applied spot snapshot (home-den-spot-playback's
 * current()), or null. names: fixture id -> display name. */
export function houseOf(track, spot, names = {}) {
    const subject = spot?.subject;
    if (!subject || subject.track_id !== track?.track_id) return null;
    if (track.camera_epoch != null && subject.camera_epoch != null && subject.camera_epoch !== track.camera_epoch) return null;
    if (track.association_revision != null && subject.association_revision != null && subject.association_revision !== track.association_revision) return null;
    const rows = Array.isArray(spot.fixtures) ? spot.fixtures : Object.entries(spot.fixtures || {}).map(([fixture_id, row]) => ({ fixture_id, ...row }));
    const lit = rows.find(row => row.on === true && finite(row.level) && row.level > 0);
    const aimed = lit || rows.find(row => Array.isArray(row.target_m) && (row.reason === 'pre_aim' || row.reason === 'task'));
    if (spot.stopped) return { words: 'Stop is holding the spots', dark: true, level: null, cct_k: null, fixture_id: null, request_id: null };
    if (!aimed) return null;
    const name = words(names[aimed.fixture_id], 40) || 'Spot';
    const change = lit && Object.hasOwn(FADE, lit.fade?.purpose) ? FADE[lit.fade.purpose] : null;
    if (lit) return { words: `${name} · ${change || REASON[lit.reason] || 'lit'}`, dark: false, level: lit.level, cct_k: finite(lit.cct_k) ? lit.cct_k : null,
        fixture_id: lit.fixture_id, request_id: typeof subject.request_id === 'string' ? subject.request_id : null, moving: lit.motion_phase === 'moving' };
    return { words: `${name} aimed, dark`, dark: true, level: 0, cct_k: null, fixture_id: aimed.fixture_id, request_id: null, moving: aimed.motion_phase === 'moving' };
}

/* Everything the caption shows for one track of one people event.
 * sinceEventS: seconds since this page received the event. spot: the applied snapshot or null. */
export function captionFor({ event, track, sinceEventS = 0, spot = null, names = {}, roomAnswer }) {
    const tracks = Array.isArray(event?.tracks) ? event.tracks : [];
    const answer = answerOf(track, event, sinceEventS, roomAnswer);
    const seated = typeof own(track, 'seated') === 'boolean' ? track.seated : null;
    const asked = seated != null ? seated : !!answer || tracks.length === 1;
    const qwen = own(event?.health, 'qwen') || null;
    let line;
    if (answer) line = { kind: 'answer', words: answer.words, detail: answer.source || `${Math.round(answer.age_s)} s`, life: answer.life };
    else if (!asked) {
        const posture = POSTURE[own(track, 'posture')];
        line = { kind: 'posture', words: posture || (track?.state === 'coasting' ? 'Leaving view' : 'Not seated'), detail: '', life: null };
    } else line = qwenStatus(qwen, event, sinceEventS);
    return { track_id: track?.track_id ?? null, identity: identityOf(track, event, sinceEventS), asked, answer, line,
        house: houseOf(track, spot, names), near: typeof track?.near === 'string' ? words(track.near, 160) : null,
        coasting: track?.state === 'coasting', heading: finite(track?.heading_deg) ? track.heading_deg : null };
}

/* What Qwen is doing when there's no answer to show. */
export function qwenStatus(qwen, event, sinceEventS = 0) {
    if (!qwen || typeof qwen !== 'object') return { kind: 'status', words: '', detail: '', life: 0 };
    const since = Math.max(0, sinceEventS);
    const outcome = own(qwen, 'last_outcome');
    if (outcome && Object.hasOwn(OUTCOME, outcome.kind) && finite(outcome.at) && finite(event?.emitted_ts)
        && event.emitted_ts - outcome.at + since < ANSWER_S && outcome.kind !== 'failed')
        return { kind: 'status', words: OUTCOME[outcome.kind], detail: '', life: 0 };
    const replied = finite(qwen.last_reply_at) && finite(event?.emitted_ts) ? Math.max(0, event.emitted_ts - qwen.last_reply_at + since) : null;
    const detail = replied == null ? '' : replied < 1 ? 'replied just now' : `replied ${Math.round(replied)} s ago`;
    if (qwen.state === 'asking') return { kind: 'status', words: finite(own(qwen, 'inflight_since')) ? 'Asking Qwen…' : 'Waiting for Qwen', detail, life: 0,
        asking: finite(own(qwen, 'inflight_since')) };
    if (qwen.state === 'unavailable') return { kind: 'status', words: `Qwen unavailable${words(qwen.why) ? ` · ${words(qwen.why)}` : ''}`, detail, life: 0 };
    return { kind: 'status', words: `Qwen off${words(qwen.why) ? ` · ${words(qwen.why)}` : ''}`, detail: '', life: 0 };
}

/* 0 overview, 1 room, 2 close: how much the caption says at this zoom (the System labels' detail steps). */
export function detailFor(zoomT) { return zoomT < 0.35 ? 2 : zoomT < 0.8 ? 1 : 0; }
