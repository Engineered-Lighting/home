/* Den labels in Home: your labels on the den's scan for every viewer, and, signed in, a Labels tool to add and fit them.
 *
 * It does nothing unless the page shell names it (window.HomeDenLabels = { site, labels }: the gateway's den-live route, or
 * den-live's local page). While the den's apartment view shows (window.__APT_ENGINE.siteId is that site, its canvas on
 * screen) it mounts the labels layer (home-3d/apartment-labels-layer.mjs) and a small overlay, reads the den's one labels
 * document (den-room-labels-1, GET HomeDenLabels.labels) and draws it. A look-only device only sees the labels.
 *
 * Signed in, the Labels button opens the tool (plan.md P4): click anything in the scan and name it; a box of a typical
 * size appears where you clicked (home-den-labels-core.mjs placeBox, flat tops fitted with Home's named-aims fit), and
 * its corner, height, turn and move handles fit it. The first time, a checklist of usual den things leads. Save sends
 * the whole document back (PUT, compare-and-swap on its revision); unsaved changes stay in this browser until then.
 * While the tool is open, a click on the scan labels instead of selecting a light. Nothing here sends a light command.
 *
 * Outside the tool the labels are quiet (the owner's pick of 2026-11-14): each is drawn by its corners alone. The labels
 * in use say their names: the ones a person's near line names (den-live's words, from these labels) and the one a lit
 * spot lands on (a warm dot), so the near line isn't said again under the person. Hovering a label with a mouse, or
 * tapping it on a touch screen (for 4 s), draws it in to a full outline with its name. Lights win the pointer: over a
 * light nothing here answers, and a tap still opens the light. Layers has two rows for this, kept per browser:
 * "Labelled surfaces" (on) and "All surface names" (off); home-apartment.jsx binds them through layers()/setLayers(). */
import * as THREE from 'three';
const L = await import(`./home-den-labels-core.mjs${new URL(import.meta.url).search}`);
const { DEN_SWELL_PLATE_ID, DEN_SWELL_PRO_ID, DEN_SWELL_SOURCE_LABEL, isConfirmedDenSwellPro, isDenSwellSource } =
    await import(`./home-den-long-swell-clock.mjs${new URL(import.meta.url).search}`);

const config = window.HomeDenLabels;
const TICK_MS = 500, DRAFT_KEY = 'home.denLabels.draft.v1', CLICK_SLOP_PX = 5, ROOM_TOP = 2.6;
const LAYERS_KEY = 'home.denLabels.layers.v1', LAYERS_EVENT = 'home-den-labels-layers';
const REVEAL_MS = 4000, HOVER_EVERY_MS = 50, USE_EVERY_MS = 250;
const OAK_LENS_LABEL = 'l-oak-d-pro-optical-origin';
const OAK_AXIS_LABEL = 'l-oak-d-pro-optical-axis-forward';
const PRO_NAME = 'Everything Presence Pro';
const PRO_PICK_WIDTH_M = 0.12; // Pick volume around the owner's click, independent of the sensor's physical dimensions.
const LENS_MOUSE_MARGIN_PX = 8, LENS_TOUCH_MARGIN_PX = 16, LENS_TOUCH_SLOP_PX = 9;
const LENS_BACKDROP_GAP_M = 0.05;
// Around each person, the room a name keeps clear of: their body from the seat up, and the caption by their head.
const PERSON_HALF_M = 0.25, PERSON_BOTTOM_M = 0.35, PERSON_TOP_M = 1.9;

if (config && typeof config.labels === 'string' && typeof config.site === 'string') {
    const cb = new URL(import.meta.url).search || '';
    import(`./home-3d/apartment-labels-layer.mjs${cb}`)
        .then(({ attachApartmentLabelsLayer }) => start(attachApartmentLabelsLayer))
        .catch(error => console.warn('[den-labels] layer unavailable', error));
}

function start(attachLayer) {
    const signedIn = window.HomeLookOnly?.active !== true;
    const S = {
        engine: null, layer: null, root: null, host: null, view: null,
        saved: null, labels: [], dirty: 0, undo: [], sel: null, load: 'idle', loadError: '',
        open: false, pending: null, armed: null, checklist: false, skipped: new Set(),
        save: { state: 'idle', text: '' }, conflict: null, toast: '', toastAt: 0, drag: null, down: null, swallowUntil: 0,
        // the quiet look: the label under the mouse, the one a tap named and until when, the labels in use, the last look
        hover: null, pointer: null, pickedAt: 0, tap: null, reveal: null, revealUntil: 0, use: new Map(), useAt: 0, lookKey: '', frameAt: 0,
    };
    const ui = {};
    const tagEls = new Map(), handleEls = new Map(), nearEls = new Map();
    let raf = 0, scan = null, request = null, opener = null;
    let scanMarks = null, virtualScan = false, scanSurfaces = true;
    let lensPreview = false;
    let overLensButton = false;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let swellHover = null, stopListeningToEngine = null;
    let hiddenOverlay = null, editorLayer = null;

    function ownEditorKeys(open) {
        if (open && !editorLayer) {
            editorLayer = window.HomeOverlay?.push({
                key: 'den-label-editor', passive: true, getRoot: () => S.root, onEscape: escapeEditor,
            });
        } else if (!open && editorLayer) {
            editorLayer.pop(); editorLayer = null;
        }
    }

    // Hide only the displayed fixture group. Its children keep their individual layer settings.
    function showEditorScene(open) {
        const group = open ? S.engine?.overlay?.overlayRoot : null;
        if (hiddenOverlay?.group === group) return;
        if (hiddenOverlay) {
            if (!hiddenOverlay.group.visible) hiddenOverlay.group.visible = hiddenOverlay.wasVisible;
            hiddenOverlay = null;
        }
        if (group) {
            hiddenOverlay = { group, wasVisible: group.visible };
            group.visible = false;
        }
    }

    function clearSwellSource() {
        if (!swellHover) return;
        delete swellHover.view.dataset.denSwellHover;
        if (ui.personEcho) ui.personEcho.hidden = true;
        S.layer?.setPlateArrival?.(swellHover.id, 0);
        S.engine?.setDenSwellHover?.(false);
        swellHover = null;
    }
    function endSwellHover() {
        if (S.pointer) S.pointer.canSwell = false;
        clearSwellSource();
    }
    function updateSwellHover(pickedSource) {
        if (!swellHover && !pickedSource) return;
        if (window.HomeDS?.DenScanBus?.get?.()?.active) { endSwellHover(); return; }
        const e = S.engine;
        if (!S.pointer?.canSwell || !isDenSwellSource(S.hover) || S.view?.dataset.denSwellRoom !== '1'
            || (S.host?.dataset.aptSpatialOwner && S.host.dataset.aptSpatialOwner !== 'apartment')
            || window.__APT_ENGINE !== e || e.contentRevision !== scan
            || e.rig?.inCameraPose?.() || e.rig?.cameraPoseReturning?.() || e.rig?.isTweening?.()
            || e.rig?.isPanning?.() || document.hidden) {
            endSwellHover(); return;
        }
        if (swellHover && swellHover.id !== S.hover) clearSwellSource();
        if (swellHover) {
            if (swellHover.view !== S.view || swellHover.mode !== e.modes?.mode || !swellHover.position.equals(e.camera.position)
                || !swellHover.projection.equals(e.camera.projectionMatrix)) { endSwellHover(); return; }
            if (pickedSource) swellHover.camera.copy(e.camera.matrixWorld);
        } else {
            const saved = S.saved?.labels.find(label => label.id === S.hover);
            if (!e.setDenSwellHover || !scan || S.saved?.content_revision !== scan || !saved
                || (S.hover === DEN_SWELL_PRO_ID && !isConfirmedDenSwellPro(saved))
                || (S.dirty && JSON.stringify(saved.box) !== JSON.stringify(byId(S.hover)?.box))) return;
            swellHover = { id: S.hover, view: S.view, mode: e.modes?.mode, camera: e.camera.matrixWorld.clone(), position: e.camera.position.clone(),
                projection: e.camera.projectionMatrix.clone(), animated: false };
            S.view.dataset.denSwellHover = '1';
        }
        if (swellHover.animated !== !reducedMotion.matches) {
            swellHover.animated = !reducedMotion.matches;
            e.setDenSwellHover(swellHover.animated, S.saved, swellHover.id);
        }
    }
    function setLensPreview(active) {
        if (lensPreview === active) return;
        lensPreview = active;
        window.dispatchEvent(new CustomEvent('home-den-oak-preview', { detail: { source: 'lens', active } }));
    }

    /* ---------------- Layers: the two rows, kept per browser ---------------- */
    let layers = readLayers(), layersView = null;
    function readLayers() {
        try {
            const value = JSON.parse(localStorage.getItem(LAYERS_KEY) || 'null');
            if (value && typeof value.surfaces === 'boolean' && typeof value.names === 'boolean') return { surfaces: value.surfaces, names: value.names };
        } catch (_) { /* a private window: the defaults */ }
        return { surfaces: true, names: false };
    }
    function publishLayers() {
        layersView = Object.freeze({ mounted: !!S.engine, surfaces: layers.surfaces, names: layers.names });
        window.dispatchEvent(new Event(LAYERS_EVENT));
    }
    function setLayers(patch) {
        const next = { surfaces: typeof patch?.surfaces === 'boolean' ? patch.surfaces : layers.surfaces,
            names: typeof patch?.names === 'boolean' ? patch.names : layers.names };
        if (next.surfaces === layers.surfaces && next.names === layers.names) return;
        layers = next;
        try { localStorage.setItem(LAYERS_KEY, JSON.stringify(layers)); } catch (_) { /* kept for this page only */ }
        if (!showSurfaces()) { endSwellHover(); S.hover = null; S.reveal = null; }
        publishLayers(); render();
    }
    publishLayers();

    /* ---------------- engine and mount ---------------- */
    function denEngine() {
        const current = window.__APT_ENGINE, canvas = current?.renderer?.domElement;
        if (document.hidden || !current?.apartmentRoot || current.siteId !== config.site || !canvas?.isConnected) return null;
        const host = canvas.parentElement;
        if (host?.dataset?.aptSpatialOwner && host.dataset.aptSpatialOwner !== 'apartment') return null;
        if (!canvas.getClientRects().length || window.getComputedStyle(canvas).visibility === 'hidden') return null;
        const rect = canvas.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 ? current : null;
    }
    function sync() {
        const current = denEngine();
        if (!current) { if (S.engine) unmount(); return; }
        if (current !== S.engine || current.contentRevision !== scan) { unmount(); mount(current); }
        const view = current.renderer.domElement.closest('[data-home-apartment-view="1"]') || current.renderer.domElement.parentElement;
        if (S.root && S.root.parentElement !== view) { view.appendChild(S.root); S.view = view; }
    }
    function mount(engine) {
        S.engine = engine;
        scan = engine.contentRevision;
        S.layer = attachLayer(engine);
        S.host = engine.renderer.domElement.parentElement;
        S.root = buildDom();
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
        window.addEventListener('click', onClick, true);
        window.addEventListener('pointermove', onMove, { capture: true, passive: true });
        window.addEventListener('pointerout', onOut, true);
        window.addEventListener('blur', endSwellHover);
        S.host.addEventListener('wheel', endSwellHover, { capture: true, passive: true });
        stopListeningToEngine = engine.on?.('running', ({ running }) => { if (!running) endSwellHover(); });
        load();
        publishLayers();
        raf = requestAnimationFrame(frame);
    }
    function unmount() {
        ownEditorKeys(false);
        showEditorScene(false);
        endSwellHover();
        stopListeningToEngine?.(); stopListeningToEngine = null;
        window.removeEventListener('blur', endSwellHover);
        S.host?.removeEventListener('wheel', endSwellHover, true);
        overLensButton = false;
        setLensPreview(false);
        request?.abort(); request = null;
        cancelAnimationFrame(raf);
        if (S.drag) {
            S.drag.el.removeEventListener('pointermove', moveDrag);
            S.drag.el.removeEventListener('pointerup', endDrag);
            S.drag.el.removeEventListener('pointercancel', endDrag);
            const label = byId(S.drag.id);
            if (label?.id === DEN_SWELL_PRO_ID) label.box = S.drag.box;
            else if (label) label.updated_at = new Date().toISOString();
            writeDraft();
        }
        window.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onCancel, true);
        window.removeEventListener('click', onClick, true);
        window.removeEventListener('pointermove', onMove, { capture: true });
        window.removeEventListener('pointerout', onOut, true);
        S.layer?.dispose(); S.root?.remove(); scanMarks = null; virtualScan = false;
        tagEls.clear(); handleEls.clear(); nearEls.clear();
        S.engine = S.layer = S.root = S.host = S.view = null;
        S.open = false; S.pending = null; S.drag = null; S.sel = null; S.armed = null; S.undo = [];
        S.saved = null; S.labels = []; S.dirty = 0; S.conflict = null; S.base = null;
        S.save = { state: 'idle', text: '' }; S.load = 'idle'; scan = null;
        S.hover = S.pointer = S.tap = S.reveal = null; S.use = new Map(); S.lookKey = ''; S.frameAt = 0;
        publishLayers();
    }

    /* ---------------- the document ---------------- */
    async function load() {
        if (request) return;
        const current = request = new AbortController();
        S.load = 'loading'; render();
        try {
            const response = await fetch(config.labels, { cache: 'no-store', credentials: 'same-origin', signal: current.signal,
                headers: { Accept: 'application/json' } });
            if (!response.ok) throw Error(response.status === 503 ? 'den-live has no labels store' : `HTTP ${response.status}`);
            const doc = await response.json();
            if (current !== request) return;
            const problem = L.docProblem(doc);
            if (problem) throw Error(`labels refused (${problem})`);
            S.saved = doc; S.load = 'ok'; S.loadError = '';
            const draft = readDraft();
            S.base = draft?.base ?? doc.revision;
            if (draft) {
                S.labels = draft.labels; S.dirty = draft.dirty;
                if (draft.base !== doc.revision) S.conflict = doc;
            } else { S.labels = clone(doc.labels); S.dirty = 0; }
            if (signedIn && !S.labels.length && !S.skipped.size) { S.checklist = true; S.armed = nextChecklistItem(); }
        } catch (error) {
            if (current !== request) return;
            S.load = 'offline'; S.loadError = String(error.message || error);
            const draft = readDraft();
            if (draft && !S.labels.length) { S.labels = draft.labels; S.dirty = draft.dirty; S.base = draft.base; }
        } finally {
            if (current === request) { request = null; render(); }
        }
    }
    const clone = value => JSON.parse(JSON.stringify(value));
    const draftKey = () => `${DRAFT_KEY}.${config.site}.${scan}`;
    function readDraft() {
        try {
            if (typeof scan !== 'string') return null;
            const value = JSON.parse(localStorage.getItem(draftKey()) || 'null');
            return value?.content_revision === scan && Number.isSafeInteger(value.base) && value.base >= 0
                && Number.isInteger(value.dirty) && value.dirty > 0
                && !L.docProblem({ ...L.emptyDoc(scan), revision: value.base, labels: value.labels }) ? value : null;
        } catch (_) { return null; }
    }
    function writeDraft() {
        try {
            if (typeof scan !== 'string') return;
            if (S.dirty > 0) localStorage.setItem(draftKey(), JSON.stringify({ content_revision: scan, base: S.base ?? 0, labels: S.labels, dirty: S.dirty }));
            else localStorage.removeItem(draftKey());
        } catch (_) { /* a private window keeps no draft; Save still works */ }
    }
    function commit(change, { quiet = false } = {}) {
        S.undo.push(JSON.stringify(S.labels)); if (S.undo.length > 20) S.undo.shift();
        change();
        S.dirty += 1; S.save = { state: 'idle', text: '' };
        writeDraft();
        if (!quiet) render();
    }
    function undo() {
        if (!S.undo.length) return;
        S.labels = JSON.parse(S.undo.pop());
        S.dirty = Math.max(0, S.dirty - 1);
        if (!byId(S.sel)) S.sel = null;
        writeDraft(); render();
    }
    const byId = id => S.labels.find(l => l.id === id) || null;
    const checkThese = () => !!S.saved && !L.sameScan(S.saved, S.engine?.contentRevision ?? null);
    const proEditor = () => S.open && (S.sel === DEN_SWELL_PRO_ID || S.armed === DEN_SWELL_PRO_ID);
    function drawEditorScene() {
        S.layer?.set(S.labels, { selectedId: S.open ? S.sel : null, check: checkThese(), faint: !signedIn, isolatePro: proEditor() });
    }

    async function save({ force = false } = {}) {
        if (!S.engine || request || S.conflict || S.drag) return;
        if (S.open && S.sel === DEN_SWELL_PRO_ID && proPlacementAction() === 'edit') {
            for (const input of ui.panel.querySelectorAll('.den-lbl-pro-pose input')) {
                if (!applyPoseInput(input)) { input.focus(); return; }
            }
        }
        if (!S.dirty && !checkThese() && !force) return;
        if (checkThese() && !force) { S.save = { state: 'error', text: 'Check the labels against this scan first.' }; render(); return; }
        const base = S.base ?? 0;
        const doc = { ...L.emptyDoc(S.engine.contentRevision ?? null), revision: base, saved_at: S.saved?.saved_at ?? null, labels: S.labels };
        const problem = L.docProblem(doc);
        if (problem) { S.save = { state: 'error', text: `Not saved: ${problem.replace(/_/g, ' ')}.` }; render(); return; }
        S.save = { state: 'saving', text: 'Saving…' }; render();
        const current = request = new AbortController();
        let response = null, body = null;
        try {
            response = await fetch(config.labels, { method: 'PUT', cache: 'no-store', credentials: 'same-origin', signal: current.signal,
                headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-home-den-labels': '1' }, body: JSON.stringify(doc) });
            body = await response.json().catch(() => null);
        } catch (_) { response = null; }
        if (current !== request) return;
        request = null;
        if (response?.status === 200 && body && !L.docProblem(body)) {
            S.saved = body; S.base = body.revision; S.labels = clone(body.labels); S.dirty = 0; S.undo = [];
            S.save = { state: 'saved', text: `Saved · revision ${body.revision}` };
            S.load = 'ok'; writeDraft();
        } else if (response?.status === 409 && body && !L.docProblem(body)) {
            S.conflict = body; S.save = { state: 'idle', text: '' };
        } else if (response?.status === 400) {
            S.save = { state: 'error', text: `Not saved: ${String(body?.error || 'refused').replace(/_/g, ' ')}.` };
        } else if (response?.status === 401 || response?.status === 403) {
            S.save = { state: 'error', text: 'Home could not save these labels. Your changes are kept in this browser.' };
        } else {
            S.save = { state: 'error', text: "den-live isn't running, so labels can't be saved now. Your changes are kept in this browser." };
        }
        render();
    }

    /* ---------------- picking and placing ---------------- */
    function apartmentRay(clientX, clientY) {
        const e = S.engine;
        try {
            e.picking.pick([], clientX, clientY);
            const ray = e.picking.raycaster.ray;
            e.apartmentRoot.updateMatrixWorld(true);
            const o = e.apartmentRoot.worldToLocal(ray.origin.clone());
            const p = e.apartmentRoot.worldToLocal(ray.origin.clone().add(ray.direction));
            const d = [p.x - o.x, p.y - o.y, p.z - o.z], l = Math.hypot(...d) || 1;
            return { origin: [o.x, o.y, o.z], direction: d.map(v => v / l) };
        } catch (_) { return null; }
    }
    function rayPlane(ray, point, normal) {
        if (!ray) return null;
        const denom = ray.direction[0] * normal[0] + ray.direction[1] * normal[1] + ray.direction[2] * normal[2];
        if (Math.abs(denom) < 1e-6) return null;
        const t = ((point[0] - ray.origin[0]) * normal[0] + (point[1] - ray.origin[1]) * normal[1] + (point[2] - ray.origin[2]) * normal[2]) / denom;
        return t > 0 ? ray.origin.map((v, i) => v + ray.direction[i] * t) : null;
    }
    function viewer() {
        const e = S.engine;
        e.apartmentRoot.updateMatrixWorld(true);
        const v = e.apartmentRoot.worldToLocal(e.camera.position.clone());
        return [v.x, v.y];
    }
    /* Home's named-aims flat-top fit under a click, on the display mesh: { center, size, up } or null. */
    function flatTopFit(clientX, clientY) {
        const N = window.AptNamedAims, e = S.engine, mesh = e.modes?.getMesh?.();
        if (!N?.planarRegion || !N?.fitRectangle || !mesh) return null;
        try {
            const hit = e.picking.pick([mesh], clientX, clientY).find(h => h.point && h.face && Number.isInteger(h.faceIndex));
            const position = hit?.object?.geometry?.attributes?.position;
            if (!position?.array) return null;
            e.apartmentRoot.updateMatrixWorld(true); hit.object.updateMatrixWorld(true);
            const matrix = e.apartmentRoot.matrixWorld.clone().invert().multiply(hit.object.matrixWorld).elements;
            const region = N.planarRegion({ positions: position.array, index: hit.object.geometry.index?.array || null, faceIndex: hit.faceIndex,
                matrix: Array.from(matrix), cacheKey: hit.object.geometry });
            if (!region || Math.abs(region.normal[2]) < 0.9) return null;
            const fit = N.fitRectangle(region.points, region.normal[2] < 0 ? region.normal.map(v => -v) : region.normal);
            return fit && Array.isArray(fit.center) && Array.isArray(fit.size) && Array.isArray(fit.up) ? fit : null;
        } catch (_) { return null; }
    }
    function create(name, kind, hit, clientX, clientY) {
        const k = kind || L.guess(name).kind;
        const fit = k === 'table' && hit.normal[2] > 0.65 ? flatTopFit(clientX, clientY) : null;
        const placed = L.placeBox({ name, kind, hit, viewer: viewer(), fit, roomTop: ROOM_TOP });
        const label = L.makeLabel({ id: L.newId(name), name: L.uniqueName(name, S.labels), kind: k, box: placed.box, on_wall: placed.on_wall,
            updated_at: new Date().toISOString() });
        commit(() => { S.labels.push(label); S.sel = label.id; });
    }
    function proPlacementAction() {
        if (!signedIn || S.load !== 'ok' || S.conflict || request || S.save.state === 'saving' || !scan || S.engine !== window.__APT_ENGINE
            || S.engine?.siteId !== 'victoria' || S.engine.contentRevision !== scan || S.view?.dataset.denSwellRoom !== '1'
            || (S.saved.labels.length && S.saved.content_revision !== scan)) return null;
        const pro = byId(DEN_SWELL_PRO_ID);
        if (pro) return isConfirmedDenSwellPro(pro) ? 'edit' : null;
        return S.labels.length < L.MAX_LABELS ? 'place' : null;
    }
    function beginProPlacement({ move = false } = {}) {
        const action = proPlacementAction();
        if (!action) return false;
        if (!S.open) opener = document.activeElement;
        S.open = true; S.checklist = false; S.toast = ''; closePop();
        const arm = action === 'place' || move;
        S.armed = arm ? DEN_SWELL_PRO_ID : null; S.sel = arm ? null : DEN_SWELL_PRO_ID;
        render();
        ui.panel.querySelector(arm ? '[data-act="cancel-pro"]' : '[data-field="pose-x"]')?.focus({ preventScroll: true });
        return true;
    }
    function closeEditor() {
        S.open = false; S.armed = null; closePop(); S.sel = null; render();
        const target = opener?.isConnected && opener !== document.body ? opener : ui.toggle;
        if (!window.HomeOverlay?.restoreFocus?.(target, ui.toggle)) target?.focus({ preventScroll: true });
        opener = null;
    }
    function escapeEditor() {
        if (S.conflict || S.drag || S.save.state === 'saving') return;
        if (S.pending) closePop();
        else if (S.armed) S.armed = null;
        else if (S.sel) S.sel = null;
        else { closeEditor(); return; }
        render();
    }
    function placePro(point) {
        if (!proPlacementAction() || point.length !== 3 || !point.every(v => Number.isFinite(v) && Math.abs(v) <= 100)) {
            toast('Choose a point on the current den scan.'); return;
        }
        const current = byId(DEN_SWELL_PRO_ID);
        const label = L.makeLabel({ id: DEN_SWELL_PRO_ID, name: current?.name || L.uniqueName(PRO_NAME, S.labels), kind: 'other',
            box: { size_m: [PRO_PICK_WIDTH_M, PRO_PICK_WIDTH_M, PRO_PICK_WIDTH_M], yaw_deg: 0, ...current?.box, centre_m: point },
            status: 'confirmed', made_by: 'owner', updated_at: new Date().toISOString() });
        commit(() => {
            if (current) S.labels[S.labels.indexOf(current)] = label; else S.labels.push(label);
            S.armed = null; S.sel = label.id;
        });
    }
    function scanDistance(point) {
        const e = S.engine, v = new THREE.Vector3(...point);
        e.apartmentRoot.localToWorld(v);
        return v.distanceTo(e.camera.position);
    }
    /* A press and release on the scan that hardly moved is a pick; a drag still turns the room. The release can land on
     * a layer Home puts over the canvas while the pointer is down, so the press decides, and the click that follows a
     * pick is swallowed before Home sees it: a click with the tool open labels, and never selects a light. */
    function onDown(ev) {
        endSwellHover();
        const onScan = ev.button === 0 && ev.target === S.engine?.renderer?.domElement;
        const button = ev.target.closest?.('[data-act="oak-camera"]');
        const onName = !!button && button === tagEls.get(OAK_LENS_LABEL);
        const lens = ev.button === 0 && ev.isPrimary !== false && quietCameraAccess()
            && (onName || (onScan && pickQuiet(ev.clientX, ev.clientY, ev.pointerType) === OAK_LENS_LABEL));
        const slop = lens && ev.pointerType === 'touch' ? LENS_TOUCH_SLOP_PX : CLICK_SLOP_PX;
        S.down = (onScan && S.open && signedIn) || lens ? { x: ev.clientX, y: ev.clientY, id: ev.pointerId, lens, onName, slop } : null;
        // The quiet look: a touch tap names a label; a mouse press starts a drag, which hovers nothing.
        S.tap = onScan && !lens && quiet() && ev.pointerType !== 'mouse' ? { x: ev.clientX, y: ev.clientY, id: ev.pointerId } : null;
        if (ev.pointerType === 'mouse' && !lens) S.pointer = null;
    }
    function onCancel(ev) {
        endSwellHover();
        if (S.down?.id === ev.pointerId) S.down = null;
        if (S.tap?.id === ev.pointerId) S.tap = null;
    }
    function onUp(ev) {
        const tap = S.tap; S.tap = null;
        if (tap && ev.pointerId === tap.id && Math.hypot(ev.clientX - tap.x, ev.clientY - tap.y) <= CLICK_SLOP_PX) {
            // Not swallowed: Home still sees the tap, so a tap on a light opens the light (and names nothing).
            S.reveal = pickQuiet(ev.clientX, ev.clientY);
            S.revealUntil = performance.now() + REVEAL_MS;
        }
        const down = S.down; S.down = null;
        if (!down || ev.pointerId !== down.id) return;
        if (down.dragged || Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > down.slop) {
            if (down.onName) S.swallowUntil = performance.now() + 500;
            return;
        }
        if (down.onName) return; // Its native button click handles a stationary press.
        if (down.lens) {
            if (!quietCameraAccess() || pickQuiet(ev.clientX, ev.clientY, ev.pointerType) !== OAK_LENS_LABEL) return;
            S.swallowUntil = performance.now() + 500;
            window.dispatchEvent(new CustomEvent('home-den-open-oak-camera'));
            return;
        }
        S.swallowUntil = performance.now() + 500;
        pickAt(ev.clientX, ev.clientY);
    }
    function onMove(ev) {
        if (S.down?.lens && ev.pointerId === S.down.id && Math.hypot(ev.clientX - S.down.x, ev.clientY - S.down.y) > S.down.slop) S.down.dragged = true;
        if (ev.pointerType !== 'mouse') { endSwellHover(); return; }
        S.pointer = !ev.buttons && ev.target === S.engine?.renderer?.domElement
            ? { x: ev.clientX, y: ev.clientY, fresh: true, canSwell: ev.isPrimary !== false } : null;
        if (!S.pointer) endSwellHover();
    }
    function onOut(ev) {
        if (ev.pointerType !== 'mouse') return;
        if (ev.target === S.engine?.renderer?.domElement || !ev.relatedTarget) endSwellHover();
        if (!ev.relatedTarget) S.pointer = null;
    }
    /* The label a quiet hover or tap is on: lights win (Home's own light pick targets), and a label behind the scan
     * (a wall in the way) doesn't answer. */
    function pickQuiet(x, y, pointerType = 'mouse') {
        const e = S.engine;
        if (!e || !S.layer || !showSurfaces() || !quiet()) return null;
        try {
            const lights = [...(e.overlay?.pickObjects?.() || []), ...(e.overlay?.virtualFixturePickObjects?.() || [])];
            if (lights.length && e.picking.pick(lights, x, y).length) return null;
            const objects = S.layer.meshes(), hit = e.picking.pick(objects, x, y)[0];
            const visibleAt = (pick, px, py) => {
                const surface = e.displaySurfaceHit?.(px, py);
                return !surface || pick.distance <= scanDistance(surface.point) + 0.05;
            };
            const directId = hit && visibleAt(hit, x, y) ? hit.object.userData.labelId ?? null : null;
            // The nearby lens margin helps pick against a backdrop. A direct ray through the visible
            // mapped switch already has a target, even when the lens lies beside it in screen space.
            if (isDenSwellSource(directId) && S.view?.dataset.denSwellRoom === '1') return directId;
            if (hit?.object.userData.labelId === OAK_LENS_LABEL || !hasOakMap() || !quietCameraAccess()) return directId;
            const lens = objects.find(mesh => mesh.userData.labelId === OAK_LENS_LABEL);
            if (!lens) return directId;
            // The physical box can span only a dozen pixels. Sample one ray toward it and keep
            // the direct target unless the visible lens lies clearly in front of that target.
            const center = lens.getWorldPosition(new THREE.Vector3()).project(e.camera);
            if (Math.abs(center.x) > 1 || Math.abs(center.y) > 1 || Math.abs(center.z) > 1) return directId;
            const rect = e.renderer.domElement.getBoundingClientRect();
            const dx = rect.left + (center.x + 1) * rect.width / 2 - x, dy = rect.top + (1 - center.y) * rect.height / 2 - y;
            const margin = pointerType === 'touch' ? LENS_TOUCH_MARGIN_PX : LENS_MOUSE_MARGIN_PX;
            const fraction = Math.min(1, margin / Math.max(1, Math.hypot(dx, dy)));
            const px = x + dx * fraction, py = y + dy * fraction;
            const lensHit = e.picking.pick([lens], px, py)[0];
            if (!lensHit) return directId;
            if (hit) {
                const gap = hit.point.clone().sub(lensHit.point).dot(e.camera.getWorldDirection(new THREE.Vector3()));
                if (gap <= LENS_BACKDROP_GAP_M) return directId;
            }
            if (lights.length && e.picking.pick(lights, px, py).length) return directId;
            const sampled = e.picking.pick(objects, px, py)[0];
            return sampled?.object === lens && visibleAt(sampled, px, py) && visibleAt(sampled, x, y) ? OAK_LENS_LABEL : directId;
        } catch (_) { return null; }
    }
    function onClick(ev) {
        if (!S.swallowUntil || performance.now() > S.swallowUntil) return;
        S.swallowUntil = 0;
        ev.stopPropagation(); ev.preventDefault();
    }
    function pickAt(x, y) {
        const e = S.engine;
        if (S.save.state === 'saving' || (S.sel === DEN_SWELL_PRO_ID && !S.armed)) return;
        const onLabel = S.armed ? null : (e.picking.pick(S.layer.meshes(), x, y) || [])[0] || null;
        const scan = e.displaySurfaceHit?.(x, y) || null;
        if (onLabel && (!scan || onLabel.distance <= scanDistance(scan.point) + 0.05)) { closePop(); select(onLabel.object.userData.labelId); return; }
        if (!scan) { closePop(); select(null); toast('No surface there. Turn the view and click the object itself.'); return; }
        if (S.armed === DEN_SWELL_PRO_ID) { placePro(scan.point); return; }
        const hit = { point: scan.point.slice(), normal: scan.normal.slice() };
        if (S.armed) {
            const name = S.armed;
            create(name, null, hit, x, y);
            S.armed = nextChecklistItem(); render();
            return;
        }
        openPop(hit, x, y);
    }
    function select(id) { S.sel = id; render(); }

    /* ---------------- the checklist ---------------- */
    function nextChecklistItem() {
        const done = L.checklistDone(S.labels);
        return L.CHECKLIST.find(item => !done.has(item) && !S.skipped.has(item)) || null;
    }

    /* ---------------- DOM ---------------- */
    const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    function buildDom() {
        const root = document.createElement('div');
        root.className = 'home-den-labels';
        root.dataset.denLabels = '1';
        root.innerHTML = `<div class="home-den-labels-tags"></div><div class="home-den-labels-near"></div><div class="home-den-labels-handles"></div>
            ${signedIn ? `<button type="button" class="home-den-labels-toggle" data-act="open" aria-label="Label objects in the den">Labels</button>
            <div class="home-den-labels-banner" role="status" hidden></div>
            <div class="home-den-labels-hint" role="status" hidden></div>
            <div class="home-den-labels-pop" hidden></div>
            <aside class="home-den-labels-panel" aria-label="Den labels" hidden></aside>
            <div class="home-den-labels-modal" hidden></div>` : ''}`;
        ui.tags = root.querySelector('.home-den-labels-tags');
        ui.personEcho = document.createElement('div');
        ui.personEcho.className = 'home-den-person-echo home-den-labels-name is-focus is-lit';
        ui.personEcho.innerHTML = '<i class="home-den-labels-dot" aria-hidden="true"></i><span></span>';
        ui.personEcho.hidden = true;
        ui.tags.appendChild(ui.personEcho);
        ui.near = root.querySelector('.home-den-labels-near');
        ui.handles = root.querySelector('.home-den-labels-handles');
        if (ui.handles) {
            ui.handles.innerHTML = `<svg class="den-lbl-pro-guides" aria-hidden="true" hidden>
                <path class="den-lbl-pro-leader"/><path class="den-lbl-pro-facing"/>
                <circle class="den-lbl-pro-origin" r="5"/></svg>`;
            ui.proGuides = ui.handles.firstElementChild;
            ui.proLeader = ui.proGuides.querySelector('.den-lbl-pro-leader');
            ui.proHeading = ui.proGuides.querySelector('.den-lbl-pro-facing');
            ui.proOrigin = ui.proGuides.querySelector('.den-lbl-pro-origin');
        }
        ui.toggle = root.querySelector('.home-den-labels-toggle');
        ui.banner = root.querySelector('.home-den-labels-banner');
        ui.hint = root.querySelector('.home-den-labels-hint');
        ui.pop = root.querySelector('.home-den-labels-pop');
        ui.panel = root.querySelector('.home-den-labels-panel');
        ui.modal = root.querySelector('.home-den-labels-modal');
        root.addEventListener('click', onRootClick);
        root.addEventListener('change', onRootChange);
        root.addEventListener('input', ev => {
            if (ev.target.dataset.field?.startsWith('pose-')) {
                ui.panel.querySelector('[data-act="save"]').disabled = !S.dirty && !Number.isFinite(ev.target.valueAsNumber);
            }
        });
        ui.pop?.addEventListener('input', onPopInput);
        ui.pop?.addEventListener('keydown', onPopKey);
        return root;
    }
    function onRootClick(ev) {
        const target = ev.target.closest('[data-act]');
        if (!target || !S.root?.contains(target)) return;
        const act = target.dataset.act, id = target.dataset.id;
        if (act === 'oak-camera') {
            if (id === OAK_LENS_LABEL && quietCameraAccess() && !target.hasAttribute('aria-hidden')) {
                ev.stopPropagation();
                window.dispatchEvent(new CustomEvent('home-den-open-oak-camera'));
            }
        }
        else if (act === 'open') {
            opener = target; S.open = true; if (S.load !== 'ok') load(); render();
            ui.panel.querySelector('[data-act="close"]')?.focus({ preventScroll: true });
        }
        else if (act === 'close') closeEditor();
        else if (act === 'select') { closePop(); if (S.armed === DEN_SWELL_PRO_ID) S.armed = null; select(id); }
        else if (act === 'place-pro') beginProPlacement({ move: true });
        else if (act === 'cancel-pro') { S.armed = null; select(byId(DEN_SWELL_PRO_ID)?.id ?? null); }
        else if (act === 'save') save();
        else if (act === 'fine') save({ force: true });
        else if (act === 'undo') undo();
        else if (act === 'retry') load();
        else if (act === 'checklist') { S.checklist = true; S.armed = nextChecklistItem(); render(); }
        else if (act === 'checklist-done') { S.checklist = false; S.armed = null; render(); }
        else if (act === 'arm') { closePop(); S.sel = null; S.skipped.delete(target.dataset.item); S.armed = target.dataset.item || null; render(); }
        else if (act === 'skip') { ev.stopPropagation(); S.skipped.add(target.dataset.item); S.armed = nextChecklistItem(); render(); }
        else if (act === 'turn') { const l = byId(S.sel); if (l) commit(() => { l.box.yaw_deg = L.normYaw(l.box.yaw_deg + Number(target.dataset.by)); }); }
        else if (act === 'delete') { const l = byId(S.sel); if (l) commit(() => { S.labels = S.labels.filter(o => o.id !== l.id); S.sel = null; }); }
        else if (act === 'done') select(null);
        else if (act === 'suggest') choose(Number(target.dataset.i));
        else if (act === 'cancel-name') { closePop(); render(); ui.panel.querySelector('[data-act="close"]')?.focus(); }
        else if (act === 'kinds') { const k = ui.pop.querySelector('.home-den-labels-kinds'); k.hidden = !k.hidden; }
        else if (act === 'kind') { S.pending.kind = target.dataset.kind; drawPop(); ui.pop.querySelector('input')?.focus(); }
        else if (act === 'keep-mine') { const theirs = S.conflict; S.conflict = null; S.saved = theirs; S.base = theirs.revision; render(); save({ force: true }); }
        else if (act === 'load-theirs') { const theirs = S.conflict; S.conflict = null; S.saved = theirs; S.base = theirs.revision; S.labels = clone(theirs.labels); S.dirty = 0; S.undo = []; S.sel = null; writeDraft(); render(); }
    }
    function onRootChange(ev) {
        const field = ev.target.dataset.field, l = byId(S.sel);
        if (!field || !l) return;
        if (field.startsWith('pose-')) {
            applyPoseInput(ev.target);
        } else if (field === 'name') {
            const value = L.cleanName(ev.target.value), problem = L.nameProblem(value, S.labels, l.id);
            if (problem) { S.save = { state: 'error', text: problem }; render(); return; }
            commit(() => { l.name = value; l.updated_at = new Date().toISOString(); });
        } else if (field === 'kind') {
            commit(() => { l.kind = ev.target.value; l.updated_at = new Date().toISOString(); });
        } else if (field.startsWith('size')) {
            const i = Number(field.slice(4)), v = Math.min(L.MAX_SIZE, Math.max(L.MIN_SIZE, Number(ev.target.value) || L.MIN_SIZE));
            commit(() => {
                const s = l.box.size_m.slice(); const bottom = l.box.centre_m[2] - s[2] / 2;
                s[i] = Math.round(v * 1000) / 1000; l.box.size_m = s;
                if (i === 2 && !l.on_wall) l.box.centre_m = [l.box.centre_m[0], l.box.centre_m[1], Math.round((bottom + s[2] / 2) * 1000) / 1000];
                l.updated_at = new Date().toISOString();
            });
        }
    }

    function applyPoseInput(input) {
        const l = byId(S.sel);
        if (proPlacementAction() !== 'edit' || l?.id !== DEN_SWELL_PRO_ID) return false;
        const field = input.dataset.field, centres = [...l.box.centre_m], value = input.valueAsNumber;
        const axis = ['pose-x', 'pose-y', 'pose-z'].indexOf(field);
        if (axis >= 0) centres[axis] = value;
        const box = L.sensorPose(l.box, centres, field === 'pose-yaw' ? value : l.box.yaw_deg);
        if (!box) {
            S.save = { state: 'error', text: field === 'pose-yaw' ? 'Enter a facing angle in degrees.' : 'Enter a room coordinate between −100 and 100 metres.' };
            updateSaveControls();
            return false;
        }
        if (!samePose(l.box, box)) {
            commit(() => { l.box = box; l.updated_at = new Date().toISOString(); }, { quiet: true });
            drawEditorScene();
        } else if (S.save.state === 'error') S.save = { state: 'idle', text: '' };
        input.value = String(axis >= 0 ? box.centre_m[axis] : box.yaw_deg);
        updateSaveControls();
        return true;
    }
    function samePose(a, b) {
        return a.yaw_deg === b.yaw_deg && a.centre_m.every((v, i) => v === b.centre_m[i]);
    }

    /* The name box beside a click: usual names as you type, Enter adds the highlighted one. */
    function openPop(hit, x, y) {
        S.sel = null;
        S.pending = { hit, x, y, name: '', kind: null, hi: 0 };
        ui.pop.hidden = false;
        ui.pop.innerHTML = `<input class="home-den-labels-input" autocomplete="off" spellcheck="false" maxlength="${L.NAME_MAX}"
              placeholder="What is it? For example, 3D printer" aria-label="Label name">
            <div class="home-den-labels-sugg" role="listbox"></div>
            <button type="button" class="home-den-labels-link" data-act="cancel-name">Cancel</button>
            <div class="home-den-labels-kindrow"><span>Kind</span><button type="button" class="home-den-labels-chip" data-act="kinds"></button></div>
            <div class="home-den-labels-kinds" hidden></div>
            <p class="home-den-labels-note">Enter adds it · Esc cancels</p>`;
        drawPop(); render();
        const input = ui.pop.querySelector('input'); input.focus(); requestAnimationFrame(() => input.focus());
    }
    function closePop() { S.pending = null; if (ui.pop) { ui.pop.hidden = true; ui.pop.innerHTML = ''; } }
    function drawPop() {
        if (!S.pending || !ui.pop) return;
        const items = L.suggestions(S.pending.name);
        S.pending.items = items;
        ui.pop.querySelector('.home-den-labels-sugg').innerHTML = items.map((it, i) => `<button type="button" role="option" data-act="suggest" data-i="${i}"
            aria-selected="${i === S.pending.hi}" class="${i === S.pending.hi ? 'is-on' : ''}"><span>${it.typed ? `Add “${esc(it.name)}”` : esc(it.name)}</span>
            <span class="home-den-labels-k">${esc(L.KIND_LABEL[it.kind])}</span></button>`).join('');
        const typed = S.pending.name.trim(), shown = S.pending.kind || (typed ? items[S.pending.hi]?.kind : null);
        ui.pop.querySelector('[data-act="kinds"]').textContent = S.pending.kind ? L.KIND_LABEL[shown] : shown ? `${L.KIND_LABEL[shown]} · guessed` : 'From the name';
        ui.pop.querySelector('.home-den-labels-kinds').innerHTML = L.KINDS.map(k => `<button type="button" class="home-den-labels-chip" data-act="kind"
            data-kind="${k}" aria-pressed="${k === shown}">${esc(L.KIND_LABEL[k])}</button>`).join('');
    }
    function onPopInput(ev) { if (!S.pending || ev.target.tagName !== 'INPUT') return; S.pending.name = ev.target.value; S.pending.hi = 0; drawPop(); }
    function onPopKey(ev) {
        if (!S.pending) return;
        if (ev.key === 'Enter' && ev.target.tagName === 'BUTTON') return;
        const items = S.pending.items || [];
        if (ev.key === 'ArrowDown') { S.pending.hi = Math.min(items.length - 1, S.pending.hi + 1); drawPop(); }
        else if (ev.key === 'ArrowUp') { S.pending.hi = Math.max(0, S.pending.hi - 1); drawPop(); }
        else if (ev.key === 'Enter') choose(S.pending.hi);
        else if (ev.key === 'Escape') { closePop(); render(); }
        else return;
        ev.preventDefault(); ev.stopPropagation();
    }
    function choose(i) {
        const it = S.pending?.items?.[i];
        if (!it) return;
        const problem = L.nameProblem(it.name, []);
        if (problem) { toast(problem); return; }
        const { hit, x, y, kind } = S.pending;
        closePop();
        create(it.name, kind, hit, x, y);
    }

    function toast(text) { S.toast = text; S.toastAt = performance.now(); render(); }

    /* ---------------- the quiet look ---------------- */
    // Quiet unless the Labels tool is open, or the labels need checking against a new scan (then they stay amber boxes).
    function quiet() { return !!S.engine && !(S.open && signedIn) && !checkThese(); }
    function showSurfaces() { return scanMarks ? scanSurfaces : layers.surfaces; }
    function quietCameraAccess() {
        return signedIn && !S.open && quiet() && showSurfaces() &&
            !!S.host?.closest('[data-home-apartment-view="1"][data-oak-camera-access="1"]');
    }
    function hasOakMap() {
        return signedIn && !!S.host?.closest('[data-home-apartment-view="1"][data-oak-camera-room="1"]');
    }
    function lensButtonFocused() {
        const el = tagEls.get(OAK_LENS_LABEL);
        return el?.dataset.act === 'oak-camera' && (overLensButton || el.matches(':focus-visible'));
    }
    const focusId = () => quietCameraAccess() && lensButtonFocused() ? OAK_LENS_LABEL : S.hover || S.reveal;
    function lookKey() { return `${showSurfaces()}|${hasOakMap()}|${quietCameraAccess()}|${focusId()}|${[...S.use].map(([id, u]) => id + (u.lit ? '*' : '')).join(',')}`; }
    function applyLook() {
        const states = new Map(), focus = focusId();
        const oakMap = hasOakMap();
        const labels = oakMap ? S.labels.filter(l => l.id !== OAK_AXIS_LABEL && (l.id !== OAK_LENS_LABEL || quietCameraAccess())) : S.labels;
        for (const l of labels) {
            states.set(l.id, !showSurfaces() ? 'off' : l.id === focus ? 'focus' : l.id !== OAK_LENS_LABEL && S.use.has(l.id) ? 'use' : 'rest');
        }
        const savedPro = S.saved?.labels.find(l => l.id === DEN_SWELL_PRO_ID), draftPro = byId(DEN_SWELL_PRO_ID);
        const proFacingConfirmed = isConfirmedDenSwellPro(savedPro) && S.saved.content_revision === scan
            && isConfirmedDenSwellPro(draftPro) && samePose(savedPro.box, draftPro.box);
        S.layer?.set(labels, { quiet: states, scanMarks, virtualScan, proFacingConfirmed });
        S.lookKey = lookKey();
    }
    /* The labels in use: named by a person's near line, or under a lit spot of the applied snapshot. */
    function readUse() {
        let markers = [], spot = null;
        try { markers = window.HomeDenLiveView?.markers?.() || []; } catch (_) { markers = []; }
        try { spot = window.HomeDenLiveView?.status?.()?.spot ?? null; } catch (_) { spot = null; }
        const near = markers.map(m => m?.near).filter(text => typeof text === 'string');
        const targets = spot && spot.on === true && spot.stopped !== true && Array.isArray(spot.fixtures)
            ? spot.fixtures.filter(f => f?.on === true && Array.isArray(f.target_m)).map(f => f.target_m) : [];
        return L.inUseLabels(S.labels, { near, targets });
    }

    function render() {
        if (!S.root) return;
        ownEditorKeys(S.open);
        showEditorScene(S.open);
        const check = checkThese();
        if (quiet()) applyLook();
        else { endSwellHover(); drawEditorScene(); }
        if (!signedIn) return;
        S.root.classList.toggle('is-open', S.open);
        ui.tags.inert = S.open && S.armed === DEN_SWELL_PRO_ID;
        ui.toggle.hidden = S.open;
        ui.toggle.textContent = S.labels.length ? `Labels · ${S.labels.length}` : 'Labels';
        ui.panel.hidden = !S.open;
        ui.panel.inert = S.save.state === 'saving';
        ui.banner.hidden = !(S.open && check);
        if (!ui.banner.hidden) ui.banner.innerHTML = `<span><strong>Check these.</strong> Your labels were placed on an older scan of the den, so they're
            not used until you check them.</span><button type="button" class="home-den-labels-btn" data-act="fine">They're fine</button>`;
        drawHint();
        if (S.open) drawPanel();
        ui.modal.hidden = !S.conflict;
        if (S.conflict) ui.modal.innerHTML = `<div class="home-den-labels-card" role="dialog" aria-label="Labels changed elsewhere">
            <h3>Labels changed on another device</h3><p>The den's labels were saved from another device since you started. Keep yours, or load
            those and lose your ${S.dirty} unsaved change${S.dirty === 1 ? '' : 's'}.</p>
            <div class="home-den-labels-acts"><button type="button" class="home-den-labels-btn is-primary" data-act="keep-mine">Keep mine</button>
            <button type="button" class="home-den-labels-btn" data-act="load-theirs">Load those</button></div></div>`;
    }
    function drawHint() {
        const l = byId(S.sel);
        let text = '';
        if (S.open && S.toast && performance.now() - S.toastAt < 4000) text = esc(S.toast);
        else if (S.open && !S.pending) {
            if (S.armed === DEN_SWELL_PRO_ID) text = 'Click the installed Everything Presence Pro in the scan, then Save. <kbd>Esc</kbd> cancels.';
            else if (l?.id === DEN_SWELL_PRO_ID) text = '';
            else if (l) text = l.on_wall ? 'Drag the corners to fit it on the wall · <kbd>Enter</kbd> when done'
                : 'Drag corners to fit · <kbd>↕</kbd> height · <kbd>⟳</kbd> or <kbd>R</kbd> turns · <kbd>Enter</kbd> when done';
            else if (S.armed) text = `Now click the <b>${esc(S.armed)}</b> in the scan · <kbd>Esc</kbd> to stop`;
            else text = 'Click anything in the scan to label it · drag to turn the view';
        }
        ui.hint.hidden = !text;
        if (ui.hint.innerHTML !== text) ui.hint.innerHTML = text;
    }
    function drawPanel() {
        const l = byId(S.sel), done = L.checklistDone(S.labels);
        const sorted = [...S.labels].sort((a, b) => a.name.localeCompare(b.name));
        const proAction = proPlacementAction();
        const pro = S.armed === DEN_SWELL_PRO_ID
            ? '<button type="button" class="home-den-labels-btn" data-act="cancel-pro">Cancel placement</button>'
            : proAction ? `<button type="button" class="home-den-labels-btn" data-act="place-pro">${proAction === 'place' ? 'Place' : 'Move'} Presence Pro</button>` : '';
        const loadNote = S.load === 'loading' ? '<p class="home-den-labels-note">Reading your labels…</p>'
            : S.load === 'offline' ? `<p class="home-den-labels-note is-warn">Can't reach den-live (${esc(S.loadError)}). Labels can't be saved until it's back.
                <button type="button" class="home-den-labels-link" data-act="retry">Try again</button></p>` : '';
        const checklist = S.checklist ? `<section class="home-den-labels-check"><div class="home-den-labels-sub"><span>Label the usual den things</span>
                <span>${done.size} of ${L.CHECKLIST.length}</span></div>
            <ul>${L.CHECKLIST.map(item => `<li><button type="button" data-act="arm" data-item="${esc(item)}" class="${done.has(item) ? 'is-done' : ''}${S.armed === item ? ' is-armed' : ''}">
                <span class="home-den-labels-box" aria-hidden="true"></span><span>${esc(item[0].toUpperCase() + item.slice(1))}</span>
                ${S.armed === item ? `<span class="home-den-labels-btn is-small" data-act="skip" data-item="${esc(item)}" role="button" tabindex="0">Skip</span>`
                    : `<span class="home-den-labels-k">${S.skipped.has(item) && !done.has(item) ? "don't have" : esc(L.KIND_LABEL[L.guess(item).kind])}</span>`}</button></li>`).join('')}</ul>
            <p class="home-den-labels-note">Pick one, then click it in the scan. Skip anything you don't have.
                <button type="button" class="home-den-labels-link" data-act="checklist-done">Something else</button></p></section>` : '';
        const list = sorted.length ? `<ul class="home-den-labels-list">${sorted.map(o => `<li><button type="button" data-act="select" data-id="${esc(o.id)}"
                class="${o.id === S.sel ? 'is-selected' : ''}"><span class="home-den-labels-k">${esc(L.KIND_LABEL[o.kind])}</span><span class="home-den-labels-nm">${esc(o.name)}</span></button></li>`).join('')}</ul>`
            : S.checklist ? '' : '<p class="home-den-labels-note">Nothing labelled yet. Click the sofa, your desk or a painting in the scan, then type its name.</p>';
        const editor = l?.id === DEN_SWELL_PRO_ID ? `<section class="home-den-labels-edit">
            <div class="den-lbl-pro-pose">${['X (m)', 'Y (m)', 'Height (m)', 'Facing (°)'].map((label, i) =>
                `<label><span>${label}</span><input type="number" data-field="pose-${['x', 'y', 'z', 'yaw'][i]}"
                  ${i < 3 ? 'min="-100" max="100" step="0.001"' : 'step="0.1"'} value="${i < 3 ? l.box.centre_m[i] : l.box.yaw_deg}"
                  ${proAction === 'edit' ? '' : 'disabled'}></label>`).join('')}</div>
            <p class="home-den-labels-note">The arrow previews the facing direction. At 0° it points along +Y on the room map.</p>
            <details class="home-den-labels-note"><summary>Keyboard controls</summary>Arrows move. Page Up and Page Down adjust height.
            R turns 90°. Hold Shift for 1 cm steps or a 15° turn.</details>
            <div class="home-den-labels-acts">${pro}<button type="button" class="home-den-labels-btn is-danger" data-act="delete">Remove location</button></div></section>`
            : l ? `<section class="home-den-labels-edit"><label><span>Name</span><input data-field="name" value="${esc(l.name)}" maxlength="${L.NAME_MAX}"></label>
            <label><span>Kind</span><select data-field="kind">${L.KINDS.map(k => `<option value="${k}"${k === l.kind ? ' selected' : ''}>${esc(L.KIND_LABEL[k])}</option>`).join('')}</select></label>
            <div><span>Size · width × depth × height (m)</span><div class="home-den-labels-trio">${l.box.size_m.map((v, i) => `<input type="number" step="0.05"
                min="${L.MIN_SIZE}" max="${L.MAX_SIZE}" data-field="size${i}" value="${v.toFixed(2)}" aria-label="${['Width', 'Depth', 'Height'][i]}">`).join('')}</div></div>
            <div class="home-den-labels-acts"><button type="button" class="home-den-labels-btn is-small" data-act="turn" data-by="90">Turn 90°</button>
                <button type="button" class="home-den-labels-btn is-small" data-act="turn" data-by="15">Turn 15°</button>
                <span class="home-den-labels-grow"></span><button type="button" class="home-den-labels-btn is-small is-danger" data-act="delete">Delete</button></div>
            <button type="button" class="home-den-labels-btn" data-act="done">Done</button></section>` : '';
        // The editor's inputs keep their focus and typing across a redraw of everything else.
        const focused = document.activeElement?.dataset?.field && ui.panel.contains(document.activeElement) ? document.activeElement.dataset.field : null;
        const focusedPro = proEditor();
        ui.panel.innerHTML = `<header><h2>${focusedPro ? esc(PRO_NAME) : 'Labels'}</h2>
                ${focusedPro ? (l ? '<button type="button" class="home-den-labels-link" data-act="done">All labels</button>' : '')
                    : `<span class="home-den-labels-count">${S.labels.length || ''}</span>${!S.checklist ? '<button type="button" class="home-den-labels-link" data-act="checklist">Usual things</button>' : ''}`}
                <button type="button" class="home-den-labels-x" data-act="close" aria-label="Close Labels">×</button></header>
            <div class="home-den-labels-scroll">${loadNote}${editor}${focusedPro ? (l ? '' : pro) : pro + checklist + list}</div>
            <footer><span class="home-den-labels-state" role="status"></span>
                <button type="button" class="home-den-labels-btn" data-act="undo">Undo</button>
                <button type="button" class="home-den-labels-btn is-primary" data-act="save">Save</button></footer>`;
        updateSaveControls();
        if (focused) ui.panel.querySelector(`[data-field="${focused}"]`)?.focus();
    }
    function updateSaveControls() {
        const text = ui.panel.querySelector('.home-den-labels-state'), saving = S.save.state === 'saving';
        text.textContent = S.save.text || (S.dirty ? `${S.dirty} unsaved change${S.dirty === 1 ? '' : 's'} · kept in this browser`
            : S.saved?.revision ? `Saved · revision ${S.saved.revision}` : '');
        text.classList.toggle('is-warn', S.save.state === 'error');
        ui.panel.querySelector('[data-act="undo"]').disabled = !S.undo.length || saving;
        const button = ui.panel.querySelector('[data-act="save"]');
        button.disabled = saving || !(S.dirty || checkThese());
        button.textContent = saving ? 'Saving…' : 'Save';
    }

    /* ---------------- handles ---------------- */
    function handleSpecs(l) {
        const [w, d, h] = l.box.size_m, [cx, cy, cz] = l.box.centre_m, specs = [];
        if (l.id === DEN_SWELL_PRO_ID) {
            if (proPlacementAction() !== 'edit') return [];
            const [fx, fy] = L.front(l.box.yaw_deg);
            return [
                { key: 'move', cls: 'is-move is-sensor', title: 'Move sensor', text: '✥', p: [cx, cy, cz] },
                { key: 'lift', cls: 'is-lift is-sensor', title: 'Raise or lower sensor', text: '↕', p: [cx, cy, cz + 0.4] },
                { key: 'turn', cls: 'is-turn is-sensor', title: 'Turn sensor', text: '⟳', p: [cx + fx * 0.65, cy + fy * 0.65, cz] },
            ];
        }
        if (l.on_wall) {
            const [fx, fy] = L.front(l.box.yaw_deg), a = l.box.yaw_deg * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a);
            const fcx = cx + fx * d / 2, fcy = cy + fy * d / 2;
            [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sz], i) => specs.push({ key: `c${i}`, cls: 'is-corner',
                p: [fcx + ux * sx * w / 2, fcy + uy * sx * w / 2, cz + sz * h / 2], data: { sx, sz } }));
            specs.push({ key: 'move', cls: 'is-move', p: [fcx, fcy, cz] });
            return specs;
        }
        const top = cz + h / 2;
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy], i) => {
            const [x, y] = L.toWorld(l.box, sx * w / 2, sy * d / 2);
            specs.push({ key: `c${i}`, cls: 'is-corner', p: [x, y, top], data: { sx, sy } });
        });
        const [tx, ty] = L.toWorld(l.box, 0, d / 2 + 0.35);
        specs.push({ key: 'turn', cls: 'is-turn', text: '⟳', p: [tx, ty, top] });
        specs.push({ key: 'move', cls: 'is-move', p: [cx, cy, top] });
        specs.push({ key: 'lift', cls: 'is-lift', text: '↕', p: [cx, cy, top + 0.3] });
        return specs;
    }
    function handleEl(spec) {
        let el = handleEls.get(spec.key);
        if (!el) {
            el = document.createElement('div');
            el.dataset.key = spec.key;
            el.addEventListener('pointerdown', startDrag);
            ui.handles.appendChild(el); handleEls.set(spec.key, el);
        }
        el.className = `home-den-labels-handle ${spec.cls}`;
        if (el.title !== (spec.title || '')) el.title = spec.title || '';
        if (el.textContent !== (spec.text || '')) el.textContent = spec.text || '';
        return el;
    }
    function startDrag(ev) {
        const l = byId(S.sel);
        if (!l || !S.engine || S.drag || ev.button !== 0 || request) return;
        ev.preventDefault(); ev.stopPropagation();
        const key = ev.currentTarget.dataset.key, spec = handleSpecs(l).find(s => s.key === key);
        if (!spec) return;
        let normal;
        if (l.on_wall && l.id !== DEN_SWELL_PRO_ID) { const [fx, fy] = L.front(l.box.yaw_deg); normal = [fx, fy, 0]; }
        else if (key === 'lift') {
            const dir = new THREE.Vector3(); S.engine.camera.getWorldDirection(dir);
            const local = S.engine.apartmentRoot.worldToLocal(S.engine.camera.position.clone().add(dir));
            const cam = S.engine.apartmentRoot.worldToLocal(S.engine.camera.position.clone());
            const hx = local.x - cam.x, hy = local.y - cam.y, hl = Math.hypot(hx, hy) || 1;
            normal = [hx / hl, hy / hl, 0];
        } else normal = [0, 0, 1];
        const start = rayPlane(apartmentRay(ev.clientX, ev.clientY), spec.p, normal);
        if (!start) return;
        ev.currentTarget.setPointerCapture(ev.pointerId);
        if (l.id !== DEN_SWELL_PRO_ID) {
            S.undo.push(JSON.stringify(S.labels)); if (S.undo.length > 20) S.undo.shift();
            S.dirty += 1; S.save = { state: 'idle', text: '' };
        }
        S.drag = { key, spec, normal, start, box: clone(l.box), id: l.id, el: ev.currentTarget, pointerId: ev.pointerId };
        ev.currentTarget.addEventListener('pointermove', moveDrag);
        ev.currentTarget.addEventListener('pointerup', endDrag);
        ev.currentTarget.addEventListener('pointercancel', endDrag);
    }
    function moveDrag(ev) {
        const d = S.drag, l = d && byId(d.id);
        if (!l || ev.pointerId !== d.pointerId) return;
        const hit = rayPlane(apartmentRay(ev.clientX, ev.clientY), d.spec.p, d.normal);
        if (!hit) return;
        const b0 = d.box, b = l.box, r3 = v => Math.round(v * 1000) / 1000;
        if (l.id === DEN_SWELL_PRO_ID) {
            const box = L.dragSensorPose(b0, d.key, d.start, hit);
            if (!box) return;
            l.box = box;
            const values = [...box.centre_m, box.yaw_deg];
            ui.panel.querySelectorAll('.den-lbl-pro-pose input').forEach((input, i) => { input.value = String(values[i]); });
        } else if (d.key === 'move') {
            b.centre_m = [b0.centre_m[0] + hit[0] - d.start[0], b0.centre_m[1] + hit[1] - d.start[1],
                l.on_wall ? Math.max(b0.size_m[2] / 2, b0.centre_m[2] + hit[2] - d.start[2]) : b0.centre_m[2]].map(r3);
        } else if (d.key === 'lift') {
            const bottom = b0.centre_m[2] - b0.size_m[2] / 2, top = Math.min(L.MAX_SIZE, Math.max(bottom + L.MIN_SIZE, hit[2]));
            b.size_m = [b0.size_m[0], b0.size_m[1], r3(top - bottom)]; b.centre_m = [b0.centre_m[0], b0.centre_m[1], r3((bottom + top) / 2)];
        } else if (d.key === 'turn') {
            let yaw = Math.atan2(hit[1] - b0.centre_m[1], hit[0] - b0.centre_m[0]) * 180 / Math.PI - 90;
            const snap = Math.round(yaw / 90) * 90; if (Math.abs(yaw - snap) < 4) yaw = snap;
            b.yaw_deg = L.normYaw(Math.round(yaw));
        } else if (l.on_wall) {
            const { sx, sz } = d.spec.data, a = b0.yaw_deg * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a);
            const lx = (hit[0] - b0.centre_m[0]) * ux + (hit[1] - b0.centre_m[1]) * uy, ox = -sx * b0.size_m[0] / 2, oz = b0.centre_m[2] - sz * b0.size_m[2] / 2;
            const w = Math.max(0.05, Math.abs(lx - ox)), h = Math.max(0.05, Math.abs(hit[2] - oz)), mx = (lx + ox) / 2;
            b.size_m = [r3(w), b0.size_m[1], r3(h)];
            b.centre_m = [r3(b0.centre_m[0] + ux * mx), r3(b0.centre_m[1] + uy * mx), r3(Math.max(h / 2, (hit[2] + oz) / 2))];
        } else {
            const { sx, sy } = d.spec.data, [lx, ly] = L.toLocal(b0, hit[0], hit[1]), ox = -sx * b0.size_m[0] / 2, oy = -sy * b0.size_m[1] / 2;
            const w = Math.max(0.05, Math.abs(lx - ox)), dep = Math.max(0.05, Math.abs(ly - oy)), [cx, cy] = L.toWorld(b0, (lx + ox) / 2, (ly + oy) / 2);
            b.size_m = [r3(w), r3(dep), b0.size_m[2]]; b.centre_m = [r3(cx), r3(cy), b0.centre_m[2]];
        }
        drawEditorScene();
    }
    function endDrag(ev) {
        const d = S.drag;
        if (!d || ev.pointerId !== d.pointerId) return;
        ev.currentTarget.removeEventListener('pointermove', moveDrag);
        ev.currentTarget.removeEventListener('pointercancel', endDrag);
        ev.currentTarget.removeEventListener('pointerup', endDrag);
        const l = byId(d.id);
        S.drag = null;
        if (l?.id === DEN_SWELL_PRO_ID) {
            const box = l.box;
            l.box = d.box;
            if (ev.type !== 'pointercancel' && !samePose(box, d.box)) {
                commit(() => { l.box = box; l.updated_at = new Date().toISOString(); });
                return;
            }
        } else if (l) l.updated_at = new Date().toISOString();
        writeDraft(); render();
    }

    /* ---------------- per frame: tags, handles, the name box ---------------- */
    function toScreen(point) {
        const e = S.engine, v = new THREE.Vector3(point[0], point[1], point[2]);
        e.apartmentRoot.localToWorld(v); v.project(e.camera);
        const canvas = e.renderer.domElement.getBoundingClientRect(), root = S.root.getBoundingClientRect();
        return { x: canvas.left - root.left + (v.x + 1) / 2 * canvas.width, y: canvas.top - root.top + (1 - v.y) / 2 * canvas.height,
            behind: v.z > 1 || v.z < -1, inView: Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && Math.abs(v.z) <= 1 };
    }
    // Each drag starts on its label's own plane, even when the controls sit to one side so that
    // the sensor and both ends of its facing arrow stay visible on a small screen.
    function sensorHandlePositions(l) {
        const mount = toScreen(l.box.centre_m), [fx, fy] = L.front(l.box.yaw_deg), [x, y, z] = l.box.centre_m;
        const tip = toScreen([x + fx * .44, y + fy * .44, z]), area = ui.handles.getBoundingClientRect();
        const dx = tip.x - mount.x, dy = tip.y - mount.y, length = Math.hypot(dx, dy);
        const ux = length > .01 ? dx / length : 0, uy = length > .01 ? dy / length : 0;
        // The symbol follows the projected 3-D direction. A floor-plan heading aimed directly
        // at the camera projects to a point, so it gets just the origin ring from that viewpoint.
        const cueLength = length > 1 ? Math.max(42, Math.min(length, 84)) : 0;
        const ax = mount.x + ux * cueLength, ay = mount.y + uy * cueLength;
        const reach = Math.max(length, cueLength), gap = 56, pad = 26;
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
        let bestScore = Infinity, buttons;
        for (const horizontal of [true, false]) {
            const span = horizontal ? area.width : area.height, cross = horizontal ? area.height : area.width;
            const near = horizontal ? mount.x : mount.y, pivot = horizontal ? mount.y : mount.x;
            const end = pivot + (horizontal ? uy : ux) * reach;
            const centre = clamp(near, pad + gap, span - pad - gap);
            for (const rail of [Math.max(pivot, end) + 50, Math.min(pivot, end) - 50, pivot + 78, pivot - 78]) {
                const side = clamp(rail, pad, cross - pad);
                const row = [-gap, 0, gap].map(delta => horizontal ? { x: centre + delta, y: side } : { x: side, y: centre + delta });
                let score = Math.hypot(row[1].x - mount.x, row[1].y - mount.y) + (horizontal ? 0 : 8);
                for (const p of row) {
                    const s = clamp((p.x - mount.x) * ux + (p.y - mount.y) * uy, 0, reach);
                    const clearance = Math.hypot(p.x - mount.x - s * ux, p.y - mount.y - s * uy);
                    score += 100 * Math.max(0, 40 - clearance);
                    if (p.x > area.width - 64 && p.y < 102) score += 5000; // zoom controls
                }
                if (score < bestScore) { bestScore = score; buttons = row; }
            }
        }
        const round = n => Math.round(n * 10) / 10;
        const xy = (px, py) => `${round(px)} ${round(py)}`;
        const nearButton = buttons.reduce((a, b) => Math.hypot(a.x - mount.x, a.y - mount.y) <= Math.hypot(b.x - mount.x, b.y - mount.y) ? a : b);
        const vx = nearButton.x - mount.x, vy = nearButton.y - mount.y, dist = Math.hypot(vx, vy) || 1;
        const leader = `M${xy(mount.x + vx * 8 / dist, mount.y + vy * 8 / dist)} L${xy(nearButton.x, nearButton.y)}`;
        const heading = cueLength ? `M${xy(mount.x + ux * 8, mount.y + uy * 8)} L${xy(ax, ay)} M${xy(ax - ux * 10 + uy * 6, ay - uy * 10 - ux * 6)} L${xy(ax, ay)} L${xy(ax - ux * 10 - uy * 6, ay - uy * 10 + ux * 6)}` : '';
        if (ui.proLeader.getAttribute('d') !== leader) ui.proLeader.setAttribute('d', leader);
        if (ui.proHeading.getAttribute('d') !== heading) ui.proHeading.setAttribute('d', heading);
        if (ui.proOrigin.cx.baseVal.value !== round(mount.x)) ui.proOrigin.setAttribute('cx', round(mount.x));
        if (ui.proOrigin.cy.baseVal.value !== round(mount.y)) ui.proOrigin.setAttribute('cy', round(mount.y));
        ui.proGuides.toggleAttribute('hidden', mount.behind);
        return Object.fromEntries(['move', 'lift', 'turn'].map((key, i) => [key, { ...buttons[i], behind: mount.behind }]));
    }
    function tagFor(l) {
        let el = tagEls.get(l.id);
        if (!el) {
            el = document.createElement(signedIn ? 'button' : 'div');
            if (signedIn) { el.type = 'button'; el.dataset.act = 'select'; el.dataset.id = l.id; }
            if (signedIn && l.id === OAK_LENS_LABEL) {
                el.addEventListener('pointerenter', event => { overLensButton = event.pointerType !== 'touch'; });
                el.addEventListener('pointerleave', () => { overLensButton = false; });
                el.addEventListener('pointercancel', () => { overLensButton = false; });
            }
            ui.tags.appendChild(el); tagEls.set(l.id, el);
        }
        return el;
    }
    function cameraDistance(point) {
        const v = new THREE.Vector3(...point);
        S.engine.apartmentRoot.localToWorld(v);
        return v.distanceTo(S.engine.camera.position);
    }
    /* The Labels tool's tags (and every label while they need checking): the selected one first, then the nearest; one
     * that would overlap another steps up, at most twice. */
    function drawTags() {
        endSwellHover();
        setLensPreview(false);
        const check = checkThese(), show = signedIn || !check;
        const placed = [], live = new Set();
        const order = show && !proEditor() ? S.labels.map(l => ({ l, dist: cameraDistance(l.box.centre_m) }))
            .sort((a, b) => (b.l.id === S.sel) - (a.l.id === S.sel) || a.dist - b.dist) : [];
        for (const { l } of order) {
            live.add(l.id);
            const el = tagFor(l);
            if (el.dataset.act === 'oak-camera') {
                el.dataset.act = 'select'; el.removeAttribute('aria-label'); el.removeAttribute('title'); el.removeAttribute('tabindex');
            }
            const html = `<span class="home-den-labels-k">${esc(L.KIND_LABEL[l.kind])}</span>${esc(l.name)}`;
            if (el._html !== html) { el.innerHTML = html; el._html = html; el._w = 0; }
            const cls = `home-den-labels-tag${l.id === S.sel && S.open ? ' is-selected' : ''}${check ? ' is-check' : ''}${S.open ? '' : ' is-quiet'}`;
            if (el.className !== cls) { el.className = cls; el._w = 0; }
            if (el.hasAttribute('aria-hidden')) { el.removeAttribute('tabindex'); el.removeAttribute('aria-hidden'); }
            const s = toScreen([l.box.centre_m[0], l.box.centre_m[1], l.box.centre_m[2] + l.box.size_m[2] / 2 + 0.04]);
            if (!el._w) { el.style.display = ''; el._w = el.offsetWidth; el._h = el.offsetHeight; }
            let y = s.y, shown = !s.behind;
            for (let step = 0; shown && step < 3; step++) {
                const r = { x0: s.x - el._w / 2, x1: s.x + el._w / 2, y0: y - el._h, y1: y };
                if (!placed.some(p => r.x0 < p.x1 && r.x1 > p.x0 && r.y0 < p.y1 && r.y1 > p.y0)) { placed.push(r); break; }
                if (step === 2) shown = false; else y -= el._h + 4;
            }
            el.style.transform = `translate(${Math.round(s.x - el._w / 2)}px, ${Math.round(y - el._h)}px)`;
            el.style.display = shown ? '' : 'none';
        }
        for (const [id, el] of tagEls) if (!live.has(id)) { el.remove(); tagEls.delete(id); }
    }
    /* The quiet look's bookkeeping each frame: when a tap's name runs out, which labels are in use (4 a second), what the
     * mouse is over (at most every 50 ms while it moves), and easing the layer. */
    function quietFrame(now, dt) {
        if (S.reveal && now > S.revealUntil) S.reveal = null;
        if (now - S.useAt >= USE_EVERY_MS) { S.useAt = now; S.use = readUse(); }
        let pickedSource = false;
        if (!S.pointer) S.hover = null;
        // The orbit rig also gently rotates the view as the pointer settles. Keep its still-valid hit, then
        // relinquish the source if that parallax carries its actual mesh out from under the stationary pointer.
        else if (now - S.pickedAt >= HOVER_EVERY_MS
            && (S.pointer.fresh || (swellHover && !swellHover.camera.equals(S.engine.camera.matrixWorld)))) {
            S.pointer.fresh = false; S.pickedAt = now; S.hover = pickQuiet(S.pointer.x, S.pointer.y);
            pickedSource = isDenSwellSource(S.hover);
        }
        updateSwellHover(pickedSource);
        if (S.layer && lookKey() !== S.lookKey) applyLook();
        S.layer?.tick(dt, { reduced: reducedMotion.matches });
        if (swellHover) {
            const gain = swellHover.animated ? S.engine.denSwellUniforms?.uSwellReceiverGain?.value : 0;
            S.layer?.setPlateArrival?.(swellHover.id, gain ?? 0);
        }
    }
    /* The screen box around each person (their body and the caption by their head), which names keep clear of. */
    function personBoxes() {
        let markers = [];
        try { markers = window.HomeDenLiveView?.markers?.() || []; } catch (_) { markers = []; }
        const boxes = [];
        for (const m of markers) {
            if (!Array.isArray(m?.xy_m)) continue;
            const pts = [];
            for (const dx of [-PERSON_HALF_M, PERSON_HALF_M]) for (const dy of [-PERSON_HALF_M, PERSON_HALF_M]) for (const z of [PERSON_BOTTOM_M, PERSON_TOP_M]) {
                const s = toScreen([m.xy_m[0] + dx, m.xy_m[1] + dy, z]);
                if (!s.behind) pts.push(s);
            }
            if (pts.length) boxes.push({ x0: Math.min(...pts.map(p => p.x)), x1: Math.max(...pts.map(p => p.x)),
                y0: Math.min(...pts.map(p => p.y)), y1: Math.max(...pts.map(p => p.y)) });
        }
        return boxes;
    }
    // Attach the cue to the newest struck camera surface, including when the displayed pose is held.
    function drawPersonEcho(placed) {
        const el = ui.personEcho, u = S.engine.denSwellUniforms;
        const body = swellHover?.animated && window.HomeDenLiveView?.swellBodyPresentation?.();
        if (!(body === 'live' || body === 'last_measured') || !u?.uSwellOrigin.value.w) { el.hidden = true; return; }
        let hit = null, shortestTravel = Infinity;
        for (let i = 0; i < 4; i++) {
            const source = u['uSwellEcho' + i].value, travel = u.uSwellEchoRadii.value.getComponent(i);
            if (source.w > 0 && travel >= 0 && travel < shortestTravel) {
                hit = source; shortestTravel = travel;
            }
        }
        if (!hit) { el.hidden = true; return; }
        const contact = toScreen([hit.x, hit.y, hit.z]);
        if (!contact.inView) { el.hidden = true; return; }
        const anchor = toScreen([hit.x, hit.y, hit.z + hit.w]);
        if (el.dataset.pose !== body) {
            el.dataset.pose = body;
            el.lastElementChild.textContent = body === 'live' ? 'Person echo · OAK-D' : 'Person echo · Last camera pose';
            el.hidden = false; el._w = el.offsetWidth; el._h = el.offsetHeight;
        }
        const margin = 6, width = S.root.clientWidth, height = S.root.clientHeight;
        const x = Math.max(margin, Math.min(width - el._w - margin, contact.x - el._w / 2));
        const top = Math.min(anchor.y, contact.y) - margin - el._h;
        for (const y of [top, top - el._h - margin, contact.y + margin]) {
            if (y < margin || y + el._h > height - margin || placed.some(p =>
                x < p.x1 + margin && x + el._w > p.x0 - margin && y < p.y1 + margin && y + el._h > p.y0 - margin)) continue;
            el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
            el.hidden = false; return;
        }
        el.hidden = true;
    }
    /* The quiet look's names: the one under the pointer (or tapped), the ones in use, and every name only when Layers asks.
     * Plain words, no pill; each tries the middle of its top, then towards either end, stepping up at most twice, and
     * keeps clear of the people. A name that's no longer wanted fades where it was. */
    function drawNames() {
        const focus = focusId(), live = new Set(), wanted = [];
        const oakMap = hasOakMap();
        let preview = false;
        for (const l of S.labels) {
            live.add(l.id);
            const el = tagFor(l);
            const cameraAction = l.id === OAK_LENS_LABEL && quietCameraAccess();
            const lensCenter = cameraAction && oakMap ? toScreen(l.box.centre_m) : null;
            const cameraGuide = oakMap && (l.id === OAK_LENS_LABEL || l.id === OAK_AXIS_LABEL);
            const focusLens = cameraAction && l.id === focus && (!lensCenter || lensCenter.inView);
            if (focusLens && (S.hover === l.id || lensButtonFocused())) preview = true;
            const scanOwnsRadar = scanMarks?.has(l.id) && isDenSwellSource(l.id);
            const mode = !showSurfaces() || scanOwnsRadar || (cameraGuide && !focusLens) ? null : l.id === focus ? 'focus' : S.use.has(l.id) ? 'use' : layers.names ? 'all' : null;
            let source = '';
            if (swellHover?.id === l.id) {
                const status = reducedMotion.matches ? 'Reduced motion' : S.engine.denSwellSourceLabel?.() || DEN_SWELL_SOURCE_LABEL;
                const body = window.HomeDenLiveView?.swellBodyPresentation?.();
                const camera = body === 'live' ? 'Live camera points'
                    : body === 'last_measured' ? 'Last camera pose' : 'No camera points';
                source = `<small class="home-den-swell-source">${esc(status)}</small><small data-den-swell-body>${camera}</small>`;
            }
            const html = `<i class="home-den-labels-dot" aria-hidden="true"></i><span>${esc(l.name)}${source}</span>`;
            if (el._html !== html) { el.innerHTML = html; el._html = html; el._w = 0; }
            const cls = `home-den-labels-name${virtualScan ? ' is-virtual' : ''}${mode ? ` is-shown is-${mode}` : ''}${S.use.get(l.id)?.lit ? ' is-lit' : ''}`;
            if (el.className !== cls) { el.className = cls; el._w = 0; }
            if (cameraAction && (mode || lensCenter?.inView)) {
                if (el.dataset.act !== 'oak-camera') {
                    el.dataset.act = 'oak-camera'; el.setAttribute('aria-label', 'Open OAK-D Pro live camera');
                    el.title = 'Open live camera'; el.tabIndex = 0; el.removeAttribute('aria-hidden');
                }
            } else {
                if (el.dataset.act === 'oak-camera' && document.activeElement === el) el.blur();
                if (el.dataset.act === 'oak-camera') { el.dataset.act = 'select'; el.removeAttribute('title'); el.removeAttribute('aria-label'); }
                if (!el.hasAttribute('aria-hidden')) { el.tabIndex = -1; el.setAttribute('aria-hidden', 'true'); }
            }
            // The lens box handles pointer hits through the room raycaster. Only keyboard navigation reaches its name at rest.
            if (lensCenter && !mode) {
                el.style.display = lensCenter.inView ? '' : 'none';
                el.style.transform = `translate(${Math.round(lensCenter.x)}px, ${Math.round(lensCenter.y)}px) translate(-50%, -50%)`;
            }
            if (mode) wanted.push({ l, el, rank: mode === 'focus' ? 0 : mode === 'use' ? 1 : 2, dist: cameraDistance(l.box.centre_m) });
        }
        setLensPreview(preview);
        for (const [id, el] of tagEls) if (!live.has(id)) { el.remove(); tagEls.delete(id); }
        const people = personBoxes(), placed = [];
        const overlaps = (r, p, gap = 0) => r.x0 < p.x1 + gap && r.x1 + gap > p.x0 && r.y0 < p.y1 && r.y1 > p.y0;
        for (const { l, el, rank } of wanted.sort((a, b) => a.rank - b.rank || a.dist - b.dist)) {
            if (!el._w) { el.style.display = ''; el._w = el.offsetWidth; el._h = el.offsetHeight; }
            let spot = null;
            // The pointed-at name may sit over a person rather than not show at all.
            for (const avoidPeople of rank === 0 ? [true, false] : [true]) {
                for (const anchor of L.nameAnchors(l)) {
                    const s = toScreen([anchor[0], anchor[1], anchor[2] + 0.02]);
                    if (s.behind) continue;
                    for (let step = 0, y = s.y; step < 3; step++, y -= el._h + 3) {
                        const r = { x0: s.x - el._w / 2, x1: s.x + el._w / 2, y0: y - el._h, y1: y };
                        if (placed.some(p => overlaps(r, p, 4)) || (avoidPeople && people.some(p => overlaps(r, p)))) continue;
                        spot = { x: s.x, y }; placed.push(r); break;
                    }
                    if (spot) break;
                }
                if (spot) break;
            }
            if (!spot && l.id === OAK_LENS_LABEL && el.dataset.act === 'oak-camera') {
                const center = toScreen(l.box.centre_m);
                if (center.inView) spot = center;
            }
            if (spot) el.style.transform = `translate(${Math.round(spot.x - el._w / 2)}px, ${Math.round(spot.y - el._h)}px)`;
            el.style.display = spot ? '' : 'none';
        }
        drawPersonEcho(placed);
    }
    function frame(now = performance.now()) {
        raf = requestAnimationFrame(frame);
        if (!S.engine || !S.root?.isConnected) { endSwellHover(); return; }
        if (S.open) showEditorScene(true);
        const dt = S.frameAt ? Math.min(0.1, Math.max(0, (now - S.frameAt) / 1000)) : 0;
        S.frameAt = now;
        if (quiet()) { quietFrame(now, dt); drawNames(); } else drawTags();
        drawNear();
        const l = S.open && signedIn ? byId(S.sel) : null, want = new Set();
        const sensorHandles = l?.id === DEN_SWELL_PRO_ID ? sensorHandlePositions(l) : null;
        if (!sensorHandles && ui.proGuides && !ui.proGuides.hasAttribute('hidden')) ui.proGuides.setAttribute('hidden', '');
        if (l) for (const spec of handleSpecs(l)) {
            want.add(spec.key);
            const el = handleEl(spec), s = sensorHandles ? sensorHandles[spec.key] : toScreen(spec.p);
            el.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px) translate(-50%, -50%)`;
            el.style.display = s.behind ? 'none' : '';
        }
        for (const [key, el] of handleEls) if (!want.has(key)) { el.remove(); handleEls.delete(key); }
        if (S.pending && ui.pop && !ui.pop.hidden) {
            // Beside the click, never over it, and clear of the panel on the right.
            const s = toScreen(S.pending.hit.point), root = S.root.getBoundingClientRect(), W = ui.pop.offsetWidth || 280;
            const room = root.width - (S.open && ui.panel ? ui.panel.offsetWidth + 24 : 0);
            const left = s.x + 28 + W < room - 8 ? s.x + 28 : s.x - 28 - W;
            ui.pop.style.transform = `translate(${Math.round(Math.min(Math.max(8, left), room - W - 8))}px, ${Math.round(Math.min(Math.max(10, s.y - 40), root.height - (ui.pop.offsetHeight || 300) - 10))}px)`;
        }
        if (S.toast && performance.now() - S.toastAt >= 4000) { S.toast = ''; drawHint(); }
    }

    /* What's near each person, under their marker: den-live works it out from these labels (step 2 of the labels plan)
     * and the people layer keeps it (window.HomeDenLiveView.markers()). The same words go to Qwen as "Seated …". */
    function drawNear() {
        let markers = [];
        // In the quiet look the near line's words are said by the labels it names instead (drawNames).
        if (!quiet()) try { markers = window.HomeDenLiveView?.markers?.() || []; } catch (_) { markers = []; }
        const live = new Set();
        for (const m of markers) {
            if (!m?.near || !Array.isArray(m.xy_m)) continue;
            live.add(m.track_id);
            let el = nearEls.get(m.track_id);
            if (!el) { el = document.createElement('div'); el.className = 'home-den-labels-person'; ui.near.appendChild(el); nearEls.set(m.track_id, el); }
            if (el.textContent !== m.near) el.textContent = m.near;
            const s = toScreen([m.xy_m[0], m.xy_m[1], 0]);
            el.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y + 20)}px) translateX(-50%)`;
            el.style.display = s.behind ? 'none' : '';
            el.classList.toggle('is-coasting', !!m.coasting);
        }
        for (const [id, el] of nearEls) if (!live.has(id)) { el.remove(); nearEls.delete(id); }
    }

    /* ---------------- keys ---------------- */
    document.addEventListener('keydown', ev => {
        if (!S.open || !S.engine || !signedIn || S.drag || S.save.state === 'saving') return;
        if (editorLayer && window.HomeOverlay?.topKey() !== 'den-label-editor') return;
        const active = document.activeElement, typing = /^(INPUT|SELECT|TEXTAREA)$/.test(active?.tagName || '');
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); save(); return; }
        if (active?.dataset.field?.startsWith('pose-') && ev.key === 'Enter') { ev.preventDefault(); applyPoseInput(active); return; }
        if (active?.dataset.field?.startsWith('pose-') && ev.key === 'Escape') {
            ev.preventDefault(); drawPanel(); ui.panel.querySelector('[data-act="close"]').focus(); return;
        }
        if (active?.dataset.field?.startsWith('pose-') && (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
            const l = byId(S.sel), field = active.dataset.field;
            const value = field === 'pose-yaw' ? l?.box.yaw_deg : l?.box.centre_m[['pose-x','pose-y','pose-z'].indexOf(field)];
            if (active.valueAsNumber === value) { ev.preventDefault(); undo(); }
            return;
        }
        if (typing) return;
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); undo(); return; }
        const l = byId(S.sel);
        if (ev.key === 'Escape') escapeEditor();
        else if (ev.key === 'Enter' && active?.matches('button, summary')) return;
        else if (ev.key === 'Enter' && l) select(null);
        else if ((ev.key === 'Delete' || ev.key === 'Backspace') && l) commit(() => { S.labels = S.labels.filter(o => o.id !== l.id); S.sel = null; });
        else if (l?.id === DEN_SWELL_PRO_ID) {
            if (proPlacementAction() !== 'edit' || ev.ctrlKey || ev.metaKey || ev.altKey) return;
            const centre = [...l.box.centre_m], step = ev.shiftKey ? 0.01 : 0.05;
            let yaw = l.box.yaw_deg;
            switch (ev.key.toLowerCase()) {
                case 'arrowleft': centre[0] -= step; break;
                case 'arrowright': centre[0] += step; break;
                case 'arrowdown': centre[1] -= step; break;
                case 'arrowup': centre[1] += step; break;
                case 'pagedown': centre[2] -= step; break;
                case 'pageup': centre[2] += step; break;
                case 'r': yaw += ev.shiftKey ? 15 : 90; break;
                default: return;
            }
            const box = L.sensorPose(l.box, centre, yaw);
            if (box) commit(() => { l.box = box; l.updated_at = new Date().toISOString(); });
        }
        else if ((ev.key === 'r' || ev.key === 'R') && l) commit(() => { l.box.yaw_deg = L.normYaw(l.box.yaw_deg + (ev.shiftKey ? 15 : 90)); });
        else if (l && ev.key.startsWith('Arrow')) {
            const step = ev.shiftKey ? 0.01 : 0.05, d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[ev.key];
            if (!d) return;
            commit(() => { l.box.centre_m = [l.box.centre_m[0] + d[0], l.box.centre_m[1] + d[1], l.box.centre_m[2]].map(v => Math.round(v * 1000) / 1000); });
        } else return;
        ev.preventDefault();
    }, true);

    setInterval(sync, TICK_MS);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pagehide', unmount);
    sync();

    /* status/labels/looks are read-only, for Home's browser tests; layers/setLayers are the Layers rows' seam (a stable
     * snapshot that changes only with an event, for React's useSyncExternalStore). */
    function unchangedScanLabels(engine) {
        if (!engine || S.engine!==engine || engine.siteId!=='victoria' || !engine.contentRevision ||
            S.saved?.content_revision!==engine.contentRevision || S.load!=='ok') return [];
        return S.saved.labels.filter(label => S.labels.some(current => current.id===label.id &&
            current.status===label.status && current.kind===label.kind && current.made_by===label.made_by &&
            current.on_wall===label.on_wall && JSON.stringify(current.box)===JSON.stringify(label.box)));
    }
    const confirmedScanLabels = engine => unchangedScanLabels(engine).filter(label => label.status==='confirmed');
    function registeredScanRadars(engine) {
        return unchangedScanLabels(engine).filter(label => isConfirmedDenSwellPro(label) ||
            // The legacy built-in plate is a system suggestion in the shipped scan.
            // It may illustrate a wave from its saved geometry, without gaining device authority.
            (label.id===DEN_SWELL_PLATE_ID && (label.status==='confirmed' ||
                label.status==='suggested' && label.made_by==='system' && label.kind==='other' && label.on_wall===true)));
    }
    window.HomeDenLabelsView = Object.freeze({
        setScanMarks(engine, ids, { virtual = false, surfaces = true } = {}) {
            if (engine !== S.engine || !S.layer) return false;
            if (ids == null ? scanMarks === null : virtualScan === virtual && scanSurfaces === surfaces &&
                scanMarks?.size === ids.length && ids.every(id => scanMarks.has(id))) return true;
            scanMarks = ids == null ? null : new Set(ids);
            virtualScan = ids != null && virtual;
            scanSurfaces = surfaces;
            if (!showSurfaces()) { endSwellHover(); S.hover = null; S.reveal = null; }
            if (quiet()) applyLook();
            return true;
        },
        get isOpen() { return S.open; },
        status: () => ({ mounted: !!S.engine, open: S.open, load: S.load, labels: S.labels.length, dirty: S.dirty,
            revision: S.saved?.revision ?? null, selected: S.sel, armed: S.armed, checklist: S.checklist, check: checkThese(),
            save: { ...S.save }, conflict: !!S.conflict, drawn: S.layer ? S.layer.count() : 0,
            quiet: quiet(), hover: S.hover, tapped: S.reveal, inUse: Object.fromEntries(S.use), layers: { ...layers } }),
        labels: () => clone(S.labels),
        // Scan marks use saved geometry only. An edited, deleted or unchecked
        // label cannot move a sensor, target or lens until its save succeeds.
        registeredLabels: engine => clone(confirmedScanLabels(engine)),
        registeredScanRadars: engine => clone(registeredScanRadars(engine)),
        scanSwellDocument(engine, id) {
            if (S.open || !registeredScanRadars(engine).some(label => label.id===id)) return null;
            return clone(S.saved);
        },
        looks: () => S.layer?.looks() ?? {},
        names: () => [...tagEls].filter(([, el]) => el.classList.contains('is-shown') && el.style.display !== 'none')
            .map(([id, el]) => ({ id, text: el.textContent, lit: el.classList.contains('is-lit'), mode: ['focus', 'use', 'all'].find(m => el.classList.contains(`is-${m}`)) })),
        layers: () => layersView,
        setLayers,
        proPlacementAction,
        beginProPlacement,
        event: LAYERS_EVENT,
    });
}
