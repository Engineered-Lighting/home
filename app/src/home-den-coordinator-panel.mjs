/* The den's lighting coordinator in Home: a section of the live den view's chip (home-den-live-view.mjs).
 *
 * It reads den-live's coordinator state (window.HomeDenLive.coordinator, from the gateway) every 2 s while the den's
 * view shows, and puts it in words: on or off, the situation, why each spot does what it does and which fixtures it
 * refused, the bulb plan, and what it has learned.
 * Signed in, it also has the switch, the desk test, Clear and the settings. Each is one POST through the gateway, with
 * the gateway's CSRF header (web-gateway/den-live-route.mjs). Look-only shows the same state with no buttons, and
 * sends nothing but its GET.
 * When den-live runs no coordinator (its route answers 404 or 501), the section stays hidden and asks again every 30 s.
 * Everything den-live says is written with textContent. */

import { ROOM_BULBS, completedJudgment, completedTime, createLightInspector, lightDecision } from './home-den-light-decision.mjs';
import { createFixtureEffects } from './home-den-fixture-effects.mjs';
import { createScenePolicy } from './home-den-scene-policy.mjs';
import { createInstalledControls } from './home-den-installed-control.mjs';
export { lightDecision } from './home-den-light-decision.mjs';
import { hueSocketMap } from './home-den-hue-map.mjs';
import { createReadingMap } from './home-den-reading-map.mjs';
import { createSofaBrightness } from './home-den-sofa-brightness.mjs';

export const POLL_MS = 2000;
export const ABSENT_POLL_MS = 30000;
const POLL_TIMEOUT_MS = 2 * POLL_MS;
export const CSRF_HEADER = 'X-Home-Den-Live-CSRF';
const CLEAR_ARM_MS = 4000;

const ACTIVITY = {
    gaming: 'Gaming', task: 'A close-up task', sitting: 'Sitting', present: 'Someone is here', vacant: 'Nobody is here',
    unknown: 'Not sure yet',
};
const REASON = {
    in_front_of_reader: 'in front of you', beam_through_head: 'its beam would cross a head', too_far: 'too far away',
    out_of_range: "can't turn that far", no_registered_position: 'not placed yet', paused: 'paused',
    no_head: "can't see the head", no_facing: "can't tell which way you face", behind_the_piece: 'behind the artwork',
    through_a_seated_head: 'its beam would cross a seated head', no_target: 'nothing to aim at',
    no_fixture: 'no fixture can reach', no_free_fixture: 'no free fixture',
};
const ACTUATION = {
    shadow: 'Watching only: nothing moves while it is off or a Stop holds',
    virtual: 'Moving the virtual spots in Home',
    live: 'Moving the real fixtures',
};

/* The settings, as den-live's coordinator names them, with words and kinds. Any other setting den-live reports is
 * shown with its own name, so a new one is never hidden. */
export const SETTINGS = [
    { key: 'move_style', label: 'While a spot moves', kind: 'choice', options: [['lit', 'stays lit'], ['dim', 'dims'], ['dark', 'goes dark']] },
    { key: 'move_dim_level', label: 'Dim to, while moving (0–1)', kind: 'number', step: 0.05, max: 1 },
    { key: 'fade_in_s', label: 'Fade in (s)', kind: 'number', step: 0.1 },
    { key: 'fade_out_s', label: 'Fade out (s)', kind: 'number', step: 0.1 },
    { key: 'shift_m', label: 'Follow a shift of at least (m)', kind: 'number', step: 0.01 },
    { key: 'shift_hold_s', label: 'once it has held for (s)', kind: 'number', step: 0.1 },
    { key: 'phone_patience_s', label: 'Phone patience (s)', kind: 'number', step: 1 },
    { key: 'pre_aim', label: 'Point a dark spot at you ahead of time', kind: 'flag' },
    { key: 'accent_level', label: 'Artwork light (0–1)', kind: 'number', step: 0.05, max: 1 },
    { key: 'follow_walkers', label: 'Follow people walking', kind: 'flag' },
];

const words = value => String(value ?? '').replace(/_/g, ' ');
export const lightName = entity => words(String(entity || '').replace(/^light\./, ''));
export const percent = brightness => Number.isFinite(brightness) ? `${Math.round(Math.max(0, Math.min(255, brightness)) / 2.55)}%` : '';

export function situationWords(situation) {
    const key = typeof situation === 'string' ? situation : situation?.key;
    const [act, part] = String(key || '').split('/');
    if (!act) return 'No decision yet';
    const people = Number.isFinite(situation?.people) && situation.people > 1 ? ` · ${situation.people} people` : '';
    return `${ACTIVITY[act] || words(act)}${part ? `, ${words(part)}` : ''}${people}`;
}

export function reasonWords(reason) {
    const raw = String(reason || '');
    return REASON[raw] || (raw.startsWith('pan_tilt_infeasible') ? "can't turn that far" : words(raw) || 'no reason given');
}

function jobWords(job, level) {
    const at = Number.isFinite(level) && level > 0 ? `, at ${Math.round(level * 100)}%` : '';
    if (!job) return 'rests';
    if (job.kind === 'task') return `lights the close-up task${at}`;
    if (job.kind === 'pre_aim') return 'points at you, dark, ready';
    if (job.kind === 'accent') return `lights ${words(job.who)}${at}`;
    return `${words(job.kind)}${at}`;
}

/* "Why", from the latest Decision: each spot's job, then each fixture it refused and why, in words. */
export function whyLines(decision) {
    if (!decision || typeof decision !== 'object') return ['No decision yet'];
    const lines = [];
    if (ACTUATION[decision.actuation]) lines.push(ACTUATION[decision.actuation]);
    const spots = decision.spots && typeof decision.spots === 'object' ? decision.spots : {};
    for (const [fixture, spot] of Object.entries(spots).sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(`${fixture} ${jobWords(spot?.job, spot?.level)}`);
    }
    if (!Object.keys(spots).length) lines.push('No change to the spots');
    const refused = new Set();
    for (const note of Array.isArray(decision.notes) ? decision.notes : []) {
        if (!note || typeof note !== 'object') continue;
        refused.add(note.fixture ? `${note.fixture} not used: ${reasonWords(note.reason)}` : `No spot: ${reasonWords(note.reason)}`);
    }
    return [...lines, ...[...refused].sort()];
}

function sceneWords(scene) {
    if (!scene || typeof scene !== 'object') return '';
    if (scene.on === false) return 'off';
    return [percent(scene.brightness), Number.isFinite(scene.kelvin) ? `${Math.round(scene.kelvin)} K` : ''].filter(Boolean).join(' · ') || 'on';
}

/* The bulb plan den-live last sent den_lighting. An empty one hands every bulb back to den_lighting's own rules. */
export function planLines(plan) {
    const scenes = plan?.data?.scenes;
    if (!plan || !scenes || typeof scenes !== 'object') return ['No plan sent yet'];
    const lights = Object.entries(scenes).sort(([a], [b]) => a.localeCompare(b));
    if (!lights.length) return ["None: the bulbs follow den_lighting's own rules"];
    return lights.map(([light, scene]) => `${lightName(light)}: ${sceneWords(scene)}`);
}

const WALL_ACTIONS = {
    on: 'Single up', off: 'Single down', full: 'Double up', evening: 'Double down',
    hold_up: 'Held upper paddle', hold_down: 'Held lower paddle',
    release_up: 'Released upper paddle', release_down: 'Released lower paddle',
};
const BULB_COMMANDS = {
    turn_on: 'On command', turn_off: 'Off command', move_up: 'Brighten command', move_down: 'Dim command',
    stop: 'Fade stop command', dispatch_failed: 'Command failed',
};
const PHYSICAL_SOURCES = { wall_paddle: 'wall switch', den_lighting: 'den controller', coordinator_plan: 'bulb plan' };

function roomBulbs(ids) {
    const bulbs = Array.isArray(ids) ? [...new Set(ids)].filter(id => Object.hasOwn(ROOM_BULBS, id)) : [];
    return bulbs.length === 4 ? 'all four bulbs' : bulbs.map(id => ROOM_BULBS[id]).join(', ');
}

function ageWords(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    if (seconds < 2) return 'just now';
    return seconds < 60 ? `${Math.floor(seconds)} s ago` : `${Math.floor(seconds / 60)} min ago`;
}

function freshPhysical(physical, reachable, elapsed) {
    return reachable && physical?.fresh === true && Number.isFinite(physical.age_s) && physical.age_s >= 0
        && Number.isFinite(elapsed) && elapsed >= 0 && physical.age_s + elapsed < 15;
}

export function denOccupancy(physical, { reachable = true, elapsed = 0 } = {}) {
    if (!freshPhysical(physical, reachable, elapsed)
        || physical.occupancy_source !== 'binary_sensor.inovelli_vzm32_sn_occupancy') return 'unknown';
    return physical.occupancy === 'on' ? 'occupied' : physical.occupancy === 'off' ? 'vacant' : 'unknown';
}

export function presenceProSignal(physical, { reachable = true, elapsed = 0, wallNow = Date.now() / 1000 } = {}) {
    const radar = physical?.presence_pro;
    if (radar?.source !== 'everything_presence_pro') return null;
    const age = wallNow - radar.observed_at;
    if (!freshPhysical(physical, reachable, elapsed) || radar.status !== 'available'
        || !Number.isFinite(radar.observed_at) || age < -2 || age >= 15) return { state: 'unavailable' };
    const raw = radar.active_target_count, exact = radar.active_slots_complete === true;
    const count = Number.isInteger(raw) && raw >= (exact ? 0 : 1) && raw <= 3 ? raw : null;
    const positive = [radar.occupancy, radar.static_presence, radar.tracking_presence].includes(true) || count > 0;
    return { state: positive ? 'occupied' : radar.occupancy === false ? 'clear' : 'unknown', count, exact, age };
}

export function presenceProRows(physical, { reachable = true, elapsed = 0, wallNow = Date.now() / 1000, previous = null } = {}) {
    const radar = physical?.presence_pro;
    const signal = presenceProSignal(physical, { reachable, elapsed, wallNow });
    if (!signal) return [];
    if (signal.state === 'unavailable') return [['Everything Presence Pro', 'Readings unavailable']];
    const state = value => value === true ? 'Detected' : value === false ? 'Clear' : 'Unknown';
    const rows = [['Everything Presence Pro', state(radar.occupancy)], ['Static presence', state(radar.static_presence)],
        ['Tracking presence', state(radar.tracking_presence)]];
    const { age, count, exact } = signal;
    if (count !== null) {
        rows.push(['Active radar targets', (exact ? '' : 'At least ') + count]);
    }
    if (radar.coordinate_frame === 'sensor' && Array.isArray(radar.targets) && radar.targets.length <= 3) {
        const seen = new Set();
        for (const t of radar.targets) {
            if (!t || ![1, 2, 3].includes(t.slot) || seen.has(t.slot) || !Number.isSafeInteger(t.x_mm)
                || !Number.isSafeInteger(t.y_mm) || Math.abs(t.x_mm) > 6000 || Math.abs(t.y_mm) > 6000) continue;
            seen.add(t.slot);
            const x = Math.abs(t.x_mm / 1000).toFixed(2), y = (t.y_mm / 1000).toFixed(2);
            const changes = [];
            for (const [axis, at] of [['X', t.x_updated_at], ['Y', t.y_updated_at]]) {
                if (Number.isFinite(at) && at > 0 && at <= wallNow) changes.push(`${axis} changed ${Math.round(wallNow - at)} s ago`);
            }
            rows.push([`Radar target ${t.slot}`, [`${x} m ${t.x_mm < 0 ? 'left' : 'right'} · ${y} m forward of sensor`, ...changes].join(' · ')]);
        }
        if (Number.isInteger(count) && count > seen.size && count <= 3) {
            rows.push(['Positions available', `${seen.size} of ${exact ? '' : 'at least '}${count} active targets`]);
        }
        if (radar.targets_complete === false && previous?.source === radar.source && previous.status === 'available'
            && previous.coordinate_frame === 'sensor' && previous.observed_at < radar.observed_at
            && wallNow - previous.observed_at < 15 && Array.isArray(previous.targets)) {
            for (const t of previous.targets) {
                if (!t || seen.has(t.slot) || ![1, 2, 3].includes(t.slot)
                    || !Number.isSafeInteger(t.x_mm) || !Number.isSafeInteger(t.y_mm)
                    || Math.abs(t.x_mm) > 6000 || Math.abs(t.y_mm) > 6000) continue;
                rows.push([`Last read for slot ${t.slot}`, `X ${t.x_mm} mm · Y ${t.y_mm} mm at sensor · HA read ${Math.round(wallNow - previous.observed_at)} s ago`]);
            }
        }
    }
    if (radar.targets_complete === false) rows.push(['Target readings', 'Some slots unavailable']);
    rows.push(['Home Assistant read', `${Math.round(Math.max(0, age))} s ago`]);
    return rows;
}

// This is reported physical state. The virtual spotlight controls below
// belong to den-live and never participate in these observations.
export function physicalLightingLines(physical, { reachable = true, elapsed = 0, previousRadar = null } = {}) {
    if (!physical || typeof physical !== 'object') return [];
    const age = Number.isFinite(physical.age_s) ? physical.age_s + elapsed : null;
    if (!freshPhysical(physical, reachable, elapsed)) {
        return [age === null ? 'Home Assistant status unavailable' : `Status unavailable · Last update ${ageWords(age)}`];
    }
    const occupancy = denOccupancy(physical, { reachable, elapsed });
    const presence = occupancy === 'occupied' ? 'Occupied' : occupancy === 'vacant' ? 'Vacant' : null;
    const lines = [presence ? `${presence} · Inovelli mmWave` : 'Presence unavailable'];
    for (const [label, value] of presenceProRows(physical, { reachable, elapsed, previous: previousRadar })) lines.push(`${label} · ${value}`);
    let automatic = physical.automatic === true ? 'Automatic lighting on'
        : physical.automatic === false ? 'Automatic lighting off' : 'Automatic lighting status unavailable';
    if (physical.automatic === true && Number.isFinite(physical.vacancy_seconds) && physical.vacancy_seconds > 0) {
        const seconds = physical.vacancy_seconds;
        automatic += ` · ${seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`} vacancy delay`;
    }
    lines.push(automatic);
    if (physical.overlay_enabled === true) lines.push('External bulb plans enabled');
    const held = roomBulbs(physical.held_lights);
    if (held) lines.push(`Manual hold · ${held}`);
    else if (physical.hold_count === 0) lines.push('No manual holds');
    else if (Number.isInteger(physical.hold_count) && physical.hold_count > 0) {
        lines.push(`Manual hold · ${physical.hold_count} ${physical.hold_count === 1 ? 'bulb' : 'bulbs'}`);
    }
    const recent = record => record && Number.isFinite(record.age_s) && record.age_s >= 0 && record.age_s + elapsed <= 300;
    const wall = physical.last_paddle;
    if (recent(wall) && Object.hasOwn(WALL_ACTIONS, wall.action)) {
        lines.push(`Last wall action · ${WALL_ACTIONS[wall.action]} · ${ageWords(wall.age_s + elapsed)}`);
    } else lines.push('No recent wall action reported');
    const output = physical.last_output;
    if (recent(output)) {
        const readback = output.action === 'level_readback';
        const level = Number.isInteger(output.brightness) && output.brightness >= 0 && output.brightness <= 254;
        const reported = output.on === false ? 'off' : level ? percent(output.brightness) : output.on === true ? 'on' : '';
        const label = readback ? (reported ? `Bulb reported ${reported}` : 'Bulb readback')
            : Object.hasOwn(BULB_COMMANDS, output.action) && BULB_COMMANDS[output.action];
        const source = Object.hasOwn(PHYSICAL_SOURCES, output.source) && PHYSICAL_SOURCES[output.source];
        const requested = output.action === 'turn_on' && level && `${percent(output.brightness)} requested`;
        if (label) lines.push([label, requested, roomBulbs(output.entity_ids), source, ageWords(output.age_s + elapsed)]
            .filter(Boolean).join(' · '));
    } else lines.push('No recent bulb output reported');
    return lines;
}

const changes = n => `${n} ${n === 1 ? 'change' : 'changes'}`;
/* What it learned: per situation and light, the scene and how many of your changes it rests on. A situation's spot and
 * room are the virtual lights' (learnedFromYouLines), never bulbs. */
const VIRTUAL_LEARNED = new Set(['spot', 'room']);
export function learnedLines(learned) {
    const lines = [];
    for (const [key, lights] of Object.entries(learned && typeof learned === 'object' ? learned : {}).sort(([a], [b]) => a.localeCompare(b))) {
        for (const [light, row] of Object.entries(lights && typeof lights === 'object' ? lights : {}).filter(([name]) => !VIRTUAL_LEARNED.has(name))
            .sort(([a], [b]) => a.localeCompare(b))) {
            const n = Number.isFinite(row?.n) ? row.n : 0;
            lines.push(`${situationWords(key)} · ${lightName(light)}: ${sceneWords(row)} (${changes(n)})`);
        }
    }
    return lines.length ? lines : ['Nothing yet'];
}

/* What the virtual spot and the room glow learned from your hand (den-live's learned_from_you, den-manual-1):
 * lux_scale is the light against the coordinator's own choice, offset_m metres from the page ([x, y, z], or null). */
function spotLearnedWords(spot) {
    if (spot.off === true) return 'spot off';
    const offset = Array.isArray(spot.offset_m) ? Math.hypot(...spot.offset_m.filter(Number.isFinite))
        : Number.isFinite(spot.offset_m) ? Math.abs(spot.offset_m) : 0;
    const parts = [];
    if (offset >= .005) parts.push(`aimed ${Math.round(offset * 100)} cm off the page`);
    if (Number.isFinite(spot.lux_scale) && Math.abs(spot.lux_scale - 1) >= .005)
        parts.push(`${Math.round(Math.abs(spot.lux_scale - 1) * 100)}% ${spot.lux_scale > 1 ? 'brighter' : 'dimmer'}`);
    return `spot ${parts.join(', ') || 'as it chose'}`;
}
function roomLearnedWords(room) {
    return `room glow ${[percent(Number.isFinite(room.level) ? room.level * 255 : null), Number.isFinite(room.cct_k) ? `${Math.round(room.cct_k)} K` : '']
        .filter(Boolean).join(' · ') || 'as it chose'}`;
}
/* "Reading, evening: spot aimed 6 cm off the page, 20% dimmer; room glow 30% · 2700 K. Learned from you (3 changes)". */
export function learnedFromYouLines(fromYou) {
    const lines = [];
    for (const [key, rows] of Object.entries(fromYou && typeof fromYou === 'object' ? fromYou : {}).sort(([a], [b]) => a.localeCompare(b))) {
        const parts = [['spot', spotLearnedWords], ['room', roomLearnedWords]].filter(([name]) => rows?.[name] && typeof rows[name] === 'object');
        if (!parts.length) continue;
        const n = parts.reduce((sum, [name]) => sum + (Number.isFinite(rows[name].n) ? rows[name].n : 0), 0);
        lines.push(`${situationWords(key)}: ${parts.map(([name, words]) => words(rows[name])).join('; ')}. Learned from you (${changes(n)})`);
    }
    return lines;
}
/* The Learned list: the bulbs' lines, then what the virtual lights learned from your hand: from learned_from_you, or
 * from the spot and room den-live also keeps in each situation of learned. */
export function allLearnedLines(state) {
    const source = state?.learned_from_you && typeof state.learned_from_you === 'object' ? state.learned_from_you : state?.learned;
    const fromYou = learnedFromYouLines(source), bulbs = learnedLines(state?.learned);
    return fromYou.length && bulbs[0] === 'Nothing yet' ? fromYou : [...bulbs, ...fromYou];
}

export function summaryWords(state, virtualSpots = false) {
    if (!state) return 'Lighting coordinator';
    if (state.physical_lighting) {
        const source = virtualSpots ? 'Coordinator' : 'Den Live';
        return `Den lighting · ${source} ${state.on ? 'on' : 'off'}${state.stopped ? ' · Stop holds' : ''} · ${situationWords(state.situation)}`;
    }
    return `Lighting coordinator · ${state.on ? 'On' : 'Off'}${state.stopped ? ' · Stop holds' : ''} · ${situationWords(state.situation)}`;
}

/* The fixtures a person holds (home-den-spot-playback.mjs handHolds), in plain words: "You're in control of Desk spot ·
 * the coordinator will learn from this", or '' with none. The second half only while den-live takes the change. */
export function manualWords(holds) {
    if (!holds?.length) return '';
    const names = holds.map(hold => hold.label || hold.fixture_id);
    const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
    if (holds.some(hold => hold.resuming)) return `You're in control of ${list} · waiting for Resume`;
    if (holds.some(hold => hold.resume_error)) return `You're in control of ${list} · Resume failed. Try Resume again`;
    const learning = holds.some(hold => hold.learning === 'pending' || hold.learning === 'recorded');
    return `You're in control of ${list}${learning ? ' · the coordinator will learn from this' : ''}`;
}

/* A held spot whose beam crosses a head (den-live's hand.warning). den-live never cuts a held spot: Home only says so. */
const BEAM_WARNING = { beam_through_head: 'crosses your eyes', beam_through_another_head: "crosses someone's head" };
export function handWarningWords(holds) {
    return (holds || []).filter(hold => hold.warning).map(hold =>
        `${hold.label || hold.fixture_id}'s beam ${BEAM_WARNING[hold.warning] || words(hold.warning)}`).join(' · ');
}

/* The settings den-live changed, as a POST body: only the ones that differ from what it has. */
export function changedSettings(current, form) {
    const out = {};
    for (const [key, value] of Object.entries(form)) {
        if (!(key in (current || {}))) continue;
        if (current[key] !== value) out[key] = value;
    }
    return out;
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}
function fillList(list, lines) {
    const now = [...list.children].map(node => node.textContent);
    if (now.length === lines.length && now.every((text, i) => text === lines[i])) return;
    list.replaceChildren(...lines.map(line => element('li', '', line)));
}
function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

const COMFORT = { too_bright: 'Too bright', too_dim: 'Too dim', too_cool: 'Too cool', too_warm: 'Too warm',
    comfortable: 'Comfortable', uncomfortable: 'Uncomfortable', missed_change: 'Wanted a change',
    glare: 'Glare', wrong_bulb: 'Wrong bulb' };
const RATING_TARGETS = { sofa: 'Sofa lights', room: 'Whole room', 'light.den_front_left': 'Front left',
    'light.front_right': 'Front right', 'light.den_rear_left': 'Rear left', 'light.den_rear_right': 'Rear right' };
const OUTCOME = { applied: 'Bulbs confirmed', kept: 'Current scene retained', held: 'Wall hold active',
    released: 'Home Assistant in control', failed: 'Change failed', refused: 'Change refused',
    unknown: 'Physical result unconfirmed', accepted: 'Accepted by Home Assistant',
    lost_ownership: 'Home Assistant took back control', expired: 'The proposal expired' };

export function judgmentLines(judgment) {
    if (!judgment || judgment.mode === 'off' || judgment.status === 'disabled') return [];
    const action = judgment.decision === 'keep' ? 'Keep the current light'
        : judgment.decision === 'adjust' ? 'Adjust the light' : '';
    const lines = [action && (judgment.mode === 'shadow' ? 'Shadow proposal · ' : 'Proposal · ') + action,
        typeof judgment.reason === 'string' && judgment.reason.slice(0, 400)].filter(Boolean);
    for (const target of (Array.isArray(judgment.targets) ? judgment.targets.slice(0, 4) : [])) {
        if (target && typeof target.area === 'string' && typeof target.on === 'boolean')
            lines.push(`Proposed ${words(target.area)} · ${sceneWords(target)}`);
    }
    if (action && typeof judgment.focus === 'string' && judgment.focus !== 'keep') {
        lines.push(judgment.focus === 'off' ? 'Proposed spotlight release' : 'Proposed spotlight on ' + words(judgment.focus));
    }
    const spot = judgment.spotlight;
    if (spot && typeof spot.status === 'string')
        lines.push('Spotlight · ' + (typeof spot.surface === 'string' ? words(spot.surface) + ' · ' : '') + words(spot.status));
    if (Array.isArray(judgment.evidence) && judgment.evidence.length)
        lines.push('Based on ' + judgment.evidence.filter(v => typeof v === 'string').slice(0, 6).map(words).join(', '));
    const receipt = judgment.receipt;
    const local = judgment.local_reading;
    if (local) {
        const activity = local.activity_source === 'owner_report' ? 'You reported reading on the sofa'
            : local.activity_source === 'vision' ? 'Reading inferred from the camera' : 'Reading uncertain';
        lines.push(activity + ' · ' + words(local.location) + ' · ' + words(local.status));
        for (const [entity, mount] of Object.entries(local.sockets || {})) {
            if (!Object.hasOwn(RATING_TARGETS, entity)) continue;
            const target = (judgment.targets || []).find(t => local.areas?.[t.area]?.includes(entity));
            const before = local.before?.[entity];
            const confirmed = receipt?.decision_id === judgment.decision_id && receipt.confirmed_entities?.[entity];
            const socket = String(mount).match(/^victoria-den-(?:proposed-fixture|mount)-(\d+)(?:-virtual-fixture)?$/)?.[1] || mount;
            const details = [`Socket ${socket} · ${RATING_TARGETS[entity]}`, before && `was ${sceneWords(before)}`,
                target ? `requested ${sceneWords(target)}` : 'keep', target && (confirmed
                    ? `confirmed ${sceneWords(confirmed)}` : 'unconfirmed')];
            lines.push(details.filter(Boolean).join(' · '));
        }
    }
    const outcome = typeof receipt === 'string' ? receipt
        : receipt?.decision_id === judgment.decision_id ? receipt?.status : null;
    if (OUTCOME[outcome]) lines.push((judgment.spotlight ? 'Bulbs · ' : '') + OUTCOME[outcome]);
    else if (action && judgment.mode === 'live') lines.push('Physical result unconfirmed');
    if (receipt?.decision_id === judgment.decision_id && Number.isInteger(receipt?.confirmed_count)
        && receipt.confirmed_count > 0 && receipt.confirmed_count <= 4)
        lines.push(`Confirmed by ${receipt.confirmed_count} ${receipt.confirmed_count === 1 ? 'bulb' : 'bulbs'}`);
    if (judgment.audit_dropped || judgment.trial_problem) lines.push('Trial records may be incomplete');
    const comparison = judgment.jev_shadow;
    if (comparison?.state === 'completed' && comparison.decision_id === judgment.decision_id
        && Number.isFinite(comparison.scores?.hold)) {
        lines.push(`Jev comparison · keeping the current light scored ${Math.round(comparison.scores.hold * 100)} out of 100`);
    }
    return lines;
}

export function trialLines(trial) {
    if (!trial?.modes) return [];
    const lines = [`${trial.visits} occupied visits in ${trial.history_days} days · ${trial.review_due ? 'ready for review' : 'review at 20 visits'}`];
    for (const [mode, row] of Object.entries(trial.modes)) {
        if (!row.visits) continue;
        const coverage = ['keep', 'adjust'].map(key => {
            const sample = row.coverage?.[key] || { rated: 0, unrated: 0 };
            return `${sample.rated}/${sample.rated + sample.unrated} ${key === 'keep' ? 'holds' : 'adjustments'} rated`;
        }).join(' · ');
        const rate = row.corrections_per_hour == null ? 'occupied time unavailable' : `${row.corrections_per_hour}/occupied h`;
        lines.push(`${words(mode)} · ${row.visits} visits · ${coverage}`,
            `${row.corrections} paddle corrections (${rate}) in ${row.visits_with_corrections} visits · ${row.repeat_corrections} repeats after learning`,
            `${row.reversals_within_2m} reversals in ${row.pairs_with_readbacks} comparable pairs · ${row.unconfirmed} unconfirmed results`);
        const ratings = Object.entries(row.labels || {}).map(([k, n]) => `${COMFORT[k] || words(k)} ${n}`);
        if (ratings.length) lines.push(ratings.join(' · '));
    }
    return lines;
}

function contextFields(activity = '', area = '') {
    const fields = element('div');
    function field(name, value, limit) {
        const label = element('label', '', name + ' ');
        const input = element('input'); input.type = 'text'; input.maxLength = limit; input.value = value;
        label.append(input); fields.append(label);
        return input;
    }
    const task = field('What I was doing', activity, 100), place = field('Where', area, 64);
    return { fields, task, place, read() {
        const activity = task.value.trim(), area = place.value.trim();
        return activity && area ? { activity, area } : null;
    } };
}

function householdTrial({ url, fetchImpl, post, current }) {
    const root = element('details', 'home-den-live-coordinator-feedback');
    root.append(element('summary', '', 'Household feedback and trial'));
    root.append(element('p', '', 'Rate the light you experienced. Feedback is shared with this household. Notes and detailed trial records are kept for 14 days. Learned directions remain until you undo them.'));
    const choices = element('div', 'home-den-live-coordinator-controls');
    const note = element('input');
    note.type = 'text'; note.maxLength = 240; note.placeholder = 'Optional note';
    note.setAttribute('aria-label', 'Optional lighting feedback note');
    const save = element('button', 'home-den-live-coordinator-button', 'Save feedback');
    const refresh = element('button', 'home-den-live-coordinator-button', 'Refresh trial');
    const message = element('p'); message.setAttribute('role', 'status');
    const rating = element('p'); rating.hidden = true;
    const report = element('button', 'home-den-live-coordinator-button', 'I’m reading on the sofa now');
    report.type = 'button'; report.hidden = true;
    const nap = element('button', 'home-den-live-coordinator-button', 'Someone is napping on the sofa');
    nap.type = 'button'; nap.hidden = true;
    const correction = contextFields();
    const more = element('details');
    more.append(element('summary', '', 'Correct activity, place or affected lights'), correction.fields);
    const target = element('select');
    const targetLabel = element('label', '', 'Affected lights ');
    targetLabel.append(target); more.append(targetLabel);
    for (const [id, title] of Object.entries({ '': 'As experienced', ...RATING_TARGETS })) {
        const option = element('option', '', title); option.value = id; target.append(option);
    }
    const score = element('ul', 'home-den-live-coordinator-list'), history = element('ul', 'home-den-live-coordinator-list');
    root.append(report, nap, choices, rating, more, note, save, message, refresh, score, history);
    let selected = null, decisionId = null, retry = null, version = 0, working = false, allowed = false;
    let currentReport = null, reportRetry = null;
    function capture() {
        const decision = current();
        if (decisionId || !decision) return;
        decisionId = decision.decision_id;
        const when = completedTime(decision);
        setText(rating, 'Rating the decision to ' + (decision.decision === 'keep' ? 'keep the current light' : 'adjust the light')
            + (when ? ' at ' + when : ''));
    }
    function buttons() {
        const active = allowed && !!(decisionId || current()?.decision_id);
        rating.hidden = !decisionId;
        for (const button of choices.children) {
            button.disabled = !active || working;
            button.setAttribute('aria-pressed', String(selected === button.dataset.label));
        }
        note.disabled = !active || working;
        target.disabled = correction.task.disabled = correction.place.disabled = !active || working;
        const incomplete = !!correction.task.value.trim() !== !!correction.place.value.trim();
        save.disabled = !active || working || !selected || incomplete;
        report.hidden = !currentReport?.visit_id;
        report.disabled = !allowed || working || report.hidden;
        setText(report, currentReport?.reading ? 'End my sofa reading report' : 'I’m reading on the sofa now');
        nap.hidden = report.hidden || !Object.hasOwn(currentReport ?? {}, 'sofa_activity');
        nap.disabled = nap.hidden || !allowed || working;
        setText(nap, currentReport?.sofa_activity === 'napping' ? 'End sofa nap report' : 'Someone is napping on the sofa');
    }
    for (const [label, title] of Object.entries(COMFORT)) {
        const button = element('button', 'home-den-live-coordinator-button', title);
        button.type = 'button'; button.dataset.label = label;
        button.addEventListener('click', () => { capture(); selected = label; buttons(); });
        choices.append(button);
    }
    note.addEventListener('input', capture);
    for (const input of [correction.task, correction.place, target]) {
        input.addEventListener(input === target ? 'change' : 'input', () => { capture(); buttons(); });
    }
    async function reportActivity(activity) {
        if (!currentReport?.visit_id || working) return;
        const { visit_id, reading, revision } = currentReport;
        const scoped = Object.hasOwn(currentReport, 'sofa_activity');
        const next = activity === currentReport.sofa_activity ? null : activity;
        const action = scoped ? { sofa_activity: next } : { reading: !reading };
        const signature = JSON.stringify([visit_id, action, revision]);
        if (reportRetry?.signature !== signature) reportRetry = { signature, id: crypto.randomUUID() };
        working = true; buttons();
        const answer = await post('feedback/report', { event_id: reportRetry.id, visit_id,
            expected_revision: revision, ...action }, 'Updating the sofa report');
        working = false;
        if (answer) {
            reportRetry = null;
            setText(message, answer.current_report?.sofa_activity === 'napping' ? 'Sofa nap reported for this visit.'
                : answer.current_report?.reading ? 'Reading reported for this visit.' : activity === 'reading' ? 'Reading report ended.' : 'Sofa report ended.');
        }
        await load(); buttons();
    }
    report.addEventListener('click', () => reportActivity('reading'));
    nap.addEventListener('click', () => reportActivity('napping'));
    function undoRow(text, body, label) {
        const row = element('li', '', text + ' ');
        const button = element('button', 'home-den-live-coordinator-button', label);
        button.type = 'button';
        button.addEventListener('click', async () => {
            button.disabled = true;
            const answer = await post('feedback/undo', body, 'Updating household feedback');
            if (answer) { setText(message, 'Updated the household learning record.'); await load(); }
            else button.disabled = false;
        });
        row.append(button);
        return row;
    }
    async function load() {
        const ticket = ++version;
        try {
            const response = await fetchImpl(url + '/feedback', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
            if (!response.ok) throw Error();
            const trial = await response.json();
            if (ticket !== version || !root.open) return;
            currentReport = trial.current_report; buttons();
            fillList(score, trialLines(trial));
            const rows = (trial.preferences || []).map(p => {
                const effect = p.channel === 'brightness' ? (p.direction > 0 ? 'brighter' : 'dimmer') : (p.direction > 0 ? 'cooler' : 'warmer');
                const level = v => p.channel === 'brightness' ? percent(v) : `${v} K`;
                const observed = Number.isFinite(p.typical_start) && Number.isFinite(p.corrected_target)
                    ? ` · typically ${level(p.typical_start)} to ${level(p.corrected_target)}` : '';
                const scope = RATING_TARGETS[p.target];
                return undoRow(`${p.activity} · ${p.areas.join(', ')} · ${scope ? scope + ' · ' : ''}${effect} over ${p.visits} visits${observed}`,
                    { preference_id: p.preference_id }, 'Forget preference');
            });
            for (const e of trial.recent || []) {
                const what = COMFORT[e.label] || `Paddle · ${e.channel === 'kelvin' ? 'white temperature' : 'brightness'}`;
                const row = undoRow([what, e.activity, e.areas?.join(', '), RATING_TARGETS[e.target], e.note,
                    e.assisted === true ? 'Owner-assisted decision' : null].filter(Boolean).join(' · '),
                    { event_id: e.event_id }, 'Undo');
                if (e.kind === 'feedback' && e.predicted && Array.isArray(e.areas)) {
                    if (e.predicted.activity !== e.activity || JSON.stringify(e.predicted.areas) !== JSON.stringify(e.areas))
                        row.append(element('p', '', `Originally inferred ${e.predicted.activity} · ${e.predicted.areas.join(', ')}`));
                    const edit = element('details'), form = contextFields(e.activity, e.areas.length === 1 ? e.areas[0] : '');
                    edit.append(element('summary', '', 'Correct this past rating'), form.fields);
                    const apply = element('button', 'home-den-live-coordinator-button', 'Save corrected context');
                    apply.type = 'button'; edit.append(apply);
                    apply.addEventListener('click', async () => {
                        const corrected = form.read();
                        if (!corrected) { setText(message, 'Enter the activity and place.'); return; }
                        apply.disabled = true;
                        const answer = await post('feedback/correct', { event_id: e.event_id,
                            expected: { activity: e.activity, areas: e.areas }, corrected }, 'Correcting the saved rating');
                        if (answer) { setText(message, 'Saved the corrected activity and place.'); await load(); }
                        else apply.disabled = false;
                    });
                    row.append(edit);
                }
                rows.push(row);
            }
            history.replaceChildren(...rows);
        } catch {
            if (ticket === version && root.open) { score.replaceChildren(); history.replaceChildren(); setText(message, 'Household trial records unavailable.'); }
        }
    }
    save.type = refresh.type = 'button';
    save.addEventListener('click', async () => {
        if (working || !selected || !decisionId) return;
        const corrected = correction.read();
        const details = { ...(corrected ? { corrected } : {}), ...(target.value ? { target: target.value } : {}) };
        const signature = JSON.stringify([decisionId, selected, note.value, details]);
        if (retry?.signature !== signature) retry = { signature, id: crypto.randomUUID() };
        working = true; buttons();
        const answer = await post('feedback', { event_id: retry.id, decision_id: decisionId, label: selected,
            note: note.value, ...details }, 'Saving lighting feedback');
        working = false;
        if (answer) {
            selected = decisionId = retry = null; note.value = target.value = correction.task.value = correction.place.value = '';
            setText(message, 'Household feedback saved.'); await load();
        }
        buttons();
    });
    refresh.addEventListener('click', load);
    root.addEventListener('toggle', () => { if (root.open) void load(); else version++; });
    return { element: root,
        update(enabled) { allowed = enabled; buttons(); },
        reset() {
            version++; root.open = more.open = false; allowed = false; selected = decisionId = retry = currentReport = reportRetry = null;
            note.value = target.value = correction.task.value = correction.place.value = '';
            score.replaceChildren(); history.replaceChildren(); setText(message, ''); buttons();
        } };
}

/* The section. tick() polls when one is due; pause() stops polling until the next tick. */
export function createCoordinatorPanel({ url, lookOnly = false, householdFeedback = false, sofaBrightness = false, installedControls = false, installedWrites = false, sidePanel = false, onChange, spots, fetchImpl = (...args) => window.fetch(...args), clock = () => performance.now(),
    wallClock = () => Date.now() } = {}) {
    let state = null, kind = 'none', lastPoll = -Infinity, pollRequest = null, polls = 0, posts = 0, problem = '', busy = false;
    let previousRadar = null;
    let pollDeadline = 0, pollProblem = '', occupancyReadable = false, occupancyBlocked = false, bodyOccupancyRead = null;
    let clearArmedAt = -Infinity, settingsShown = '', dirty = false;
    let paused = false, mount = 0, controlProblem = '';
    let physicalReadAt = null, physicalRefreshAt = 0, lastPhysical, lastPhysicalKind;
    const controlSerial = { off: 0, stop: 0 };
    const root = element('details', 'home-den-live-coordinator');
    root.dataset.denCoordinator = '1';
    root.hidden = true;
    const summary = element('summary', 'home-den-live-coordinator-summary', sidePanel ? 'Coordinator controls and settings' : 'Lighting coordinator');
    const body = element('div', 'home-den-live-coordinator-body');
    root.append(summary, body);

    const controls = element('div', 'home-den-live-coordinator-controls');
    const physical = element('section', 'home-den-live-coordinator-physical');
    physical.dataset.denPhysicalLighting = '1';
    physical.setAttribute('aria-label', 'Physical den lights');
    physical.hidden = true;
    const physicalHead = element('h3', 'home-den-live-coordinator-head', 'Physical den lights');
    const physicalList = element('ul', 'home-den-live-coordinator-list');
    physical.append(physicalHead, physicalList);
    const virtualHead = element('div');
    virtualHead.append(element('h3', 'home-den-live-coordinator-head', 'Lighting coordinator'));
    virtualHead.hidden = true;
    const display = spots && window.HomeApartmentData?.denSpotDisplay;
    const displayLabel = element('label');
    const displayToggle = element('input');
    if (display) {
        displayToggle.type = 'checkbox';
        displayToggle.checked = display.visible();
        displayToggle.addEventListener('change', () => display.setVisible(displayToggle.checked));
        displayLabel.append(displayToggle, document.createTextNode(' Show virtual spotlights in 3D'));
    }
    const switchButton = element('button', 'home-den-live-coordinator-button', 'Turn on');
    switchButton.type = 'button'; switchButton.dataset.denCoordinatorSwitch = '1';
    const deskButton = element('button', 'home-den-live-coordinator-button', 'Start desk test (3 h)');
    deskButton.type = 'button'; deskButton.dataset.denCoordinatorDesk = '1';
    const stopButton = element('button', 'home-den-live-coordinator-button', 'Stop');
    stopButton.type = 'button'; stopButton.dataset.denCoordinatorStop = '1';
    const resumeButton = element('button', 'home-den-live-coordinator-button', 'Resume');
    resumeButton.type = 'button'; resumeButton.dataset.denCoordinatorResume = '1';
    controls.append(switchButton, ...(spots ? [stopButton, resumeButton] : [deskButton]));
    const facts = element('p', 'home-den-live-coordinator-facts');
    const error = element('p', 'home-den-live-coordinator-error');
    error.setAttribute('role', 'status');
    const whyHead = element('p', 'home-den-live-coordinator-head', 'Why');
    const why = element('ul', 'home-den-live-coordinator-list'); why.dataset.denCoordinatorWhy = '1';
    const judgment = element('section'), judgmentList = element('ul', 'home-den-live-coordinator-list');
    const judgmentTitle = element('p', 'home-den-live-coordinator-head'), workerStatus = element('p');
    judgment.append(element('h3', 'home-den-live-coordinator-head', 'Why the room light'), judgmentTitle, judgmentList, workerStatus);
    judgment.hidden = true;
    const readingMap = householdFeedback && !lookOnly ? createReadingMap({ labels: RATING_TARGETS, sceneWords,
        async readLayout(signal) {
            const response = await fetchImpl(url + '/hue-sockets', { credentials: 'same-origin', cache: 'no-store', signal });
            if (!response.ok) throw new Error('Socket map unavailable');
            return response.json();
        } }) : null;
    const trial = householdFeedback && !lookOnly ? householdTrial({ url, fetchImpl, post,
        current: () => completedJudgment(state?.lighting_judgment) }) : null;
    const socketMap = householdFeedback && !lookOnly ? hueSocketMap({ url, fetchImpl, post }) : null;
    const planHead = element('p', 'home-den-live-coordinator-head', 'Bulbs');
    const plan = element('ul', 'home-den-live-coordinator-list'); plan.dataset.denCoordinatorPlan = '1';
    const planBlock = element('section'); planBlock.append(planHead, plan);
    const learnedHead = element('p', 'home-den-live-coordinator-head', 'Learned');
    const clearButton = element('button', 'home-den-live-coordinator-button home-den-live-coordinator-inline', 'Clear');
    clearButton.type = 'button'; clearButton.dataset.denCoordinatorClear = '1';
    const learned = element('ul', 'home-den-live-coordinator-list'); learned.dataset.denCoordinatorLearned = '1';
    const settingsHead = element('p', 'home-den-live-coordinator-head', 'Settings');
    const settings = element('form', 'home-den-live-coordinator-settings'); settings.dataset.denCoordinatorSettings = '1';
    // Steps and limits only set the arrows' increments: any value goes to den-live, which says what it refuses.
    settings.noValidate = true;
    if (!lookOnly) learnedHead.append(clearButton);
    // A person holding a fixture, said plainly outside the drawer, with the Resume chip that hands it back.
    const manualRow = element('p', 'home-den-live-coordinator-manual');
    manualRow.dataset.denCoordinatorManual = '1'; manualRow.setAttribute('role', 'status'); manualRow.hidden = true;
    const manualText = element('span', 'home-den-live-coordinator-manual-text');
    const manualWarning = element('span', 'home-den-live-coordinator-manual-warning');
    const handBackButton = element('button', 'home-den-live-coordinator-button home-den-live-coordinator-inline', 'Resume');
    handBackButton.type = 'button'; handBackButton.dataset.denCoordinatorHandBack = '1';
    handBackButton.setAttribute('aria-label', 'Resume: hand the lights back to the coordinator');
    manualRow.append(manualText, manualWarning, handBackButton);
    const wrapper = element('div', 'home-den-live-coordinator-wrap');
    const installed = sidePanel && householdFeedback && installedControls && !lookOnly
        ? createInstalledControls({url: url + '/installed-control', fetchImpl, clock, csrf: CSRF_HEADER, writes: installedWrites}) : null;
    const sofa = !installed && sidePanel && householdFeedback && sofaBrightness && !lookOnly
        ? createSofaBrightness({ url: url + '/sofa-brightness', fetchImpl, clock, csrf: CSRF_HEADER }) : null;
    wrapper.append(manualRow, root);
    body.append(physical, judgment, ...(readingMap ? [readingMap.element] : []), ...(trial ? [trial.element] : []), ...(socketMap ? [socketMap] : []), ...(display ? [displayLabel] : []), virtualHead, ...(lookOnly ? [] : [controls]), facts, error, whyHead, why, planBlock, learnedHead, learned,
        ...(lookOnly ? [] : [settingsHead, settings]));

    const fixtureEffects = sidePanel && !lookOnly ? createFixtureEffects(async signal => {
        const response = await fetchImpl(url + '/fixture-effects', { credentials: 'same-origin', cache: 'no-store', signal });
        if (!response.ok) throw Error('Fixture comparison unavailable');
        return response.json();
    }, () => card.id) : null;
    const scenePolicy = installed ? createScenePolicy(async signal => {
        const response = await fetchImpl(url + '/scene-policy', { credentials: 'same-origin', cache: 'no-store', signal });
        if (!response.ok) throw Error();
        return response.json();
    }, clock) : null;
    const inspector = sidePanel ? createLightInspector({
        post, allowFeedback: Boolean(trial), contextFields, ratings: COMFORT,
        fixtureEffects: fixtureEffects?.element, scenePolicy: scenePolicy?.element,
        map: readingMap?.element, trial: trial?.element,
        simulated: [why, ...(display ? [displayLabel] : []), manualRow],
    }) : null;
    if (inspector) {
        // The Controls disclosure keeps mapping and administrative settings. The physical
        // decision, its history, and virtual controls each have one home in the inspector.
        judgment.remove(); whyHead.remove();
    }
    let card = lightDecision(null), cardState, cardFresh, cardWritable, cardKind;
    function refreshInspector() {
        if (!inspector) return;
        const fresh = freshPhysical(state?.physical_lighting, kind === 'running' && physicalReadAt !== null,
            physicalReadAt === null ? 0 : (clock() - physicalReadAt) / 1000);
        const writable = kind === 'running' && !paused && !busy;
        if (cardState === state && cardFresh === fresh && cardWritable === writable && cardKind === kind) return;
        cardState = state; cardFresh = fresh; cardWritable = writable; cardKind = kind;
        const next = lightDecision(state, { fresh });
        if (kind === 'unreachable' && next.id) next.sub = 'Last reported · ' + next.sub;
        const changed = next.value !== card.value || next.sub !== card.sub || next.state !== card.state;
        card = next;
        fixtureEffects?.decisionChanged(card.id);
        inspector.update(card, writable);
        if (changed) onChange?.(card);
    }
    refreshInspector();

    async function post(path, payload, label) {
        if (lookOnly || busy || paused) return null;
        const currentMount = mount;
        busy = true; posts += 1; render();
        try {
            const response = await fetchImpl(`${url}/${path}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json', [CSRF_HEADER]: '1' }, body: JSON.stringify(payload) });
            const answer = await response.json().catch(() => null);
            if (!response.ok || answer?.ok === false) throw new Error(String(answer?.error || `HTTP ${response.status}`).slice(0, 200));
            if (mount !== currentMount) return null;
            problem = '';
            return answer;
        } catch (failure) {
            if (mount === currentMount) problem = `${label} didn't go through: ${failure?.message || failure}`;
            return null;
        } finally {
            if (mount === currentMount) {
                busy = false; lastPoll = -Infinity;
                render();
                void poll();
            }
        }
    }
    async function control(action) {
        if (!spots || lookOnly || paused) return;
        const stopping = action === 'stop', turningOff = action === 'off', stronger = stopping || turningOff;
        const scope = stopping || action === 'resume' ? 'stop' : 'off';
        const state = spots.control();
        if (!stronger && (!state || action === 'resume' && !state.stopped)) return;
        const entry = stronger ? spots.block(scope) : spots.holds()[scope];
        const path = action === 'on' || turningOff ? 'switch' : action;
        const payload = action === 'on' || turningOff ? { on: !turningOff }
            : stopping ? {} : { stop_counter: state.stop_counter };
        const serial = ++controlSerial[scope];
        const version = spots.controlVersion();
        controlProblem = stronger ? 'Keeping the spots dark while den-live confirms' : 'Waiting for den-live';
        posts += 1; render();
        try {
            const response = await fetchImpl(`${url}/${path}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json', [CSRF_HEADER]: '1' }, body: JSON.stringify(payload) });
            const answer = await response.json().catch(() => null);
            if (serial !== controlSerial[scope]) return;
            if (!response.ok || answer?.ok !== true || !Number.isSafeInteger(answer.stop_counter) || answer.stop_counter < 0) {
                controlProblem = response.status === 409 ? 'Control changed on another device; check its current state' : 'Control outcome is unknown';
            } else {
                if (stronger) spots.acknowledge(scope, entry, answer);
                else spots.release(scope, entry);
                spots.observeControl(answer, version);
                controlProblem = '';
            }
        } catch (_) {
            if (serial === controlSerial[scope]) controlProblem = 'Control outcome is unknown';
        } finally {
            if (serial === controlSerial[scope] && !paused) {
                pollRequest?.abort(); pollRequest = null;
                lastPoll = -Infinity; render(); void poll();
            }
        }
    }
    switchButton.addEventListener('click', () => {
        if (spots) void control(spots.control()?.on !== false && !spots.holds().off ? 'off' : 'on');
        else if (state) void post('switch', { on: !state.on }, state.on ? 'Turning it off' : 'Turning it on');
    });
    stopButton.addEventListener('click', () => { void control('stop'); });
    resumeButton.addEventListener('click', () => { void control('resume'); });
    handBackButton.addEventListener('click', () => { spots?.handBack?.(); render(); });
    deskButton.addEventListener('click', () => {
        const on = !deskOn();
        void post('desk', { on }, on ? 'Starting the desk test' : 'Stopping the desk test');
    });
    clearButton.addEventListener('click', event => {
        event.preventDefault();
        if (clock() - clearArmedAt > CLEAR_ARM_MS) { clearArmedAt = clock(); render(); return; }
        clearArmedAt = -Infinity;
        void post('learned/clear', {}, 'Clearing what it learned');
    });
    settings.addEventListener('input', () => { dirty = true; renderSettingsButton(); });
    settings.addEventListener('submit', async event => {
        event.preventDefault();
        const changes = changedSettings(state?.settings, readForm());
        if (!Object.keys(changes).length) { dirty = false; renderSettingsButton(); return; }
        const answer = await post('settings', changes, 'Saving the settings');
        if (answer) { dirty = false; settingsShown = ''; }
    });

    function deskOn() {
        return Number.isFinite(state?.desk_until) && state.desk_until * 1000 > wallClock();
    }
    function readForm() {
        const out = {};
        for (const input of settings.querySelectorAll('[data-setting]')) {
            const key = input.dataset.setting, kindOf = input.dataset.kind;
            if (kindOf === 'flag') out[key] = input.checked;
            else if (kindOf === 'number') { if (input.value !== '' && Number.isFinite(Number(input.value))) out[key] = Number(input.value); }
            else out[key] = input.value;
        }
        return out;
    }
    function renderSettings(values) {
        const shown = JSON.stringify(values || {});
        const focused = document.activeElement;
        if (dirty || shown === settingsShown || (settings.contains(focused) && focused.matches('input, select'))) return;
        settingsShown = shown;
        const known = new Map(SETTINGS.map(row => [row.key, row]));
        const rows = [...SETTINGS.filter(row => row.key in (values || {})),
            ...Object.keys(values || {}).filter(key => !known.has(key)).sort().map(key => ({ key, label: words(key),
                kind: typeof values[key] === 'boolean' ? 'flag' : typeof values[key] === 'number' ? 'number' : 'text', step: 'any' }))];
        settings.replaceChildren(...rows.map(row => {
            const label = element('label', `home-den-live-coordinator-setting${row.kind === 'flag' ? ' is-flag' : ''}`);
            let input;
            if (row.kind === 'choice') {
                input = element('select');
                for (const [value, text] of row.options) { const option = element('option', '', text); option.value = value; input.append(option); }
                input.value = String(values[row.key]);
            } else {
                input = element('input');
                if (row.kind === 'flag') { input.type = 'checkbox'; input.checked = values[row.key] === true; }
                else if (row.kind === 'number') {
                    input.type = 'number'; input.min = '0'; input.step = String(row.step ?? 'any'); if (row.max != null) input.max = String(row.max);
                    input.value = String(values[row.key]);
                } else { input.type = 'text'; input.value = String(values[row.key] ?? ''); }
            }
            input.dataset.setting = row.key; input.dataset.kind = row.kind;
            label.append(element('span', '', row.label), input);
            return label;
        }), element('button', 'home-den-live-coordinator-button', 'Save'));
        const save = settings.querySelector('button');
        save.type = 'submit'; save.dataset.denCoordinatorSave = '1';
        renderSettingsButton();
    }
    function renderSettingsButton() {
        const save = settings.querySelector('[data-den-coordinator-save]');
        if (save) save.disabled = busy || !dirty;
    }

    function renderPhysical() {
        const now = clock();
        if (lastPhysical === state?.physical_lighting && lastPhysicalKind === kind && now < physicalRefreshAt) return;
        lastPhysical = state?.physical_lighting; lastPhysicalKind = kind;
        physicalRefreshAt = now + 1000;
        const lines = physicalLightingLines(state?.physical_lighting, {
            reachable: kind === 'running', elapsed: physicalReadAt === null ? 0 : Math.max(0, (now - physicalReadAt) / 1000), previousRadar,
        });
        physical.hidden = lines.length === 0;
        virtualHead.hidden = physical.hidden;
        planBlock.hidden = !!spots && !physical.hidden;
        fillList(physicalList, lines);
    }

    function render() {
        sofa?.update(!paused && kind === 'running' && state?.sofa_brightness_supported === true);
        installed?.update(!paused && kind === 'running');
        scenePolicy?.update(!paused && kind === 'running' && state.on === true && state.stopped === false
            && state.proposal_only === true && state.bulbs_on === false);
        renderPhysical();
        refreshInspector();
        const current = state?.lighting_judgment;
        const completed = completedJudgment(current);
        const judgments = completed ? judgmentLines({ ...completed,
            jev_shadow: current.jev_shadow, audit_dropped: current.audit_dropped, trial_problem: current.trial_problem }) : [];
        const when = completedTime(completed);
        judgmentTitle.hidden = !completed;
        if (completed) setText(judgmentTitle, (completed.mode === 'baseline' ? 'Last baseline decision' : 'Last Qwen decision')
            + (when ? ' · ' + when : ''));
        const status = current && current.mode !== 'off' && !['disabled', 'judged', 'observed'].includes(current.status)
            ? (current.status === 'evaluating' ? 'Evaluating a new observation' : current.reason || words(current.status)) : '';
        workerStatus.hidden = !status;
        if (status) setText(workerStatus, 'Coordinator now · ' + status);
        judgment.hidden = !judgments.length && !status;
        fillList(judgmentList, judgments);
        readingMap?.update(completed, !paused && kind === 'running' && Boolean(current && current.mode !== 'off'));
        if (trial) {
            if (!state && trial.element.open) trial.reset();
            trial.element.hidden = !current || current.mode === 'off';
            trial.update(kind === 'running' && !paused);
        }
        root.hidden = kind === 'none' || kind === 'absent';
        root.dataset.state = kind;
        const controlState = spots?.control();
        const shownOn = spots ? controlState?.on === true && !spots.holds().off : state?.on === true;
        const shownStop = spots ? controlState?.stopped === true || !!spots.holds().stop : state?.stopped === true;
        const applied = spots?.current();
        const manual = lookOnly ? [] : spots?.handHolds?.() || [];
        const handHeld = new Set(manual.map(hold => hold.fixture_id));
        manualRow.hidden = !manual.length;
        setText(manualText, manualWords(manual));
        setText(manualWarning, handWarningWords(manual));
        handBackButton.disabled = manual.some(hold => hold.resuming);
        const shown = state && { ...state, on: shownOn, stopped: shownStop };
        const heading = sidePanel ? 'Coordinator controls and settings' : summaryWords(shown, !!spots);
        setText(summary, kind === 'unreachable' && !state ? 'Lighting coordinator · not answering' : heading);
        setText(error, controlProblem || problem || pollProblem);
        if (spots) {
            fillList(why, applied?.fixtures.map(row => handHeld.has(row.fixture_id) ? `${row.fixture_id} · in your hands`
                : `${row.fixture_id} · ${reasonWords(row.reason)}${row.target_basis ? ` · ${words(row.target_basis)}` : ''}${row.last_move_trace_id ? ` · Trace ${row.last_move_trace_id}` : ''}`)
                || ['No fresh spot snapshot']);
            why.title = '';
            stopButton.disabled = false;
            resumeButton.hidden = controlState?.stopped !== true;
            resumeButton.disabled = kind !== 'running';
            switchButton.disabled = !controlState || !shownOn && kind !== 'running';
        }
        if (!state) {
            setText(facts, kind === 'unreachable' ? pollProblem : '');
            return;
        }
        root.dataset.on = shownOn ? '1' : '0';
        const ha = state.home_assistant || {};
        const lines = [];
        if (kind === 'unreachable') lines.push('den-live is not answering; this is what it last said');
        if (shownStop) lines.push('A Stop holds the spots until Resume');
        if (!spots && deskOn()) lines.push(`Desk test on until ${new Date(state.desk_until * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
        if (ha.fresh === false) {
            lines.push(`Home Assistant ${Number.isFinite(ha.age_s) ? `hasn't answered for ${Math.round(ha.age_s)} s` : "hasn't answered yet"}`
                + `${ha.problem ? `: ${String(ha.problem).slice(0, 160)}` : ''}`);
        } else if (ha.problem) lines.push(String(ha.problem).slice(0, 160));
        setText(facts, lines.join(' · '));
        if (!spots) {
            fillList(why, whyLines(state.decision));
            why.title = typeof state.decision?.why === 'string' ? state.decision.why.slice(0, 600) : '';
        }
        fillList(plan, spots ? ['Existing Hue automation'] : planLines(state.plan));
        fillList(learned, allLearnedLines(state));
        if (!lookOnly) {
            setText(switchButton, shownOn ? 'Turn off' : 'Turn on');
            switchButton.setAttribute('aria-pressed', shownOn ? 'true' : 'false');
            setText(deskButton, deskOn() ? 'Stop desk test' : 'Start desk test (3 h)');
            const armed = clock() - clearArmedAt <= CLEAR_ARM_MS;
            setText(clearButton, armed ? 'Clear: sure?' : 'Clear');
            clearButton.dataset.armed = armed ? '1' : '';
            for (const button of spots ? [clearButton] : [switchButton, deskButton, clearButton]) button.disabled = busy;
            clearButton.hidden = allLearnedLines(state)[0] === 'Nothing yet' && !armed;
            renderSettings(state.settings);
            renderSettingsButton();
        }
    }

    function unreachable(message, transient) {
        kind = 'unreachable';
        pollProblem = state ? '' : message;
        if (!transient) { occupancyReadable = false; occupancyBlocked = true; bodyOccupancyRead = null; }
    }
    function expirePoll(at) {
        if (!pollRequest || at < pollDeadline) return false;
        const expired = pollRequest;
        pollRequest = null;
        expired.abort();
        unreachable('The lighting coordinator took too long to answer', true);
        render();
        return true;
    }
    async function poll() {
        if (pollRequest || paused) return;
        const request = pollRequest = new AbortController();
        const started = clock();
        pollDeadline = started + POLL_TIMEOUT_MS;
        lastPoll = started; polls += 1;
        const version = spots?.controlVersion();
        try {
            const response = await fetchImpl(url, { credentials: 'same-origin', cache: 'no-store', signal: request.signal, headers: { Accept: 'application/json' } });
            if (request !== pollRequest || expirePoll(clock())) return;
            if (response.status === 404 || response.status === 501) {
                kind = 'absent'; state = null; occupancyReadable = false; occupancyBlocked = true; bodyOccupancyRead = null;
                physicalReadAt = null; pollProblem = ''; return;
            }
            if (!response.ok) {
                if (response.status === 401 || response.status === 403) { state = null; physicalReadAt = null; }
                const message = response.status === 401 ? 'Sign in to view the lighting coordinator' : response.status === 403
                    ? 'Access to the lighting coordinator was denied' : `The lighting coordinator returned HTTP ${response.status}`;
                unreachable(message, [408, 429, 500, 502, 503, 504].includes(response.status));
                return;
            }
            const answer = await response.json().catch(() => null);
            if (request !== pollRequest || expirePoll(clock())) return;
            if (!answer || typeof answer !== 'object' || Array.isArray(answer)) { unreachable('The lighting coordinator returned an invalid state', false); return; }
            const prior = state?.physical_lighting?.presence_pro, next = answer.physical_lighting?.presence_pro;
            if (kind !== 'running' || next?.status !== 'available' || next.targets_complete === true
                || next.observed_at < prior?.observed_at) previousRadar = null;
            else if (prior?.targets_complete === true && prior.targets?.length) previousRadar = prior;
            state = answer; kind = 'running'; physicalReadAt = started; occupancyReadable = true; pollProblem = '';
            occupancyBlocked = false;
            bodyOccupancyRead = answer.body_occupancy && Number.isFinite(answer.body_occupancy_server_ts)
                ? { data: answer.body_occupancy, clock: { started, serverTs: answer.body_occupancy_server_ts, clockReceivedAt: clock() } } : null;
            spots?.observeControl(answer, version);
        } catch (failure) {
            if (request !== pollRequest) return;
            unreachable(`den-live didn't answer: ${failure?.message || failure}`, true);
        } finally {
            if (request === pollRequest) { pollRequest = null; render(); }
        }
    }

    return {
        element: wrapper,
        sofaElement: installed?.element || sofa?.element,
        decisionElement: inspector?.element,
        lightCard: () => card,
        tick() {
            paused = false;
            if (display) displayToggle.checked = display.visible();
            const at = clock();
            expirePoll(at);
            if (state?.physical_lighting && at >= physicalRefreshAt) { renderPhysical(); refreshInspector(); }
            if (at - lastPoll >= (kind === 'absent' ? ABSENT_POLL_MS : POLL_MS)) void poll();
            else if (state && !lookOnly) render();
        },
        pause() {
            sofa?.reset();
            installed?.reset();
            scenePolicy?.reset();
            fixtureEffects?.reset();
            paused = true; mount++; lastPoll = -Infinity; busy = false;
            readingMap?.update(null, false);
            trial?.reset();
            pollRequest?.abort(); pollRequest = null;
            occupancyBlocked = false; bodyOccupancyRead = null;
            state = null; kind = 'none'; physicalReadAt = null; occupancyReadable = false; pollProblem = ''; renderPhysical(); refreshInspector();
        },
        pollNow() {
            pollRequest?.abort(); pollRequest = null; lastPoll = -Infinity;
            void poll();
        },
        refresh: render,
        bodyOccupancyRead: () => bodyOccupancyRead,
        presenceProSignal: () => presenceProSignal(state?.physical_lighting, { reachable: occupancyReadable && physicalReadAt !== null,
            elapsed: (clock() - physicalReadAt) / 1000 }),
        presenceProRows: () => presenceProRows(state?.physical_lighting, { reachable: occupancyReadable && physicalReadAt !== null, previous: previousRadar,
            elapsed: (clock() - physicalReadAt) / 1000 }),
        occupancyBlocked: () => occupancyBlocked,
        // A previously readable Den sensor can age out while this tab's HTTP requests are queued.
        // Denied, disabled, invalid, or missing coordinator readbacks cannot authorize a camera fallback.
        hasOccupancyReceipt: () => occupancyReadable && physicalReadAt !== null
            && state?.physical_lighting?.occupancy_source === 'binary_sensor.inovelli_vzm32_sn_occupancy'
            && ['on', 'off'].includes(state.physical_lighting.occupancy)
            && typeof state.physical_lighting.fresh === 'boolean' && Number.isFinite(state.physical_lighting.age_s)
            && state.physical_lighting.age_s >= 0,
        occupancy: () => denOccupancy(state?.physical_lighting, { reachable: occupancyReadable && physicalReadAt !== null,
            elapsed: (clock() - physicalReadAt) / 1000 }),
        status: () => ({ kind, on: spots ? spots.control()?.on ?? null : state ? state.on === true : null, situation: state ? situationWords(state.situation) : null,
            polls, posts, problem: controlProblem || problem || pollProblem, hidden: root.hidden, open: root.open, buttons: !lookOnly,
            manual: manualRow.hidden ? null : manualText.textContent, warning: manualWarning.textContent || null }),
    };
}
