import { socketNumber } from './home-den-reading-map.mjs';

const activityName = { reading: 'sofa reading', napping: 'sofa naps' };
const unavailableReason = {
    owner_control_unconfigured: 'Installed light controls are unavailable.',
    fresh_occupied_visit_required: 'Waiting for a current occupied visit.',
    verified_sofa_pair_required: 'Verify both sofa sockets in the bulb map to adjust them together.',
};
const validActivity = value => Object.hasOwn(activityName, value);
const nativeLevel = value => Number.isInteger(value) && value >= 0 && value <= 255;
const percent = value => Math.round(value * 100 / 255);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const revision = value => Number.isSafeInteger(value) && value >= 0;

function validPair(value) {
    if (value?.available !== true || !nonempty(value.visit_id) || !/^[a-f0-9]{64}$/.test(value.mapping_revision)
        || !nonempty(value.epoch) || !revision(value.control_revision) || !Array.isArray(value.sockets) || value.sockets.length !== 2) return false;
    const [a, b] = value.sockets;
    return [a, b].every(s => socketNumber(s?.id) && /^light\.[a-z0-9_]+$/.test(s.entity) && nonempty(s.label)
        && (s.brightness === null || nativeLevel(s.brightness)))
        && socketNumber(a.id) !== socketNumber(b.id) && a.entity !== b.entity;
}

const scope = state => JSON.stringify([state.visit_id, state.mapping_revision, state.epoch,
    state.sockets.map(s => [s.id, s.entity]).sort()]);
const currentFence = state => JSON.stringify([scope(state), state.control_revision]);

function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
}
function setText(el, text) { if (el.textContent !== text) el.textContent = text; }

// Only this installed-sockets surface can issue a physical request. The coordinator
// resolves the verified socket pair; the browser never sends entities or per-bulb targets.
export function createSofaBrightness({ url, fetchImpl, clock, csrf }) {
    const root = node('section', '', 'apt-den-sofa');
    root.setAttribute('aria-label', 'Den socket controls'); root.hidden = true;
    const chooser = node('div', '', 'apt-ui-actions');
    chooser.setAttribute('role', 'group'); chooser.setAttribute('aria-label', 'Fixture controls');
    const button = (label, fn) => {
        const el = node('button', label, 'apt-ui-button is-small');
        el.type = 'button'; el.addEventListener('click', fn); return el;
    };
    const real = button('Installed sockets', () => changeMode('installed'));
    const simulated = button('Virtual sockets', () => changeMode('virtual'));
    chooser.append(real, simulated);
    const group = node('section');
    group.setAttribute('aria-label', 'Installed sofa lights');
    const heading = node('h3', 'Sofa lights', 'apt-ui-heading');
    const pairInfo = node('p', '', 'apt-ui-meta');
    const control = node('label');
    control.append(node('span', 'Sofa brightness'));
    const value = node('output');
    const slider = node('input', '', 'apt-ui-range');
    slider.type = 'range'; slider.min = '1'; slider.max = '100'; slider.step = '1';
    slider.setAttribute('aria-label', 'Sofa brightness'); control.append(value, slider);
    const status = node('p', '', 'apt-ui-copy'); status.setAttribute('role', 'status');
    const receipts = node('ul', '', 'apt-ui-list'); receipts.setAttribute('aria-label', 'Bulb confirmations');
    const checkLast = button('Check last adjustment', () => {
        if (retry && actionable() && retry.scope === scope(state)) void apply(retry.body, retry.state);
    });
    const learnButtons = Object.keys(activityName).map(activity =>
        [activity, button('Remember for ' + activityName[activity], () => void learn(activity))]);
    const saved = node('div', '', 'apt-den-sofa-saved');
    group.append(heading, pairInfo, control, status, receipts, checkLast, ...learnButtons.map(([, el]) => el), saved);
    root.append(chooser, group);
    let mode = 'installed', supported = false, negotiated = false, state = null;
    let read = null, nextRead = -Infinity, readAt = -Infinity, generation = 0, busy = false;
    let gesture = null, dragging = false, keys = false, interrupted = false, result = null, retry = null, prefs = [], prefsKey = '';
    let notice = '', unavailable = '';
    const visible = () => root.isConnected && !root.parentElement?.closest('[hidden]');
    const actionable = () => supported && negotiated && mode === 'installed' && visible() && state
        && clock() - readAt < 6500 && !busy;
    function cancelGesture() { gesture = null; dragging = keys = false; }
    function forgetResult() { result = retry = null; notice = ''; receipts.replaceChildren(); }
    function clearContext() { if (gesture) interrupted = true; cancelGesture(); forgetResult(); state = null; prefs = []; }
    function invalidate() { generation++; read?.abort(); read = null; busy = false; clearContext(); nextRead = -Infinity; }
    function changeMode(next) {
        if (!supported || mode === next) return;
        invalidate(); mode = next; render(); update(supported);
    }
    const saveable = activity => actionable() && result?.confirmed && result.canLearn && !result.learned
        && clock() - result.at < 120000 && result.activity === state.activity && Array.isArray(state.activities)
        && state.activities.includes(activity) && validActivity(activity) && state.activity === activity
        && result.scope === scope(state);

    function render() {
        root.hidden = !supported || !negotiated;
        root.dataset.sofaMode = mode;
        real.setAttribute('aria-pressed', String(mode === 'installed'));
        simulated.setAttribute('aria-pressed', String(mode === 'virtual'));
        group.hidden = mode !== 'installed';
        control.hidden = !state;
        slider.disabled = !actionable();
        if (state) {
            setText(pairInfo, state.sockets.map(s => 'Socket ' + socketNumber(s.id) + ' · ' + s.label
                + (nativeLevel(s.brightness) ? ' · ' + percent(s.brightness) + '%' : ' · level unavailable')).join(' / '));
            const known = state.sockets.map(s => s.brightness).filter(nativeLevel);
            const steady = known.length === 2 && percent(known[0]) === percent(known[1]);
            if (!gesture) slider.value = known.length ? String(Math.max(1, percent(known.reduce((a,b) => a+b, 0) / known.length))) : slider.min;
            setText(value, gesture ? gesture.level + '%' : steady ? percent(known[0]) + '%' : known.length === 2 ? 'Mixed levels' : 'Level unavailable');
            slider.setAttribute('aria-valuetext', value.textContent);
        } else setText(pairInfo, unavailable || 'Checking the installed bulbs…');
        setText(status, notice);
        checkLast.hidden = !(retry && actionable() && retry.scope === scope(state));
        for (const [activity, el] of learnButtons) el.hidden = !saveable(activity);
        const signature = JSON.stringify([prefs, !!actionable()]);
        if (signature !== prefsKey) {
            prefsKey = signature;
            saved.replaceChildren(...prefs.map(pref => {
                const row = node('div');
                const label = activityName[pref.activity];
                const undo = button('Undo', () => void undoPreference(pref));
                undo.setAttribute('aria-label', 'Undo saved preference for ' + label);
                undo.disabled = !actionable();
                row.append(node('span', 'Remembered ' + pref.brightness_pct + '% for ' + label), undo);
                return row;
            }));
        }
    }

    async function refresh() {
        const controller = read = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4500);
        try {
            const r = await fetchImpl(url, { signal: controller.signal, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
            const v = r.ok ? await r.json() : null;
            if (read !== controller) return;
            negotiated = !!v && typeof v.available === 'boolean';
            if (!validPair(v)) {
                clearContext();
                unavailable = Object.hasOwn(unavailableReason, v?.reason) ? unavailableReason[v.reason] : 'Sofa controls unavailable.';
            } else {
                if (state && scope(state) !== scope(v)) clearContext();
                if (state && state.activity !== v.activity) {
                    if (result) result.canLearn = false;
                    if (gesture) gesture.activity = null;
                }
                if (gesture && gesture.fence !== currentFence(v)) {
                    interrupted = true; cancelGesture(); notice = 'The lights changed. Adjust again from their current levels.';
                }
                state = v; readAt = clock(); unavailable = '';
                prefs = (Array.isArray(v.preferences) ? v.preferences : []).filter(p => p?.area === 'sofa' && validActivity(p.activity)
                    && nonempty(p.preference_id) && Number.isInteger(p.brightness_pct) && p.brightness_pct >= 1 && p.brightness_pct <= 100);
            }
        } catch {
            if (read === controller) { clearContext(); unavailable = 'Sofa controls unavailable.'; }
        } finally {
            clearTimeout(timeout);
            if (read === controller) { read = null; render(); }
        }
    }
    function update(enabled) {
        if (enabled !== supported) {
            invalidate(); supported = enabled; negotiated = false;
        }
        if (supported && visible() && mode === 'installed' && !busy && !read && clock() >= nextRead) {
            nextRead = clock() + 4000; void refresh();
        }
        render();
    }
    function start() {
        if (!actionable() || interrupted) return;
        if (!gesture) gesture = { fence: currentFence(state), activity: state.activity, level: Number(slider.value), changed: false };
    }
    slider.addEventListener('pointerdown', e => { interrupted = false; start(); dragging = !!gesture; if (dragging) slider.setPointerCapture(e.pointerId); });
    slider.addEventListener('pointercancel', () => { cancelGesture(); render(); });
    slider.addEventListener('keydown', e => {
        if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(e.key)) {
            if (!e.repeat) interrupted = false;
            start(); keys = !!gesture;
        } else if (e.key === 'Escape') { cancelGesture(); render(); }
    });
    slider.addEventListener('input', () => {
        start(); if (!gesture) return;
        gesture.level = Number(slider.value); gesture.changed = true; render();
    });
    slider.addEventListener('pointerup', () => { dragging = false; void commit(); });
    slider.addEventListener('keyup', () => { if (keys) { keys = false; void commit(); } });
    slider.addEventListener('change', () => { if (!keys && !dragging) void commit(); });
    slider.addEventListener('blur', () => { if (gesture && !dragging) { cancelGesture(); render(); } });
    async function write(body) {
        const r = await fetchImpl(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
            signal: AbortSignal.timeout(body.action === 'apply' ? 60000 : 10000), headers: { 'Content-Type': 'application/json', Accept: 'application/json', [csrf]: '1' },
            body: JSON.stringify(body) });
        if (!r.ok) throw new Error(r.status === 409 ? 'The room or switch changed. Check the current levels.' : 'Home could not confirm this request.');
        return r.json();
    }
    function begin(text) {
        read?.abort(); read = null; busy = true; notice = text; render(); return generation;
    }
    function finish(version) {
        if (version !== generation) return;
        busy = false; nextRead = -Infinity; update(supported);
    }
    async function commit() {
        const drag = gesture; cancelGesture();
        if (!drag?.changed || !actionable() || drag.fence !== currentFence(state)) { render(); return; }
        const body = retry?.scope === scope(state) && retry.body.brightness_pct === drag.level ? retry.body : {
            action: 'apply', event_id: crypto.randomUUID(), visit_id: state.visit_id, mapping_revision: state.mapping_revision,
            epoch: state.epoch, control_revision: state.control_revision, brightness_pct: drag.level };
        await apply(body, body === retry?.body ? retry.state : { ...state, activity: drag.activity });
    }
    async function apply(body, current) {
        forgetResult();
        retry = { scope: scope(current), body, state: current };
        const version = begin('Waiting for both bulbs…');
        try {
            const a = await write(body);
            if (version !== generation) return;
            if (a.event_id !== body.event_id || a.visit_id !== body.visit_id || a.mapping_revision !== body.mapping_revision
                || a.brightness_pct !== body.brightness_pct || !Array.isArray(a.receipts)) throw new Error('Home could not match the bulb confirmations.');
            const rows = current.sockets.map(s => {
                const matches = a.receipts.filter(r => r?.entity === s.entity);
                const receipt = matches.length === 1 ? matches[0] : null;
                const ok = receipt?.status === 'confirmed' && nativeLevel(receipt.brightness);
                return { ok, line: 'Socket ' + socketNumber(s.id) + ' · ' + s.label + ' · '
                    + (ok ? percent(receipt.brightness) + '% confirmed' : 'unconfirmed') };
            });
            const confirmed = a.status === 'confirmed' && a.receipts.length === 2 && rows.every(row => row.ok);
            receipts.replaceChildren(...rows.map(row => node('li', row.line)));
            result = { scope: scope(current), body, confirmed, canLearn: a.can_learn === true,
                activity: current.activity, at: clock(), learned: false };
            retry = null;
            notice = confirmed ? (validActivity(current.activity) ? 'Both bulbs confirmed.'
                : 'Both bulbs confirmed. Sofa activity was unclear, so this adjustment is unattributed.')
                : 'Adjustment not confirmed by both bulbs.';
        } catch (e) { if (version === generation) notice = e.message || 'Home could not confirm this request.'; }
        finally { finish(version); }
    }

    async function learn(activity) {
        if (!saveable(activity)) return;
        const { body } = result;
        const version = begin('Saving your preference…');
        try {
            const p = await write({ action: 'learn', event_id: body.event_id, visit_id: body.visit_id,
                mapping_revision: body.mapping_revision, activity });
            if (version !== generation) return;
            if (p.status !== 'saved' || !nonempty(p.preference_id) || p.activity !== activity || p.area !== 'sofa'
                || p.brightness_pct !== body.brightness_pct) throw new Error('Home could not confirm the saved preference.');
            result.learned = true; prefs = [...prefs.filter(old => old.activity !== activity), p];
            notice = 'Preference saved.';
        } catch (e) { if (version === generation) notice = e.message || 'Home could not save the preference.'; }
        finally { finish(version); }
    }
    async function undoPreference(pref) {
        if (!actionable() || !prefs.some(p => p.preference_id === pref.preference_id)) return;
        const version = begin('Removing the preference…');
        try {
            const p = await write({ action: 'undo', preference_id: pref.preference_id });
            if (version !== generation) return;
            if (p.status !== 'removed' || p.preference_id !== pref.preference_id) throw new Error('Home could not confirm the removal.');
            prefs = prefs.filter(old => old.preference_id !== pref.preference_id);
            notice = 'Preference removed.';
        } catch (e) { if (version === generation) notice = e.message || 'Home could not remove the preference.'; }
        finally { finish(version); }
    }
    return { element: root, update, reset() { invalidate(); mode = 'installed'; supported = negotiated = false; render(); } };
}
