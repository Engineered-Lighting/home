/* The map uses the exact spatial evidence retained with a lighting decision. The private layout
 * GET is a separate, static view when there is no decision map, never a source of historical data. */
const SVG = 'http://www.w3.org/2000/svg';
const xy = point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
const polygonPoints = polygon => Array.isArray(polygon) && polygon.length >= 3 && polygon.every(xy) ? polygon : [];
const timeLabel = stamp => new Date(stamp * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
export const socketNumber = id => typeof id === 'string' ? id.match(/(?:^|-)(0[1-4])(?:-virtual-fixture)?$/)?.[1] || '' : '';

function node(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
}

function svg(tag, attrs, text) {
    const el = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    if (text !== undefined) el.textContent = text;
    return el;
}

function floorPlan(spatial, bulbs, trail, sofa, desk) {
    const seat = spatial.seat_xy_m ?? spatial.sofa_xy;
    const latest = trail.at(-1);
    const sigma = latest?.sigma_m;
    const points = [...sofa, ...desk, ...bulbs.map(b => b.xy), ...trail.map(p => p.xy_m)];
    if (xy(seat)) points.push(seat);
    if (Number.isFinite(sigma) && sigma > 0) {
        const [x, y] = latest.xy_m;
        points.push([x - sigma, y - sigma], [x + sigma, y + sigma]);
    }
    // The room and uncertainty circle use one metric scale on both axes.
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const scale = Math.min(218 / Math.max(.1, maxX - minX), 176 / Math.max(.1, maxY - minY));
    const project = ([x, y]) => [140 + (x - (minX + maxX) / 2) * scale, 108 - (y - (minY + maxY) / 2) * scale];
    const shape = (tag, positions, attrs) => svg(tag, { points: positions.map(p => project(p).join(',')).join(' '), ...attrs });
    const circle = (point, radius, attrs) => {
        const [cx, cy] = project(point);
        return svg('circle', { cx, cy, r: radius, ...attrs });
    };
    const drawing = svg('svg', { viewBox: '0 0 280 216', role: 'img', 'aria-label': 'Overhead map of den ceiling sockets and registered seating' });
    for (const [name, polygon] of [['Desk', desk], ['Sofa', sofa]]) {
        if (polygon.length < 3) continue;
        const outline = shape('polygon', polygon, { fill: 'var(--apt-fill-2)', stroke: 'var(--hg-fg-4)', 'stroke-width': 1.4 });
        outline.append(svg('title', {}, name));
        drawing.append(outline);
    }
    if (xy(seat)) {
        const [x, y] = project(seat);
        drawing.append(circle(seat, 3.4, { fill: 'var(--hg-fg-2)' }),
            svg('text', { x: x - 7, y: y + 4, 'text-anchor': 'end', fill: 'var(--apt-text)', 'font-size': 11 }, 'Sofa'));
    }
    if (latest) {
        if (Number.isFinite(sigma) && sigma > 0) drawing.append(circle(latest.xy_m, sigma * scale,
            { fill: 'var(--apt-fill)', stroke: 'var(--hg-fg-3)', 'stroke-dasharray': '3 2', 'data-reading-uncertainty': '' }));
        if (trail.length > 1) drawing.append(shape('polyline', trail.map(p => p.xy_m), { fill: 'none', stroke: 'var(--hg-fg-3)', 'stroke-width': 1.5 }));
        for (const p of trail) drawing.append(circle(p.xy_m, p === latest ? 3.8 : 1.8, { fill: p === latest ? 'var(--hg-fg-0)' : 'var(--hg-fg-3)' }));
    }
    for (const bulb of bulbs) {
        const [x, y] = project(bulb.xy);
        const group = svg('g', { 'data-socket': bulb.number });
        group.append(svg('title', {}, 'Socket ' + bulb.number + ' · ' + bulb.label));
        if (bulb.target) group.append(circle(bulb.xy, 15, { fill: 'none', stroke: 'var(--hg-fg-1)', 'stroke-width': 2 }));
        const lit = (bulb.confirmed || bulb).on === true;
        group.append(circle(bulb.xy, 11, { fill: lit ? 'var(--apt-warm)' : 'var(--apt-surface-raised)',
            stroke: bulb.eligible ? 'var(--hg-fg-1)' : 'var(--hg-fg-3)', 'stroke-dasharray': bulb.verified ? 'none' : '2 2' }));
        group.append(svg('text', { x, y: y + 4, 'text-anchor': 'middle', fill: lit ? 'var(--hg-bg-0)' : 'var(--apt-text)',
            'font-size': 10.8, 'font-weight': 600 }, bulb.number));
        drawing.append(group);
    }
    return drawing;
}

export function createReadingMap({ readLayout, labels, sceneWords }) {
    const element = node('details'), summary = node('summary', 'Reading decision map');
    element.className = 'home-den-reading-map';
    const content = node('div');
    element.append(summary, content);
    let decision = null, layout = null, request = null, error = '', enabled = null;

    function render() {
        if (!element.open || !enabled) return;
        const local = decision?.local_reading;
        const snapshot = local?.spatial;
        const spatial = snapshot || layout;
        if (!spatial) {
            content.replaceChildren(node('p', error || 'Loading registered sockets…'));
            return;
        }
        const receipt = snapshot && decision.receipt?.decision_id === decision.decision_id ? decision.receipt : null;
        const bulbs = (Array.isArray(spatial.sockets) ? spatial.sockets : []).filter(row => xy(row?.xy_m ?? row?.xy) && socketNumber(row.id)).slice(0, 4).map(row => {
            const entity = row.entity;
            const eligible = Boolean(snapshot && row.verified && row.eligible);
            const target = eligible && Array.isArray(decision.targets) && decision.targets.find(t => local.areas?.[t?.area]?.includes(entity));
            return { ...row, xy: row.xy_m ?? row.xy, number: socketNumber(row.id),
                label: Object.hasOwn(labels, entity) ? labels[entity] : 'Unassigned', eligible, target,
                confirmed: target && receipt?.confirmed_entities?.[entity] };
        }).sort((a, b) => a.number.localeCompare(b.number));
        if (!bulbs.length) {
            content.replaceChildren(node('p', 'Registered socket positions are unavailable.'));
            return;
        }
        const header = snapshot ? (Number.isFinite(decision.completed_at) ? 'Decision at ' + timeLabel(decision.completed_at) : 'Decision snapshot')
            : 'Registered layout · No reading map for the latest decision';
        const trail = snapshot && Array.isArray(snapshot.trail) ? snapshot.trail.filter(p => xy(p?.xy_m) && Number.isFinite(p.age_s) && p.age_s >= 0).slice(-8) : [];
        const figure = node('figure'), sofa = polygonPoints(spatial.sofa_polygon_xy_m), desk = polygonPoints(spatial.desk_polygon_xy_m);
        figure.append(floorPlan(spatial, bulbs, trail, sofa, desk));
        const latest = trail.at(-1);
        const details = [];
        if (latest) {
            const seconds = Math.max(...trail.map(p => p.age_s)) - Math.min(...trail.map(p => p.age_s));
            details.push('Latest position (large dot) ' + latest.age_s.toFixed(1) + ' s before the input snapshot');
            if (seconds > 0) details.push('trail ' + seconds.toFixed(1) + ' s');
            if (Number.isFinite(latest.sigma_m) && latest.sigma_m > 0) details.push('dashed ring · ' + Math.round(latest.sigma_m * 100) + ' cm reported uncertainty');
        } else if (snapshot) details.push('No recent position in this decision');
        if (!desk.length) details.push('Desk outline unavailable');
        if (!sofa.length) details.push('Sofa outline unavailable');
        if (details.length) figure.append(node('figcaption', details.join(' · ')));
        const list = node('ul');
        for (const b of bulbs) {
            const row = node('li'), title = node('strong', b.number + ' · ' + b.label);
            const facts = [];
            if (!b.verified) facts.push('Unverified');
            if (snapshot) {
                if (typeof b.on === 'boolean') facts.push('Observed ' + sceneWords(b));
                if (b.target) {
                    facts.push('Proposed ' + sceneWords(b.target));
                    facts.push(b.confirmed ? 'Confirmed ' + sceneWords(b.confirmed) : 'No confirmed reading');
                } else if (b.eligible) facts.push('Eligible');
                if (Number.isFinite(b.distance_m) && b.distance_m >= 0) facts.push(b.distance_m.toFixed(1) + ' m horizontally');
            } else if (b.verified) facts.push('Verified');
            row.append(title, node('span', facts.join(' · ')));
            list.append(row);
        }
        const basis = { near_sofa_consensus: 'The same sofa lights remained nearby across recent positions.',
            inside_sofa: 'The tracked position was inside the registered sofa area.',
            uncertain: 'The position was uncertain at decision time.' }[snapshot?.basis];
        content.replaceChildren(node('p', header), figure, ...(basis ? [node('p', basis)] : []), list);
    }

    function refresh() {
        if (!element.open || !enabled) return;
        if (!decision?.local_reading?.spatial && !layout && !request && !error) {
            const loading = request = new AbortController();
            readLayout(loading.signal).then(result => {
                if (request === loading) layout = result;
            }).catch(() => {
                if (request === loading) error = 'Registered socket map unavailable. Reopen to retry.';
            }).finally(() => {
                if (request === loading) { request = null; render(); }
            });
        }
        render();
    }
    function clearLayout() {
        request?.abort(); request = layout = null;
        error = '';
        content.replaceChildren();
    }
    element.addEventListener('toggle', () => { if (element.open) refresh(); else clearLayout(); });
    return { element, update(next, available) {
        if (available === enabled && next === decision) return;
        if (decision?.local_reading?.spatial && !next?.local_reading?.spatial) clearLayout();
        decision = next;
        enabled = available;
        element.hidden = !available;
        if (!available) {
            element.open = false;
            clearLayout();
        } else if (element.open) refresh();
    } };
}
