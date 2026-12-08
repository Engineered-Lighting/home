const reasonText = {
    owner_control_unconfigured: 'Manual control hasn’t been connected.',
    installed_control_unconfigured: 'Manual control hasn’t been connected.',
    fresh_occupied_visit_required: 'Waiting for a current occupied visit.',
    gesture_context_changed: 'The room changed. Check the latest settings.',
    manual_off: 'The wall switch is holding this light off.',
};
const words = value => String(value || '').replaceAll('_', ' ');
const reason = value => reasonText[value] || words(value);
const pct = value => Number.isInteger(value) ? value + '%' : '—';
function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (cls) el.className = cls;
    return el;
}
function button(label, click) {
    const el = node('button', label, 'apt-ui-button');
    el.type = 'button'; el.addEventListener('click', click);
    return el;
}
const fence = state => [state.visit_id, state.mapping_revision, state.epoch, state.control_revision];
const sameVisit = (a, b) => !!a && !!b && a.visit_id === b.visit_id && a.epoch === b.epoch && a.mapping_revision === b.mapping_revision;
const number = id => /mount-(\d+)$/.exec(id)?.[1];
function targetLabel(row) {
    const n = number(row.id);
    if (!n) return row.label || words(row.id);
    return new RegExp('(?:^|\\D)' + n + '(?:$|\\D)').test(row.label || '') ? row.label : 'Socket ' + n + (row.label ? ' · ' + row.label : '');
}

export function createInstalledControls({ url, fetchImpl, clock, csrf, writes }) {
    const root = node('section', '', 'den-installed');
    root.setAttribute('aria-label', 'Den fixture controls');
    const chooser = node('div', '', 'apt-ui-seg is-full');
    chooser.setAttribute('role', 'group'); chooser.setAttribute('aria-label', 'Fixture view');
    const installed = button('Installed', () => switchTo('installed'));
    const virtual = button('Virtual', () => switchTo('virtual'));
    chooser.append(installed, virtual);
    const body = node('div'), headline = node('h2', 'Installed lights', 'apt-ui-title');
    const availability = node('p', '', 'apt-ui-meta'), list = node('div'), notice = node('div');
    notice.className = 'den-installed-result'; notice.setAttribute('role', 'status');
    const lessons = node('details'); lessons.append(node('summary', 'Lighting preferences'));
    const saved = node('div'); lessons.append(saved);
    body.append(headline, availability, list, notice, lessons); root.append(chooser, body);
    let state, view = 'installed', last = -Infinity, nextRead = -Infinity, generation = 0;
    let reading, busy = false, running = false, gesture, signature, operation, lastLesson, retry;
    const rows = new Map();
    const visible = () => view === 'installed' && root.isConnected && !root.closest('[hidden]');
    const writable = () => writes && visible() && !busy && running && state?.available === true && clock() - last < 6500;
    function modes() {
        root.dataset.denFixtureView = view; body.hidden = view !== 'installed';
        installed.setAttribute('aria-pressed', String(view === 'installed'));
        virtual.setAttribute('aria-pressed', String(view === 'virtual'));
    }
    function switchTo(next) {
        if (view === next) return;
        generation++; reading?.abort(); reading = null; gesture = null; view = next;
        last = nextRead = -Infinity; modes(); syncEnabled(); void refresh();
    }
    function syncEnabled() {
        for (const control of list.querySelectorAll('input,button')) {
            const row = rows.get(control.dataset.target);
            control.disabled = !writable() || !row?.available || (control.dataset.channel === 'kelvin' && row.on === false);
        }
        for (const control of [...notice.querySelectorAll('button,select'), ...saved.querySelectorAll('button')]) control.disabled = !writable();
    }
    function fmt(row) {
        const parts = [row.on === true ? 'On' : row.on === false ? 'Off' : 'Mixed or unknown'];
        if (row.on !== false && Number.isInteger(row.brightness_pct)) parts.push(pct(row.brightness_pct));
        if (row.on !== false && Number.isInteger(row.kelvin)) parts.push(row.kelvin + ' K');
        return parts.join(' · ');
    }
    function stage(el) {
        if (writable()) gesture = {el, at: JSON.stringify(fence(state))};
    }
    function addRange(container, row, channel, label, value, min, max, step, unit) {
        const wrap = node('label', '', 'den-installed-slider');
        const el = node('input'), output = node('span', value == null ? '—' : value + unit);
        el.type = 'range'; el.min = min; el.max = max; el.step = step;
        el.dataset.target = row.id; el.dataset.channel = channel;
        el.setAttribute('aria-label', targetLabel(row) + ' ' + label.toLowerCase());
        // With mixed readbacks the track initializes at its midpoint and the text stays unknown until touched.
        el.value = value ?? (min + max) / 2;
        el.addEventListener('pointerdown', () => stage(el));
        el.addEventListener('keydown', () => { if (gesture?.el !== el) stage(el); });
        el.addEventListener('pointercancel', () => { gesture = null; draw(true); });
        el.addEventListener('blur', () => { if (gesture?.el === el) { gesture = null; draw(true); } });
        el.addEventListener('input', () => { output.textContent = el.value + unit; });
        el.addEventListener('change', () => {
            const began = gesture; gesture = null;
            if (began && (began.el !== el || began.at !== JSON.stringify(fence(state)))) {
                notice.replaceChildren(node('p', 'The room changed during your adjustment. Try again.')); draw(true); return;
            }
            void apply(row.id, channel, Number(el.value));
        });
        wrap.append(node('span', label), el, output); container.append(wrap);
    }
    function controlRow(row) {
        const box = node('section', '', 'den-installed-row'), top = node('div', '', 'den-installed-title');
        box.dataset.fixtureTarget = row.id;
        top.append(node('strong', targetLabel(row)), node('span', fmt(row), 'apt-ui-meta'));
        const channels = Array.isArray(row.channels) ? row.channels : [];
        if (channels.includes('power')) {
            const power = button(row.on === true ? 'Turn off' : 'Turn on', () => void apply(row.id, 'power', row.on !== true));
            power.setAttribute('aria-label', power.textContent + ' ' + targetLabel(row));
            power.dataset.target = row.id; top.append(power);
        }
        box.append(top);
        if (channels.includes('brightness')) addRange(box, row, 'brightness', 'Brightness', row.brightness_pct, 1, 100, 1, '%');
        if (channels.includes('kelvin') && Number.isInteger(row.min_kelvin) && row.max_kelvin > row.min_kelvin) {
            addRange(box, row, 'kelvin', 'White', row.kelvin, row.min_kelvin, row.max_kelvin, 1, ' K');
        }
        if (row.reason && state?.available && row.available !== true) box.append(node('small', reason(row.reason)));
        return box;
    }
    function draw(force = false) {
        if (!state) { syncEnabled(); return; }
        const targets = Array.isArray(state.targets) ? state.targets : [];
        const prefs = Array.isArray(state.preferences) ? state.preferences : [];
        const key = JSON.stringify([targets, prefs, state.visit_id, state.available]);
        if (force || (key !== signature && !gesture && !busy)) {
            signature = key; rows.clear();
            const area = node('details'); area.append(node('summary', 'Adjust an area'));
            area.open = list.querySelector('details')?.open ?? false;
            const elements = [];
            for (const row of targets) {
                if (!row || typeof row.id !== 'string') continue;
                rows.set(row.id, row);
                if (row.id.startsWith('area:')) area.append(controlRow(row));
                else elements.push(controlRow(row));
            }
            list.replaceChildren(...elements, ...(area.children.length > 1 ? [area] : []));
            saved.replaceChildren();
            for (const pref of prefs) {
                const p = node('p', pref.label || [pref.scope, pref.area, pref.activity, pref.direction].filter(Boolean).map(words).join(' · '));
                if (pref.kind === 'trend') p.append(node('small', 'Pattern across comparable visits'));
                if (pref.kind === 'explicit') p.append(node('small', 'Saved preference'));
                if (pref.id) p.append(' ', button('Undo', () => void undo(pref.id)));
                saved.append(p);
            }
            lessons.hidden = !saved.childElementCount;
            placeNotice();
        }
        syncEnabled();
    }
    function placeNotice() {
        const row = operation && [...list.querySelectorAll('[data-fixture-target]')].find(el => el.dataset.fixtureTarget === operation.target);
        if (row) row.append(notice);
        else body.insertBefore(notice, lessons);
    }
    async function refresh() {
        if (!running || !visible() || busy || reading || clock() < nextRead) return;
        nextRead = clock() + 2500;
        const request = new AbortController(); reading = request;
        try {
            const r = await fetchImpl(url, {credentials:'same-origin', cache:'no-store', signal:request.signal});
            const next = await r.json();
            if (request.signal.aborted) return;
            if (!r.ok || next?.schema !== 'den-installed-control-1' || !Array.isArray(next.targets)) throw Error();
            if (state && !sameVisit(next, state)) {
                lastLesson = retry = operation = gesture = null; notice.replaceChildren();
            }
            state = next; last = clock();
            availability.textContent = !writes ? 'Read only · manual control is off.' : next.available ? '' : reason(next.reason) || 'Readings unavailable.';
            availability.hidden = !availability.textContent;
            draw();
        } catch {
            if (!request.signal.aborted) {
                last = -Infinity; availability.hidden = false;
                availability.textContent = state ? 'Connection lost · last reported settings shown.' : 'Waiting for installed light readings.';
                syncEnabled();
            }
        } finally { if (reading === request) reading = null; }
    }
    async function post(payload, pendingText, receive) {
        if (!writable()) return;
        reading?.abort(); reading = null;
        const version = generation; busy = true; syncEnabled();
        notice.replaceChildren(node('p', pendingText)); placeNotice();
        try {
            const r = await fetchImpl(url, {method:'POST', credentials:'same-origin', cache:'no-store',
                headers:{'Content-Type':'application/json', [csrf]:'1'}, body:JSON.stringify(payload)});
            const result = await r.json();
            if (version !== generation) return;
            if (!r.ok) throw Error(reason(result?.error) || 'Home could not confirm the change.');
            receive(result);
        } catch (error) {
            if (version !== generation) return;
            notice.replaceChildren(node('p', error.message || 'Confirmation unavailable.'));
            if (payload.action === 'apply') {
                retry = payload;
                notice.append(button('Check or retry adjustment', () => { if (retry === payload) void submitAdjustment(payload); }));
            }
        } finally {
            busy = false; nextRead = -Infinity; signature = undefined; syncEnabled(); void refresh();
        }
    }
    async function apply(id, channel, value) {
        if (!writable() || !rows.get(id)?.available) return;
        operation = {target:id}; lastLesson = retry = null;
        const {visit_id, mapping_revision, epoch, control_revision} = state;
        await submitAdjustment({action:'apply', event_id:crypto.randomUUID(), target:id, channel, value, visit_id, mapping_revision, epoch, control_revision});
    }
    async function submitAdjustment(payload) {
        await post(payload, 'Waiting for Victoria…', result => {
            if (result.event_id !== payload.event_id || !['confirmed','partial','unconfirmed','rejected'].includes(result.status)) throw Error('Confirmation unavailable.');
            retry = null;
            const states = {confirmed:'Victoria confirmed the adjustment.',partial:'Partially confirmed.',unconfirmed:'Adjustment unconfirmed.',rejected:'Adjustment declined.'};
            notice.replaceChildren(node('p', states[result.status] + (result.reason ? ' ' + reason(result.reason) : '')));
            for (const row of result.receipts || []) {
                const actual = row.actual;
                const values = ['Socket ' + (number(row.socket) || row.socket), words(row.status)];
                if (actual?.on === false) values.push('Off');
                if (actual?.on === true && Number.isInteger(actual.brightness)) values.push(pct(Math.round(actual.brightness * 100 / 255)));
                if (actual?.on === true && Number.isInteger(actual.kelvin)) values.push(actual.kelvin + ' K');
                notice.append(node('small', values.join(' · ')));
            }
            if (result.status === 'confirmed' && result.lesson?.activity) {
                lastLesson = payload.event_id;
                const learn = scope => { if (lastLesson === payload.event_id) void remember(payload.event_id, scope); };
                notice.append(button(result.lesson.label || 'Remember for ' + words(result.lesson.area) + ' ' + words(result.lesson.activity), () => learn('household')));
                if (result.lesson.scopes?.includes('owner')) notice.append(button('Remember for me', () => learn('owner')));
            }
        });
    }
    async function remember(id, scope) {
        await post({action:'remember',event_id:id,scope}, 'Saving preference…', r => {
            if (r.status !== 'saved' || !r.preference_id) throw Error('Preference could not be confirmed.');
            lastLesson = null; notice.replaceChildren(node('p', 'Preference saved.'), button('Undo', () => void undo(r.preference_id)));
        });
    }
    async function undo(id) {
        await post({action:'undo',preference_id:id}, 'Updating preference…', r => {
            if (r.status !== 'removed') throw Error('Preference change could not be confirmed.');
            notice.replaceChildren(node('p', 'Preference removed.'));
        });
    }
    modes(); lessons.hidden = true;
    return {element:root, update(connected) {
        if (running !== connected) {
            running = connected;
            if (!running) { reading?.abort(); reading = null; last = -Infinity; syncEnabled(); }
        }
        void refresh();
    }, reset() {
        generation++; reading?.abort(); reading = null; running = false; last = nextRead = -Infinity;
        gesture = state = signature = operation = retry = lastLesson = null; rows.clear(); list.replaceChildren();
        notice.replaceChildren(); body.insertBefore(notice, lessons); saved.replaceChildren(); lessons.hidden = true;
    }};
}
