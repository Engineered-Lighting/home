function el(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
}
const words = v => typeof v === 'string' ? v.replaceAll('_', ' ') : '';
const readable = items => items.map(words).filter(Boolean).join(' · ');
const POLL_MS = 2000;

function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
}

function socketLabel(row) {
    return 'Socket ' + (/mount-(\d+)$/.exec(row.socket || '')?.[1] || row.socket);
}

function targetLevels(row) {
    if (row.disposition !== 'change' || !row.target) return [];
    if (row.target.on === false) return ['Off'];
    const values = [];
    if (Number.isInteger(row.target.brightness)) values.push(Math.round(row.target.brightness * 100 / 255) + '%');
    if (Number.isInteger(row.target.kelvin)) values.push(row.target.kelvin + ' K');
    return values;
}

export function createScenePolicy(read, clock = () => performance.now()) {
    const root = el('details'), status = el('p'), body = el('div'), refresh = el('button', 'Refresh room proposal');
    root.dataset.denScenePolicy = ''; root.append(el('summary', 'Room proposal · M4'), status, body, refresh);
    status.setAttribute('role', 'status'); refresh.type = 'button'; refresh.className = 'apt-ui-button';
    const summary = el('div'), sockets = el('details'), rows = el('div');
    sockets.append(el('summary', 'What each socket would do'), rows);
    body.append(el('small', 'Proposal only'), summary, sockets);
    body.hidden = true;
    let active = false, request = null, due = -Infinity, signature;

    function clear() {
        request?.abort(); request = null; due = -Infinity;
        body.hidden = true; signature = undefined;
        delete root.dataset.snapshot;
    }
    function render(data) {
        if (data?.schema !== 'den-scene-policy-1') throw Error();
        const r = data.ranking;
        if (data.status !== 'available') {
            setText(status, data.reason || 'Waiting for a room proposal.');
            delete root.dataset.snapshot; body.hidden = true;
            return;
        }
        const candidates = Array.isArray(r?.candidates) ? r.candidates : [];
        const chosen = candidates.find(row => row.id === r.selected_id);
        if (!chosen) throw Error();
        root.dataset.snapshot = r.input_sha256;
        const source = data.basis === 'planner_decision' ? 'Recorded M4 proposal'
            : data.basis === 'recorded_decision' ? 'At the recorded decision' : 'Current room';
        const dispositions = chosen.dispositions || [];
        const changes = dispositions.filter(row => row.disposition === 'change');
        let headline = chosen.label;
        if (headline === 'Alternative setting' && changes.length === 1 && targetLevels(changes[0]).length) {
            headline = [socketLabel(changes[0]), ...targetLevels(changes[0])].join(' · ');
        }
        setText(status, source + ' · ' + headline);
        const notes = [[r.reason || chosen.reason]];
        for (const need of r.needs || []) notes.push([readable([need.person, need.zone, need.activity]), need.reason]);
        const others = candidates.filter(row => row.id !== chosen.id && r.tied_ids?.includes(row.id));
        if (others.length) notes.push(['Also acceptable · ' + others.map(row => row.label).join(', ')]);
        const lines = dispositions.map(row => [socketLabel(row), words(row.disposition), ...targetLevels(row)].join(' · '));
        const next = JSON.stringify([notes, lines]);
        if (signature !== next) {
            signature = next;
            summary.replaceChildren(...notes.map(([text, reason]) => {
                const p = el('p', text);
                if (reason) p.append(el('small', reason));
                return p;
            }));
            rows.replaceChildren(...lines.map(text => el('p', text)));
        }
        body.hidden = false;
    }
    function visible() {
        return active && root.open && root.isConnected && !document.hidden && !root.closest('[hidden]')
            && (root.checkVisibility ? root.checkVisibility({visibilityProperty: true}) : root.getClientRects().length > 0);
    }
    async function load(force = false) {
        if (!visible() || request || (!force && clock() < due)) return;
        const curr = new AbortController(); request = curr; due = clock() + POLL_MS;
        if (!status.textContent) setText(status, 'Reading the room proposal…');
        try {
            const result = await read(curr.signal);
            if (!curr.signal.aborted && visible()) render(result);
        } catch {
            if (!curr.signal.aborted) {
                setText(status, 'Room proposal unavailable. Try refreshing.');
                delete root.dataset.snapshot; body.hidden = true;
            }
        }
        finally { if (request === curr) request = null; }
    }
    root.addEventListener('toggle', () => {
        if (root.open) void load();
        else { clear(); setText(status, ''); }
    });
    refresh.addEventListener('click', () => void load(true));
    return {
        element: root,
        update(enabled) {
            active = enabled;
            refresh.disabled = !enabled;
            if (!enabled) {
                if (request || !body.hidden) clear();
                if (root.open) setText(status, 'Room planner is inactive.');
            } else if (root.open && (request || clock() >= due)) {
                if (visible()) void load();
                else if (request) clear();
            }
        },
        reset() { active = false; root.open = sockets.open = false; clear(); setText(status, ''); },
    };
}
