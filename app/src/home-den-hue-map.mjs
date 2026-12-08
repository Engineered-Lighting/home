/* Numbered ceiling sockets in the same XY frame as the registered sofa and camera. */
export function hueSocketMap({ url, fetchImpl, post }) {
    const make = (tag, text = '') => {
        const el = document.createElement(tag);
        el.textContent = text;
        return el;
    };
    const root = make('details');
    const summary = make('summary', 'Map Hue bulbs');
    const instruction = make('p', 'Choose a bulb to identify. Look for its brief signal, then tap the socket in the room map.');
    const lamps = make('div'), floor = make('div'), actions = make('div'), status = make('p');
    const waiting = make('p', 'The bulb is signalling. You can confirm its socket now. Another signal will be available shortly.');
    waiting.hidden = true;
    floor.setAttribute('aria-label', 'Den ceiling sockets viewed from above');
    floor.setAttribute('role', 'group');
    floor.style.cssText = 'position:relative;width:100%;min-height:190px;max-width:360px;border:1px solid currentColor;border-radius:8px;margin:.6em 0';
    status.setAttribute('role', 'status');
    root.append(summary, instruction, lamps, floor, actions, status, waiting);
    let state = null, selected = null, ticket = null, busy = false, attempt = 0;
    let nextSignal = 0;
    const socketNumber = id => id.slice(-2);
    function button(label, handler) {
        const b = make('button', label);
        b.type = 'button';
        b.className = 'home-den-live-coordinator-button';
        b.disabled = busy;
        b.addEventListener('click', handler);
        return b;
    }
    async function load() {
        const sequence = ++attempt;
        try {
            const response = await fetchImpl(url + '/hue-sockets', { credentials: 'same-origin', cache: 'no-store' });
            if (!response.ok) throw Error();
            const next = await response.json();
            if (sequence !== attempt) return;
            if (ticket && ticket.revision !== next.revision) ticket = null;
            state = next;
            if (!state.ready) status.textContent = 'Waiting for Victoria to report the four bulbs.';
        } catch {
            if (sequence !== attempt) return;
            state = ticket = null;
            status.textContent = 'Socket mapping is unavailable. Reopen to retry.';
        }
        render();
    }
    async function act(action, fields) {
        if (!state || busy) return;
        busy = true;
        render();
        let reply;
        try {
            reply = await post('hue-sockets', { action, ...fields, revision: state.revision,
                request_id: crypto.randomUUID() }, 'Updating the Hue socket map');
            if (!reply?.ok) {
                ticket = null;
                status.textContent = 'The action could not be confirmed. Check that the room is occupied and the bulb is on and steady.';
                return;
            }
            if (action === 'identify' || action === 'verify') {
                nextSignal = performance.now() + 4000;
                setTimeout(render, 4001);
                ticket = { ...reply, action, socket: fields.socket };
                status.textContent = action === 'identify' ? 'Which socket signalled? Tap its number.'
                    : 'Check the physical socket, then confirm it below.';
            } else {
                ticket = null;
                status.textContent = action === 'remove' ? 'Assignment removed.' : reply.verified
                    ? 'Socket verified and available for local lighting.' : 'Assignment saved. Identify it from the socket to verify.';
            }
        } finally {
            busy = false;
            await load();
        }
    }
    function render() {
        lamps.replaceChildren(); floor.replaceChildren(); actions.replaceChildren();
        const signalling = performance.now() < nextSignal;
        waiting.hidden = !signalling;
        if (!state) return;
        for (const [entity, label] of Object.entries(state.entities)) {
            const b = button('Identify ' + label.toLowerCase(), () => {
                selected = null;
                void act('identify', { entity });
            });
            b.disabled ||= !state.ready || signalling;
            lamps.append(b);
        }
        const landmarks = [['Sofa', state.sofa_xy], ['Desk', state.desk_xy], ['Camera', state.camera_xy]]
            .filter(([, xy]) => xy?.length === 2);
        const points = [...state.sockets.map(s => s.xy), ...landmarks.map(([, xy]) => xy)];
        const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
        function place(el, xy) {
            const fraction = (v, values) => (v - Math.min(...values)) / (Math.max(...values) - Math.min(...values) || 1);
            el.style.position = 'absolute';
            el.style.left = (12 + 76 * fraction(xy[0], xs)) + '%';
            el.style.top = (86 - 72 * fraction(xy[1], ys)) + '%';
            el.style.transform = 'translate(-50%,-50%)';
            floor.append(el);
        }
        for (const [name, xy] of landmarks) place(make('small', name), xy);
        for (const socket of state.sockets) {
            const b = button(socketNumber(socket.id) + (socket.verified ? ' ✓' : ''), () => {
                selected = socket.id;
                if (ticket?.action === 'identify') void act('confirm', { socket: socket.id, token: ticket.token });
                else { ticket = null; render(); }
            });
            b.setAttribute('aria-label', 'Socket ' + socketNumber(socket.id) + (socket.entity ? ', ' + state.entities[socket.entity] : ', unassigned'));
            b.setAttribute('aria-pressed', String(selected === socket.id));
            place(b, socket.xy);
        }
        const s = state.sockets.find(v => v.id === selected);
        if (!s) return;
        actions.append(make('p', 'Socket ' + socketNumber(s.id) + ' · ' + (s.entity ? state.entities[s.entity] +
            (s.verified ? ' · verified' : ' · needs verification') : 'unassigned')));
        if (ticket?.action === 'verify' && ticket.socket === s.id) {
            actions.append(button('Yes, this socket signalled', () => void act('confirm', { socket: s.id, token: ticket.token })),
                button('Wrong socket', () => { ticket = null; status.textContent = 'Identify the bulb again to assign it.'; render(); }));
        } else if (s.entity) {
            const verify = button('Identify socket ' + socketNumber(s.id), () => void act('verify', { socket: s.id }));
            verify.disabled ||= !state.ready || signalling;
            actions.append(verify,
                button('Remove assignment', () => void act('remove', { socket: s.id })));
        }
    }
    root.addEventListener('toggle', () => {
        if (root.open) { status.textContent = ''; void load(); }
        else { ++attempt; ticket = null; selected = null; }
    });
    return root;
}
