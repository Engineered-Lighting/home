/* The live den view in Home: people markers from den-live, live, in the den's apartment view, with a status chip.
 *
 * It does nothing unless the page shell names den-live (window.HomeDenLive, from the gateway's HOME_WEB_DEN_LIVE).
 * While the den's apartment view shows (window.__APT_ENGINE.siteId is HomeDenLive.site, its canvas is on screen at
 * room scale) and the page is visible, it:
 * - mounts the people layer (home-3d/apartment-people-layer.mjs) on that engine, and again on a new engine;
 * - holds one EventSource on HomeDenLive.stream, and feeds the layer each `people` event whose content_revision is
 *   the engine's: the stream's positions are in the scan the camera is registered to, and drawn on no other.
 * Otherwise it closes the streams and disposes the layers. The coordinator's spots ride the people stream.
 * A heartbeat is an SSE comment, which EventSource never shows; den-live sends an event at least once a second while
 * its loop runs (an idle one says why), so 3 s with no event reads as "stream stopped".
 * The body has an independent connection, and the coordinator panel uses the current spot playback for its readout.
 * With HomeDenLive.caption (the gateway's HOME_WEB_DEN_CAPTION), each person gets the live caption
 * (home-den-inference-caption.mjs): who, Qwen's word and its life, what they hold, and what the light does for them.
 * It takes over the chip's Qwen line and the body's own labels, so nothing is said twice. With HomeDenLive.pipeline
 * (HOME_WEB_DEN_PIPELINE), the pipeline is drawn through the room (home-den-pipeline-layer.mjs). */
import { observedPeopleLabel, recentActivityChanges, roomSnapshotView, validRoomSnapshot } from './home-den-inference-model.mjs';
import { DEN_MODEL_STAGES_SCHEMA, denSourceClockInterval } from './home-den-model-runtime.mjs';
import { createDenBodySiteHistory } from './home-den-body-site.mjs';
import { createDenStreamCatchup } from './home-den-stream-catchup.mjs';

const config = window.HomeDenLive;
const geometryDemo = config?.virtual === true && new URLSearchParams(window.location.search).get('den-geometry') === '1';
const diagnosticView = geometryDemo || new URLSearchParams(window.location.search).get('den-latency') === '1';
const STOPPED_MS = 3000, REOPEN_MS = 5000, TICK_MS = 500, BODY_RETRY_MS = 2000;
const BODY_CLOCK_WAIT_MS = 5000;
const BODY_CLOCK_WIDE_MS = 750, BODY_CLOCK_RETRY_MAX_MS = 30000;
const BODY_CLOCK_REFRESH_MS = 60 * 60 * 1000;
const SOURCE_CLOCK_REFRESH_MS = 60 * 1000;
const PERSON_PERCEPTION_S = 1.5; // den-live contracts.PERCEPTION_S, measured from frame.capture_mono
const RADAR_STATES = { on: 'occupied', off: 'vacant', unknown: 'unknown' };
let qwenLine = () => '';   // home-den-live-qwen.mjs: what den-live's Qwen ask last said, a line in the chip
let currentQwenReading = () => null;

if (config && typeof config.stream === 'string' && typeof config.site === 'string' && typeof window.EventSource === 'function') {
    const cb = new URL(import.meta.url).search || '';
    const { attachApartmentPeopleLayer, validPeopleEvent } = await import(`./home-3d/apartment-people-layer.mjs${cb}`);
    qwenLine = await import(`./home-den-live-qwen.mjs${cb}`).then(module => { currentQwenReading=module.currentQwenReading || currentQwenReading; return module.qwenLine; })
        .catch(error => { console.warn('[den-live] Qwen line unavailable', error); return () => ''; });
    const panelKit = typeof config.coordinator === 'string'
        ? await import(`./home-den-coordinator-panel.mjs${cb}`).catch(error => { console.warn('[den-live] coordinator panel unavailable', error); return null; })
        : null;
    const spotKit = config.virtual === true
        ? await import(`./home-den-spot-playback.mjs${cb}`).catch(error => { console.warn('[den-live] virtual spots unavailable', error); return null; })
        : null;
    const captionKit = config.caption === true
        ? await import(`./home-den-inference-caption.mjs${cb}`).catch(error => { console.warn('[den-live] caption unavailable', error); return null; })
        : null;
    // The data behind the body's System caption: always loaded with the body, which is the only floating label.
    const inferenceKit = typeof config.body === 'string'
        ? await import(`./home-den-inference-model.mjs${cb}`).catch(error => { console.warn('[den-live] caption data unavailable', error); return null; })
        : null;
    const pipelineKit = config.pipeline === true
        ? await import(`./home-den-pipeline-layer.mjs${cb}`).catch(error => { console.warn('[den-live] pipeline unavailable', error); return null; })
        : null;
    const modelKit = typeof config.body === 'string' || config.pipeline === true || (config.virtual === true && !geometryDemo)
        ? await import(`./home-den-model-runtime.mjs${cb}`).catch(error => { console.warn('[den-live] model timing unavailable', error); return null; })
        : null;
    const forecastKit = config.virtual === true && modelKit && !geometryDemo
        ? await import(`./home-den-forecast-layer.mjs${cb}`).catch(error => { console.warn('[den-live] forecast annotations unavailable', error); return null; })
        : null;
    const createLatencyTrace = diagnosticView
        ? await import(`./home-den-latency.mjs${cb}`).then(module => module.createDenLatencyTrace)
            .catch(error => { console.warn('[den-live] timing unavailable', error); return null; }) : null;
    const enableBody = start(attachApartmentPeopleLayer, validPeopleEvent, panelKit, spotKit, captionKit, pipelineKit, inferenceKit, createLatencyTrace, modelKit, forecastKit);
    if (typeof config.body === 'string') {
        void Promise.all([import(`./home-3d/apartment-body-layer.mjs${cb}`), import(`./home-3d/apartment-body-labels.mjs${cb}`),
            import(`./home-3d/apartment-body-frame.mjs${cb}`)])
            .then(([layerModule, labelModule, frameModule]) => enableBody({ attachLayer: layerModule.attachApartmentBodyLayer,
                attachRoster: layerModule.attachApartmentBodyRoster, decodeRoster: frameModule.decodeLiveBodyRoster, hasLease: frameModule.hasLiveBodyLease,
                attachLabels: labelModule.attachApartmentBodyLabels, decode: frameModule.decodeLiveBodyEvent }))
            .catch(error => console.warn('[den-live] body layer unavailable', error));
    }
}

function start(attachApartmentPeopleLayer, validPeopleEvent, panelKit, spotKit, captionKit = null, pipelineKit = null, inferenceKit = null, createLatencyTrace = null, modelKit = null, forecastKit = null) {
    const lookOnly = window.HomeLookOnly?.active === true;
    let engine = null, scope = null, layer = null, source = null, openedAt = 0, lastAt = 0, closedAt = 0, latest = null, events = 0, chip = null;
    let bodyRegistration = null, peopleClockAtReceipt = null;
    const bodySites = createDenBodySiteHistory();
    const peopleCatchup = createDenStreamCatchup(), bodyCatchup = createDenStreamCatchup();
    let panel = null, caption = null, pipeline = null, forecast = null, sourceClock = null;
    let roomSnapshot;
    let recentChanges = new Map();
    const roomView = () => roomSnapshot === undefined ? undefined : roomSnapshotView(roomSnapshot,
        denSourceClockInterval(sourceClock, performance.now())?.upper_mono, recentChanges);
    function roomTrackAnswer(track) {
        const view = roomView();
        if (view === undefined) return undefined;
        if (view.id?.run_id !== latest?.service_run_id) return null;
        return view.people.find(p => p.track_id === track?.track_id
            && p.association_revision === track?.association_revision)?.activity ?? null;
    }
    let workspace = null;
    const announceWorkspace = () => window.dispatchEvent(new Event('home-den-workspace'));
    const openNode = (id, opener) => window.dispatchEvent(new CustomEvent('home-den-open-node', { detail: { id, opener } }));
    let previewObserver = null;
    let walkthroughLink = null;
    let bodyKit = null, body = null, bodyRetryAt = 0, bodyFrames = 0, bodyAt = 0, watermark = null, pageActive = true;
    const latency = createLatencyTrace?.({ readBodyDelivery });
    if (latency) window.HomeDenLatency = Object.freeze({ snapshot: latency.snapshot, exportJson: latency.exportJson, clear: latency.clear });
    function readBodyDelivery() {
        const connection = body?.connection;
        return { ...body?.delivery, mounted: !!body?.layer,
            stream: connection ? ['connecting', 'open', 'closed'][connection.source.readyState] : 'none',
            clock_received: connection?.serverTs != null,
            clock_setup_ms: connection?.clockReceivedAt != null ? connection.clockReceivedAt - connection.started : null,
            presentation: bodyPresentation() };
    }
    function bodyPresentation() {
        return body?.held || body?.floorPin?.held ? 'last_measured' : body?.rosterEvent ? 'multiple' : body?.displayed ? 'live' : 'empty';
    }
    let spotTrace = null, spotReceipts = new WeakMap(), forecastFrame = null, forecastScopeKey = null;
    // A person's settled changes go to the coordinator to learn from (den-manual-1), as its other writes do; look-only
    // sends none.
    const post = !lookOnly && typeof config.coordinator === 'string' ? async (path, body) => {
        const response = await fetch(`${config.coordinator}/${path}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Home-Den-Live-CSRF': '1' }, body: JSON.stringify(body) });
        return { status: response.status, answer: await response.json().catch(() => null) };
    } : null;
    const spots = spotKit?.createSpotPlayback({ home: config.home, site: config.site, geometryDemo, registeredMesh: () => engine?.modes?.mode === 'mesh' ? engine.modes.getMesh?.() : null, post, onPlayback: observeSpot,
        onChange: () => { panel?.refresh(); updateWalkthroughLink(); caption?.setSpot(spots?.current() ?? null);
            pipeline?.setSpot(spots?.current() ?? null, spotReceivedAt(spots?.current())); updateForecast(); } });
    // With the den's live body feature (HomeDenLive.body), the body, its label and the label's ring carry each person, and
    // the people layer draws no floor marker: a gap between body frames can't flash it back. Without it, the marker shows them.
    const scanLayout = () => window.HomeDS?.DenScanBus?.get?.();
    const people = { floorMarker: typeof config.body !== 'string', showTrail: () => !scanLayout()?.active,
        sourceNow: () => denSourceClockInterval(sourceClock, performance.now())?.upper_mono };
    const offerBodyPreference = config.site === 'victoria' && config.home === 'den' && typeof config.body === 'string' && !lookOnly && !diagnosticView;
    const bodyPreferenceKey = 'apt.victoria.keepBodyVisible';
    let keepBodyVisible = false, bodyPreferenceLabel = null;
    if (offerBodyPreference) {
        try { keepBodyVisible = localStorage.getItem(bodyPreferenceKey) === 'on'; } catch (_) {}
    }
    let bodyLayerOn = true;
    try {
        bodyLayerOn = (localStorage.getItem('apt.victoria.bodyLayer') ?? localStorage.getItem(bodyPreferenceKey)) !== 'off';
    } catch (_) {}
    let roomLabelsOn = true;
    try { roomLabelsOn = localStorage.getItem('apt.victoria.roomLabels') !== 'off'; } catch (_) {}
    // Gate the drawing roots only. Current tracks, body continuity, and the coordinator keep consuming the same events.
    let bodyVisibleWithoutHover = true, switchBodyVisible = false;
    function syncBodyVisibility(owned) {
        if (!owned?.layer?.root) return;
        owned.layer.root.visible = bodyVisibleWithoutHover || (switchBodyVisible && !!owned.displayed);
        owned.roster?.setVisible(bodyVisibleWithoutHover || switchBodyVisible);
        owned.layer.setSwellHeldProjection?.(switchBodyVisible && owned.layer.root.visible && !!owned.held);
    }
    function syncCameraOverlays() {
        const owner = engine?.renderer.domElement.closest?.('[data-home-apartment-view="1"][data-oak-camera-room="1"]');
        const editorOpen = window.HomeDenLabelsView?.isOpen === true;
        const layout = scanLayout();
        const scanBody = layout?.active ? layout.view?.body !== false && !layout.cameraOpen : null;
        const previewVisible = !editorOpen && (!owner || diagnosticView || lookOnly || owner.dataset.oakPreviewActive === '1');
        bodyVisibleWithoutHover = !editorOpen && (scanBody ?? (workspace ? bodyLayerOn : previewVisible || keepBodyVisible));
        switchBodyVisible = scanBody === null && !editorOpen && (!workspace || bodyLayerOn)
            && owner?.dataset.denSwellRoom === '1' && owner.dataset.denSwellHover === '1';
        for (const root of [layer?.root, forecast?.root]) if (root) root.visible = previewVisible;
        if ((workspace || scanBody !== null) && layer?.root) layer.root.visible = bodyVisibleWithoutHover;
        syncBodyVisibility(body);
        body?.labels?.setVisible?.(bodyVisibleWithoutHover);
        caption?.setVisible?.(!layout?.active && (workspace ? bodyVisibleWithoutHover : previewVisible));
        const hidePreference = !owner || editorOpen;
        if (bodyPreferenceLabel && bodyPreferenceLabel.hidden !== hidePreference) bodyPreferenceLabel.hidden = hidePreference;
    }
    const scene = current => `${current.contentRevision ?? ''}:${current.sceneIdentity?.registrationVersion ?? ''}:${current.sceneIdentity?.frameDigest ?? ''}`;

    function observeSpot(phase, snapshot) {
        if (!latency) return;
        if (phase === 'clear') { latency.invalidate('spot'); spotTrace = null; return; }
        if (!spotTrace || snapshot?.epoch !== spotTrace.key.epoch || snapshot.seq !== spotTrace.key.seq) return;
        latency.mark(spotTrace, phase);
        if (phase !== 'applied') return;
        const current = engine, overlay = current?.overlay;
        const walking = geometryDemo || snapshot.appliedFloorPool ? spotKit.walkingFixture(snapshot.fixtures) : null;
        if (geometryDemo && !walking?.on && !snapshot.appliedFloorPool) return;
        const held = () => (overlay?.virtualFixtureHandHolds?.() ?? []).some(hold => !walking || walking.fixture_id === hold.fixture_id);
        if (held()) { latency.invalidate('spot', 'manual_hold'); return; }
        const receiver = walking ? overlay?.walkingFloorReceiver?.(walking.fixture_id) : null;
        latency.draw(spotTrace, { root: walking ? receiver?.mesh : overlay?.virtualFixturesGroup,
            floor: receiver ? { fixture_id: walking.fixture_id, move_sequence: walking.move_sequence,
                move_decision_id: walking.move_decision_id, read: receiver.read } : null,
            request: context => current?.requestPresentationRenderEvidence?.(context),
            isDrawing: () => current?.isPresentationFrame?.() === true,
            isCurrent: () => isCurrent() && engine === current && spots.current() === snapshot
                && performance.now() < snapshot.deadline && overlay?.coordinatorSpotScope?.()?.generation === snapshot.generation
                && !held() });
    }

    /* The den's room view is on screen: the den's engine, its canvas shown at room scale, the page visible. */
    function denEngine() {
        const current = window.__APT_ENGINE, canvas = current?.renderer?.domElement;
        if (!pageActive || document.hidden || !current?.apartmentRoot || current.siteId !== config.site || !canvas?.isConnected) return null;
        const host = canvas.parentElement;
        if (host?.dataset?.aptSpatialOwner && host.dataset.aptSpatialOwner !== 'apartment') return null;
        if (!canvas.getClientRects().length || window.getComputedStyle(canvas).visibility === 'hidden') return null;
        const rect = canvas.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 ? current : null;
    }
    const sameScan = event => !!event && !!engine && typeof event.content_revision === 'string'
        && event.content_revision === engine.contentRevision;
    const peopleRegistration = event => event?.home === config.home && (!event.site || event.site === config.site) && sameScan(event)
        && typeof event.transform_id === 'string' && event.transform_id.length > 0 ? event.transform_id : null;

    // Current frame/track receipts are independent of the offered forecast. Missing receipts keep it hidden.
    function forecastScope() {
        const frame = latest?.frame;
        return frame && sameScan(latest) && frame.scan_revision === engine.contentRevision
            && frame.transform_id === latest.transform_id && frame.service_run_id === latest.service_run_id
            && frame.camera_epoch === latest.camera_epoch ? { home: config.home, site: config.site,
            service_run_id: frame.service_run_id, camera_epoch: frame.camera_epoch,
            transform_id: frame.transform_id, scan_revision: frame.scan_revision,
            depth_calibration_sha256: frame.depth_calibration_sha256 } : null;
    }
    function spotReceivedAt(snapshot) {
        const path = snapshot?.path_lighting;
        return path && typeof path === 'object' ? spotReceipts.get(path) ?? null : null;
    }
    function clearForecast() {
        if (forecastFrame !== null) cancelAnimationFrame(forecastFrame);
        forecastFrame = null; forecastScopeKey = null;
        forecast?.clear();
    }
    function feedForecast() {
        if (!latest || !sameScan(latest) || !sourceClock || !forecastScope()) { clearForecast(); return; }
        forecast?.update({ tracks: latest.tracks, frame: latest.frame, spot: spots?.current() ?? null,
            peopleReceivedAt: lastAt, spotReceivedAt: spotReceivedAt(spots?.current()) });
    }
    function updateForecast() {
        const nextScope = forecastScope();
        if (!forecast || !latest || !sameScan(latest) || !sourceClock || !nextScope) { clearForecast(); return; }
        const nextKey = JSON.stringify(nextScope);
        if (forecastScopeKey !== nextKey) { clearForecast(); forecastScopeKey = nextKey; }
        // Admit the latest combined packet once at the render boundary, using ORIGINAL receipts.
        // Immediate packet-time admission would clear a valid annotation during clock uncertainty,
        // then restore it a frame later. The layer still checks expiry, Stop and holds every frame.
        if (forecastFrame === null) {
            const owned = forecast, connection = source, anchor = sourceClock, current = engine;
            forecastFrame = requestAnimationFrame(() => {
                forecastFrame = null;
                if (forecast === owned && source === connection && sourceClock === anchor && engine === current
                    && isCurrent() && JSON.stringify(forecastScope()) === nextKey) feedForecast();
            });
        }
    }

    let lastCount = null;
    function onPeople(message) {
        let event;
        try { event = JSON.parse(message.data); } catch (_) { return; }
        if (!validPeopleEvent(event) || (event.home != null && event.home !== config.home)
            || (event.site != null && event.site !== config.site)) return;
        const now = performance.now(), interval = denSourceClockInterval(sourceClock, now), frame = event.frame;
        if (interval && sameScan(event) && frame && event.perception_status === 'fresh'
            && typeof event.service_run_id === 'string' && event.service_run_id && Number.isSafeInteger(event.camera_epoch)
            && frame.service_run_id === event.service_run_id && frame.camera_epoch === event.camera_epoch
            && frame.scan_revision === event.content_revision && frame.transform_id === event.transform_id
            && frame.mode === event.mode && Number.isFinite(frame.capture_mono) && frame.capture_mono >= 0 && Number.isSafeInteger(event.seq)) {
            if (interval.lower_mono >= frame.capture_mono + PERSON_PERCEPTION_S) {
                // A recently projected packet can legitimately describe a slow camera.
                // Discard that observation; only a delayed projection warrants a new connection.
                const stages = event.health?.model_stages;
                const projected = stages?.schema === DEN_MODEL_STAGES_SCHEMA && stages.clock === 'producer_monotonic'
                    && Number.isFinite(stages.sampled_mono) && stages.sampled_mono >= frame.capture_mono && stages.sampled_mono <= interval.upper_mono
                    ? stages.sampled_mono : frame.capture_mono;
                if (peopleCatchup.expired(event.service_run_id, event.camera_epoch, event.seq, projected,
                    interval.lower_mono - projected - PERSON_PERCEPTION_S, now)) {
                    source.close(); spots?.disconnect(); open();
                }
                return;
            }
            if (interval.upper_mono < frame.capture_mono + PERSON_PERCEPTION_S) peopleCatchup.fresh(now);
        }
        // A new subscription opens with the producer's cached people packet. Its receipt
        // cannot restart the short grant for workstation activity on a camera gap.
        if (Object.hasOwn(event, 'workstation_activity') && !(lastAt > openedAt && latest
            && latest.service_run_id === event.service_run_id && latest.camera_epoch === event.camera_epoch
            && Number.isFinite(latest.capture_ts) && Number.isFinite(event.capture_ts)
            && event.capture_ts > latest.capture_ts)) delete event.workstation_activity;
        if (!latest || event.service_run_id !== latest.service_run_id || event.camera_epoch !== latest.camera_epoch
            || event.transform_id !== latest.transform_id || !sameScan(event)) lastCount = null;
        latest = event; lastAt = now; peopleClockAtReceipt = sourceClock; events += 1;
        const matched = sameScan(event);
        if (matched && event.camera?.status === 'ok' && !event.camera.why && event.mode !== 'none') {
            const lag = Number.isFinite(event.emitted_ts) && Number.isFinite(event.capture_ts)
                ? Math.max(0, event.emitted_ts - event.capture_ts) : 0;
            lastCount = { people: event.tracks.length, at: now - lag * 1000 };
        }
        if (matched && sourceClock) bodySites.observe(event); else bodySites.clear();
        const registration = peopleRegistration(event);
        if (registration) {
            bodyRegistration = { id: registration, receivedAt: lastAt };
            const floor = body?.floorPin ?? body?.floorReset?.pin;
            if (floor && (floor.transform_id !== registration || event.service_run_id && !sameBodyScope(floor, event))) clearFloor(body);
            if (body?.rosterEvent && body.rosterEvent.transform_id !== registration) clearRoster(body);
            if (body && [body.pending?.event, body.displayed, body.held].some(frame => frame && frame.transform_id !== registration))
                clearBody(body, 'scope_changed');
        }
        spots?.tracking(matched ? event.transform_id : null, matched ? event.content_revision : null);
        if (matched) { layer?.update(event); caption?.update(event, lastAt); pipeline?.update(event, lastAt); updateForecast(); }
        else if (layer) { layer.dispose(); layer = attachApartmentPeopleLayer(engine, people); syncCameraOverlays(); caption?.clear(); pipeline?.clear(); clearForecast(); }
        render();
    }
    const isCurrent = () => engine && engine === denEngine() && scope === scene(engine);
    function open() {
        peopleCatchup.resetConnection();
        bodySites.clear();
        openedAt = performance.now(); closedAt = 0;
        sourceClock = null; spotReceipts = new WeakMap(); clearForecast();
        spots?.connect(openedAt);
        const next = source = new EventSource(config.stream);
        roomSnapshot = undefined;
        recentChanges.clear();
        next.addEventListener('people', message => { if (source === next && isCurrent()) onPeople(message); });
        next.addEventListener('room_state', message => {
            if (source !== next || !isCurrent()) return;
            let incoming;
            try { incoming = JSON.parse(message.data); } catch (_) { roomSnapshot = null; return; }
            if (validRoomSnapshot(incoming) && roomSnapshot?.run_id === incoming.run_id
                && incoming.revision <= roomSnapshot.revision) return;
            const checked = validRoomSnapshot(incoming) ? incoming : null;
            recentChanges = recentActivityChanges(roomSnapshot, checked, recentChanges);
            roomSnapshot = checked;
        });
        if (modelKit) next.addEventListener('source_clock', message => {
            if (source !== next || !isCurrent() || sourceClock) return;
            const receivedAt = performance.now();
            try { sourceClock = modelKit.createDenSourceClock(JSON.parse(message.data), { startedAt: openedAt, receivedAt }); }
            catch (_) { sourceClock = null; }
        });
        if (spots) next.addEventListener('spot_clock', message => {
            if (source !== next || !isCurrent()) return;
            try { spots.anchor(JSON.parse(message.data)); }
            catch (_) { spots.sourceLost(); }
        });
        if (spots) next.addEventListener('spot_snapshot', message => {
            if (source !== next || !isCurrent()) return;
            const receivedAt = performance.now();
            try {
                const snapshot = JSON.parse(message.data);
                if (snapshot?.path_lighting && typeof snapshot.path_lighting === 'object')
                    spotReceipts.set(snapshot.path_lighting, receivedAt);
                spotTrace = latency?.receive('spot', snapshot, receivedAt) ?? null;
                spots.receive(snapshot);
            }
            catch (_) { spots.sourceLost(); }
            caption?.setSpot(spots.current() ?? null);
            pipeline?.setSpot(spots.current() ?? null, spotReceivedAt(spots.current()));
        });
        next.addEventListener('error', () => {
            if (source !== next) return;
            next.close(); source = null; closedAt = performance.now();
            sourceClock = null; clearForecast();
            spots?.disconnect();
            panel?.pollNow();
        });
    }
    function mayKeepLastMeasurement(owned, previous) {
        if (owned.engine !== engine || scope !== scene(owned.engine) || config.site !== 'victoria' || config.home !== 'den'
            || panel?.occupancyBlocked?.()) return false;
        const read = panel?.bodyOccupancyRead?.();
        if (read && read !== owned.lastRadarRead) {
            owned.lastRadarRead = read;
            receiveOccupancy(owned, read.data, read.clock);
        }
        const now = performance.now(), radar = owned.radar;
        const radarFresh = radar && now >= radar.from && now < radar.until;
        const occupancy = radar ? (radarFresh ? radar.state : 'unknown') : panel?.occupancy?.();
        if (occupancy === 'occupied') return true;
        const agedReceipt = radar ? radar.state !== 'unknown' && radar.from < radar.until && now >= radar.until : panel?.hasOccupancyReceipt?.();
        if (occupancy !== 'unknown' || !agedReceipt || !peopleClockAtReceipt) return false;
        const frame = latest?.frame;
        if (peopleRegistration(latest) !== previous.transform_id || latest.content_revision !== previous.content_revision
            || latest.perception_status !== 'fresh' || latest.presence !== 'present' || latest.mode !== previous.mode
            || latest.service_run_id !== previous.run_id || latest.camera_epoch !== previous.track_epoch
            || frame?.service_run_id !== previous.run_id || frame.camera_epoch !== previous.track_epoch || frame.mode !== previous.mode
            || frame.transform_id !== previous.transform_id || frame.scan_revision !== previous.content_revision) return false;
        // A reconnect cannot renew the observation. Use its original clock through the end of its own lease.
        const interval = modelKit.denSourceClockInterval(peopleClockAtReceipt, performance.now());
        if (!interval || !Number.isFinite(frame.capture_mono) || !Number.isFinite(frame.arrival_mono)
            || frame.capture_mono < 0 || frame.capture_mono > interval.lower_mono || frame.capture_mono > frame.arrival_mono
            || frame.arrival_mono > interval.upper_mono
            || interval.upper_mono >= frame.capture_mono + PERSON_PERCEPTION_S) return false;
        return latest.tracks.some(track => track.track_id === previous.track_id && track.service_run_id === previous.run_id
            && track.camera_epoch === previous.track_epoch && track.state === 'confirmed' && track.association_status === 'confident'
            && track.position_basis === 'stereo' && Array.isArray(track.current_obs_ids) && track.current_obs_ids.length > 0
            && track.current_obs_ids.every(id => typeof id === 'string' && id.length > 0));
    }
    function clearDisplayedBody(owned, reason, allowHold = false) {
        // The latency trace follows the latest packet, which can still be waiting to draw.
        if (!owned.pending) latency?.invalidate('body', reason === 'stale' || reason === 'scope_changed' ? reason : 'unavailable');
        const previous = owned.displayed ?? owned.held;
        owned.displayed = null;
        owned.reason = reason;
        owned.lastPaintAge = null;
        if (previous && allowHold && mayKeepLastMeasurement(owned, previous)) {
            if (!owned.held) {
                const { home, content_revision, transform_id, run_id, track_epoch, mode, track_id } = previous;
                owned.held = { home, content_revision, transform_id, run_id, track_epoch, mode, track_id };
                owned.layer?.setLastMeasured?.(true);
            }
            syncBodyVisibility(owned);
            return;
        }
        owned.held = null;
        owned.layer?.clear();
        syncBodyVisibility(owned);
        if (!owned.floorPin?.held) owned.labels?.clear();
    }
    function clearFloor(owned) {
        if (owned.floorPin?.held) owned.labels?.clear();
        owned.floorPin = null;
        owned.floorReset = null;
    }
    function keepFloor(owned, allowed) {
        const pin = owned.floorPin;
        if (!pin) return;
        if (allowed && mayKeepLastMeasurement(owned, pin) && owned.floorPin === pin) pin.held = true;
        else clearFloor(owned);
    }
    function clearBody(owned, reason, allowHold = false, allowFloor = allowHold) {
        if (allowFloor) keepFloor(owned, true); else clearFloor(owned);
        owned.pending = null;
        owned.floorReport = null;
        clearDisplayedBody(owned, reason, allowHold);
    }
    function clearRoster(owned, keepPin = false) {
        if (!keepPin) clearFloor(owned);
        if (owned.rosterEvent && !owned.held && !owned.floorPin?.held) owned.labels?.clear();
        owned.roster?.clear();
        owned.rosterEvent = null;
        owned.pendingRoster = null;
    }
    function closeBodySource(owned) {
        const connection = owned.connection;
        owned.connection = null;
        connection?.source.close();
    }
    function retryBody(owned, reason, allowHold = false, delay = BODY_RETRY_MS) {
        closeBodySource(owned);
        owned.floorReset = null;
        keepFloor(owned, allowHold);
        clearRoster(owned, allowHold);
        clearBody(owned, reason, allowHold);
        bodyRetryAt = performance.now() + delay;
    }
    function disposeBody(owned = body) {
        if (!owned || body !== owned) return;
        body = null;
        clearRoster(owned);
        owned.statusCheck?.abort();
        clearBody(owned, 'unavailable');
        closeBodySource(owned);
        owned.controller.abort();
        owned.labels?.dispose();
        owned.layer?.dispose();
    }
    async function checkBodyAccess(owned) {
        const held = owned.held ?? owned.floorPin;
        if (!held) return;
        const url = new URL(config.body, window.location.href);
        if (url.origin !== window.location.origin) { clearBody(owned, 'unavailable'); return; }
        // EventSource hides HTTP status. Check the headers once before the usual retry. Consume no camera frames.
        const check = owned.statusCheck = new AbortController();
        const timeout = setTimeout(() => check.abort(), 1200);
        try {
            const response = await fetch(url.href, { credentials: 'same-origin', redirect: 'manual', cache: 'no-store',
                signal: check.signal, headers: { Accept: 'text/event-stream' } });
            const temporary = [408, 429, 500, 502, 503, 504].includes(response.status);
            const stream = response.status === 200 && response.headers.get('content-type')?.split(';')[0].trim() === 'text/event-stream'
                && response.headers.get('x-home-den-body-schema') === 'den-live-body-2';
            if (!temporary && !stream && body === owned && (owned.held ?? owned.floorPin) === held && owned.statusCheck === check)
                clearBody(owned, 'unavailable');
        } catch (_) { /* A transport failure still uses the current mmWave receipt and the normal reconnect. */ }
        finally {
            clearTimeout(timeout); check.abort();
            if (owned.statusCheck === check) owned.statusCheck = null;
        }
    }
    function producerNow(connection, nowMs) {
        // The clock sample is taken after this request starts. Charging that elapsed time makes this an upper bound.
        const elapsed = (nowMs - connection.started) / 1000;
        return connection.serverTs + elapsed + 0.005 + elapsed * 0.0001;
    }
    // The same sensor read can arrive on both transports. Keep its original deadline and never let an older
    // GET or a clock recalibration renew it. Only the current body connection can establish a new streaming epoch.
    function receiveOccupancy(owned, data, clock, stream = null) {
        if (!data || data.schema !== 'den-body-occupancy-1' || data.site !== 'victoria' || data.home !== 'den'
            || data.source !== 'binary_sensor.inovelli_vzm32_sn_occupancy' || typeof data.epoch !== 'string'
            || !/^[0-9a-f]{32}$/.test(data.epoch) || !Number.isSafeInteger(data.seq) || data.seq < 0
            || typeof data.occupancy !== 'string' || !Object.hasOwn(RADAR_STATES, data.occupancy) || !Number.isFinite(clock?.serverTs)) return;
        const { sampled_ts: sampled, expires_ts: expires, epoch, seq } = data;
        const timed = Number.isFinite(sampled) && sampled >= 0 && Number.isFinite(expires) && expires > sampled && expires <= sampled + 15.000001;
        if ((!timed && !(data.occupancy === 'unknown' && sampled === null && expires === null)) || (seq === 0 && data.occupancy !== 'unknown')) return;
        const pinned = owned.connection?.occupancyEpoch;
        if (pinned && pinned !== epoch || owned.retiredRadarEpochs?.has(epoch)) return;
        if (stream) stream.occupancyEpoch = epoch;
        const prior = owned.radar;
        if (prior?.epoch === epoch && (seq <= prior.seq || timed && Number.isFinite(prior.sampled) && sampled < prior.sampled)) return;
        // The panel owns at most one GET, but a GET started before a stream switch can complete after it.
        if (!stream && prior && prior.epoch !== epoch && clock.started < prior.epochAt) return;
        if (prior && prior.epoch !== epoch) (owned.retiredRadarEpochs ??= new Set()).add(prior.epoch);
        const now = performance.now(), elapsed = (now - clock.started) / 1000;
        const upper = producerNow(clock, now), lower = clock.serverTs + (now - clock.clockReceivedAt) / 1000 - .005 - elapsed * .0001;
        const state = timed && sampled <= upper ? RADAR_STATES[data.occupancy] : 'unknown';
        let from = state === 'unknown' ? Infinity : now + Math.max(0, sampled - lower) * 1000 / .9999;
        const until = state === 'unknown' ? -Infinity : now + (expires - upper) * 1000 / 1.0001;
        // A just-completed read can sit inside the clock uncertainty for a few milliseconds. Bridge only with a
        // still-valid receipt from this producer that already proved the same state through the new start time.
        if (prior?.epoch === epoch && prior.state === state && prior.from <= now && prior.until >= from) from = now;
        owned.radar = { epoch, seq, sampled, state, from, until, epochAt: prior?.epoch === epoch ? prior.epochAt : now };
        if (state === 'vacant' || prior && prior.epoch !== epoch) clearFloor(owned);
    }
    function openBody(owned) {
        bodyCatchup.resetConnection();
        owned.statusCheck?.abort(); owned.statusCheck = null;
        const started = performance.now(), source = new EventSource(config.body);
        const connection = { source, started, openedAt: null, serverTs: null, clockReceivedAt: null, runId: null };
        owned.connection = connection;
        const ownsConnection = () => body === owned && owned.connection === connection;
        const current = () => ownsConnection() && isCurrent() && engine === owned.engine;
        // The producer checks a body's lease before writing. Bytes already buffered by
        // TCP, a proxy or EventSource can still be old. Clear/reset packets have different
        // semantics and always take their normal path, including the cached roster reset.
        function skipExpiredGeometry(event, receivedAt, roster, decoded = false) {
            if (!event || event.home !== config.home || event.content_revision !== owned.engine.contentRevision
                || connection.runId !== null && connection.runId !== event.run_id
                || bodyRegistration && receivedAt - bodyRegistration.receivedAt <= STOPPED_MS && event.transform_id !== bodyRegistration.id
                || !Number.isFinite(event.expires_ts)) return false;
            const elapsed = (receivedAt - connection.started) / 1000;
            const lower = connection.serverTs + (receivedAt - connection.clockReceivedAt) / 1000 - .005 - elapsed * .0001;
            if (lower < event.expires_ts || !decoded && !bodyKit.hasLease(event, roster)) return false;
            const old = owned.pending?.event ?? owned.displayed ?? owned.held ?? owned.rosterEvent ?? owned.floorPin;
            if (!roster && !decoded && old && ['run_id', 'track_epoch', 'mode', 'content_revision', 'transform_id'].some(key => event[key] !== old[key])) return false;
            const stillCurrent = producerNow(connection, receivedAt) < Math.max(owned.pending?.event.expires_ts ?? 0,
                owned.displayed?.expires_ts ?? 0, owned.rosterEvent?.expires_ts ?? 0);
            const retired = !decoded && (watermark?.runId === event.run_id && event.seq <= watermark.seq
                || owned.rosterMark?.run === event.run_id && event.seq <= owned.rosterMark.seq);
            if (!roster) latency?.rejectStaleBody(event, receivedAt, latency.captureAgeTiming(connection, event.capture_ts, receivedAt));
            if (bodyCatchup.expired(event.run_id, event.track_epoch, event.seq, event.capture_ts,
                lower - event.expires_ts, receivedAt, !stillCurrent && !retired)) retryBody(owned, 'stale', true, 0);
            if (!stillCurrent && !owned.held && !owned.displayed && !owned.rosterEvent && !owned.pending) owned.reason = 'stale';
            return true;
        }
        source.addEventListener('open', () => {
            if (ownsConnection()) connection.openedAt ??= performance.now();
        });
        source.addEventListener('body_clock', message => {
            const receivedAt = performance.now();
            // The stream sends its clock once, even if the canvas is briefly hidden. It carries no body geometry.
            if (!ownsConnection() || connection.serverTs !== null) return;
            let sample;
            try { sample = JSON.parse(message.data); } catch (_) { return; }
            if (sample && Object.keys(sample).length === 1 && Number.isFinite(sample.server_ts)) {
                connection.serverTs = sample.server_ts;
                connection.clockReceivedAt = receivedAt;
            }
        });
        source.addEventListener('occupancy', message => {
            if (!ownsConnection() || owned.engine !== engine || scope !== scene(owned.engine)
                || config.site !== 'victoria' || config.home !== 'den' || connection.serverTs === null) return;
            let sample;
            try { sample = JSON.parse(message.data); } catch (_) { return; }
            receiveOccupancy(owned, sample, connection, connection);
        });
        source.addEventListener('body_roster', message => {
            if (!current() || connection.serverTs === null) return;
            let packet;
            try {
                const wire = JSON.parse(message.data);
                if (skipExpiredGeometry(wire, performance.now(), true)) return;
                packet = bodyKit.decodeRoster(wire);
            } catch (_) { return; }
            if (!packet) return;
            const { event, people } = packet;
            if (event.home !== config.home || event.content_revision !== owned.engine.contentRevision
                || connection.runId !== null && connection.runId !== event.run_id) return;
            const received = performance.now();
            if (bodyRegistration && received - bodyRegistration.receivedAt <= STOPPED_MS && event.transform_id !== bodyRegistration.id) return;
            if (owned.rosterMark?.run === event.run_id && (event.seq < owned.rosterMark.seq
                || event.seq === owned.rosterMark.seq && connection.rosterSeq === event.seq)) return;
            // A cached roster delivered after a newer singleton clear on reconnect may still be the current roster.
            // A later *ready* singleton is definitive evidence that this old roster has been superseded.
            if (owned.lastSingle?.run === event.run_id && event.seq <= owned.lastSingle.seq) return;
            connection.runId = event.run_id;
            connection.rosterSeq = event.seq;
            owned.rosterMark = { run: event.run_id, seq: event.seq };
            if (!people.length) {
                // The producer writes an empty roster immediately before switching to
                // singleton SSE. A standalone empty clears the screen. Only the adjacent
                // same-scope singleton on this connection can explain it as a reset.
                const pin = owned.floorPin;
                clearRoster(owned);
                if (pin && sameFloorScope(pin, event) && mayKeepLastMeasurement(owned, pin))
                    owned.floorReset = { pin, seq: event.seq, connection, received };
                return;
            }
            const now = producerNow(connection, received);
            if (now < event.capture_ts || now >= event.expires_ts) return;
            bodyCatchup.fresh(received);
            const prior = owned.rosterEvent;
            if (prior && ['run_id', 'track_epoch', 'transform_id', 'mode'].some(k => prior[k] !== event[k])) clearRoster(owned);
            // An unresolved roster can still include the last measured person. Keep that
            // historical caption while occupancy permits, until a row actually places someone.
            owned.floorReset = null;
            const previous = owned.displayed ?? owned.held ?? owned.floorPin;
            const unresolved = previous && ['home', 'content_revision', 'transform_id', 'run_id', 'track_epoch', 'mode']
                .every(key => previous[key] === event[key]) && people.some(row => row.id === previous.track_id)
                && people.every(row => row.status === 'unknown'
                    && ['ambiguous', 'pose_unavailable', 'insufficient_depth'].includes(row.reason));
            clearBody(owned, 'ambiguous', unresolved);
            const placed = people.filter(row => row.status !== 'unknown');
            if (placed.length === 1 && placed[0].status === 'location') {
                // Store only the registered floor measurement. No outline, identity
                // inference or future association is derived from this position.
                const row = placed[0];
                owned.floorPin = { home: event.home, content_revision: event.content_revision, transform_id: event.transform_id,
                    run_id: event.run_id, track_epoch: event.track_epoch, mode: event.mode, track_id: row.id,
                    point: { x: row.xy[0], y: row.xy[1], z: .035, historical: true }, held: false };
            }
            const { content_revision, transform_id, run_id, track_epoch, mode, capture_ts, expires_ts } = event;
            owned.rosterEvent = { content_revision, transform_id, run_id, track_epoch, mode, capture_ts, expires_ts };
            owned.pendingRoster = people;
            bodyFrames++; bodyAt = received;
        });
        function receiveBody(message) {
            if (!current()) return 'ignored';
            if (connection.serverTs === null) return 'before_clock';
            const receivedAt = performance.now();
            let result;
            try {
                const wire = JSON.parse(message.data);
                if (skipExpiredGeometry(wire, receivedAt, false)) return 'stale';
                result = bodyKit.decode(wire);
            } catch (_) { return 'invalid'; }
            if (!result) return 'invalid';
            if (result.event.home !== config.home) { clearBody(owned, 'scope_changed'); return 'ignored'; }
            const { event, decoded } = result;
            // A recently received people packet can establish a new registration between body admission and paint.
            // Ignore late packets from the old transform without retiring geometry already drawn in the new one.
            if (bodyRegistration && receivedAt - bodyRegistration.receivedAt <= STOPPED_MS
                && event.content_revision === owned.engine.contentRevision && event.transform_id !== bodyRegistration.id) return 'ignored';
            if (connection.runId !== null && connection.runId !== event.run_id) return 'ignored';
            connection.runId = event.run_id;
            if (owned.rosterMark?.run === event.run_id && event.seq <= owned.rosterMark.seq) return 'ignored';
            if (watermark?.runId === event.run_id && event.seq <= watermark.seq) return 'ignored';
            watermark = { runId: event.run_id, seq: event.seq };
            if (owned.floorPin && !sameFloorScope(owned.floorPin, event)) clearFloor(owned);
            const reset = owned.floorReset;
            owned.floorReset = null;
            const floorTransient = event.status === 'clear' && ['ambiguous', 'pose_unavailable',
                'insufficient_depth', 'stale', 'scope_changed'].includes(event.reason);
            if (reset && reset.connection === connection && event.seq === reset.seq + 1 && floorTransient
                && receivedAt - reset.received < STOPPED_MS && sameFloorScope(reset.pin, event)
                && mayKeepLastMeasurement(owned, reset.pin)) owned.floorPin = reset.pin;
            const old = owned.pending?.event ?? owned.displayed ?? owned.held;
            const reRegistered = old && (event.content_revision !== old.content_revision || event.transform_id !== old.transform_id);
            const newTrack = event.status === 'ready' && old && ['run_id', 'track_epoch', 'mode', 'track_id'].some(key => event[key] !== old[key]);
            if (reRegistered || newTrack) clearBody(owned, 'scope_changed', !reRegistered);
            const clearReason = event.content_revision !== owned.engine.contentRevision ? 'scope_changed'
                : event.status === 'clear' ? event.reason : null;
            const timing = latency?.captureAgeTiming(connection, event.capture_ts, receivedAt);
            const now = performance.now();
            const producerTime = producerNow(connection, now);
            if (!clearReason && (producerTime < event.capture_ts || producerTime >= event.expires_ts)) {
                if (skipExpiredGeometry(event, now, false, true)) return 'stale';
                // Reject this replacement on its own lease. An admitted sample keeps its original deadline.
                latency?.rejectStaleBody(event, receivedAt, timing);
                if (producerTime < owned.displayed?.expires_ts || producerTime < owned.pending?.event.expires_ts) return 'stale';
                // A queued HTTP/1.1 socket can make this clock's upper bound several seconds too wide.
                // Use the lower bound only to decide whether to request a better clock, never to admit a frame.
                const setupMs = connection.clockReceivedAt - started;
                const lower = connection.serverTs + (now - connection.clockReceivedAt) / 1000 - 0.005 - (now - started) * 1e-7;
                if (producerTime >= event.expires_ts && lower < event.expires_ts && setupMs >= BODY_CLOCK_WIDE_MS) {
                    retryBody(owned, 'stale', true, owned.clockRetryDelay);
                    owned.clockRetryDelay = Math.min(BODY_CLOCK_RETRY_MAX_MS, owned.clockRetryDelay * 2);
                } else if (now - started >= BODY_CLOCK_REFRESH_MS) retryBody(owned, 'stale', true);
                else clearBody(owned, 'stale', true);
                return 'stale';
            }
            const trace = latency?.receive('body', event, receivedAt, timing);
            latency?.mark(trace, 'decoded');
            if (clearReason) {
                const floorAllowed = floorTransient && sameFloorScope(owned.floorPin, event);
                if (clearReason === 'scope_changed' || owned.rosterEvent && clearReason === 'empty') clearRoster(owned, floorAllowed);
                clearBody(owned, clearReason, !reRegistered && event.content_revision === owned.engine.contentRevision, floorAllowed);
                if (clearReason === 'pose_unavailable' || clearReason === 'insufficient_depth')
                    owned.floorReport = { event, receivedAt };
                return clearReason === 'scope_changed' ? 'ignored' : 'clear';
            }
            clearRoster(owned);
            owned.floorReport = null;
            owned.lastSingle = { run: event.run_id, seq: event.seq };
            owned.pending = { event, decoded, trace };
            bodyCatchup.fresh(receivedAt);
            owned.clockRetryDelay = BODY_RETRY_MS;
            latency?.mark(trace, 'scheduled');
            if (!owned.held) owned.reason = null;
            bodyFrames += 1; bodyAt = now;
            return 'ready';
        }
        source.addEventListener('body', message => {
            const delivery = owned.connection === connection ? owned.delivery : null;
            const outcome = receiveBody(message);
            if (delivery) {
                delivery.last_event = outcome;
                delivery[outcome + '_events']++;
            }
        });
        source.addEventListener('error', () => {
            if (!ownsConnection()) return;
            const closed = source.readyState === 2;
            retryBody(owned, 'unavailable', true);
            if (closed) void checkBodyAccess(owned);
        });
    }
    async function mountBody(current) {
        const host = current.picking?.getHost();
        if (!host || typeof current.createUiOverlayLayer !== 'function') return;
        const controller = new AbortController(), owned = { engine: current, controller, pending: null, displayed: null, held: null,
            reason: 'unavailable', clockRetryDelay: BODY_RETRY_MS };
        body = owned;
        if (latency) owned.delivery = { last_event: 'none', before_clock_events: 0, ready_events: 0,
            clear_events: 0, invalid_events: 0, ignored_events: 0, stale_events: 0 };
        const admitted = () => body === owned && isCurrent() && engine === current;
        try {
            const presentation = await current.createUiOverlayLayer({ host, signal: controller.signal, isCurrent: admitted,
                onPresentationFrame: ({ deltaSeconds }) => {
                    const layout = scanLayout(), scanPalette = layout?.active === true;
                    if (owned.layer && owned.scanPalette !== scanPalette) {
                        owned.scanPalette = scanPalette;
                        owned.layer?.setScanPalette?.(scanPalette);
                        owned.roster?.setScanPalette?.(scanPalette);
                    }
                    const scanBody = scanPalette ? layout.view?.body !== false && !layout.cameraOpen : null;
                    if (owned.scanBody !== scanBody) { owned.scanBody = scanBody; syncCameraOverlays(); }
                    const scanGuides = scanPalette && scanBody && !layout.offline && bodyVisibleWithoutHover;
                    const emphasized = layout?.echo === 'perception' || layout?.page?.kind === 'perception';
                    owned.roster?.setScanGuide?.(scanGuides, emphasized);
                    if (owned.floorReset && (performance.now() - owned.floorReset.received >= STOPPED_MS
                        || !mayKeepLastMeasurement(owned, owned.floorReset.pin))) owned.floorReset = null;
                    if (owned.floorPin?.held) keepFloor(owned, true);
                    if (owned.rosterEvent) {
                        const now = owned.connection ? producerNow(owned.connection, performance.now()) : Infinity;
                        if (now >= owned.rosterEvent.expires_ts) {
                            keepFloor(owned, true);
                            clearRoster(owned, !!owned.floorPin?.held);
                        } else {
                            if (owned.pendingRoster) {
                                owned.roster.update(owned.pendingRoster, owned.rosterEvent.capture_ts, owned.rosterEvent.expires_ts);
                                owned.pendingRoster = null;
                            }
                            owned.roster.tick(deltaSeconds, now);
                            if (!owned.held) {
                                owned.labels.tick(deltaSeconds, owned.floorPin?.held ? owned.floorPin.point : owned.roster.soleLocation());
                                return;
                            }
                        }
                    }
                    if (owned.floorPin?.held) { owned.labels.tick(deltaSeconds, owned.floorPin.point); return; }
                    const ready = owned.pending;
                    if (owned.held && !mayKeepLastMeasurement(owned, owned.held)) clearDisplayedBody(owned, owned.reason);
                    if (!ready && !owned.displayed && !owned.held) {
                        const xy = scanGuides && floorPosition(current);
                        owned.layer?.setScanGuide?.(!!xy, emphasized, xy, true);
                        if (xy || owned.showedFloor) owned.layer?.tick(deltaSeconds);
                        owned.showedFloor = !!xy;
                        return;
                    }
                    const now = ready || owned.displayed ? producerNow(owned.connection, performance.now()) : null;
                    if (ready && now >= ready.event.expires_ts) {
                        owned.pending = null;
                        latency?.invalidate('body', 'stale');
                        if (!owned.displayed) owned.reason = 'stale';
                    } else if (ready && (current.rendererBackend === 'webgl' || owned.layer.status().webgpu)) {
                        // Keep an old track in its last position until a new track is ready to draw. No interpolation crosses identities.
                        const rekey = owned.held && ['run_id', 'track_epoch', 'mode', 'track_id'].some(key => owned.held[key] !== ready.event[key]);
                        if (rekey) { owned.layer.clear(); owned.labels.clear(); }
                        if (owned.layer.updateMeasured(ready.decoded, { afterHold: !!owned.held })) {
                            // The engine uploads these buffers and draws the room and body in the same presentation frame.
                            const event = ready.event;
                            owned.pending = null;
                            owned.displayed = event;
                            owned.held = null;
                            owned.layer.setLastMeasured?.(false);
                            syncBodyVisibility(owned);
                            owned.reason = null;
                            owned.lastPaintAge = now - event.capture_ts;
                            latency?.mark(ready.trace, 'applied');
                            latency?.draw(ready.trace, { root: owned.layer.root,
                                request: context => current.requestPresentationRenderEvidence?.(context),
                                isDrawing: () => current.isPresentationFrame?.() === true,
                                isCurrent: () => admitted() && owned.displayed === event && owned.connection !== null
                                    && producerNow(owned.connection, performance.now()) < event.expires_ts });
                        } else if (rekey) clearDisplayedBody(owned, 'unavailable');
                    }
                    if (owned.displayed && now >= owned.displayed.expires_ts) clearDisplayedBody(owned, 'stale', true);
                    if (!owned.displayed && !owned.held) return;
                    const track = scanGuides && measuredTrack(current, owned.displayed);
                    owned.layer.setScanGuide?.(!!track, emphasized, track?.xy_m);
                    owned.showedFloor = false;
                    owned.layer.tick(deltaSeconds);
                    // In the Den scan the Perception station owns the body details.
                    if (!scanPalette) owned.labels.tick(deltaSeconds);
                    else if (!owned.labelsCleared) owned.labels.clear();
                    owned.labelsCleared = scanPalette;
                }, onPresentationDispose: () => disposeBody(owned) });
            if (!presentation || !admitted()) { presentation?.dispose(); disposeBody(owned); return; }
            owned.layer = bodyKit.attachLayer(current, { measuredOnly: true, animate: false,
                reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches });
            owned.roster = bodyKit.attachRoster(current, { reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches });
            // The body's System caption is the person's one floating label (the spine, 2026-11-14). Its words come from
            // home-den-inference-model.mjs: who, Qwen's word until the moment it expires, and the light only when the
            // spot's subject is this person. The separate caption (HOME_WEB_DEN_CAPTION) stays off and unused.
            owned.labels = caption ? { tick() {}, clear() {}, dispose() {} }
                : bodyKit.attachLabels({ engine: current, host, layer: owned.layer, animate: false, lastMeasured: () => !!owned.held,
                    ...(inferenceKit ? captionData(owned) : {}) });
            syncCameraOverlays();
        } catch (error) { console.warn('[den-live] body layer not mounted', error); disposeBody(owned); }
    }
    function sameBodyScope(frame, event) {
        return frame && event && frame.run_id === event.service_run_id && frame.track_epoch === event.camera_epoch
            && frame.content_revision === event.content_revision && frame.transform_id === event.transform_id && frame.mode === event.mode;
    }
    function sameFloorScope(pin, event) {
        return !!pin && ['home', 'content_revision', 'transform_id', 'run_id', 'track_epoch', 'mode']
            .every(key => pin[key] === event[key]);
    }
    function bodyTrack(owned) {
        if (!sameBodyScope(owned.displayed, latest) || !sameScan(latest)) return null;
        return latest.tracks.find(track => track.track_id === owned.displayed.track_id) ?? null;
    }
    function captionData(owned) {
        const since = () => (performance.now() - lastAt) / 1000;
        const names = () => Object.fromEntries((owned.engine.overlay?.virtualFixturesReadback?.()?.fixtures || [])
            .filter(row => typeof row.label === 'string').map(row => [row.fixture_id, row.label]));
        return {
            measuredSite: () => bodySites.match(owned.displayed, owned.connection, sourceClock, performance.now()),
            person: () => {
                const track = bodyTrack(owned);
                if (!track) return null;
                const id = inferenceKit.identityOf(track, latest, since());
                return id.kind === 'household' || id.kind === 'unknown'
                    ? { name: id.name, known: true, source: id.basis === 'carried' ? 'carried over' : 'face', confidence: id.score } : null;
            },
            activity: () => { const track = bodyTrack(owned); return track ? inferenceKit.answerOf(track, latest, since(), roomTrackAnswer(track))?.words ?? null : null; },
            evidence: () => {
                const track = bodyTrack(owned), answer = track ? inferenceKit.answerOf(track, latest, since(), roomTrackAnswer(track)) : null;
                return inferenceKit.answerEvidence(answer);
            },
            house: () => {
                const track = bodyTrack(owned), house = track ? inferenceKit.houseOf(track, spots?.current() ?? null, names()) : null;
                return house ? `${house.words}${!house.dark && house.level != null ? ` · ${Math.round(house.level * 100)}%` : ''}` : null;
            },
        };
    }
    function mountCaption(current) {
        const canvas = current.renderer.domElement;
        // The stage, so the caption sits over the room's label pills; older layouts fall back to the view itself.
        const host = canvas.closest('.apt-home-stage') || canvas.closest('[data-home-apartment-view="1"]') || canvas.parentElement;
        const names = () => Object.fromEntries((current.overlay?.virtualFixturesReadback?.()?.fixtures || [])
            .filter(row => typeof row.label === 'string').map(row => [row.fixture_id, row.label]));
        if (pipelineKit) {
            try {
                pipeline = pipelineKit.attachDenPipeline({ engine: current, host, markers: () => layer?.markers() ?? [], names, toggle: false, geometryDemo,
                    onOpenNode: workspace ? openNode : null,
                    getLightDecision: () => panel?.lightCard?.(),
                    getPresenceProRows: () => panel?.presenceProRows?.() ?? [],
                    getPresenceProSignal: () => panel?.presenceProSignal?.() ?? null,
                    getBodyRoster: () => body?.roster?.status() ?? [],
                    getSourceClock: () => sourceClock,
                    getRoomView: roomView,
                    reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches });
            } catch (error) { console.warn('[den-live] pipeline not mounted', error); pipeline = null; }
        }
        if (!captionKit) return;
        try {
            caption = captionKit.attachDenCaption({ engine: current, host, markers: () => layer?.markers() ?? [],
                body: (track, peopleEvent) => {
                    if (body?.engine !== current) return null;
                    const frame = body.rosterEvent ?? body.displayed;
                    if (!sameBodyScope(frame, peopleEvent)) return null;
                    if (body.rosterEvent) return body.roster?.captionSnapshot(track.track_id, track.association_revision) ?? null;
                    return frame.track_id === track.track_id ? body.layer?.captionSnapshot() ?? null : null;
                }, names,
                getRoomAnswer: roomTrackAnswer,
                reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches });
        } catch (error) { console.warn('[den-live] caption not mounted', error); caption = null; }
    }
    function close() {
        previewObserver?.disconnect(); previewObserver = null;
        source?.close(); source = null;
        sourceClock = null;
        clearForecast();
        forecast?.dispose(); forecast = null;
        caption?.dispose(); caption = null;
        pipeline?.dispose(); pipeline = null;
        layer?.dispose(); layer = null; engine = null;
        spots?.disconnect();
        spots?.attach(null);
        disposeBody();
        latest = null; lastCount = null; roomSnapshot = undefined; lastAt = 0; bodyRegistration = null;
        spotReceipts = new WeakMap();
        closedAt = 0;
        panel?.pause();
        chip?.remove();
        if (workspace) {
            workspace.release(); workspace = null; panel = null; walkthroughLink = null;
            announceWorkspace();
        }
    }

    function sync() {
        const current = denEngine();
        if (!current) { if (source || layer) close(); return; }
        if (current !== engine || scope !== scene(current)) {
            close();
            engine = current;
            scope = scene(current);
            const owner = current.renderer.domElement.closest?.('[data-home-apartment-view="1"]');
            if (owner && typeof MutationObserver === 'function') {
                previewObserver = new MutationObserver(syncCameraOverlays);
                previewObserver.observe(owner, { attributes: true, attributeFilter: ['data-oak-camera-room', 'data-oak-preview-active',
                    'data-den-swell-room', 'data-den-swell-hover'] });
            }
            spots?.attach(current.overlay);
            layer = attachApartmentPeopleLayer(current, people);
            if (!lookOnly && !diagnosticView && config.site === 'victoria' && config.home === 'den'
                && (panelKit || pipelineKit) && current.renderer.domElement.closest('.apt-home-shell .apt-home-stage')) {
                chip = null; bodyPreferenceLabel = null; walkthroughLink = null; panel = null;
                try {
                    panel = panelKit?.createCoordinatorPanel({ url: config.coordinator, lookOnly, spots,
                        householdFeedback: config.householdFeedback === true, sofaBrightness: config.sofaBrightness === true, sidePanel: true,
                        installedControls: config.installedControls === true, installedWrites: config.installedWrites === true,
                        onChange: () => window.dispatchEvent(new Event('home-den-decision')) });
                } catch (error) { console.warn('[den-live] decision panel unavailable', error); }
                if (spots && panel) panel.element.append(makeWalkthroughLink());
                const stage = current.renderer.domElement.closest('.apt-home-stage');
                stage.dataset.denRoomLabels = roomLabelsOn ? 'on' : 'off';
                workspace = {
                    decisionElement: panel?.decisionElement, controlsElement: panel?.element, sofaElement: panel?.sofaElement,
                    nodeDetails: id => pipeline?.nodeDetails(id), lightCard: () => panel?.lightCard(),
                    canOpenCamera: () => current.renderer.domElement.closest('[data-home-apartment-view]')?.dataset.oakCameraAccess === '1',
                    select: id => pipeline?.setSelected(id), openNode,
                    hasGraph: () => !!pipeline, graphOn: () => pipeline?.status().on === true,
                    setGraph(value) { pipeline?.setOn(value); announceWorkspace(); },
                    labelsOn: () => roomLabelsOn,
                    setLabels(value) {
                        roomLabelsOn = value;
                        stage.dataset.denRoomLabels = value ? 'on' : 'off';
                        try { localStorage.setItem('apt.victoria.roomLabels', value ? 'on' : 'off'); } catch (_) {}
                        announceWorkspace();
                    },
                    release() { delete stage.dataset.denRoomLabels; },
                    bodyOn: () => bodyLayerOn,
                    setBody(value) {
                        bodyLayerOn = value;
                        try { localStorage.setItem('apt.victoria.bodyLayer', value ? 'on' : 'off'); } catch (_) {}
                        syncCameraOverlays(); announceWorkspace();
                    },
                };
            }
            if (captionKit || pipelineKit) mountCaption(current);
            if (workspace) announceWorkspace();
            if (forecastKit) {
                try { forecast = forecastKit.attachDenForecastLayer(current, { getScope: forecastScope, getClock: () => sourceClock,
                    getHeldFixtureIds: () => (current.overlay?.virtualFixtureHandHolds?.() ?? []).map(hold => hold.fixture_id),
                    isStopped: () => spots?.control()?.on !== true || spots?.control()?.stopped !== false
                        || !!spots?.holds()?.stop || !!spots?.holds()?.off,
                    isCurrent: () => isCurrent() && engine === current && !!source }); }
                catch (error) { console.warn('[den-live] forecast annotations not mounted', error); forecast = null; }
            }
        }
        const now = performance.now();
        if (source && sourceClock && now - openedAt >= SOURCE_CLOCK_REFRESH_MS) {
            source.close(); source = null; sourceClock = null; clearForecast();
            spots?.disconnect(); closedAt = 0;
        }
        if (!source && (!closedAt || now - closedAt > REOPEN_MS)) open();
        if (bodyKit && !body) void mountBody(current);
        const connection = body?.connection;
        if (connection?.source.readyState === 1 && connection.serverTs === null && connection.openedAt !== null
            && now - connection.openedAt >= BODY_CLOCK_WAIT_MS) retryBody(body, 'unavailable', true);
        if (body?.labels && !body.connection && now >= bodyRetryAt) openBody(body);
        spots?.check();
        syncCameraOverlays();
        if (!workspace) { place(); render(); }
        panel?.tick();
        if (workspace) window.dispatchEvent(new Event('home-den-workspace-frame'));
    }

    /* The chip sits in the room view's top left corner, under Home's own overlays. The older layouts keep a toolbar
     * row there, and the chip joins its end instead of covering it. */
    /* With the pipeline (or the caption) on, the chip becomes one capsule in the Perception Lab's card language: the
     * den's status and Qwen's line, with icons for the pipeline and the label editor (whose own button the capsule
     * then hides). The coordinator's drawer stays under the status row, as #441 has it. */
    const capsule = !!(captionKit || pipelineKit);
    const ICON = {"pipeline": '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="2.8" cy="8" r="1.7"/><circle cx="8" cy="8" r="1.7"/><circle cx="13.2" cy="8" r="1.7"/><path d="M4.5 8h1.8M9.7 8h1.8M2.8 6.3C3.6 2.8 12.4 2.8 13.2 6.3"/></svg>', "labels": '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.2 2.2h5.4l6.2 6.2-5.4 5.4-6.2-6.2z"/><circle cx="5.3" cy="5.3" r="1"/></svg>'};
    function iconButton(name, label, onClick) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'home-den-live-chip-icon';
        button.dataset.icon = name;
        button.setAttribute('aria-label', label);
        button.title = label;
        button.innerHTML = ICON[name];
        button.addEventListener('click', event => { event.stopPropagation(); onClick(button); });
        return button;
    }
    function updateWalkthroughLink() {
        if (!walkthroughLink) return;
        const spot = spots?.current(), path = spot?.path_lighting;
        walkthroughLink.hidden = !(engine?.siteId === config.site && spot?.home === config.home
            && (!spot.site || spot.site === config.site) && path?.schema === 'den-path-lighting-1'
            && path.mode === 'virtual' && typeof path.fixture_job?.reason === 'string');
        const label = path?.fixture_job?.target_mode === 'follow' ? 'View following spotlight' : 'Open Den walkthrough';
        if (walkthroughLink.textContent !== label) walkthroughLink.textContent = label;
    }
    function makeWalkthroughLink() {
        const url = new URL(window.location.href);
        url.searchParams.set('apartmentRedesign', '1');
        url.searchParams.set('worldZoom', 'off');
        url.searchParams.set('den-geometry', '1');
        walkthroughLink = document.createElement('a');
        walkthroughLink.href = url.href;
        walkthroughLink.className = 'home-den-walkthrough-link';
        walkthroughLink.addEventListener('click', event => {
            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
                || spots.current()?.path_lighting?.fixture_job?.target_mode !== 'follow' || !engine?.modes) return;
            event.preventDefault();
            event.stopPropagation();
            Promise.resolve(engine.modes.setMode('mesh')).catch(error => console.warn('[den-live] mesh unavailable', error));
        });
        updateWalkthroughLink();
        return walkthroughLink;
    }
    function place() {
        if (!chip) {
            chip = document.createElement('div');
            chip.className = 'home-den-live-chip' + (capsule ? ' home-den-live-chip--capsule' : '');
            chip.dataset.denLiveChip = '1';
            chip.innerHTML = '<p class="home-den-live-chip-title"><span class="home-den-live-chip-dot" aria-hidden="true"></span>'
                + '<span class="home-den-live-chip-name"></span></p><p class="home-den-live-chip-facts"></p>'
                + '<p class="home-den-live-chip-qwen"></p>'
                + '<p class="home-den-live-chip-banner" role="status" aria-live="polite"></p>';
            chip.querySelector('.home-den-live-chip-name').textContent = capsule ? 'Den' : `Den · live${lookOnly ? ' · look-only' : ''}`;
            if (spots && !geometryDemo) {
                chip.append(makeWalkthroughLink());
            }
            if (panelKit && !panel) {
                try {
                    panel = panelKit.createCoordinatorPanel({ url: config.coordinator, lookOnly, spots,
                        householdFeedback: config.householdFeedback === true });
                    chip.append(panel.element);
                } catch (error) { console.warn('[den-live] coordinator panel not mounted', error); panel = null; }
            }
            if (latency) {
                const save = document.createElement('button');
                save.type = 'button'; save.className = 'home-den-live-chip-icon'; save.textContent = 'Save timing';
                save.style.cssText = 'width:auto;min-height:32px;padding:0 8px;pointer-events:auto';
                save.addEventListener('click', event => {
                    event.stopPropagation();
                    const url = URL.createObjectURL(new Blob([latency.exportJson()], { type: 'application/json' }));
                    const link = document.createElement('a');
                    link.href = url; link.download = 'home-den-latency.json'; link.hidden = true;
                    chip.appendChild(link); link.click(); link.remove(); save.disabled = true;
                    setTimeout(() => { URL.revokeObjectURL(url); save.disabled = false; }, 1000);
                });
                chip.appendChild(save);
            }
            if (capsule) {
                const actions = document.createElement('span');
                actions.className = 'home-den-live-chip-actions';
                actions.setAttribute('role', 'group');
                actions.setAttribute('aria-label', 'Den view');
                if (pipelineKit) actions.append(iconButton('pipeline', 'Pipeline', () => { pipeline?.setOn(!pipeline.status().on); render(); }));
                actions.append(iconButton('labels', 'Labels', () => document.querySelector('.home-den-labels-toggle')?.click()));
                // the status row's icons sit before the coordinator's drawer, which keeps its own row
                if (panel) chip.insertBefore(actions, panel.element); else chip.append(actions);
            }
            if (offerBodyPreference) {
                const label = bodyPreferenceLabel = document.createElement('label');
                label.style.cssText = 'white-space:nowrap;line-height:28px;pointer-events:auto;cursor:pointer';
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.checked = keepBodyVisible;
                checkbox.style.verticalAlign = 'middle';
                checkbox.addEventListener('change', () => {
                    keepBodyVisible = checkbox.checked;
                    try { localStorage.setItem(bodyPreferenceKey, keepBodyVisible ? 'on' : 'off'); } catch (_) {}
                    syncCameraOverlays();
                });
                label.append(checkbox, ' Keep body visible');
                (chip.querySelector('.home-den-live-chip-actions') ?? chip).append(label);
                syncCameraOverlays();
            }
        }
        const canvas = engine.renderer.domElement;
        const view = canvas.closest('[data-home-apartment-view="1"]') || canvas.parentElement;
        // The capsule sits with the caption and pipeline layers, over the room's label pills.
        const roomTools = window.HomeDS?.DenScanBus?.get().active && canvas.closest('.apt-home-shell')?.querySelector('[data-den-existing-tools]');
        const target = roomTools || (capsule ? canvas.closest('.apt-home-stage') || view : view.querySelector(':scope > [data-apt-legacy-toolbar="1"]') || view);
        if (chip.parentElement !== target) target.appendChild(chip);
    }
    const seconds = value => `${value < 10 ? value.toFixed(2) : Math.round(value)} s`;
    function banner(stopped) {
        if (stopped) return ['stream-stopped', 'Stream stopped'];
        if (!sameScan(latest)) return ['other-scan', 'Another scan revision than the camera is registered to: no markers'];
        const camera = latest.camera || {}, why = typeof camera.why === 'string' && camera.why ? camera.why.slice(0, 120) : '';
        if (camera.status && camera.status !== 'ok') return [`camera-${camera.status}`, `Camera ${camera.status}${why ? `: ${why}` : ''}`];
        if (why) return [why === 'too dark' ? 'too-dark' : why === 'detector errors' ? 'detector-errors'
            : why === 'depth not corrected at the camera' ? 'depth-not-corrected' : 'camera-why', why[0].toUpperCase() + why.slice(1)];
        if (latest.mode === 'none') return ['too-dark', 'Too dark'];
        return ['', ''];
    }
    function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
    function render() {
        if (!chip) return;
        const now = performance.now(), fresh = !!latest && now - lastAt <= STOPPED_MS;
        const waiting = !fresh && now - openedAt <= STOPPED_MS;   // just opened: nothing to say yet
        const [kind, words] = waiting ? ['', ''] : banner(!fresh);
        let facts = waiting ? 'Connecting…' : '', title = '';
        if (fresh) {
            const health = latest.health || {};
            facts = observedPeopleLabel(latest);
            if (latest.mode === 'infrared') facts += ' · infrared';
            const lag = Number.isFinite(health.lag_s_median) ? health.lag_s_median : null;
            const transit = Number.isFinite(health.transit_s_median) ? health.transit_s_median : null;
            if (lag != null) {
                facts += ` · ${seconds(lag + (transit ?? 0))} behind`;
                title = `Capture to stream ${seconds(lag)}${transit != null ? `, plus ${seconds(transit)} in transit` : ''}`;
            }
        }
        if (body?.held) facts = [facts, 'Body last measured'].filter(Boolean).join(' · ');
        chip.dataset.state = waiting ? 'connecting' : kind ? 'attention' : 'live';
        if (capsule) {
            const pressed = String(pipeline?.status().on === true), icon = chip.querySelector('[data-icon="pipeline"]');
            if (icon && icon.getAttribute('aria-pressed') !== pressed) icon.setAttribute('aria-pressed', pressed);
            const labels = chip.querySelector('[data-icon="labels"]'), present = !!document.querySelector('.home-den-labels-toggle');
            if (labels && labels.hidden === present) labels.hidden = !present;
        }
        chip.dataset.banner = kind;
        if (chip.title !== title) chip.title = title;
        setText(chip.querySelector('.home-den-live-chip-facts'), facts);
        setText(chip.querySelector('.home-den-live-chip-qwen'), fresh && sameScan(latest) && !caption ? qwenLine(latest, (now - lastAt) / 1000) : '');
        setText(chip.querySelector('.home-den-live-chip-banner'), words);
    }

    setInterval(sync, TICK_MS);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pagehide', () => { pageActive = false; close(); });
    window.addEventListener('pageshow', () => { pageActive = true; sync(); });

    function freshPeople(currentEngine, frame, now) {
        return currentEngine === engine && isCurrent() && body?.connection && sameBodyScope(frame, latest)
            && sameScan(latest) && latest.camera?.status === 'ok' && !latest.camera.why && latest.mode !== 'none'
            && Number.isFinite(latest.emitted_ts) && Number.isFinite(latest.capture_ts)
            && Math.max(0, latest.emitted_ts - latest.capture_ts) + (now - lastAt) / 1000 <= 3;
    }
    function confirmedTrack(id) {
        return latest.tracks.find(track => track.track_id === id && track.state === 'confirmed'
            && track.position_basis !== 'coast' && track.association_status !== 'ambiguous') ?? null;
    }
    function measuredTrack(currentEngine, frame) {
        const now = performance.now();
        return freshPeople(currentEngine, frame, now) && producerNow(body.connection, now) < frame.expires_ts
            ? confirmedTrack(frame.track_id) : null;
    }
    function currentMeasurements(currentEngine, readRoster, readLayer) {
        const now = performance.now(), frame = body?.rosterEvent;
        if (frame && bodyVisibleWithoutHover && freshPeople(currentEngine, frame, now)
            && producerNow(body.connection, now) < frame.expires_ts) {
            return (readRoster(body.roster) ?? []).filter(sample => confirmedTrack(sample.trackId));
        }
        const track = body?.layer?.root.visible && measuredTrack(currentEngine, body.displayed);
        const sample = track && readLayer(body.layer);
        return sample && sample.trackId === track.track_id ? [sample] : [];
    }
    function floorPosition(currentEngine) {
        const now = performance.now(), report = body?.floorReport;
        if (!report || now - report.receivedAt > STOPPED_MS || !freshPeople(currentEngine, report.event, now)
            || latest.tracks.length !== 1) return null;
        return confirmedTrack(latest.tracks[0].track_id)?.xy_m ?? null;
    }
    /* The plate reads only the presentation of the visible body. The full status snapshot also serves diagnostics. */
    window.HomeDenLiveView = Object.freeze({
        workspace: () => workspace,
        swellBodyPresentation: () => !body?.layer?.root?.visible ? 'empty'
            : body.held ? 'last_measured' : body.displayed ? 'live' : 'empty',
        status: () => ({ stream: source ? ['connecting', 'open', 'closed'][source.readyState] : 'none', mounted: !!layer,
            siteId: engine?.siteId ?? null, events, banner: chip?.dataset.banner ?? null, chip: chip?.isConnected === true,
            layer: layer ? layer.status() : null,
            transport: { people: peopleCatchup.status(), body: bodyCatchup.status() },
            body: bodyKit ? { stream: body?.connection ? ['connecting', 'open', 'closed'][body.connection.source.readyState] : 'none',
                mounted: !!body?.layer, frames: bodyFrames, since_s: bodyAt ? (performance.now() - bodyAt) / 1000 : null,
                reason: body?.reason ?? null, last_paint_age_s: body?.lastPaintAge ?? null,
                presentation: bodyPresentation(),
                people: body?.roster?.status() ?? [],
                layer: body?.held || body?.floorPin?.held ? null : body?.layer?.status() ?? null } : null ,
            coordinator: panel ? panel.status() : null, spot: spots?.current() ?? null, caption: caption ? caption.status() : null,
            pipeline: pipeline ? pipeline.status() : null,
            forecast: forecast ? forecast.snapshot() : null }),
        markers: () => layer ? layer.markers() : [],
        graphFloorPosition(currentEngine) { return floorPosition(currentEngine)?.slice() ?? null; },
        graphCrown(currentEngine) {
            const track = body?.layer?.root.visible && measuredTrack(currentEngine, body.displayed);
            if (!track) return null;
            const crown = body.layer.measuredCrown?.();
            return crown?.trackId === track.track_id ? crown.point : null;
        },
        graphBodies(currentEngine) {
            // Only the mounted body's admitted, still-leased geometry can join the 2D people stream.
            // A floor track supplies no height and a coasting track supplies no current measurement.
            if (typeof config.body !== 'string') return null;
            return currentMeasurements(currentEngine, roster => roster?.measuredTops(),
                layer => layer.measuredTop()).map(sample => sample.point);
        },
        scanSwellContact(currentEngine) {
            // Use the exposed depth points of a currently accepted track. Never
            // promote a held cloud or its inferred floor position to a return.
            const origin = currentEngine?.denSwellUniforms?.uSwellOrigin.value;
            if (!origin) return null;
            const samples = currentMeasurements(currentEngine, roster => roster?.swellContacts(),
                layer => layer.swellContact());
            let point = null, closest = Infinity;
            for (const sample of samples) {
                const {x,y,z} = sample.point;
                const range = (x-origin.x)**2 + (y-origin.y)**2 + (z-origin.z)**2;
                if (range < closest) { point = sample.point; closest = range; }
            }
            return point;
        },
        graphObservations() {
            if (engine?.siteId!=='victoria' || !layer || !isCurrent() || !sameScan(latest)) return null;
            const age=Math.max(0,(performance.now()-lastAt)/1000), camera=latest.camera || {};
            const validPicture=camera.status==='ok', dark=camera.why==='too dark' || latest.mode==='none';
            const gate=latest.health?.occupancy?.effective, answer=currentQwenReading(latest,age);
            const captureLag=Number.isFinite(latest.emitted_ts) && Number.isFinite(latest.capture_ts)
                ? Math.max(0,latest.emitted_ts-latest.capture_ts) : 0;
            const countAge = lastCount ? Math.max(0, (performance.now() - lastCount.at) / 1000) : null;
            const hasCount = countAge !== null && countAge < 60;
            return {age_s:age, picture_age_s:age+captureLag, camera_available:validPicture, camera_failed:!!camera.status && !validPicture,
                too_dark:validPicture && dark, people:hasCount ? lastCount.people : null, people_age_s:hasCount ? countAge : null,
                occupied:gate==='on'?true:gate==='off'?false:null, qwen:latest.health?.qwen?.state ?? null,
                word:answer?.word ?? null, word_age_s:answer?.age ?? null, activity_basis:answer?.basis ?? []};
        },
    });
    sync();
    return kit => { bodyKit = kit; sync(); };
}
