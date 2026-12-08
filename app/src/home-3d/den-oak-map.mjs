/* Orbit interest may warm the calibrated reader. Its pixels belong to the held camera pose. */
const registrationUrl = '/api/den-live/v1/homes/den/state';
const geometryUrl = '/assets/apartment/oak-map/visibility.json';
const frameAgeMs = 1500;
const maxHeldFrameMs = 4000;

async function readJson(url, signal, withServerTime = false) {
    const response = await fetch(url, {
        credentials: 'same-origin', cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    if (!response.ok) throw new Error('Room calibration unavailable');
    const body = await response.json();
    if (!withServerTime) return body;
    const date = Date.parse(response.headers?.get('date'));
    return { body, now: Number.isFinite(date) ? date / 1000 : Date.now() / 1000 };
}

export function sameOakFrame(people, doc, revision) {
    const frame = people?.frame;
    return !!(frame && people.home === 'den' && people.content_revision === revision
        && frame.scan_revision === revision && frame.transform_id === doc.registration.id
        && people.transform_id === frame.transform_id && frame.mode === 'rgb'
        && frame.rgb?.width === doc.stream_size_px[0] && frame.rgb?.height === doc.stream_size_px[1]
        && frame.depth_calibration_sha256 === doc.metadata.depth_calibration_sha256);
}

export async function mountDenOakMap({ THREE, engine, host, signal, renderer, openOakRgb,
    onAvailable, onInvalid, onStatus, onSettled, allowPick }) {
    if (signal.aborted || engine.siteId !== 'victoria') return null;
    const doc = await readJson(geometryUrl, signal).catch(() => null);
    const getManifest = () => window.HomeContentPacks?.get?.('victoria', engine.contentRevision)?.manifest;
    const meshSha = getManifest()?.assets?.['mesh.glb']?.sha256;
    if (signal.aborted) return null;
    if (!doc || !renderer.validateOakProjection(doc, {
        scanRevision: engine.contentRevision, meshSha, transformId: doc.registration?.id,
    })) {
        // The mapped lens can still open the ordinary live drawer without an image-to-mesh fit.
        const labels = await readJson('/api/den-live/v1/homes/den/labels', signal);
        const point = labels?.labels?.find(label => label.id === 'l-oak-d-pro-optical-origin')?.box?.centre_m;
        if (!signal.aborted) onAvailable(labels?.content_revision === engine.contentRevision &&
            Array.isArray(point) && point.length === 3 && point.every(Number.isFinite));
        return null;
    }
    const projection = renderer.createOakProjection(THREE, doc);
    engine.apartmentRoot.add(projection.group);
    projection.group.visible = false;
    const origin = new THREE.Vector3(...doc.origin_m);
    const expectedEye = new THREE.Vector3(), expectedRotation = new THREE.Quaternion();
    const [qw, qx, qy, qz] = projection.device.camera.extrinsics.q_wxyz;
    const roomRotation = new THREE.Quaternion(qx, qy, qz, qw).conjugate().multiply(new THREE.Quaternion(1, 0, 0, 0));
    let valid = false, coverage = true, preview = false, entered = false, settled = false, disposed = false;
    let feed = null, feedScope = null, latest = null, displaying = false, buffering = false, previewTimer = 0;
    let raf = 0, checkTimer = 0, flightStart = 0;
    let lastSize = '', lastStatus = '', checkNumber = 0, registrationReady = false, displayMode;
    function status(message) {
        if (message !== lastStatus) { lastStatus = message; onStatus(message); }
    }
    function clearDisplay() {
        if (displaying) projection.setFrame(null);
        displaying = false;
    }
    function stopMedia() {
        clearTimeout(previewTimer); previewTimer = 0;
        const scope = feedScope, owner = feed;
        feedScope = feed = null;
        latest = null; buffering = false;
        scope?.abort();
        owner?.dispose();
        clearDisplay();
    }
    function refresh() {
        const showCoverage = valid && coverage && preview && !entered && !document.hidden;
        projection.group.visible = showCoverage || (valid && entered && !document.hidden);
        projection.setCoverageVisible(showCoverage);
    }
    function leave() {
        preview = entered = settled = false;
        lastSize = lastStatus = '';
        stopMedia();
        refresh();
    }
    function admit(next) {
        if (disposed || next === valid) return;
        valid = next;
        if (!valid) {
            const wasOpening = entered;
            leave();
            if (wasOpening) onInvalid();
        }
        refresh();
        onAvailable(valid);
    }
    async function check() {
        clearTimeout(checkTimer);
        const number = ++checkNumber;
        admit(getManifest()?.assets?.['mesh.glb']?.sha256 === meshSha && engine.contentRevision === doc.metadata.scan_revision);
        try {
            const { body: { people }, now } = await readJson(registrationUrl, signal, true);
            if (number !== checkNumber || disposed) return;
            registrationReady = valid && sameOakFrame(people, doc, engine.contentRevision)
                && people.camera?.status === 'ok' && Number.isFinite(people.emitted_ts)
                && Math.abs(now - people.emitted_ts) <= 20;
            if (registrationReady && !previewTimer) startMedia();
            else if (!registrationReady) { stopMedia(); if (entered) status('Waiting for current camera registration'); }
        } catch {
            if (number === checkNumber && !disposed) {
                registrationReady = false; stopMedia();
                if (entered) status('Waiting for current camera registration');
            }
        }
        if (!disposed && !signal.aborted && number === checkNumber && !document.hidden) checkTimer = setTimeout(check, 6000);
    }
    function flight(duration) {
        const width = host.clientWidth, height = host.clientHeight;
        if (width < 1 || height < 1) return false;
        settled = false; clearDisplay(); flightStart = performance.now();
        lastSize = width + 'x' + height;
        engine.apartmentRoot.localToWorld(expectedEye.copy(origin));
        engine.apartmentRoot.getWorldQuaternion(expectedRotation).multiply(roomRotation);
        engine.flyToDevice(projection.device, { dur: duration,
            projectionFrame: renderer.oakProjectionFrame(width, height, doc) });
        return true;
    }
    function registeredDisplay() {
        const manifest = getManifest();
        if (manifest?.assets?.['mesh.glb']?.sha256 !== meshSha) return false;
        if (engine.modes.mode === 'points' || engine.modes.mode === 'splat') {
            // Both representations use this pack's metric frame. Its mesh-derived RGB
            // sheet can already be shown at the held eye while the textured GLB loads.
            const identity = engine.sceneIdentity;
            return manifest.sceneAvailable === true && manifest.siteId === 'victoria'
                && manifest.revision === doc.metadata.scan_revision && identity?.siteId === manifest.siteId
                && identity.contentRevision === manifest.revision && identity.registrationVersion === manifest.registrationVersion
                && !!identity.frameDigest && identity.frameDigest === manifest.assets?.['frame.json']?.sha256;
        }
        if (engine.modes.mode !== 'mesh') return false;
        const name = engine.modes.debugInfo().meshSource;
        if (name === doc.mesh.name) return true;
        const variant = doc.mesh.mobile_equivalent;
        return name === 'mesh.mobile.glb' && variant?.same_geometry_as_sha256 === meshSha
            && typeof variant.sha256 === 'string' && variant.sha256 === getManifest()?.assets?.[name]?.sha256;
    }
    function presentLatest() {
        if (!latest || buffering || !entered || !settled || !valid || !registrationReady || document.hidden
            || displayMode !== engine.modes.mode || !engine.rig.cameraPoseSettled() || engine.rig.cameraPoseFlying() || !atExpectedPose()
            || performance.now() - latest.receivedAtMs > frameAgeMs) {
            clearDisplay();
            return;
        }
        projection.setFrame(latest.image);
        displaying = true;
        status('Live video · approximate scan alignment');
    }
    function showBuffering() {
        // Only a frame already presented at this eye can bridge a brief transport gap.
        // Its last decoded timestamp is unchanged and it is visibly marked as held.
        if (displaying && settled && latest && performance.now() - latest.receivedAtMs < maxHeldFrameMs) {
            status('Buffering · last frame');
        } else {
            clearDisplay();
            if (entered) status('Waiting for live video');
        }
    }
    function atExpectedPose() {
        return engine.camera.position.distanceToSquared(expectedEye) < 1e-6
            && Math.abs(engine.camera.quaternion.dot(expectedRotation)) > 1 - 1e-7;
    }
    function startMedia() {
        if (feedScope || disposed || !valid || !registrationReady || document.hidden || !(preview || entered)) return;
        const scope = feedScope = new AbortController();
        if (entered) status('Connecting to live video');
        try {
            const owner = openOakRgb({ calibration: doc, signal: scope.signal,
                onFrame(frame) {
                    if (feedScope !== scope || scope.signal.aborted) return;
                    latest = frame?.image && frame.source === 'rgb' && frame.width === doc.stream_size_px[0]
                        && frame.height === doc.stream_size_px[1] && Number.isFinite(frame.receivedAtMs) ? frame : null;
                    buffering = false;
                    presentLatest();
                },
                onStatus(update) {
                    if (feedScope !== scope || scope.signal.aborted) return;
                    if (update.state === 'live') return;
                    if (update.state === 'buffering') {
                        buffering = true;
                        showBuffering();
                        return;
                    }
                    latest = null; clearDisplay();
                    if (entered) status(update.state === 'connecting' ? 'Connecting to live video' : 'Video unavailable · showing scan');
                },
            });
            if (feedScope === scope) feed = owner;
            else owner?.dispose();
        } catch {
            stopMedia();
            if (entered) status('Video unavailable · showing scan');
        }
    }
    function setPreview(value) {
        const next = !!value && valid && !disposed && !document.hidden && !entered && allowPick();
        if (next === preview) return;
        preview = next;
        if (preview) {
            previewTimer = setTimeout(() => { previewTimer = 0; startMedia(); }, 100);
        } else if (!entered) stopMedia();
        refresh();
    }
    function visibility() {
        if (document.hidden) {
            preview = false;
            registrationReady = false;
            ++checkNumber;
            clearTimeout(checkTimer);
            stopMedia();
            if (entered) status('Live video paused');
        } else if (!disposed) {
            // Recheck the current registration before reopening any media.
            void check();
        }
        refresh();
    }
    function draw() {
        if (disposed) return;
        raf = requestAnimationFrame(draw);
        const shown = valid && !document.hidden;
        if (preview && (!allowPick() || engine.rig.inCameraPose())) setPreview(false);
        if (shown && entered) {
            if (engine.modes.mode !== displayMode && !registeredDisplay()) { leave(); onInvalid(); return; }
            displayMode = engine.modes.mode;
            if (!engine.rig.inCameraPose() || (settled && engine.rig.cameraPoseFlying())
                || (!settled && performance.now() - flightStart > 8000)) {
                leave(); onInvalid();
            } else if (engine.rig.cameraPoseSettled() && !engine.rig.cameraPoseFlying()) {
                if (!atExpectedPose()) { leave(); onInvalid(); }
                else if (lastSize !== host.clientWidth + 'x' + host.clientHeight) flight(1);
                else if (!settled) { settled = true; onSettled(); presentLatest(); }
                else if (displaying && (buffering || performance.now() - latest.receivedAtMs > frameAgeMs)) showBuffering();
            } else {
                clearDisplay();
            }
        }
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        clearTimeout(checkTimer);
        cancelAnimationFrame(raf);
        document.removeEventListener('visibilitychange', visibility);
        signal.removeEventListener('abort', dispose);
        stopMedia();
        projection.group.removeFromParent();
        projection.dispose();
    }
    signal.addEventListener('abort', dispose, { once: true });
    document.addEventListener('visibilitychange', visibility);
    void check();
    draw();
    return {
        device: projection.device,
        hasProjection: true,
        get available() { return valid && !disposed; },
        enter() {
            if (!valid || disposed || document.hidden || !registeredDisplay() || !flight(900)) { leave(); return false; }
            displayMode = engine.modes.mode;
            clearTimeout(previewTimer); previewTimer = 0;
            preview = false; entered = true;
            status(registrationReady ? 'Connecting to live video' : 'Waiting for current camera registration');
            refresh(); startMedia();
            return true;
        },
        leave, dispose, setPreview,
        setCoverage(value) { coverage = !!value; refresh(); },
        setOpacity(value) { projection.setOpacity(value); },
    };
}
