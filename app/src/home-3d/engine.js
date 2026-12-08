/* home-3d/engine.js — ESM entry for the 3D apartment engine.
 *
 * Bridge contract (see index.html): this module is dynamically imported by a
 * <script type="module"> bootstrap which resolves window.Home3D.ready with the
 * module namespace. Babel-side UI code awaits Home3D.ready and touches nothing
 * else on Home3D — that discipline is what makes the no-bundler ESM/Babel split
 * race-free.
 *
 * Sibling modules are imported DYNAMICALLY with the same ?cb= query this module
 * was loaded with — static imports would dodge the app's cache-busting policy
 * (WebView2 disk-caches asset:// aggressively; see index.html loader comment).
 * Vendor libs (bare 'three', '@sparkjsdev/spark') are version-dirred instead.
 *
 * The engine instance stays resident after the view closes (rAF stopped,
 * GPU buffers kept) so reopening is instant.
 */
import * as THREE from 'three';

const cb = new URL(import.meta.url).search || '';
const sib = (name) => import(`./${name}${cb}`);

/* The classic-script prewarmer calls this same classifier before the engine
 * exists, so it warms the asset the later loader will actually request. */
export async function selectApartmentPerformanceTarget({
    navigatorRef = globalThis.navigator,
    windowRef = globalThis.window,
} = {}) {
    const adaptiveM = await sib('adaptive-performance.mjs');
    return adaptiveM.selectClientPerformanceTarget({ navigatorRef, windowRef });
}

/* Keep the classic prewarmer on the exact same immutable asset plan consumed
 * by modes.js without making the classic-script layer duplicate ESM policy. */
export async function apartmentAssetPlanForPerformanceTarget(target) {
    const modesM = await sib('modes.js');
    return modesM.apartmentAssetPlanForPerformanceTarget(target);
}

/* Classic prewarming uses the same site/revision fences as every loader. */
export async function apartmentAssetCandidates(name, options = {}) {
    const assetsM = await sib('assets.js');
    return assetsM.candidates(name, null, options);
}

/* The classic warmer and the mode loaders share this versioned ESM singleton. */
export async function warmApartmentAssetBytes(options) {
    const cacheM = await sib('asset-byte-cache.mjs');
    return cacheM.warmApartmentAssetBytes(options);
}

/* Classic UI loads optional presentation math through the same cache-busted
 * ESM boundary; the caller still owns its admitted layer and lifetime. */
export async function loadDirectionalPresentation() {
    return sib('apartment-directional-presentation.mjs');
}
export async function loadAimPresentation() {
    return sib('apartment-aim-presentation.mjs');
}

/* Beams and pools (APT-L02) use the same lazy, cache-busted ESM boundary. */
export async function loadLightPools() {
    return sib('apartment-light-pools.mjs');
}

/* Optional display evidence beside the unchanged marker API. All binding
 * checks are synchronous; no pending digest or private document survives reset. */
export function bindEquipmentCutawayRegistration({ overlay, sceneIdentity, manifest,
    getManifest = () => manifest, isCurrent = () => true, enabled = true,
    core = globalThis.HomeEquipmentRegistration, deriveShell } = {}) {
    const original = overlay?.setEquipmentRegistration;
    const hashes = new WeakMap();
    const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    const deepFrozen = value => !value || typeof value !== 'object'
        || Object.isFrozen(value) && Object.values(value).every(deepFrozen);
    const freeze = value => {
        if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
        return value;
    };
    const digest = value => {
        if (hashes.has(value)) return hashes.get(value);
        const result = core.digest(value);
        if (deepFrozen(value)) hashes.set(value, result);
        return result;
    };
    let disposed = false, references = null, roomShell = null, expected = null, adopted = null, reason = 'registration_unavailable';
    try {
        if (enabled && sceneIdentity?.siteId === 'victoria' && typeof original === 'function'
            && typeof deriveShell === 'function' && typeof core?.digest === 'function'
            && typeof core?.validateDocument === 'function' && typeof core?.canonicalJson === 'function'
            && manifest?.schemaVersion === 1 && manifest.siteId === sceneIdentity.siteId && manifest.sceneAvailable === true
            && manifest.revision === sceneIdentity.contentRevision && manifest.registrationVersion === sceneIdentity.registrationVersion
            && manifest.assets?.['frame.json']?.sha256 === sceneIdentity.frameDigest
            && sha(sceneIdentity.frameDigest) && sha(manifest.assets?.['collision.glb']?.sha256)) {
            expected = Object.freeze({ content_revision: manifest.revision, registration_version: manifest.registrationVersion,
                manifest_digest: digest(manifest), frame_digest: sceneIdentity.frameDigest,
                canonical_collision_digest: manifest.assets['collision.glb'].sha256 });
            if (!sha(expected.manifest_digest)) expected = null;
        }
    } catch (_) { expected = null; }
    function clear(nextReason) { references = null; roomShell = null; adopted = null; reason = nextReason; }
    function current() {
        if (disposed || !expected || isCurrent() !== true) return false;
        const value = getManifest();
        return value?.siteId === sceneIdentity.siteId && value.revision === expected.content_revision
            && value.registrationVersion === expected.registration_version && value.sceneAvailable === true
            && value.assets?.['frame.json']?.sha256 === expected.frame_digest
            && value.assets?.['collision.glb']?.sha256 === expected.canonical_collision_digest
            && digest(value) === expected.manifest_digest;
    }
    function setRegistration(...args) {
        clear('registration_unavailable');
        const result = original.apply(this, args); // Preserve receiver, options and return identity.
        try {
            const document = args[0];
            if (!current()) { clear('scene_identity_changed'); return result; }
            if (!document || document.references?.confirmed !== true || !sha(document.digest)
                || !core.validateDocument(document, { binding: expected, verifyPositions: false }).ok) return result;
            const copy = JSON.parse(core.canonicalJson(document));
            const shell = deriveShell(copy, expected);
            if (shell && current()) {
                roomShell = freeze(JSON.parse(core.canonicalJson(shell)));
                references = freeze(copy.references);
                adopted = { revision: copy.revision, digest: copy.digest }; reason = null;
            }
        } catch (_) { clear('registration_invalid'); }
        return result;
    }
    if (typeof original === 'function') overlay.setEquipmentRegistration = setRegistration;
    function getShell() {
        if (disposed) return null;
        try { if (!current()) clear('scene_identity_changed'); }
        catch (_) { clear('scene_identity_changed'); }
        return roomShell;
    }
    return Object.freeze({
        getShell,
        getReferences() { return getShell() ? references : null; },
        status() {
            getShell();
            return { admitted: !!roomShell, disposed, reason,
                documentRevision: adopted?.revision ?? null, documentDigest: adopted?.digest ?? null };
        },
        dispose() {
            if (disposed) return;
            disposed = true; clear('disposed');
            if (overlay?.setEquipmentRegistration === setRegistration) overlay.setEquipmentRegistration = original;
        },
    });
}

/* Resolve target and persisted user quality together so idle prewarm cannot
 * choose a different first asset from the runtime loader. */
export async function selectApartmentAssetPlan({
    navigatorRef = globalThis.navigator,
    windowRef = globalThis.window,
    viewSelection = null,
} = {}) {
    const [adaptiveM, modesM, viewOptionsM] = await Promise.all([
        sib('adaptive-performance.mjs'),
        sib('modes.js'),
        sib('world-view-options.mjs'),
    ]);
    const targetTier = adaptiveM.selectClientPerformanceTarget({ navigatorRef, windowRef });
    const performanceMode = viewOptionsM.resolveSelection(viewSelection)
        .quality.performanceMode;
    return modesM.apartmentAssetPlanForPerformanceTarget({ targetTier, mode: performanceMode });
}

export async function preloadModules({ includeRenderers = true } = {}) {
    const jobs = [
        sib('pointcloud.js'),
        sib('rig.js'),
        sib('modes.js'),
        sib('markers.js'),
        sib('picking.js'),
        sib('assets.js'),
    ];
    if (includeRenderers) {
        jobs.push(import('three/addons/loaders/GLTFLoader.js'));
        // Spark is WebGL-only; the ?renderer=webgpu build never loads it.
        if (typeof THREE.WebGPURenderer !== 'function') jobs.push(import('@sparkjsdev/spark'));
    }
    const results = await Promise.allSettled(jobs);
    return {
        ok: results.every((r) => r.status === 'fulfilled'),
        loaded: results.filter((r) => r.status === 'fulfilled').length,
        failed: results
            .filter((r) => r.status === 'rejected')
            .map((r) => String(r.reason?.message || r.reason || 'module preload failed')),
    };
}

export async function createEngine({ canvas, hostEl, sim = false, siteId = null, contentRevision = undefined,
    performanceController: sharedPerformanceController = null, signal = null, loadAdapters = undefined }) {
    const assertCreationLive = () => {
        if (signal?.aborted) throw new DOMException('scene_load_aborted', 'AbortError');
    };
    assertCreationLive();
    await window.HomeContentPacks?.ready;
    assertCreationLive();
    siteId = siteId || window.HomeSpatialViewport?.getSelectedSiteId?.() || 'echo';
    if (contentRevision === undefined) contentRevision = window.HomeContentPacks?.get?.(siteId)?.manifest?.revision ?? null;
    const pinnedPack = window.HomeContentPacks?.get?.(siteId, contentRevision)?.manifest;
    const sceneIdentity = Object.freeze({
        siteId, contentRevision,
        registrationVersion: pinnedPack?.registrationVersion
            ?? window.HomeSpatialViewport?.getSite?.(siteId)?.sceneRegistration?.version ?? null,
        frameDigest: pinnedPack?.assets?.['frame.json']?.sha256 ?? null,
    });
    const [pointcloudM, rigM, modesM, markersM, pickingM, assetsM, adaptiveM, placeholderM,
        cutawayM, cutawayMaterialM, lightingEvidenceM, denHousingM, denGuideM] = await Promise.all([
        sib('pointcloud.js'), sib('rig.js'), sib('modes.js'),
        sib('markers.js'), sib('picking.js'), sib('assets.js'),
        sib('adaptive-performance.mjs'), sib('scene-placeholder.mjs'),
        sib('dollhouse-cutaway.mjs'), sib('dollhouse-cutaway-material.js'),
        sib('lighting-render-evidence.mjs'), siteId === 'victoria' ? sib('den-el1-housing.mjs') : null,
        siteId === 'victoria' ? sib('den-spot-guide.mjs') : null,
    ]);
    assertCreationLive();
    const lifetimeController = new AbortController();
    /*
     * The handoff capture's readback helpers, loaded with the engine rather
     * than inside captureFrame: there, the first outward handoff of every page
     * load fetched and compiled both modules inside the prime it is timed by.
     * They hold no state, so these cache-busted copies beside the world
     * surface's own are harmless. A failed load keeps the synchronous copy.
     */
    const captureReadbackModules = Promise.all([
        sib('async-frame-readback.mjs').catch(() => null),
        sib('world-surface-core.mjs').catch(() => null),
    ]);

    /*
     * frame.json, read once per engine and shared.
     *
     * It used to be read only when a splat loaded (for T_splat). It now also
     * says whether this interior is a disclosed placeholder, which the badge
     * and the points-only rule need from the first frame, so it is requested
     * at boot, beside the points. A failed read is not cached: the next
     * caller asks again rather than inheriting a transient miss.
     */
    let sceneFrame = null;
    function readSceneFrame() {
        if (!sceneFrame) {
            const pending = assetsM.fetchFrame({ sim, siteId, contentRevision, signal: lifetimeController.signal }).catch(() => null);
            sceneFrame = pending;
            pending.then((frame) => { if (!frame && sceneFrame === pending) sceneFrame = null; });
        }
        return sceneFrame;
    }
    let scenePlaceholder = null;
    const readScenePlaceholder = async () => {
        scenePlaceholder = placeholderM.scenePlaceholderFromFrame(await readSceneFrame());
        return scenePlaceholder;
    };
    const scenePlaceholderPromise = readScenePlaceholder();

    /*
     * One governor follows the viewport across the Apartment/world seam.
     * Device classification stays deliberately coarse; actual frame cadence
     * takes over immediately. Passing this same controller into Cesium prevents
     * two independent ladders from alternately raising and lowering quality.
     */
    const navigatorRef = window.navigator;
    const performanceController = sharedPerformanceController || adaptiveM.createAdaptivePerformanceController({
        target: adaptiveM.selectClientPerformanceTarget({
            navigatorRef,
            windowRef: window,
        }),
    });
    const performanceSamplingSource = Symbol('apartment-renderer');

    /* ?renderer=webgpu (index.html) maps 'three' to the r186 WebGPU build and
     * this seam replaces WebGLRenderer with webgpu-renderer.mjs. With the flag
     * off THREE has no WebGPURenderer and nothing below changes. */
    const nodeRendererM = typeof THREE.WebGPURenderer === 'function' && window.HomeRendererFlag?.backend === 'webgpu'
        ? await sib('webgpu-renderer.mjs') : null;
    let emitNodeLoss = null;
    const nodeRenderer = nodeRendererM && await nodeRendererM.createNodeRenderer({ canvas,
        forceWebGL: window.HomeRendererFlag.forceWebGL === true, onLost: (info) => emitNodeLoss?.(info) });
    const renderer = nodeRenderer ? nodeRenderer.renderer : new THREE.WebGLRenderer({
        canvas, antialias: true, alpha: true, powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(
        window.devicePixelRatio || 1,
        performanceController.getBudget().apartmentDprCap,
    ));
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    scene.background = null;

    const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 200);
    if (nodeRenderer) {
        // WebGPU clip z is 0..1. Set before the first render so every
        // projection built from here on (rig, intrinsics) uses it.
        camera.coordinateSystem = renderer.coordinateSystem;
        camera.updateProjectionMatrix();
    }

    // THE coordinate conversion: apartment frame is Z-up, three is Y-up.
    const apartmentRoot = new THREE.Group();
    apartmentRoot.rotation.x = -Math.PI / 2;
    scene.add(apartmentRoot);
    apartmentRoot.updateMatrixWorld(true);
    const denHousings = denHousingM?.createDenEL1Housings(apartmentRoot, pointcloudM.XRAY_LAYER);
    const denSpotGuide = denGuideM?.createDenSpotGuide(apartmentRoot);

    // Victoria's scan needs a two-sided shell cut. Echo keeps its established presentation.
    const cutawayEligible = siteId === 'victoria' && !sim;
    const [swellMaterial, swellClock, airEchoModule] = await Promise.all([
        sib('den-swell-material.mjs'),
        cutawayEligible ? sib('../home-den-long-swell-clock.mjs').catch(() => null) : null,
        cutawayEligible ? sib('den-air-echo.mjs').catch(() => null) : null,
    ]);
    const swellUniforms = swellMaterial.createSwellUniforms(THREE);
    const denSwell = swellClock && swellMaterial.createSwellPresentation(swellUniforms, contentRevision,
        swellClock.createDenSwellClock(), swellClock.DEN_SWELL_PLATE_ID);
    let airEcho = null, scanSwellLease = null;
    const stopSwell = () => {
        const lease = scanSwellLease;
        scanSwellLease = null;
        denSwell?.stop();
        airEcho?.hide();
        lease?.end();
    };
    function activateSwell(document, sourceId, options) {
        const surface = modes.getCollision() || modes.getMesh();
        const ceiling = surface ? collisionCutawayFilters(surface)?.ceilingZ : null;
        if (denSwell.sourceId !== sourceId) airEcho?.hide();
        const active = denSwell.setHovered(true, document, equipmentCutaway.getReferences(), ceiling, sourceId, options);
        if (active && airEchoModule) airEcho ??= airEchoModule.createDenAirEcho(THREE, apartmentRoot, swellUniforms, airVisibility);
        else airEcho?.hide();
        return active;
    }
    const pointsMaterial = pointcloudM.createPointsMaterial(swellUniforms);
    const rig = rigM.createRig(camera);
    let dollhouseContext = { live: false, calibrating: false };
    const cutawayInverse = new THREE.Matrix4();
    const cutawayCamera = new THREE.Vector3();
    const modes = modesM.createModes({
        apartmentRoot, pointsMaterial, sim, scene, renderer, camera,
        installCustomFixtureLight:siteId==='victoria'?pointcloudM.installCustomFixtureMeshLight:null,
        performanceController,
        signal: lifetimeController.signal, siteId, contentRevision,
        sceneIdentity,
        requireRegistration: true, loadAdapters,
        assetCandidates: (name, simName, options = {}) => assetsM.candidates(name, simName, { ...options, sim, siteId, contentRevision }),
        fetchFrame: readSceneFrame,
        getPoints: () => points,
        scenePointsOnly: async () => (scenePlaceholder
            ?? await readScenePlaceholder())?.pointsOnly === true,
        dollhouseCutaway: cutawayEligible,
        photoFloorSupport: cutawayEligible,
        ...(nodeRenderer ? { loadAdapters: { ...nodeRenderer.modeAdapters, ...loadAdapters } } : {}),
    });
    const overlay = markersM.createOverlay(apartmentRoot, { siteId });
    /* The collision proxy's scanned floor and ceiling heights (not its
     * bounding box, which stray triangles stretch), once per collision
     * object, for the cut-away pick filters. */
    let cutawayFilterCache = null;
    function collisionCutawayFilters(collision) {
        if (cutawayFilterCache?.collision === collision) return cutawayFilterCache.filters;
        const heights = pickingM.horizontalSurfaceHeights(collision, apartmentRoot);
        const filters = heights ? pickingM.cutawayPickFilters(heights) : null;
        cutawayFilterCache = { collision, filters };
        return filters;
    }
    let litView = null, litUnsubscribe = () => {};
    /* Lighting is a property of the room, not a view (owner, 2026-10-20):
     * once on, Cloud, Photo and Mesh are all shown lit, and switching views
     * keeps it on. Mesh relights the scan mesh (Tier-0 + L5); Photo and Cloud
     * relight the splats and points from the pack's bound lighting layer
     * (L4, lit-receivers.mjs). Off by default and never stored; with it off
     * nothing lit loads. */
    let litWanted = false, litApply = Promise.resolve(), litMode = null;
    let litReceivers = null, litReceiversRefusal = null;
    const litLayers = new Map();
    async function releaseLitReceivers() {
        const current = litReceivers;
        litReceivers = null;
        modes.setLitTick?.(null);
        if (!current) return;
        try { await current.detach(); } finally { current.dispose(); modes.setPhotoFloorSuppressed?.(false); }
    }
    /* Photo (the splats) or Cloud (the points) relit from the active pack's
     * verified lighting layer. Resolves to null when ready, else the reason. */
    async function prepareLitReceivers(mode) {
        const receiversM = await sib('lit-receivers.mjs');
        if (disposed) return 'engine_disposed';
        const unsupported = receiversM.litReceiversUnsupported(renderer);
        if (unsupported) return unsupported;
        const kind = mode === 'splat' ? 'splat' : 'points';
        const object = kind === 'splat' ? modes.getSplat?.() : points;
        const set = receiversM.receiverSetFor(kind, kind === 'splat' ? modes.splatSourceName?.() : 'points.ply');
        if (!object) return 'lit_receivers_target_unavailable';
        if (!set) return 'lighting_layer_no_set_for_asset';
        let layer = litLayers.get(set);
        if (!layer) {
            try {
                layer = await receiversM.loadReceiverLayer({ pack: window.HomeContentPacks?.get?.(siteId, contentRevision), set,
                    digest: window.HomeEquipmentRegistration?.digest, signal: lifetimeController.signal });
            } catch (error) { return String(error?.reason || error?.message || error); }
            litLayers.set(set, layer);
        }
        // The live spots' shadows and bounce trace the scan mesh (L5's bake).
        await modes.preload(['mesh']).catch(() => null);
        if (disposed) return 'engine_disposed';
        // The frame draws Spark's renderer for the WebGL splat (an fp16 one while lit), else the object itself.
        const controller = await receiversM.createLitReceivers({ renderer, kind, object, layer, whenIdle: () => modes.whenSparkIdle(),
            drawables: () => [kind === 'splat' ? modes.getSparkRenderer?.() || object : object],
            setSplatHdr: kind === 'splat' && !renderer.isWebGPURenderer && modes.setSparkHdr ? on => modes.setSparkHdr(on) : null });
        if (!controller.available) return controller.reason;
        await controller.attach();
        if (disposed || modes.mode !== mode) { await controller.detach(); controller.dispose(); return 'lit_receivers_mode_changed'; }
        litReceivers = controller;
        if (kind === 'splat') modes.setPhotoFloorSuppressed?.(true);
        return null;
    }
    lifetimeController.signal.addEventListener('abort', () => { void releaseLitReceivers(); }, { once: true });
    const litReceiversPossible = () => !(renderer.isWebGPURenderer && !renderer.backend?.isWebGPUBackend);
    // The lit state as the shell sees it: the view's state plus whether Lighting is on.
    const litSnapshot = () => {
        const state = litView ? litView.state() : null;
        if (!state && !litWanted) return null;
        return Object.freeze({ ...(state || { active: false }), wanted: litWanted, receiversRefused: litReceiversRefusal });
    };
    const emitLit = () => { const snapshot = litSnapshot(); if (snapshot) emit('lit', snapshot); return snapshot; };
    const createLitViewFor = litM => litM.createLitView({ scene, renderer,
        radarSurface: cutawayEligible ? { uniforms: swellUniforms, roomFromWorld: { value: cutawayInverse } } : null,
        getMesh: () => (modes.mode === 'mesh' ? modes.getMesh?.() : null),
        getFixtureRoots: () => overlay.virtualFixturesGroup?.children || [],
        // Named aims for the modeled lux readout, in their own frame.
        getNamedAims: () => [...(overlay.targetsById?.values() || [])].map(item => ({ id: item.target?.id,
            label: item.target?.name || item.target?.id, point: item.target?.pos, normal: item.target?.normal, frame: item.group?.parent })),
        isPresentationActive: () => overlay.virtualFixturesPresentationActive?.() === true,
        onStateChange: state => { if (state.active) emitLit(); },
        signal: lifetimeController.signal,
        spotFwhmDeg: window.HomeDenFixtures?.defaultFixture?.()?.spot?.fwhm_deg,
        // In Photo and Cloud the scan only feeds the bake; the receivers are relit.
        getBakeMesh: () => modes.getMesh?.() ?? null, getReceivers: () => litReceivers });
    async function litOff() {
        if (!litView?.state().active) return;
        litView.disable(); litUnsubscribe(); litMode = null;
        if (litReceivers) await releaseLitReceivers();
    }
    /* Bring the room in line with litWanted for the current view: one step at
     * a time, so a view change during a slow Photo layer load cannot race. */
    function applyLit() {
        const step = litApply.then(async () => {
            if (disposed) return null;
            if (!litWanted) { await litOff(); litReceiversRefusal = null; return emitLit(); }
            const mode = modes.mode;
            if (litView?.state().active && litMode === mode) return emitLit();
            await litOff();
            litReceiversRefusal = null;
            const receiverMode = mode === 'splat' || mode === 'points' ? mode : null;
            if (!receiverMode && (mode !== 'mesh' || !modes.getMesh?.())) return emitLit();
            if (!litView) {
                const litM = await sib('lit-view.mjs');
                if (disposed) return null;
                litView ||= createLitViewFor(litM);
            }
            if (receiverMode) {
                litReceiversRefusal = await prepareLitReceivers(receiverMode);
                if (litReceiversRefusal || modes.mode !== receiverMode || !litWanted) {
                    if (!litReceiversRefusal) await releaseLitReceivers();
                    return emitLit();
                }
            } else if (modes.mode !== 'mesh' || !litWanted) return emitLit();
            litMode = mode;
            litView.enable();
            if (receiverMode) modes.setLitTick?.(camera => litView.tickReceivers(camera));
            const offStats = engine.on('stats', stats => {
                const before = litView.state().quality, after = litView.observeFrameRate(stats?.fps).quality;
                if (after !== before) emitLit();
            });
            litUnsubscribe = () => { offStats(); litUnsubscribe = () => {}; };
            return emitLit();
        });
        litApply = step.catch(() => null);
        return step;
    }
    // A view change re-lights the new view while Lighting is on.
    modes.onChange(() => { if (litWanted || litView?.state().active) void applyLit(); });
    const picking = pickingM.createPicking(camera, hostEl);
    const airPointWorld = new THREE.Vector3(), scanPointWorld = new THREE.Vector3(), cameraWorld = new THREE.Vector3();
    function airVisibility(localPoint) {
        if (!modes.getCollision()) return 1;
        airPointWorld.copy(localPoint).applyMatrix4(apartmentRoot.matrixWorld);
        const at = picking.projectToScreen(airPointWorld);
        if (!at.visible) return 0;
        const rect = picking.getHost().getBoundingClientRect();
        const hit = engine.displaySurfaceHit(rect.left + at.x, rect.top + at.y);
        if (!hit) return 1;
        scanPointWorld.fromArray(hit.point).applyMatrix4(apartmentRoot.matrixWorld);
        camera.getWorldPosition(cameraWorld);
        const clearance = cameraWorld.distanceTo(scanPointWorld) - cameraWorld.distanceTo(airPointWorld);
        // Feather the transition across the proxy's registration tolerance.
        return THREE.MathUtils.smoothstep(clearance, -.105, -.015);
    }
    const deskSurfacePicking = pickingM.createRegisteredDeskSurfacePicker({
        apartmentRoot, modes, picking, sceneIdentity,
        getManifest: () => window.HomeContentPacks?.get?.(siteId, contentRevision)?.manifest,
        digest: value => window.HomeEquipmentRegistration?.digest?.(value),
        dollhouseKeep: cutawayM.dollhouseKeep,
    });
    let disposed = false, disposing = false;
    const uiLayers = new Set();
    const scanPulses = new Set();
    let scanCutaway = null;
    const presentationUiLayers = new Set();
    let presentationRevision = 0;
    const uiCollisionDigest = pinnedPack?.assets?.['collision.glb']?.sha256 ?? null;
    const retireUiLayer = layer => {
        try { layer.dispose(); } catch (_) { /* Other layers and renderer cleanup still run. */ }
        finally { uiLayers.delete(layer); presentationUiLayers.delete(layer); }
    };
    function captureWithoutLiveBody(draw) {
        const hidden = apartmentRoot.children.filter(child => child.visible && child.userData.excludeFromApartmentCapture);
        for (const child of hidden) child.visible = false;
        try { return draw(); }
        finally { for (const child of hidden) child.visible = true; }
    }
    const equipmentCutaway = bindEquipmentCutawayRegistration({
        overlay, sceneIdentity, manifest: pinnedPack,
        enabled: cutawayEligible && !window.HomeLiveSceneShadow?.active,
        deriveShell: cutawayM.deriveRegisteredDollhouseShell,
        core: window.HomeEquipmentRegistration || globalThis.HomeEquipmentRegistration,
        getManifest: () => {
            const active = window.HomeContentPacks?.get?.(siteId)?.manifest;
            return active?.revision === contentRevision ? window.HomeContentPacks?.get?.(siteId, contentRevision)?.manifest : null;
        },
        isCurrent: () => !disposed && !lifetimeController.signal.aborted && !window.HomeLiveSceneShadow?.active
            && (!window.HomeSpatialViewport?.getSelectedSiteId || window.HomeSpatialViewport.getSelectedSiteId() === siteId),
    });

    // GPU identity — the WebView2 dual-GPU gate (plan §12 / spike S1)
    let gpuName = 'unknown';
    if (nodeRenderer) gpuName = nodeRenderer.gpu;
    else try {
        const gl = renderer.getContext();
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (ext) gpuName = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    } catch (e) { /* */ }
    console.log(`[home-3d] renderer: ${gpuName}`);

    const emitter = new EventTarget();
    const emit = (type, detail) => emitter.dispatchEvent(new CustomEvent(type, { detail }));

    // Context-loss resilience: three r180 preventDefaults 'webglcontextlost'
    // internally and rebuilds GL state on 'webglcontextrestored', but renders
    // NOTHING in between and the loss is otherwise silent — surface both so
    // the UI can tell the user instead of showing a dead black canvas.
    const onApartmentContextLost = () => {
        console.warn('[home-3d] WebGL context LOST — engine canvas is blank until restored');
        emit('contextlost', {});
    };
    const onApartmentContextRestored = () => {
        console.log('[home-3d] WebGL context restored');
        emit('contextrestored', {});
    };
    canvas.addEventListener('webglcontextlost', onApartmentContextLost);
    canvas.addEventListener('webglcontextrestored', onApartmentContextRestored);
    // WebGPU device loss has no restore: the engine must be recreated. The
    // WebGL2 fallback's context loss reaches the canvas listeners above.
    emitNodeLoss = (info) => {
        if (info.api === 'WebGPU') emit('contextlost', { backend: 'webgpu', reason: info.reason, message: info.message });
    };

    // ---- point cloud (progressive) ----
    let points = null;
    let pointTotal = 0;
    let fitted = false;
    let lastFitBox = null;
    let lastFitLocalBox = null;
    let denScanLayout = false, denCameraPicture = null;
    let denPhone = false;
    let denSpotEnabled = false;

    /* The visible canvas (SPEC Layout > Fitting). The host already sits left
     * of the column and above the phone/tablet sheet; what still covers the
     * room is chrome inside the canvas, such as the room toolbar. The host
     * reports those as insets in CSS pixels. Fit frames the room in the rest,
     * and the projection centre moves to the middle of that rest: the same
     * principal-point shift setViewOffset makes, written as an off-axis term
     * of the projection so camera.aspect, fov and zoom stay exactly the
     * canvas's (other code reads them). One pixel keeps spanning the same
     * angle, so an inset change shifts the room without rescaling it. With
     * no insets (the default) the projection is exactly the plain camera's.
     * A camera pose (snap or flight) owns the full canvas, so the shift is
     * suspended while one is held. */
    const NO_INSETS = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });
    let viewInsets = NO_INSETS;
    let viewSize = { width: 1, height: 1 };
    let appliedViewKey = '';
    let projectionShift = { x: 0, y: 0 };
    let projectionScale = 1;
    let denViewFrame = null, virtualEditorFrame=null;
    const plainUpdateProjection = camera.updateProjectionMatrix.bind(camera);
    camera.updateProjectionMatrix = function updateShiftedProjection() {
        plainUpdateProjection();
        if (!projectionShift.x && !projectionShift.y && projectionScale === 1 && !virtualEditorFrame) return;
        this.projectionMatrix.elements[0] *= projectionScale;
        this.projectionMatrix.elements[5] *= projectionScale;
        // x_ndc' = x_ndc + shift.x for every point: subtract it from the z term.
        this.projectionMatrix.elements[8] -= projectionShift.x;
        this.projectionMatrix.elements[9] -= projectionShift.y;
        if(virtualEditorFrame){
            const {scale,dx,dy}=virtualEditorFrame;
            this.projectionMatrix.elements[0]*=scale;
            this.projectionMatrix.elements[5]*=scale;
            this.projectionMatrix.elements[8]=this.projectionMatrix.elements[8]*scale-2*dx/Math.max(1,viewSize.width);
            this.projectionMatrix.elements[9]=this.projectionMatrix.elements[9]*scale+2*dy/Math.max(1,viewSize.height);
        }
        this.projectionMatrixInverse.copy(this.projectionMatrix).invert();
    };

    function normalizedInsets(value, width, height) {
        const side = key => {
            const n = Number(value?.[key]);
            return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
        };
        let { top, right, bottom, left } = { top: side('top'), right: side('right'), bottom: side('bottom'), left: side('left') };
        // Never let chrome claim more than 60% of either axis.
        const fitAxis = (a, b, span) => {
            const max = Math.floor(span * 0.6);
            if (a + b <= max) return [a, b];
            const k = max / Math.max(1, a + b);
            return [Math.floor(a * k), Math.floor(b * k)];
        };
        [left, right] = fitAxis(left, right, width);
        [top, bottom] = fitAxis(top, bottom, height);
        return { top, right, bottom, left };
    }

    // Every camera-pose transition is one of these synchronous rig calls, so
    // the offset is suspended or restored before the next frame renders.
    for (const name of ['flyToPose', 'returnToOverview', 'resetPose', 'restorePose', 'goEditPose']) {
        const transition = rig[name];
        rig[name] = (...args) => {
            const result = transition(...args);
            syncViewOffset();
            return result;
        };
    }

    function effectiveInsets() {
        return rig.inCameraPose?.() ? NO_INSETS : normalizedInsets(viewInsets, viewSize.width, viewSize.height);
    }

    // The Den frames one full room. The desktop tray moves its centre left;
    // the phone sheet lifts that same camera instead of refitting a miniature
    // room into the short strip above the sheet (ScanFirst.frame / sheetShift).
    function denFrame() {
        if (!denScanLayout || rig.inCameraPose?.()) return null;
        const shell = hostEl?.closest?.('[data-den-design="on"]');
        if (!shell?.clientHeight) return null;
        const phone = denPhone, height = shell.clientHeight;
        const width = phone ? shell.clientWidth : height * 1440 / 900;
        const top = viewInsets.top > 0 ? (phone ? 124 : 104) * height / (phone ? 844 : 900) : 0;
        const bottom = phone ? 56 * height / 844 : 0;
        const lift = phone ? Math.min(236 * height / 844, Math.max(0, 597 * height / 844 - viewSize.height)) : 0;
        return { width, height, top, bottom, lift };
    }

    function syncViewOffset(force = false) {
        const { width, height } = viewSize;
        const insets = effectiveInsets();
        const frame = denFrame();
        denViewFrame = frame;
        const key = [width, height, insets.top, insets.right, insets.bottom, insets.left, frame?.height, frame?.lift].join(',');
        if (!force && key === appliedViewKey) return;
        appliedViewKey = key;
        // The visible centre sits dx px right and dy px down of the canvas centre.
        const dx = (insets.left - insets.right) / 2;
        const dy = frame ? (frame.height - height + frame.top - frame.bottom) / 2 - frame.lift : (insets.top - insets.bottom) / 2;
        projectionShift = { x: (2 * dx) / Math.max(1, width), y: (-2 * dy) / Math.max(1, height) };
        projectionScale = frame ? frame.height / Math.max(1, height) : 1;
        camera.aspect = width / Math.max(1, height);
        camera.updateProjectionMatrix();
    }

    /* The fit frame for the visible rect, or null when it is the whole canvas
     * (which keeps the established fit arithmetic bit for bit). */
    function visibleFitFrame() {
        const frame = denFrame();
        if (frame) {
            const visibleHeight = frame.height - frame.top - frame.bottom;
            const fovV = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * visibleHeight / frame.height);
            return { fovV, aspect: frame.width / visibleHeight };
        }
        const { width, height } = viewSize;
        const insets = effectiveInsets();
        if (!insets.top && !insets.right && !insets.bottom && !insets.left) return null;
        const visibleWidth = Math.max(1, width - insets.left - insets.right);
        const visibleHeight = Math.max(1, height - insets.top - insets.bottom);
        const halfV = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * visibleHeight / Math.max(1, height));
        return { fovV: 2 * halfV, aspect: visibleWidth / visibleHeight };
    }

    function fitNow(options = {}) {
        if (!points) return;
        points.geometry.computeBoundingBox();
        const box = points.geometry.boundingBox.clone();
        lastFitLocalBox = { min: box.min.toArray(), max: box.max.toArray() };
        box.applyMatrix4(apartmentRoot.matrixWorld);
        lastFitBox = box.clone();
        rig.fitBounds(box, { ...options, frame: visibleFitFrame(), homePose: denScanLayout ? { az: 1, el: 0, zoom: 1 } : null });
    }

    /* A layout change (resize, sheet, dock, toolbar inset). Before the owner
     * orbits, tilts, zooms or pans, it refits; after, it keeps the owner's
     * pose and only refreshes the fit the next zoom step uses. */
    function layoutChanged() {
        if (!points || denCameraPicture || rig.inCameraPose?.()) return;
        fitNow({ dur: 0, keepPose: rig.ownerPose?.() === true });
    }

    function projectedFitBounds() {
        if (!lastFitBox) return null;
        const canvasWidth = renderer.domElement.clientWidth || renderer.domElement.width || 1;
        const canvasHeight = renderer.domElement.clientHeight || renderer.domElement.height || 1;
        const corners = [
            new THREE.Vector3(lastFitBox.min.x, lastFitBox.min.y, lastFitBox.min.z),
            new THREE.Vector3(lastFitBox.min.x, lastFitBox.min.y, lastFitBox.max.z),
            new THREE.Vector3(lastFitBox.min.x, lastFitBox.max.y, lastFitBox.min.z),
            new THREE.Vector3(lastFitBox.min.x, lastFitBox.max.y, lastFitBox.max.z),
            new THREE.Vector3(lastFitBox.max.x, lastFitBox.min.y, lastFitBox.min.z),
            new THREE.Vector3(lastFitBox.max.x, lastFitBox.min.y, lastFitBox.max.z),
            new THREE.Vector3(lastFitBox.max.x, lastFitBox.max.y, lastFitBox.min.z),
            new THREE.Vector3(lastFitBox.max.x, lastFitBox.max.y, lastFitBox.max.z),
        ];
        camera.updateMatrixWorld(true);
        const clipNear = camera.coordinateSystem === THREE.WebGPUCoordinateSystem ? 0 : -1;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        let outOfDepth = false;
        for (const corner of corners) {
            const p = corner.clone().project(camera);
            if (p.z < clipNear || p.z > 1) outOfDepth = true;
            const x = (p.x * 0.5 + 0.5) * canvasWidth;
            const y = (-p.y * 0.5 + 0.5) * canvasHeight;
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
        }
        const portrait = camera.aspect < 0.78;
        const safe = portrait
            ? {
                left: 8,
                right: canvasWidth - 8,
                top: Math.min(176, Math.round(canvasHeight * 0.22)),
                bottom: canvasHeight - Math.min(130, Math.round(canvasHeight * 0.16)),
            }
            : { left: 4, right: canvasWidth - 4, top: 4, bottom: canvasHeight - 4 };
        const insets = effectiveInsets();
        const visible = {
            left: insets.left, top: insets.top,
            right: canvasWidth - insets.right, bottom: canvasHeight - insets.bottom,
        };
        return {
            insets,
            visible,
            visibleOk: !outOfDepth && minX >= visible.left - 1 && maxX <= visible.right + 1
                && minY >= visible.top - 1 && maxY <= visible.bottom + 1,
            ownerPose: rig.ownerPose?.() === true,
            viewport: { width: canvasWidth, height: canvasHeight, aspect: camera.aspect },
            bounds: {
                minX: Math.round(minX),
                minY: Math.round(minY),
                maxX: Math.round(maxX),
                maxY: Math.round(maxY),
                width: Math.round(maxX - minX),
                height: Math.round(maxY - minY),
            },
            safe,
            outOfDepth,
            ok: !outOfDepth && minX >= safe.left && maxX <= safe.right
                && minY >= safe.top && maxY <= safe.bottom,
        };
    }

    function intrinsicsParams(intr) {
        if (!intr || !intr.K || !Array.isArray(intr.image_size)) return null;
        const w = +intr.image_size[0];
        const h = +intr.image_size[1];
        if (!(w > 0) || !(h > 0)) return null;
        const K = intr.K;
        const fx = Array.isArray(K[0]) ? +K[0][0] : +K[0];
        const fy = Array.isArray(K[0]) ? +K[1][1] : +K[4];
        const cx = Array.isArray(K[0]) ? +K[0][2] : +K[2];
        const cy = Array.isArray(K[0]) ? +K[1][2] : +K[5];
        if (![fx, fy, cx, cy].every((v) => Number.isFinite(v) && v > 0)) return null;
        return { fx, fy, cx, cy, w, h };
    }

    function projectionFrameParams(frame) {
        if (!frame) return null;
        const vw = +frame.viewportWidth;
        const vh = +frame.viewportHeight;
        const left = +frame.left || 0;
        const top = +frame.top || 0;
        const width = +frame.width;
        const height = +frame.height;
        if (!(vw > 0) || !(vh > 0) || !(width > 0) || !(height > 0)) return null;
        return {
            scaleX: width / vw,
            scaleY: height / vh,
            offsetX: ((2 * left) + width) / vw - 1,
            offsetY: 1 - ((2 * top) + height) / vh,
            fovScaleY: vh / height,
        };
    }

    function fovFromIntrinsics(intr, fovScale = 1, projectionFrame = null) {
        const p = intrinsicsParams(intr);
        if (!p) return null;
        const frame = projectionFrameParams(projectionFrame);
        const scale = frame ? frame.fovScaleY : Math.max(0.001, fovScale || 1);
        const fy = p.fy / scale;
        return THREE.MathUtils.radToDeg(2 * Math.atan(p.h / (2 * fy)));
    }

    function projectionFromIntrinsics(intr, fovScale = 1, projectionFrame = null) {
        const p = intrinsicsParams(intr);
        if (!p) return null;
        const scale = Math.max(0.001, fovScale || 1);
        const fx = p.fx / scale;
        const fy = p.fy / scale;
        const cx = p.w / 2 + (p.cx - p.w / 2) / scale;
        const cy = p.h / 2 + (p.cy - p.h / 2) / scale;
        const frame = projectionFrameParams(projectionFrame);
        const sx = frame ? frame.scaleX : 1;
        const sy = frame ? frame.scaleY : 1;
        const ox = frame ? frame.offsetX : 0;
        const oy = frame ? frame.offsetY : 0;
        const n = camera.near;
        const f = camera.far;
        // Clip z: OpenGL's -1..1, or WebGPU's 0..1 on the WebGPU backend.
        const webgpuClip = camera.coordinateSystem === THREE.WebGPUCoordinateSystem;
        return new THREE.Matrix4().set(
            sx * (2 * fx / p.w), 0, sx * (1 - 2 * cx / p.w) - ox, 0,
            0, sy * (2 * fy / p.h), sy * (2 * cy / p.h - 1) - oy, 0,
            0, 0, webgpuClip ? -f / (f - n) : -(f + n) / (f - n), webgpuClip ? -(f * n) / (f - n) : -(2 * f * n) / (f - n),
            0, 0, -1, 0,
        );
    }

    async function loadPoints() {
        const frame = await readSceneFrame();
        if (lifetimeController.signal.aborted) throw new DOMException('scene_load_aborted', 'AbortError');
        modesM.validateSceneFrame(frame, { siteId });
        let lastErr = null;
        for (const url of assetsM.pointsCandidates({ sim, siteId, contentRevision })) {
            try {
                const result = await pointcloudM.loadPointCloud(url, pointsMaterial, {
                    signal: lifetimeController.signal,
                    onProgress: (loaded, total) => {
                        pointTotal = total;
                        emit('progress', { loaded, total });
                        if (!fitted && loaded > total * 0.2 && points) {
                            fitted = true;
                            fitNow();
                        }
                    },
                });
                return result;
            } catch (e) {
                lastErr = e;
                /* Terminal teardown aborts the whole candidate search. Trying
                 * each fallback with an already-aborted signal is noisy and
                 * can keep the disposed engine's promise chain alive longer. */
                if (lifetimeController.signal.aborted) throw e;
                console.warn(`[home-3d] points failed: ${url}`, e);
            }
        }
        throw lastErr || new Error('no point asset reachable');
    }

    /* The x-ray Cloud look (pointcloud.js): WebGL on desktop-class devices,
     * unless this browser opted out. The classic cloud shows until the
     * worker's features arrive, and stays if they never do. Phones keep the
     * classic cloud until the look has been measured there. */
    let xrayLook = null;
    const xrayBuffer = new THREE.Vector2(), xrayTarget = new THREE.Vector3(), xrayForward = new THREE.Vector3();
    function startXrayLook(target) {
        if (nodeRenderer || pointcloudM.xrayLookOptedOut()) return;
        const tier = adaptiveM.selectClientPerformanceTarget({ navigatorRef, windowRef: window });
        if (tier === 'mobile60' || tier === 'mobile30') return;
        pointcloudM.attachXrayLook(target, pointsMaterial, { renderer, scene, camera, signal: lifetimeController.signal,
            hasDepthOccluders: () => denHousings?.hasHousings() === true })
            .then((look) => { if (disposed) look.detach(); else xrayLook = look; })
            .catch((error) => {
                if (error?.name !== 'AbortError') console.warn('[home-3d] x-ray cloud unavailable; classic cloud kept', error);
            });
    }

    const pointsPromise = (async () => {
        const result = await loadPoints();
        if (disposed) {
            result.geometry?.dispose?.();
            return result.points;
        }
        points = result.points;
        nodeRenderer?.adoptPoints(points);
        apartmentRoot.add(points);
        fitNow();
        emit('loaded', { total: result.total });
        startXrayLook(points);
        return points;
    })();

    // expose the in-flight Points object so the fit-at-20% works
    pointsPromise.catch(() => { /* surfaced via UI await */ });

    // ---- render loop with frame governor ----
    let running = false;
    let presenting = false;
    const lightingRenderEvidence = lightingEvidenceM.createLightingRenderEvidence({ renderer, monotonicMs: () => performance.now(),
        isVisible: () => {
            if (!running || disposed || document.hidden || !canvas.isConnected || !canvas.getClientRects().length) return false;
            const rect = canvas.getBoundingClientRect(), style = window.getComputedStyle(canvas);
            return style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
                && rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
        } });
    let rafId = 0;
    let last = performance.now();
    const frameTimes = [];
    const renderTimes = [];
    let statsAt = 0;
    let appliedPerformanceBudgetId = performanceController.getBudget().id;

    function applyPerformanceBudget({ force = false } = {}) {
        const budget = performanceController.getBudget();
        const nextPixelRatio = Math.min(
            window.devicePixelRatio || 1,
            budget.apartmentDprCap,
        );
        if (force || appliedPerformanceBudgetId !== budget.id
            || Math.abs(renderer.getPixelRatio() - nextPixelRatio) > 0.01) {
            renderer.setPixelRatio(nextPixelRatio);
            pointsMaterial.uniforms.uPixelRatio.value = nextPixelRatio;
            appliedPerformanceBudgetId = budget.id;
        }
        return budget;
    }

    /* Decisions and explicit mode/target commits publish synchronously. This
     * keeps the resident Apartment renderer converged even when Cesium supplied
     * the sample that moved the shared ladder. */
    const unsubscribePerformanceBudget = performanceController.subscribe(() => {
        if (!disposed) applyPerformanceBudget();
    });

    function frame(now) {
        if (!running) return;
        rafId = requestAnimationFrame(frame);
        const frameTimeMs = Math.max(0.5, now - last);
        const dt = Math.min(0.1, frameTimeMs / 1000);
        last = now;

        pointsMaterial.uniforms.uTime.value = now / 1000;
        const den = pointsMaterial.uniforms;
        if (denSpotEnabled) {
            const spot = overlay.scanSpotReceiver();
            if (spot) {
                den.uDenSpot.value.set(...spot.origin, spot.level * 1.6 * 1.92);
                den.uDenSpotDir.value.fromArray(spot.direction);
                den.uDenSpotTarget.value.fromArray(spot.target);
            } else den.uDenSpot.value.w = 0;
        }
        rig.update(dt);
        const inCamPose = rig.inCameraPose && rig.inCameraPose();
        apartmentRoot.updateWorldMatrix(true, false);
        cutawayInverse.copy(apartmentRoot.matrixWorld).invert();
        camera.getWorldPosition(cutawayCamera).applyMatrix4(cutawayInverse);
        const cutaway = cutawayM.deriveDollhouseCutaway({
            bounds: lastFitLocalBox,
            roomShell: equipmentCutaway.getShell(),
            cameraLocal: cutawayCamera.toArray(),
            enabled: cutawayEligible && scenePlaceholder?.pointsOnly !== true,
            heldCamera: !!inCamPose,
            live: dollhouseContext.live,
            calibrating: dollhouseContext.calibrating,
        });
        scanCutaway = cutaway;
        if (denSwell?.active) {
            denSwell.update(equipmentCutaway.getReferences());
            if (denSwell.active) airEcho?.update(now, modes.mode === 'splat');
            else stopSwell();
        }
        cutawayMaterialM.updateCutawayUniforms(pointsMaterial.uniforms, cutaway, cutawayInverse);
        modes.setDollhouseCutaway(cutaway, cutawayInverse);
        modes.tickSpark && modes.tickSpark(camera, now / 1000);
        // the EL depth-brightness window tracks the orbit radius so the
        // falloff aesthetic holds at every zoom detent (static 6/30 left the
        // overview pose entirely past the far fade — verified visually)
        const orbitR = rig.currentRadius();
        pointsMaterial.uniforms.uFadeNear.value = orbitR * 0.30;
        pointsMaterial.uniforms.uFadeFar.value = orbitR * 1.55;
        // wall-fade (P8): only at room zoom — the near wall melts away so the
        // interior stays readable; off at overview (dollhouse reads whole)
        if (pointsMaterial.uniforms.uWallNear) {
            pointsMaterial.uniforms.uWallNear.value = !cutawayEligible
                && !dollhouseContext.live && !dollhouseContext.calibrating
                && orbitR < 9.0 ? orbitR * 0.75 : 0.0;
        }
        // point size law (S2): the ceiling shrinks and a depth floor appears
        // as the detents close in, so the closest view is fine grain rather
        // than fat discs. A held camera pose is not on the orbit and keeps the
        // old fixed ceiling.
        if (pointsMaterial.uniforms.uMaxPointPx) {
            const limits = inCamPose
                ? { maxPointPx: pointcloudM.POINT_SIZE_OVERVIEW_MAX_PX, depthFloor: 0 }
                : pointcloudM.pointSizeLimits({
                    orbitRadius: orbitR,
                    overviewRadius: rig.detentRadius(0),
                    closestRadius: rig.detentRadius(rig.detentCount() - 1),
                    pixelRatio: pointsMaterial.uniforms.uPixelRatio.value,
                });
            pointsMaterial.uniforms.uMaxPointPx.value = limits.maxPointPx;
            pointsMaterial.uniforms.uDepthFloor.value = limits.depthFloor;
        }
        if (xrayLook) {
            // the orbit centre, in the apartment frame: the camera looks at it from orbitR away
            camera.getWorldDirection(xrayForward);
            camera.getWorldPosition(xrayTarget).addScaledVector(xrayForward, orbitR).applyMatrix4(cutawayInverse);
            const viewportPx = renderer.getDrawingBufferSize(xrayBuffer).y;
            const css = renderer.getSize(xrayBuffer);
            xrayLook.update({
                viewportPx, cssWidth: denViewFrame?.width ?? css.x, cssHeight: denViewFrame?.height ?? css.y,
                cameraLocal: cutawayCamera.toArray(), targetLocal: xrayTarget.toArray(),
                // the same moments Home's own cutaway stands down: a held camera pose, live view, calibration
                cut: !inCamPose && !dollhouseContext.live && !dollhouseContext.calibrating,
            });
        }
        if (modes.setMeshNearCut) {
            // melt near geometry at room zoom, but NEVER while sitting at a
            // camera's pose (the wall behind the camera must stay solid so the
            // live feed blends into continuous mesh)
            modes.setMeshNearCut(!cutawayEligible && !inCamPose
                && !dollhouseContext.live && !dollhouseContext.calibrating
                && orbitR < 9.0 ? orbitR * 0.55 : 0.0);
        }
        if (inCamPose && pointsMaterial.uniforms.uWallNear) {
            pointsMaterial.uniforms.uWallNear.value = 0.0;
        }
        modes.update(dt);
        overlay.update(dt);
        if (uiLayers.size) {
            const frameInfo = presentationUiLayers.size ? { nowMs: now, deltaSeconds: dt } : undefined;
            for (const layer of uiLayers) {
                try { presentationUiLayers.has(layer) ? layer.update(frameInfo) : layer.update(); }
                catch (_) { retireUiLayer(layer); }
            }
        }
        denHousings?.frame(camera, viewSize.width, viewSize.height);
        denSpotGuide?.frame(camera, viewSize.width, viewSize.height);
        xrayLook?.prepass();
        try {
            presenting = true;
            renderer.render(scene, camera);
            lightingRenderEvidence.afterRender();
        } finally { presenting = false; }

        const renderTimeMs = Math.max(0, performance.now() - now);
        frameTimes.push(frameTimeMs);
        if (frameTimes.length > 120) frameTimes.shift();
        renderTimes.push(renderTimeMs);
        if (renderTimes.length > 120) renderTimes.shift();

        performanceController.recordFrame(frameTimeMs, {
            now,
            active: true,
            samplingSource: performanceSamplingSource,
        });

        if (now - statsAt > 500) {
            statsAt = now;
            const sorted = [...frameTimes].sort((a, b) => a - b);
            const sortedRender = [...renderTimes].sort((a, b) => a - b);
            const p95 = sorted[Math.floor(sorted.length * 0.95)] || 0;
            const fps = 1000 / Math.max(0.5, sorted[Math.floor(sorted.length * 0.5)] || 16.7);
            emit('stats', {
                fps, p95, gpu: gpuName, points: pointTotal,
                pixelRatio: renderer.getPixelRatio(),
                renderP95: sortedRender[Math.floor(sortedRender.length * 0.95)] || 0,
                calls: renderer.info.render.calls,
                tris: renderer.info.render.triangles,
                modeDebug: modes.debugInfo ? modes.debugInfo() : null,
                performance: performanceController.getDiagnostics(),
            });
        }
    }

    const customSources=new Map();
    const engine = {
        scene, camera, renderer, rig, modes, overlay, picking, apartmentRoot,
        holdDenCameraPicture() {
            if (siteId !== 'victoria' || disposed) return null;
            const saved = rig.snapshotPose();
            const original = { ...viewSize, layout: denScanLayout, viewportWidth: innerWidth, viewportHeight: innerHeight };
            denCameraPicture = saved;
            return (restore = false) => {
                if (denCameraPicture !== saved) return;
                if (!restore || disposed) { denCameraPicture = null; return; }
                rig.restorePose(saved);
                // The drawer, renderer ResizeObserver and scene layout commit on separate
                // frames. A fit against the intermediate full-width canvas visibly jumps.
                let stableFrames = 0, remaining = 20;
                const settle = () => {
                    if (disposed || denCameraPicture !== saved) return;
                    const rotated = innerWidth !== original.viewportWidth || innerHeight !== original.viewportHeight;
                    const returned = denScanLayout === original.layout && viewSize.width === original.width && viewSize.height === original.height;
                    stableFrames = returned ? stableFrames + 1 : 0;
                    if (!rotated && stableFrames < 2 && --remaining > 0) { requestAnimationFrame(settle); return; }
                    denCameraPicture = null;
                    if (rotated) layoutChanged();
                };
                requestAnimationFrame(settle);
            };
        },
        setDenScanLayout(active, phone = false) {
            if (disposed || siteId !== 'victoria' || (denScanLayout === active && denPhone === phone)) return;
            denScanLayout = active;
            denPhone = phone;
            rig.setDenScanGestures(active);
            modes.setDenScanPresentation(active);
            syncViewOffset(true);
            layoutChanged();
        },
        setDenScanVirtual(active) {
            if (siteId !== 'victoria' || disposed) return;
            modes.setDenScanVirtual(active);
            const base = pointsMaterial.uniforms.uDenScanBase.value;
            if (active) base.setRGB(...pointcloudM.DEN_VIRTUAL_GRAPHITE);
            else base.setScalar(-1);
        },
        setDenScanInstalled(active, dim = 0, bridgeOnline = false) {
            if (siteId !== 'victoria' || disposed) return;
            overlay.setScanInstalled(active);
            pointsMaterial.uniforms.uDenDim.value = active ? dim : 0;
            denSpotEnabled = active && dim > 0 && bridgeOnline;
            if (!denSpotEnabled) pointsMaterial.uniforms.uDenSpot.value.w = 0;
        },
        setDenScanBulb(index, anchor, level, color) {
            if (siteId !== 'victoria' || disposed || !Number.isInteger(index) || index < 0 || index > 3) return;
            const uniforms = pointsMaterial.uniforms, bulb = uniforms.uDenBulbs.value[index];
            if (!anchor || !Number.isFinite(level) || level <= 0) { bulb.w = 0; return; }
            bulb.set(anchor[0], anchor[1], anchor[2] - .1, level / 100 * .85 * 2.4);
            uniforms.uDenColors.value[index].set(color);
        },
        // A temporary off-axis projection keeps the real room and the selected
        // fixture registered when its editable perimeter would extend off-screen.
        setDenVirtualFrame(id,frame){
            if(disposed || siteId!=='victoria' || (frame&&!denScanLayout))return;
            if(!frame&&virtualEditorFrame?.id!==id)return;
            virtualEditorFrame=frame?{id,...frame}:null;camera.updateProjectionMatrix();
        },
        denVirtualHousingCenter: denHousingM?.el1HousingCenter,
        projectDenVirtualHousing(id) {
            return denHousings?.projected(id,camera,viewSize.width,viewSize.height) || null;
        },
        setDenVirtualHousingInteraction(id,state,ink) {
            if (!disposed) denHousings?.setInteraction(id,state,ink);
        },
        setDenVirtualSpotGuide(id, guide) {
            if (!disposed) denSpotGuide?.set(id, guide);
        },
        setDenVirtualAimPreview(id,direction) {
            const housing=customSources.get(id)?.housing;
            if(!disposed && housing)denHousings.set(id,direction?{...housing,direction}:housing);
        },
        setDenVirtualSource(id,lighting) {
            if(disposed || siteId!=='victoria')return;
            const uniforms=pointsMaterial.uniforms;
            let slot=customSources.get(id);
            if(!lighting){
                denHousings.set(id,null);
                if(!slot)return;
                slot.body.visible=slot.wasVisible;
                uniforms.uDenSources.value[slot.index].w=0;
                customSources.delete(id);uniforms.uDenCustom.value=uniforms.uDenSources.value.some(p=>p.w>0)?1:0;
                return;
            }
            const body=overlay.virtualFixturesGroup?.children.find(node=>node.userData.fixture_id===id);
            if(!body || !Array.isArray(lighting.apertures) || lighting.apertures.length!==8)return;
            if(!slot){
                const indices=new Set([...customSources.values()].map(v=>v.index));
                const index=[0,1,2,3].find(i=>!indices.has(i));if(index===undefined)return;
                slot={index,body,wasVisible:body.visible};customSources.set(id,slot);
            }else if(slot.body!==body){slot.body.visible=slot.wasVisible;slot.body=body;slot.wasVisible=body.visible;}
            body.visible=false; // The dimensioned EL-1 and room pools own this socket in Virtual.
            slot.housing=lighting.housing;
            denHousings.set(id,slot.housing);
            uniforms.uDenSources.value[slot.index].set(...lighting.source,lighting.lighting?1:0);
            uniforms.uDenCustom.value=uniforms.uDenSources.value.some(p=>p.w>0)?1:0;
            lighting.apertures.forEach((output,i)=>{
                const j=slot.index*8+i;
                uniforms.uDenAxes.value[j].set(...output.direction,output.level);
                uniforms.uDenTints.value[j].setRGB(...output.color.map(c=>c/255));
            });
        },
        async createScanPulse(origin, options = {}) {
            if (disposed || siteId!=='victoria' || !points) return null;
            const { swellDocument, sourceId, getSwellContact, reducedMotion, once, onEnd } = options;
            if (!swellDocument || !denSwell || !airEchoModule) return null;
            if (!reducedMotion) {
                if (scanSwellLease) stopSwell();
                if (activateSwell(swellDocument, sourceId, {once, getContact:getSwellContact})) {
                    const lease = {
                        end: () => onEnd?.(),
                        dispose() { if (scanSwellLease === lease) stopSwell(); },
                    };
                    scanSwellLease = lease;
                    return lease;
                }
                return null;
            }
            // Reduced motion keeps the existing static contours, only for a registered source.
            if (!swellMaterial.registeredSwellRegion(swellDocument, contentRevision, equipmentCutaway.getReferences(), sourceId)) return null;
            const {createScanPulse}=await sib('apartment-scan-pulse.mjs');
            if (disposed) return null;
            const lease=createScanPulse({siteId,apartmentRoot,camera,renderer,scanBounds:engine.scanBounds,
                residentScanPoints:()=>points,collision:modes.getCollision(),cutawayUniforms:pointsMaterial.uniforms,
                getCutaway:()=>scanCutaway,cutawayKeep:cutawayM.dollhouseKeep},origin,{
                ...options,onDispose:()=>scanPulses.delete(lease)
            });
            if (lease) scanPulses.add(lease);
            return lease;
        },
        pointsMaterial, pointsPromise,
        denSwellUniforms: swellUniforms,
        denSwellSourceLabel: () => denSwell?.sourceLabel,
        async setDenSwellHover(hovered, document, sourceId) {
            if (scanSwellLease && !disposed) return false;
            if (!hovered || !denSwell || disposed) {
                if (disposed || sourceId === undefined || sourceId === denSwell?.sourceId) stopSwell();
                return false;
            }
            if (sourceId === undefined) sourceId = swellClock.DEN_SWELL_PLATE_ID;
            return activateSwell(document, sourceId);
        },
        requestLightingRenderEvidence(context = {}) {
            return lightingRenderEvidence.request({ ...context,
                isCurrent: () => overlay.virtualFixturesReadback?.().visible === true && context.isCurrent?.() === true,
                isReady: () => overlay.virtualFixturesPresentationActive?.() !== true });
        },
        requestPresentationRenderEvidence(context = {}) {
            return lightingRenderEvidence.request(context);
        },
        isPresentationFrame: () => presenting,
        gpu: gpuName,
        /* 'webgl', or 'webgpu' / 'webgpu-webgl2' behind ?renderer=webgpu. */
        rendererBackend: nodeRenderer ? (nodeRenderer.backend === 'webgpu' ? 'webgpu' : 'webgpu-webgl2') : 'webgl',
        webgpuReadback: () => nodeRenderer ? { backend: nodeRenderer.backend, gpu: nodeRenderer.gpu,
            adapter: nodeRenderer.adapter, lost: nodeRenderer.lostInfo(), ports: nodeRenderer.ports.readback() } : null,
        siteId,
        contentRevision,
        sceneIdentity,
        async mountDenOakMap(options) {
            if (siteId !== 'victoria' || sim || disposed || options.signal.aborted) return null;
            const [map, projection, media] = await Promise.all([sib('den-oak-map.mjs'),
                sib('den-oak-projection.mjs'), sib('../home-den-oak-media.mjs')]);
            if (disposed || options.signal.aborted) return null;
            return map.mountDenOakMap({ ...options, engine, THREE, renderer: projection, openOakRgb: media.openOakRgb });
        },
        async loadEchoVirtualLighting(savedModel) {
            if (siteId !== 'echo' || sim || !pinnedPack?.sceneAvailable || disposed) return null;
            const [source, frame] = await Promise.all([sib('echo-virtual-lighting.mjs'), readSceneFrame()]);
            if (disposed) return null;
            return source.createEchoVirtualLightingDocument({
                pack: pinnedPack, frame, savedModel, digest: window.HomeEquipmentRegistration?.digest,
            });
        },
        getEquipmentCutawayRegistrationStatus: () => equipmentCutaway.status(),
        async prepareDeskTargetSurface(binding) {
            await modes.preload(['mesh']);
            return deskSurfacePicking.reference(binding);
        },
        deskTargetSurfaceReference(binding) { return deskSurfacePicking.reference(binding); },
        deskTargetSurfaceHit(clientX, clientY, binding) {
            return deskSurfacePicking.surfaceHit(clientX, clientY, binding);
        },
        pickEchoSpotlightBeam(clientX, clientY) {
            if (siteId !== 'echo' || modes.mode !== 'mesh' || !litWanted || litMode !== 'mesh') return null;
            const volumes = overlay.virtualFixtureBeamPickObjects();
            if (!volumes.length) return null;
            const intervals = new Map();
            for (const hit of picking.pick(volumes, clientX, clientY, { doubleSided: true })) {
                if (!intervals.has(hit.object)) intervals.set(hit.object, []);
                intervals.get(hit.object).push(hit.distance);
            }
            if (!intervals.size) return null;

            // Use the rendered mesh and the same near and cutaway filters as
            // the depth pass. The aim target still uses the registered proxy.
            const mesh = modes.getMesh();
            const near = Math.max(camera.near, modes.getMeshNearCut());
            const policy = modes.debugInfo?.().dollhouseCutaway;
            const point = new THREE.Vector3();
            const blocker = mesh?.visible && picking.pick([mesh], clientX, clientY).find(hit => {
                if (-point.copy(hit.point).applyMatrix4(camera.matrixWorldInverse).z < near) return false;
                return cutawayM.dollhouseKeep(apartmentRoot.worldToLocal(point.copy(hit.point)).toArray(), policy) >= .5;
            });
            const opaqueDistance = blocker ? blocker.distance : Infinity;
            let distance = Infinity, id = null;
            for (const [volume, hits] of intervals) {
                const candidate = overlay.visibleSpotlightBeamDistance(volume, picking.raycaster.ray, hits, opaqueDistance);
                if (candidate < distance) { distance = candidate; id = volume.userData.fixture_id; }
            }
            return id;
        },
        /* Under the dollhouse cut-away the viewer looks down into the room, so
         * a tap on visible floor must not land on the collision ceiling above
         * it, and hairline floor cracks must not read as "no surface"
         * (picking.cutawayPickFilters). Without the cut-away the pick is
         * exactly the first accepted hit, as before. */
        scanBounds() {
            return lastFitLocalBox && { min: lastFitLocalBox.min.slice(), max: lastFitLocalBox.max.slice() };
        },
        displaySurfaceHit(clientX, clientY) {
            const collision = modes.getCollision?.();
            if (!collision) return null;
            const policy = modes.debugInfo?.().dollhouseCutaway;
            const acceptPoint = point => cutawayM.dollhouseKeep(point, policy) > .05;
            const filters = policy?.enabled ? collisionCutawayFilters(collision) : null;
            if (!filters) return picking.surfaceHit(apartmentRoot, [collision], clientX, clientY, { acceptPoint });
            return picking.surfaceHitUnderCutaway(apartmentRoot, [collision], clientX, clientY, {
                acceptPoint, rejectHit: filters.rejectHit, floorGap: filters.floorGap,
            });
        },
        /* The aim chip's ray from a light to an aim point (picking.beamPath),
         * against the same collision proxy as displaySurfaceHit. Cut-away
         * walls still block here: the dollhouse cutaway is a camera
         * presentation and never changes world occlusion. Apartment-local
         * Z-up metres in and out; null without a collision proxy. */
        beamPath(originValue, pointValue, { toleranceM } = {}) {
            const collision = modes.getCollision?.();
            if (!collision) return null;
            try { return picking.beamPath(apartmentRoot, [collision], originValue, pointValue, { toleranceM }); }
            catch (_) { return null; }
        },
        /* `traceBeam` for the W2 aim presentation: { point_m, name, ... } of
         * the first blocker, or null when the way is clear. */
        traceBeam(originValue, pointValue) {
            return pickingM.aimChipBlocker(engine.beamPath(originValue, pointValue));
        },
        /* Lighting (lit-view.mjs, lit-receivers.mjs): every view relit with
         * simulated light from the virtual fixtures, disclosed as simulated,
         * not photometric and with assumed output. setLit(on) turns Lighting
         * on or off for the room; it follows view changes. Emits 'lit' with
         * the state ({ active, wanted, receiversRefused, ... }) on every
         * change, including a declared reduced quality. */
        setLit(on) { litWanted = !!on; return applyLit(); },
        litState() { return litSnapshot(); },
        /* Whether Lighting can relight a view: Mesh always; Photo and Cloud
         * unless this is the node renderer's WebGL2 backend (no compute). */
        litAvailableIn(mode) { return mode === 'mesh' || ((mode === 'splat' || mode === 'points') && litReceiversPossible()); },
        /* L4 proofs: the relit receivers as the GPU wrote them beside the CPU twin. */
        litReceiversReadback(n) { return litReceivers ? litReceivers.readback(n) : Promise.resolve(null); },
        litReceiversBenchmark(iterations) { return litReceivers ? litReceivers.benchmark(iterations) : Promise.resolve(null); },
        /* L2: the view operator ('agx', Reinhard as the fallback) or a
         * comparison view ('neutral', 'linear') without the presentation
         * effects, on both renderers (lit-frame.mjs's display pass). */
        setLitTone(operator) {
            if (!litView?.state().active) return litSnapshot();
            litView.setTone(operator);
            return emitLit();
        },
        /* The look for every view: 'camera' (the default) or L2's 'eye'. */
        setLitLook(look) {
            if (!litView) return litSnapshot();
            litView.setLook(look);
            return emitLit();
        },
        /* L2: the lit content's scene-referred luminance in cd/m², modeled
         * from assumed output, for calibration: no look, glare, noise or
         * fixture faces. */
        litLinearReadback(options) { return litView?.state().active ? litView.readLinear(options) : Promise.resolve(null); },
        /* Proofs: an authored HDR frame through the real bloom and display
         * passes (for the CPU twins), and the cost of those passes. */
        litFrameProof(image, width, height, params) { return litView?.state().active ? litView.proofFrame(image, width, height, params) : Promise.resolve(null); },
        litFrameTime(batch) { return litView?.state().active ? litView.timeFrame(batch) : Promise.resolve(null); },
        async createUiOverlayLayer(options = {}) {
            const { host, isCurrent, signal: layerSignal, onPresentationFrame, onPresentationDispose } = options || {};
            if (typeof isCurrent !== 'function' || typeof layerSignal?.aborted !== 'boolean'
                || typeof layerSignal.addEventListener !== 'function'
                || typeof layerSignal.removeEventListener !== 'function'
                || onPresentationFrame !== undefined && typeof onPresentationFrame !== 'function'
                || onPresentationDispose !== undefined && typeof onPresentationDispose !== 'function') return null;
            const presentation = typeof onPresentationFrame === 'function';
            const presentationLifetime = presentationRevision;
            const identityKeys = Object.keys(sceneIdentity);
            const ownerCurrent = () => {
                try {
                    if (disposed || disposing || presentation && (!running || presentationLifetime !== presentationRevision)
                        || lifetimeController.signal.aborted || layerSignal.aborted
                        || window.HomeLiveSceneShadow?.active || !host?.isConnected
                        || picking.getHost() !== host || !host.contains?.(canvas)
                        || engine.siteId !== siteId || engine.contentRevision !== contentRevision
                        || identityKeys.some(key => engine.sceneIdentity?.[key] !== sceneIdentity[key])) return false;
                    const selectedSite = window.HomeSpatialViewport?.getSelectedSiteId?.();
                    if (selectedSite && selectedSite !== siteId) return false;
                    if (contentRevision != null) {
                        const manifest = window.HomeContentPacks?.get?.(siteId)?.manifest;
                        const registrationVersion = manifest?.registrationVersion
                            ?? window.HomeSpatialViewport?.getSite?.(siteId)?.sceneRegistration?.version ?? null;
                        if (manifest?.revision !== contentRevision
                            || registrationVersion !== sceneIdentity.registrationVersion
                            || (manifest.assets?.['frame.json']?.sha256 ?? null) !== sceneIdentity.frameDigest
                            || (manifest.assets?.['collision.glb']?.sha256 ?? null) !== uiCollisionDigest) return false;
                    } else {
                        const version = window.HomeSpatialViewport?.getSite?.(siteId)?.sceneRegistration?.version ?? null;
                        if (version !== sceneIdentity.registrationVersion) return false;
                    }
                    return true;
                } catch (_) { return false; }
            };
            const current = () => {
                try { return ownerCurrent() && isCurrent() === true && ownerCurrent(); }
                catch (_) { return false; }
            };
            if (!current()) return null;
            let layer = null, retired = false;
            try {
                const module = await sib('apartment-ui-overlay-bridge.mjs');
                if (!current()) return null;
                layer = module.createApartmentUiOverlayLayer({
                    THREE, camera, apartmentRoot, overlayRoot: overlay.overlayRoot, host,
                    projectWorld: point => picking.projectToScreen(point),
                    pickSurface: (x, y) => engine.displaySurfaceHit(x, y),
                    isCurrent: current, signal: layerSignal, onPresentationFrame, onPresentationDispose,
                    onDispose: () => { retired = true; uiLayers.delete(layer); presentationUiLayers.delete(layer); },
                });
                if (!layer || typeof layer.update !== 'function' || typeof layer.dispose !== 'function') return null;
                if (retired || !current()) { retireUiLayer(layer); return null; }
                uiLayers.add(layer);
                if (presentation) presentationUiLayers.add(layer);
                return layer;
            } catch (_) {
                if (layer) retireUiLayer(layer);
                return null;
            }
        },
        performanceController,
        /* The disclosed placeholder this interior declares, or null for a
         * scan. The host shows "<home> · scan pending" and offers points only
         * while it is set; the promise settles once frame.json has been read. */
        scenePlaceholderPromise,
        get scenePlaceholder() { return scenePlaceholder; },
        async captureFrame({ scale = 0.25, signal } = {}) {
            if (nodeRenderer) {
                if (disposed || signal?.aborted || nodeRenderer.isLost()) return null;
                await pointsPromise;
                if (disposed || signal?.aborted || nodeRenderer.isLost()) return null;
                // The same per-frame splat work as frame(): sort for this camera.
                modes.tickSplat?.(camera, performance.now() / 1000);
                // The node renderer queues its draw before awaiting the readback.
                const frame = await captureWithoutLiveBody(() => nodeRenderer.capture({ scene, camera, scale, signal }));
                return disposed || signal?.aborted ? null : frame;
            }
            if (disposed || signal?.aborted || renderer.getContext().isContextLost()) return null;
            await pointsPromise;
            /* Before the render: the render and the read must share a task.
             * Loaded with the engine, so this is already settled. */
            const [readbackM, coreM] = await captureReadbackModules;
            if (disposed || signal?.aborted || renderer.getContext().isContextLost()) return null;
            // Render and copy in one task: the default framebuffer need not be
            // preserved between frames. This does not advance the camera clock.
            modes.tickSpark?.(camera, performance.now() / 1000);
            captureWithoutLiveBody(() => {
                xrayLook?.prepass();
                renderer.render(scene, camera);
            });
            const source = renderer.domElement;
            const width = Math.max(1, Math.round(source.width * Math.min(1, Math.max(0.01, scale))));
            const height = Math.max(1, Math.round(source.height * Math.min(1, Math.max(0.01, scale))));
            /*
             * Read it back without waiting on the GPU.
             *
             * drawImage + getImageData below is a synchronous readback: the
             * main thread stalls until the GPU has finished everything queued
             * before it. At the outward commit that queue holds the world's
             * first frame, and the wait measured 34-41 ms inside the handoff
             * prime, with the Apartment frozen. The PBO + fence path queues the
             * copy now and collects it on a later frame (the world surface
             * already captures this way). This canvas is multisampled: the
             * helper resolves it at full size and scales it on the GPU, so only
             * the compositor-sized capture crosses to the CPU. The CPU
             * reduction below runs only if the GPU refused the scale and the
             * full-size copy came back instead.
             */
            const gl = renderer.getContext();
            const readback = readbackM?.beginAsyncPixelPackReadback?.({
                gl,
                width: gl.drawingBufferWidth,
                height: gl.drawingBufferHeight,
                targetWidth: Math.min(width, gl.drawingBufferWidth),
                targetHeight: Math.min(height, gl.drawingBufferHeight),
            }) ?? null;
            if (readback && coreM?.downsampleRgbaFrame) {
                const cancel = () => readback.cancel();
                signal?.addEventListener?.('abort', cancel, { once: true });
                try {
                    const frame = await readback.promise;
                    if (!frame || disposed || signal?.aborted) return null;
                    const pixels = frame.width === width && frame.height === height
                        ? frame.pixels
                        : coreM.downsampleRgbaFrame(frame.pixels, frame.width, frame.height, width, height);
                    // GL rows run bottom-up; the compositor flips on bottomUp.
                    return { width, height, bottomUp: true, pixels };
                } catch (_) {
                    return null;
                } finally {
                    signal?.removeEventListener?.('abort', cancel);
                }
            }
            readback?.cancel?.();
            const copy = source.ownerDocument.createElement('canvas');
            copy.width = width;
            copy.height = height;
            const context = copy.getContext('2d', { willReadFrequently: true });
            if (!context) return null;
            try {
                context.fillStyle = '#000';
                context.fillRect(0, 0, width, height);
                context.drawImage(source, 0, 0, width, height);
                return { width, height, bottomUp: false, pixels: context.getImageData(0, 0, width, height).data };
            } catch (_) { return null; }
            finally { copy.width = copy.height = 1; }
        },
        on(type, cb_) {
            if (disposed) return () => {};
            // returns an unsubscribe — the view remounts against the resident
            // engine, so un-removable listeners pile up stale setState closures
            const h = (e) => cb_(e.detail);
            emitter.addEventListener(type, h);
            return () => emitter.removeEventListener(type, h);
        },
        setRunning(v) {
            if (disposed || disposing && v) return false;
            if (v === running) return;
            running = v;
            if (!v) stopSwell();
            if (v) {
                performanceController.setSamplingSourceActive(
                    performanceSamplingSource,
                    true,
                    { priority: 20, now: performance.now() },
                );
                applyPerformanceBudget({ force: true });
                last = performance.now();
                rafId = requestAnimationFrame(frame);
            } else {
                presentationRevision++;
                cancelAnimationFrame(rafId);
                performanceController.setSamplingSourceActive(
                    performanceSamplingSource,
                    false,
                    { now: performance.now() },
                );
                for (const layer of presentationUiLayers) retireUiLayer(layer);
            }
            emit('running', { running: !!running });
        },
        setSize(w, h) {
            renderer.setSize(w, h, false);
            viewSize = { width: Math.max(1, Number(w) || 1), height: Math.max(1, Number(h) || 1) };
            syncViewOffset(true);
            pointsMaterial.uniforms.uPixelRatio.value = renderer.getPixelRatio();
            layoutChanged();
        },
        /* Chrome over the canvas, in CSS pixels from each edge (see
         * syncViewOffset). Returns the insets in effect. */
        setViewInsets(insets = NO_INSETS) {
            const next = normalizedInsets(insets, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
            if (next.top === viewInsets.top && next.right === viewInsets.right
                && next.bottom === viewInsets.bottom && next.left === viewInsets.left) return effectiveInsets();
            viewInsets = Object.freeze(next);
            syncViewOffset(true);
            layoutChanged();
            return effectiveInsets();
        },
        viewInsets() { return effectiveInsets(); },
        attachInput(el, options = {}) { return rigM.attachInput(el, rig, options); },
        async createApartmentBoundaryMomentum(options = {}) {
            const module = await sib('apartment-boundary-momentum.mjs');
            let state = module.createBoundaryMomentumState(options);
            return Object.freeze({
                dispatch(action) {
                    const result = module.reduceBoundaryMomentum(state, action);
                    state = result.state;
                    return result;
                },
                snapshot() { return state; },
                rigOvershoot(hostWidthPx) {
                    return module.boundaryRigOvershoot(state.progress, {
                        hostWidthPx,
                        maxOvershoot: rig.maxOvershoot?.() ?? 0.25,
                    });
                },
            });
        },
        async createSpatialViewportCoordinator(options) {
            const module = await sib('spatial-viewport-coordinator.js');
            return module.createSpatialViewportCoordinator(options);
        },
        async createWorldSurface(options = {}) {
            const module = await sib('world-surface.js');
            return module.createWorldSurface({
                ...options,
                performanceController,
            });
        },
        async createWorldEntryPrewarm(options) {
            const module = await sib('world-entry-prewarm.mjs');
            return module.createWorldEntryPrewarm(options);
        },
        async apartmentSemanticNavigation(model, states, currentDeviceId = null) {
            const module = await sib('apartment-semantic-navigation.mjs');
            const navigation = module.buildApartmentSemanticNavigation(model, states);
            return Object.freeze({
                ...navigation,
                statusText: module.apartmentDeviceStatusText(
                    navigation.devices,
                    currentDeviceId,
                ),
            });
        },
        /* home-apartment.jsx is a Babel-transformed classic script with no ESM
         * imports of its own, so this factory is the only route it has across
         * the module boundary — the same one createWorldSurface provides. It
         * also means the host cannot reach handoff-timeline.mjs directly, which
         * is why the compositor owns all timeline consumption. */
        /*
         * The world pose the Apartment camera is currently looking from.
         *
         * This is the commitment that orientation is PRESERVED, not chosen. The
         * world opens facing the way the Apartment was facing, derived live from
         * the camera's own basis vectors, so a user who rotated the scene before
         * zooming out arrives looking the same way. Without it the world arrives
         * at whatever the band preset says -- a near top-down parcel view that
         * has nothing to do with where the user was standing.
         *
         * The pivot is excluded on purpose. Two orthogonal hover rotations of
         * PIVOT_MAX compose to 0.81 degrees and induce up to 0.5 degrees of roll
         * at high elevation, which sits exactly on the continuity budget; the
         * pre-pivot basis makes roll exactly zero and the round trip exact.
         */
        async apartmentWorldPose({ localXAxisAzimuthDeg = 0, verticalFovDeg = null } = {}) {
            const basis = rig.cameraBasisApartmentLocal?.(apartmentRoot, { includePivot: false });
            if (!basis) return null;
            const registration = await sib('scene-registration.mjs');
            const pose = registration.apartmentCameraBasisToWorldPose({
                localXAxisAzimuthDeg,
                forwardLocal: basis.forwardLocal,
                upLocal: basis.upLocal,
                verticalFovDeg: Number.isFinite(verticalFovDeg) ? verticalFovDeg : basis.verticalFovDeg,
            });
            // The Apartment's own orbit radius travels with the pose so a caller
            // can decide whether to preserve it or open at the parcel range.
            return pose ? { ...pose, apartmentRangeM: basis.rangeM } : null;
        },
        /* home-apartment.jsx is a classic script with no ESM imports, so the
         * option presets can only reach it through here. */
        async worldViewOptions(selection) {
            const module = await sib('world-view-options.mjs');
            return {
                groups: module.OPTION_GROUPS,
                defaults: module.DEFAULT_SELECTION,
                resolved: module.resolveSelection(selection),
                key: module.selectionKey(selection),
            };
        },
        /*
         * Byte accounting for provider traffic, installed on demand.
         *
         * Its own module because the world surface is barred from touching the
         * network at all -- see provider-traffic.mjs for why the obvious answer,
         * the Resource Timing API, cannot supply this number.
         */
        async installProviderTrafficProbe(win) {
            const module = await sib('provider-traffic.mjs');
            return module.installProviderTrafficProbe(win ?? window);
        },
        async createHandoffCompositor(options) {
            const module = await sib('handoff-compositor.js');
            return module.createHandoffCompositor(options);
        },
        async handoffCompositorModule() {
            return sib('handoff-compositor.js');
        },
        setPerformanceMode(mode) {
            performanceController.setMode(mode, { now: performance.now() });
            applyPerformanceBudget({ force: true });
            return performanceController.getDiagnostics();
        },
        setPerformanceTarget(target) {
            performanceController.setTarget(target, { now: performance.now() });
            applyPerformanceBudget({ force: true });
            return performanceController.getDiagnostics();
        },
        performanceBudget() {
            return performanceController.getBudget();
        },
        performanceDiagnostics() {
            return performanceController.getDiagnostics();
        },
        refit(options = {}) { fitNow(options); },
        debugFit() { return projectedFitBounds(); },
        setDollhouseContext({ live = false, calibrating = false } = {}) {
            dollhouseContext = { live: !!live, calibrating: !!calibrating };
        },

        setCameraProjectionFrame(device, frame) {
            if (!rig.inCameraPose() || !frame) return;
            const intrinsics = device.camera?.intrinsics;
            const projection = projectionFromIntrinsics(intrinsics, 1, frame);
            if (projection) rig.updatePoseProjection(projection, fovFromIntrinsics(intrinsics, 1, frame));
        },
        /* Fly to a camera device's pose. Calibrated extrinsics (P4) when
         * present; else the manual pose (device pos + yaw, slight downward
         * pitch) — honest 'not calibrated' approximation. */
        flyToDevice(device, { dur = 900, fovScale = 1, projectionFrame = null } = {}) {
            apartmentRoot.updateMatrixWorld(true);
            const ex = device.camera && device.camera.extrinsics;
            const intr = device.camera && device.camera.intrinsics;
            const calibratedCenter = Array.isArray(ex?.C) && ex.C.length >= 3;
            const pos = calibratedCenter
                ? new THREE.Vector3(+ex.C[0], +ex.C[1], +ex.C[2])
                : new THREE.Vector3(device.pos[0], device.pos[1], device.pos[2] ?? 1.6);
            const worldPos = apartmentRoot.localToWorld(pos.clone());
            let worldQuat, fov, projection = null;
            if (ex && ex.q_wxyz && calibratedCenter) {
                // q_wxyz is WORLD->CAMERA (OpenCV); a three camera needs
                // CAMERA->WORLD = conjugate. Then OpenCV cam axes (+Z fwd,
                // +Y down) -> three (-Z fwd, +Y up) via Rx(180) = diag(1,-1,-1).
                const q = new THREE.Quaternion(
                    ex.q_wxyz[1], ex.q_wxyz[2], ex.q_wxyz[3], ex.q_wxyz[0]).conjugate();
                const flip = new THREE.Quaternion().setFromRotationMatrix(
                    new THREE.Matrix4().makeScale(1, -1, -1));
                const rootQ = new THREE.Quaternion();
                apartmentRoot.getWorldQuaternion(rootQ);
                worldQuat = rootQ.multiply(q).multiply(flip);
                fov = fovFromIntrinsics(intr, fovScale, projectionFrame) || 70;
                projection = projectionFromIntrinsics(intr, fovScale, projectionFrame);
            } else {
                // manual pose: look along yaw (apartment frame), pitched down 18°
                const yaw = device.yaw_rad || 0;
                const lookLocal = new THREE.Vector3(
                    pos.x + Math.cos(yaw) * 2, pos.y + Math.sin(yaw) * 2, (pos.z ?? 1.6) - 0.65);
                const lookWorld = apartmentRoot.localToWorld(lookLocal);
                const m = new THREE.Matrix4().lookAt(worldPos, lookWorld, camera.up);
                worldQuat = new THREE.Quaternion().setFromRotationMatrix(m);
                fov = 70;
            }
            if (fovScale !== 1 && !projection) {
                // widen so the central (1/fovScale) band of the viewport spans
                // exactly the camera's true fov -> a centered live feed at that
                // fraction continues seamlessly into the surrounding mesh
                fov = THREE.MathUtils.radToDeg(
                    2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) * fovScale));
            }
            rig.flyToPose({ position: worldPos, quaternion: worldQuat, fov, dur, projection });
        },
        dispose() {
            if (disposed || disposing) return false;
            disposing = true;
            engine.setRunning(false);
            disposed = true;
            denHousings?.dispose();
            denSpotGuide?.dispose();
            for (const pulse of scanPulses) pulse.dispose();
            lightingRenderEvidence.dispose();
            // its light target is not in the scene graph the sweep below disposes
            try { xrayLook?.detach(); } catch (_) { /* the sweep still runs */ }
            xrayLook = null;
            for (const layer of uiLayers) retireUiLayer(layer);
            stopSwell();
            airEcho?.dispose();
            equipmentCutaway.dispose();
            unsubscribePerformanceBudget();
            signal?.removeEventListener?.('abort', onExternalAbort);
            modes.dispose();
            lifetimeController.abort();
            overlay.dispose?.();
            canvas.removeEventListener('webglcontextlost', onApartmentContextLost);
            canvas.removeEventListener('webglcontextrestored', onApartmentContextRestored);
            /* Terminal disposal is intentionally stronger than the ordinary
             * Apartment close, which only suspends this resident renderer.
             * Explicitly release Spark workers/buffers when present, then all
             * ordinary three geometry/material/texture resources. Sets keep
             * shared marker geometry and atlases from being disposed twice. */
            const custom = new Set();
            const geometries = new Set();
            const materials = new Set();
            const textures = new Set();
            materials.add(pointsMaterial);
            scene.traverse((node) => {
                if (node !== scene && typeof node.dispose === 'function') custom.add(node);
                if (node.geometry?.dispose) geometries.add(node.geometry);
                const list = Array.isArray(node.material) ? node.material : [node.material];
                for (const material of list) {
                    if (!material) continue;
                    materials.add(material);
                    for (const value of Object.values(material)) {
                        if (value?.isTexture && value.dispose) textures.add(value);
                    }
                }
            });
            const safelyDispose = (resource) => {
                try { resource.dispose(); } catch (_) { /* terminal cleanup */ }
            };
            for (const resource of custom) safelyDispose(resource);
            for (const texture of textures) safelyDispose(texture);
            for (const material of materials) safelyDispose(material);
            for (const geometry of geometries) safelyDispose(geometry);
            renderer.dispose();
            /* renderer.dispose() clears three's caches but deliberately keeps
             * the browser context. A terminal engine teardown must return that
             * scarce WebGL slot immediately rather than waiting for GC. */
            renderer.forceContextLoss?.();
            return true;
        },
    };
    const onExternalAbort = () => engine.dispose();
    signal?.addEventListener?.('abort', onExternalAbort, { once: true });
    if (signal?.aborted) engine.dispose();
    return engine;
}
