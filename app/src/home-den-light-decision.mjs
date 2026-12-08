/* Recorded physical lighting decisions. The public coordinator joins native readbacks to a
 * decision and generation before publishing receipt.confirmed_entities. A room observation,
 * proposed target or simulated spotlight is never a substitute for that join. */
export const ROOM_BULBS = {
    'light.den_front_left': 'front left', 'light.front_right': 'front right',
    'light.den_rear_left': 'rear left', 'light.den_rear_right': 'rear right',
};

export function completedJudgment(current) {
    if (!current || current.mode === 'off' || current.status === 'disabled') return null;
    const item = Object.hasOwn(current, 'last_completed') ? current.last_completed
        : ['judged', 'observed'].includes(current.status) ? current : null;
    return typeof item?.decision_id === 'string' && item.decision_id && ['keep', 'adjust'].includes(item.decision) ? item : null;
}

function localTime(at) {
    return Number.isFinite(at) && at > 0
        ? new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: 'America/Vancouver' }) : '';
}

export const completedTime = decision => localTime(decision?.completed_at);
const words = value => String(value || '').replaceAll('_', ' ');
const titleCase = value => value.charAt(0).toUpperCase() + value.slice(1);
const readableLevel = scene => {
    if (scene?.on === false) return 'off';
    if (scene?.on !== true) return '';
    return Number.isInteger(scene.brightness) && scene.brightness >= 0 && scene.brightness <= 255
        ? Math.round(scene.brightness / 2.55) + '%' : 'on';
};
const outcome = {
    accepted: 'Victoria accepted the plan', held: 'Victoria reported a hold at decision time',
    kept: 'Victoria retained the scene', released: 'Victoria released the lights',
    refused: 'Victoria refused the change', failed: 'The change failed', expired: 'The plan expired',
    lost_ownership: 'Victoria returned control', proposed: 'Proposal recorded', unknown: 'Delivery unknown',
};

function sharedRoomDecision(decision, matched, shadow, confirmations) {
    const mixed = decision.mixed_scene;
    if (!Array.isArray(mixed?.people)) return null;
    const evidence = [];
    const age = value => Number.isFinite(value) && value >= 0;
    for (const person of mixed.people) {
        if (!person || typeof person.activity !== 'string') continue;
        const zone = person.zone ? words(person.zone) : 'Location unclear';
        const basis = (Array.isArray(person.basis) ? person.basis : []).filter(v => typeof v === 'string').map(words);
        const timing = age(person.evidence_age_s) ? `evidence ${person.evidence_age_s} s old at decision`
            : Object.hasOwn(person, 'evidence_age_s') ? 'evidence age unavailable' : '';
        evidence.push([zone, person.activity === 'unclear' ? 'activity unclear' : words(person.activity),
            words(person.evidence_source), timing].filter(Boolean).join(' · '));
        const position = age(person.position_age_s) ? `position measured ${person.position_age_s} s before decision` : '';
        const uncertainty = age(person.uncertainty_m) ? `position uncertainty ${person.uncertainty_m} m` : '';
        if (basis.length || position || uncertainty) evidence.push([zone, ...basis, position, uncertainty].filter(Boolean).join(' · '));
        const visual = person.visual_observation;
        if (typeof person.subject === 'string' && person.subject.trim() && Array.isArray(person.observation_ids)
            && person.observation_ids.some(id => typeof id === 'string' && id.trim())
            && !basis.includes('multiple people visible') && ['clear', 'limited'].includes(visual?.uncertainty)
            && typeof visual.description === 'string' && visual.description.length <= 96 && visual.description.trim()
            && !/[\u0000-\u001f\u007f]/u.test(visual.description)) {
            const visibility = visual.uncertainty === 'limited' ? 'limited visibility' : 'clear view';
            evidence.push(`${zone} · Camera observation · ${visual.description.trim()} · ${visibility}`);
        }
    }
    if (mixed.unresolved_location === true) evidence.push('At least one person’s location is unresolved.');
    if (typeof mixed.coverage_basis === 'string' && mixed.coverage_basis) evidence.push('Light coverage · ' + mixed.coverage_basis);
    const needs = Array.isArray(decision.area_needs) ? decision.area_needs.filter(n => typeof n?.area === 'string') : [];
    for (const need of needs) if (typeof need.reason === 'string') evidence.push(words(need.area) + ' · ' + need.reason);
    const seconds = ms => (ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' s';
    const latency = decision.mixed_timing?.evidence_to_decision_ms;
    if (age(latency)) evidence.push('Qualified evidence to decision · ' + seconds(latency));
    const rows = decision.socket_decisions;
    if (!Array.isArray(rows) || !rows.length || new Set(rows.map(row => row?.entity)).size !== rows.length ||
        !rows.every(row => Object.hasOwn(ROOM_BULBS, row?.entity) && Array.isArray(row.areas)
            && ['keep', 'change'].includes(row.disposition))) return { evidence };
    const changes = rows.filter(row => row.disposition === 'change');
    // The producer already matched the target, generation and device readback. A retained
    // socket receives no command, so its unchanged disposition can never count as a confirmation.
    const actual = new Map(confirmations.filter(([entity, scene]) => changes.some(row =>
        row.entity === entity && row.target?.on === scene.on && (!scene.on || Number.isInteger(scene.brightness)))));
    if (!shadow && changes.length && actual.size === changes.length && age(matched?.evidence_to_readback_ms))
        evidence.push('Qualified evidence to all bulb confirmations · ' + seconds(matched.evidence_to_readback_ms));
    const sockets = rows.map(row => {
        const number = typeof row.socket === 'string' && row.socket.match(/(?:^|[-_])(0[1-4])(?:-virtual-fixture)?$/)?.[1];
        const area = row.areas.map(words).join(' / ');
        const target = readableLevel(row.target);
        const delivered = actual.get(row.entity);
        const influence = Object.entries(mixed.socket_influence?.[row.entity] || {}).filter(([zone, strength]) =>
            !row.areas.includes(zone) && ['unknown', 'plausible', 'known'].includes(strength));
        return [number && 'Socket ' + number, ROOM_BULBS[row.entity], area,
            row.disposition === 'keep' ? 'no change requested' : target ? 'requested ' + target : 'change requested',
            row.disposition === 'change' && !shadow && (delivered ? 'confirmed ' + readableLevel(delivered) : 'unconfirmed'),
            typeof row.reason === 'string' && words(row.reason),
            ...influence.map(([zone, strength]) => 'effect on ' + words(zone) + ' ' + strength)].filter(Boolean).join(' · ');
    });
    const phrases = [];
    for (const need of needs) {
        const area = words(need.area), members = rows.filter(row => row.areas.includes(need.area));
        if (!members.length) continue;
        const requested = members.filter(row => row.disposition === 'change');
        if (!requested.length) { phrases.push('No ' + area + ' change requested'); continue; }
        const effect = { soften: ['soften', 'softened'], brighten: ['brighten', 'brightened'], retune: ['retune', 'retuned'] }[need.direction] || ['adjust', 'adjusted'];
        const purpose = { reading: ' for reading', napping: ' for a nap', resting: ' for rest', computer_work: ' for work' }[mixed.area_activities?.[need.area]] || '';
        const confirmed = requested.every(row => actual.has(row.entity));
        phrases.unshift(confirmed ? titleCase(area) + ' ' + effect[1] + purpose
            : (shadow ? 'Would ' : 'Proposed to ') + effect[0] + ' ' + area + purpose);
    }
    const detail = changes.length ? actual.size + ' of ' + changes.length + ' bulb changes confirmed' : '';
    const pending = changes.filter(row => !actual.has(row.entity)).map(row => ROOM_BULBS[row.entity]);
    const receipt = shadow ? 'Shadow decision · no physical change requested.'
        : changes.length ? [outcome[matched?.status], detail, pending.length && 'Unconfirmed · ' + pending.join(', ')].filter(Boolean).join('. ')
        : 'No bulb change requested for this plan.';
    return { evidence, sockets, value: phrases.join(' · '), receipt, detail: shadow ? 'Shadow proposal' : detail || 'No bulb change requested' };
}

export function lightDecision(state, { fresh = false } = {}) {
    const judgment = state?.lighting_judgment;
    const decision = completedJudgment(judgment);
    if (!decision) return { value: 'No recorded decision', sub: 'Real lights', state: 'idle',
        reason: '', receipt: 'Waiting for a completed lighting decision.', evidence: [], sockets: [], since: '' };
    const matched = decision.receipt?.decision_id === decision.decision_id ? decision.receipt : null;
    const proposalsOnly = (decision.mode || judgment.mode) === 'shadow';
    const entities = matched?.confirmed_entities;
    const confirmed = !proposalsOnly && ['accepted', 'applied'].includes(matched?.status)
        ? Object.entries(entities || {}).filter(([id, scene]) => Object.hasOwn(ROOM_BULBS, id) && readableLevel(scene))
        : [];
    const bulbLines = confirmed.map(([id, actual]) => ROOM_BULBS[id] + ' ' + readableLevel(actual));
    const count = confirmed.length;
    let value = decision.decision === 'keep' ? 'Kept the scene' : 'Proposed a change';
    if (proposalsOnly) value = decision.decision === 'keep' ? 'Would keep the scene' : 'Would adjust the lights';
    else if (count) {
        const levels = new Set(confirmed.map(([, actual]) => readableLevel(actual)));
        const summary = count === 1 ? bulbLines[0] : count === 4 && levels.size === 1
            ? 'all four ' + [...levels][0] : count + ' bulbs';
        value = (decision.decision === 'keep' ? 'Kept' : 'Adjusted') + ' · ' + summary;
    }
    const mixed = sharedRoomDecision(decision, matched, proposalsOnly, confirmed);
    const receipt = mixed?.receipt || (proposalsOnly ? 'Shadow decision · no physical change requested.'
        : count ? 'Victoria confirmed ' + new Intl.ListFormat(undefined, { style: 'long', type: 'conjunction' }).format(bulbLines) + '.'
        : [outcome[matched?.status], 'No matching bulb readback'].filter(Boolean).join(' · '));
    const local = decision.local_reading, desk = decision.desk_work;
    const evidence = mixed?.evidence || [];
    if (decision.activity) evidence.push('Activity · ' + words(decision.activity));
    if (local?.location || desk?.area) evidence.push('Place · ' + words(local?.location || desk.area));
    if (Array.isArray(decision.evidence) && decision.evidence.length) evidence.push('Based on ' + decision.evidence.map(words).join(', '));
    if (Array.isArray(desk?.basis)) evidence.push(...desk.basis);
    if (Number.isFinite(desk?.room_illuminance?.lux)) evidence.push('Wall illuminance · ' + desk.room_illuminance.lux + ' lux');

    const sockets = mixed?.sockets || [];
    for (const [entity, mount] of Object.entries(local?.sockets || {})) {
        if (!Object.hasOwn(ROOM_BULBS, entity)) continue;
        const socket = String(mount).match(/(?:fixture|mount)-(\d+)(?:-virtual-fixture)?$/)?.[1];
        const observed = readableLevel(local.before?.[entity]);
        sockets.push([socket && 'Socket ' + socket, ROOM_BULBS[entity], observed && 'observed ' + observed].filter(Boolean).join(' · '));
    }
    for (const target of !mixed?.sockets && Array.isArray(decision.targets) ? decision.targets : []) {
        if (typeof target?.area === 'string') sockets.push('Requested · ' + words(target.area) + ' ' + readableLevel(target));
    }
    if (!mixed?.sockets) sockets.push(...bulbLines.map(line => 'Confirmed · ' + line));
    const physical = state.physical_lighting;
    const held = fresh && physical?.held_lights?.filter?.(id => Object.hasOwn(ROOM_BULBS, id)).map(id => ROOM_BULBS[id]);
    const ownership = held?.length ? 'Currently held by you · ' + held.join(', ')
        : fresh && physical?.hold_count === 0 ? 'No current manual holds' : 'Current manual control unavailable';
    sockets.push(ownership);
    const paddle = fresh && physical?.last_paddle;
    if (paddle?.at && paddle.action) sockets.push('Last wall action · ' + words(paddle.action) + ' at ' + localTime(paddle.at));
    const wall = fresh && physical?.last_output;
    const bulbs = Array.isArray(wall?.entity_ids) ? wall.entity_ids.filter(id => Object.hasOwn(ROOM_BULBS, id)).map(id => ROOM_BULBS[id]) : [];
    const since = wall?.action === 'level_readback' && wall.source === 'wall_paddle' && bulbs.length && readableLevel(wall)
        && Number.isFinite(decision.completed_at) && wall.at > decision.completed_at
        ? 'Since then, the wall switch set ' + bulbs.join(', ') + ' ' + readableLevel(wall) + ' · confirmed ' + localTime(wall.at) : '';
    const detail = mixed?.detail || (count ? count + (count === 1 ? ' bulb confirmed' : ' bulbs confirmed')
        : outcome[matched?.status] || 'No matching bulb readback');
    return { id: decision.decision_id, at: completedTime(decision), value: mixed?.value || value, reason: typeof decision.reason === 'string' ? decision.reason : '',
        state: ['failed', 'refused'].includes(matched?.status) ? 'attention' : 'live', receipt,
        sub: 'Real lights · ' + (held?.length ? 'Manual hold · ' + held.join(', ') : detail),
        evidence, sockets, since, activity: decision.activity || '', decision: decision.decision,
        actor: decision.mode === 'baseline' || judgment.mode === 'baseline' ? 'Baseline' : 'Qwen' };
}

function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
}
function setText(el, value) { if (el.textContent !== value) el.textContent = value; }
function button(text) {
    const el = node('button', text, 'home-den-live-coordinator-button');
    el.type = 'button';
    return el;
}
function disclosure(title, ...content) {
    const el = node('details');
    el.append(node('summary', title), ...content);
    return el;
}
function listLines(list, lines) {
    const old = [...list.children];
    if (old.length === lines.length && old.every((row, i) => row.textContent === lines[i])) return;
    list.replaceChildren(...lines.map(text => node('li', text)));
}

export function createLightInspector({ post, allowFeedback, contextFields, ratings, map, trial, simulated, fixtureEffects, scenePolicy }) {
    const root = node('article');
    root.dataset.denDecision = '';
    root.setAttribute('aria-label', 'Lighting decision');
    const title = node('p', '', 'den-decision-kicker'), headline = node('h2'), reason = node('p'), receipt = node('p', '', 'den-decision-receipt');
    const since = node('p', '', 'den-decision-owner'), correctionRow = node('div', '', 'den-decision-actions');
    const activity = button('Wrong activity'), wrong = button('Wrong lamp'), dim = button('Too dim');
    correctionRow.append(node('span', 'Not right?'), activity, wrong, dim);
    const form = node('form'), fields = contextFields(), submit = button('Save correction'), cancel = button('Cancel');
    const rating = node('select'), label = node('label', 'How did the light feel? ');
    for (const [value, text] of Object.entries({ '': 'Choose a rating', ...ratings })) {
        const option = node('option', text); option.value = value; rating.append(option);
    }
    label.append(rating); submit.type = 'submit'; form.hidden = true;
    form.append(fields.fields, label, submit, cancel);
    const message = node('span'), undo = button('Undo'), feedback = node('p', '', 'den-decision-feedback');
    feedback.setAttribute('role', 'status'); undo.hidden = true; feedback.append(message, undo);

    const evidence = node('ul'), sockets = node('ul'), previous = node('ul');
    const why = disclosure('Why Qwen chose this', evidence);
    const who = disclosure('Sockets and who’s in control', sockets);
    const spot = disclosure('Simulated spot', ...simulated);
    spot.className = 'den-decision-simulated';
    const history = disclosure('Decision map and history', previous, ...[map, trial].filter(Boolean));
    root.append(title, headline, reason, receipt, since, ...(scenePolicy ? [scenePolicy] : []), correctionRow, form, feedback, why, who,
        ...(fixtureEffects ? [fixtureEffects] : []), spot, history);
    if (map) history.addEventListener('toggle', () => { map.open = history.open; });
    let last = null, enabled = false, pending = false, retry = null, saved = null, selected = null;
    let historyRows = [], revision = 0;
    function feedbackMessage(text, role = '') {
        setText(message, text);
        feedback.dataset.role = role;
    }
    function clearForm() {
        fields.task.value = fields.place.value = rating.value = '';
        form.hidden = true;
    }
    function controls() {
        for (const el of [activity, wrong, dim, submit, undo]) el.disabled = pending || !enabled;
        for (const [el, label] of [[activity, 'activity'], [wrong, 'wrong_bulb'], [dim, 'too_dim']]) {
            el.setAttribute('aria-pressed', String(selected === label));
            if (saved && selected !== label) el.disabled = true;
        }
        submit.disabled ||= !rating.value || !fields.read();
        correctionRow.hidden = !allowFeedback || !last?.id;
        undo.hidden = !saved;
        feedback.hidden = !message.textContent && !saved;
        activity.setAttribute('aria-expanded', String(!form.hidden));
    }
    async function save(payload) {
        if (!enabled || pending || !last?.id || saved) return;
        const body = { decision_id: last.id, note: '', ...payload };
        const signature = JSON.stringify(body);
        if (retry?.signature !== signature) retry = { signature, id: crypto.randomUUID() };
        const id = retry.id, version = revision;
        pending = true; feedbackMessage('Saving feedback…'); controls();
        const reply = await post('feedback', { event_id: id, ...body }, 'Saving feedback');
        if (version !== revision) return;
        pending = false;
        if (reply?.ok === true && reply.event_id === id) {
            saved = id; selected = payload.corrected ? 'activity' : payload.label; retry = null; clearForm();
            feedbackMessage('Noted for this decision.', 'owner');
        } else feedbackMessage('Couldn’t confirm the feedback. Try again.', 'error');
        controls();
    }
    wrong.addEventListener('click', () => { if (selected === 'wrong_bulb') undo.click(); else void save({ label: 'wrong_bulb' }); });
    dim.addEventListener('click', () => { if (selected === 'too_dim') undo.click(); else void save({ label: 'too_dim' }); });
    activity.addEventListener('click', () => {
        if (selected === 'activity') { undo.click(); return; }
        form.hidden = !form.hidden; controls();
        if (!form.hidden) fields.task.focus();
    });
    form.addEventListener('input', controls);
    form.addEventListener('submit', event => {
        event.preventDefault();
        const corrected = fields.read();
        if (corrected && rating.value) void save({ label: rating.value, corrected });
    });
    cancel.addEventListener('click', () => { clearForm(); controls(); activity.focus(); });
    undo.addEventListener('click', async () => {
        if (!saved || !enabled || pending) return;
        const version = revision;
        pending = true; controls();
        const answer = await post('feedback/undo', { event_id: saved }, 'Withdrawing feedback');
        if (version !== revision) return;
        pending = false;
        if (answer?.ok === true) { saved = selected = null; feedbackMessage('Feedback withdrawn.', 'owner'); }
        else feedbackMessage('Couldn’t withdraw the feedback. Try again.', 'error');
        controls();
    });
    return { element: root, update(model, writable) {
        if (last?.id !== model.id) {
            revision++; pending = false; retry = saved = selected = null;
            clearForm(); feedbackMessage('');
            if (!model.id) historyRows = [];
        }
        last = model; enabled = writable && Boolean(model.id) && allowFeedback;
        controls();
        setText(title, ['Lighting decision', model.at].filter(Boolean).join(' · '));
        setText(headline, model.value); setText(reason, model.reason); reason.hidden = !model.reason;
        setText(receipt, model.receipt); receipt.dataset.role = model.state === 'attention' ? 'error' : '';
        setText(since, model.since); since.hidden = !model.since;
        setText(why.firstElementChild, model.actor === 'Baseline' ? 'Why the baseline chose this'
            : model.decision === 'keep' ? 'Why Qwen kept it' : 'Why Qwen chose this');
        setText(activity, /^reading$/i.test(model.activity) ? 'I wasn’t reading' : 'Wrong activity');
        listLines(evidence, model.evidence.length ? model.evidence : ['No decision evidence recorded']);
        listLines(sockets, model.sockets.length ? model.sockets : ['No socket evidence recorded']);
        if (model.id) {
            const line = [model.at, model.value, model.reason].filter(Boolean).join(' · ');
            historyRows = [{ id: model.id, line }, ...historyRows.filter(row => row.id !== model.id)].slice(0, 3);
        }
        listLines(previous, historyRows.map(row => row.line));
    } };
}
