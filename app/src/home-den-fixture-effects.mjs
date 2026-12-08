const TARGETS = {
    page: 'Reader’s page',
    desk_surface: 'Desk surface',
    eye_line: 'Monitor user’s eye line',
    neighbor_seat: 'Neighboring seat',
};
const words = value => String(value || '').replaceAll('_', ' ');
function element(tag, text) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
}

/** The inspector compares alternatives returned for one frozen snapshot. */
export function createFixtureEffects(read, displayedDecision) {
    const section = element('details'), status = element('p'), reload = element('button', 'Refresh comparison');
    section.dataset.denFixtureEffects = '';
    status.setAttribute('role', 'status');
    reload.type = 'button';
    reload.className = 'home-den-live-coordinator-button';
    const label = element('label', 'Preview a change '), select = element('select');
    label.append(select);
    const sourceLabel = element('label', 'Room snapshot '), source = element('select');
    sourceLabel.append(source);
    const results = element('div');
    section.append(element('summary', 'Fixture effects'), status, sourceLabel, label, results, reload);
    let inflight = null, candidates = [], snapshots = [];

    function showSnapshot(index, previous) {
        const item = snapshots[index];
        candidates = item?.comparison?.candidates || [];
        select.replaceChildren();
        for (const row of candidates) {
            const option = element('option', row.label);
            option.value = row.id;
            select.append(option);
        }
        if (candidates.some(row => row.id === previous)) select.value = previous;
        else if (candidates.some(row => row.id === 'proposal')) select.value = 'proposal';
        section.dataset.snapshot = item.comparison.snapshot_sha256 || '';
        const revision = item.room_state_id?.revision;
        status.textContent = Number.isSafeInteger(revision) ? 'Predicted effects · room snapshot ' + revision : 'Predicted effects for this snapshot';
        render();
    }

    function render() {
        const choice = candidates.find(row => row.id === select.value);
        label.hidden = !choice;
        results.replaceChildren();
        if (!choice) return;
        for (const [key, name] of Object.entries(TARGETS)) {
            const target = choice.targets?.[key], row = element('div');
            row.append(element('strong', name));
            const brightness = target?.brightness, warmth = target?.warmth;
            row.append(element('p', 'Brightness · ' + words(brightness?.direction || 'unknown') +
                ' · Warmth · ' + words(warmth?.direction || 'unknown')));
            if (target?.qualifier) row.append(element('small', target.qualifier));
            const evidence = element('details');
            evidence.append(element('summary', 'Evidence for ' + name.toLowerCase()));
            for (const [axis, estimate] of [['Brightness', brightness], ['Warmth', warmth]]) {
                const basis = words(estimate?.basis || 'unknown');
                const refs = Array.isArray(estimate?.refs) ? estimate.refs.join(', ') : '';
                evidence.append(element('p', [axis, basis, estimate?.reason, refs].filter(Boolean).join(' · ')));
            }
            if (target?.zone && target?.location_basis) {
                evidence.append(element('p', 'Location · ' + [words(target.zone), words(target.location_basis)].join(' · ')));
            }
            if (key === 'page') {
                const adequacy = target?.adequacy;
                row.append(element('p', 'Page lighting now · ' + words(adequacy?.value || 'unknown')));
                if (adequacy?.basis || adequacy?.reason || adequacy?.ref || adequacy?.refs?.length) {
                    evidence.append(element('p', ['Page lighting', words(adequacy.basis), adequacy.reason, adequacy.ref,
                        ...(adequacy.refs || [])].filter(Boolean).join(' · ')));
                }
            }
            row.append(evidence);
            results.append(row);
        }
    }
    function clear() {
        inflight?.abort();
        inflight = null;
        snapshots = []; candidates = [];
        delete section.dataset.snapshot;
        source.replaceChildren();
        sourceLabel.hidden = true;
        select.replaceChildren();
        status.textContent = '';
        render();
    }
    async function load() {
        const previous = select.value;
        clear();
        const request = new AbortController();
        inflight = request;
        status.textContent = 'Loading fixture effects…';
        try {
            const data = await read(request.signal);
            if (request.signal.aborted) return;
            if (data?.schema !== 'den-fixture-effects-1') throw Error();
            if (data.status !== 'available' || !Array.isArray(data.comparison?.candidates) || !data.comparison.candidates.length) {
                status.textContent = data.reason || 'No fixture comparison is available for this room snapshot.';
                return;
            }
            snapshots = [data];
            const recorded = data.recorded;
            if (recorded?.decision_id && recorded.decision_id === displayedDecision() && recorded.comparison?.candidates?.length) {
                snapshots.push(recorded);
                for (const text of ['Current room', 'When this decision was made']) source.append(element('option', text));
                sourceLabel.hidden = false;
            }
            showSnapshot(0, previous);
        } catch {
            if (!request.signal.aborted) status.textContent = 'Couldn’t load fixture effects. Try refreshing the comparison.';
        } finally {
            if (inflight === request) inflight = null;
        }
    }
    select.addEventListener('change', render);
    source.addEventListener('change', () => showSnapshot(source.selectedIndex, select.value));
    reload.addEventListener('click', () => { if (section.open) void load(); });
    section.addEventListener('toggle', () => { if (section.open) void load(); else clear(); });
    clear();
    return {element: section, decisionChanged(id) {
        if (snapshots.length === 2 && snapshots[1].decision_id !== id) {
            snapshots.length = 1;
            source.replaceChildren();
            sourceLabel.hidden = true;
            showSnapshot(0, select.value);
        }
    }, reset() { section.open = false; clear(); }};
}
