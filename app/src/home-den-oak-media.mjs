/* Display-only RGB from the Den camera panel's authenticated MediaSource reader.
 * The video and the calibrated RGB preview are two outputs of the same camera.
 * Their crop correspondence is measured on the installation and stored privately. */
const WIDTH = 640, HEIGHT = 360;
const DEFAULT_SIZE = [WIDTH, HEIGHT];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const finiteArray = (value, count) => Array.isArray(value) && value.length === count && value.every(Number.isFinite);

export function validatedOakMediaProfile(geometry) {
    const q = geometry?.media_qualification;
    if (q?.schema !== 'home-den-oak-rgb-media-1' || q.site_id !== 'victoria' || q.camera_id !== 'den'
        || q.optical_frame !== 'CAM_A_RGB' || q.operation !== 'cameras.video' || q.method !== 'registered_rgb_static_landmarks'
        || !same(q.output_size, DEFAULT_SIZE) || !same(q.output_size, geometry.stream_size_px)
        || !finiteArray(q.source_size, 2) || !q.source_size.every(n => Number.isInteger(n) && n > 0 && n <= 8192)
        || !q.scan_revision || q.scan_revision !== geometry.metadata?.scan_revision
        || !q.transform_id || q.transform_id !== geometry.registration?.id
        || !/^[0-9a-f]{64}$/.test(q.calibration_sha256) || q.calibration_sha256 !== geometry.metadata?.depth_calibration_sha256
        || !Array.isArray(q.K) || q.K.length !== 3 || !q.K.every(row => finiteArray(row, 3))
        || !(q.K[0][0] > 0 && q.K[1][1] > 0) || !same(q.K, geometry.calibration?.K)
        || !finiteArray(q.distortion, 8) || !same(q.distortion, geometry.calibration?.distortion)
        || !Array.isArray(q.resized_to_rgb) || q.resized_to_rgb.length !== 2 || !q.resized_to_rgb.every(row => finiteArray(row, 3))
        || !Number.isFinite(q.check?.independent_p95_px) || q.check.independent_p95_px < 0
        || q.check.independent_p95_px >= 1.35 || !(q.check.inliers >= 60 && q.check.grid_4x3_cells >= 9)) return null;
    const [[a, b, tx], [c, d, ty]] = q.resized_to_rgb;
    if (!(a * d - b * c > 0)) return null;
    // Qualification fitted pixel centres (the first is 0,0); canvas transforms pixel edges.
    return { width: q.source_size[0], height: q.source_size[1],
        transform: [a, c, b, d, tx + (1 - a - b) * .5, ty + (1 - c - d) * .5] };
}

export function openOakRgb({ calibration, signal, onFrame, onStatus, env = globalThis }) {
    const profile = validatedOakMediaProfile(calibration);
    const document = env.document;
    let owner = null, video = null, canvas = null, context = null, timer = null, closed = false;
    let generation = null, sourceUrl = null, displayedFrame = null, lastNewFrameAt = null, sequence = 0, hasFrame = false;
    let previousState = null, previousReason = null, receiving = false;

    function status(state, reason) {
        if (previousState === state && previousReason === reason) return;
        previousState = state; previousReason = reason;
        onStatus?.({ state, reason });
    }
    function clearFrame() {
        if (hasFrame) {
            context.resetTransform();
            context.clearRect(0, 0, WIDTH, HEIGHT);
            hasFrame = false;
            onFrame?.(null);
        }
    }
    function resetSource() {
        generation = sourceUrl = displayedFrame = lastNewFrameAt = null;
        receiving = false;
        clearFrame();
    }
    function buffering(reason) {
        if (hasFrame && env.performance.now() - lastNewFrameAt < 4000) {
            status('buffering', reason);
        } else {
            clearFrame();
            status('unavailable', reason);
        }
    }
    function presentedFrames() {
        const quality = video?.getVideoPlaybackQuality?.();
        return quality && quality.totalVideoFrames - quality.droppedVideoFrames;
    }
    function update(value) {
        if (closed) return;
        const scoped = value?.schema === 'home-apartment-camera-view-1' && value.siteId === 'victoria' && value.cameraId === 'den'
            && value.rawCamera === true && value.recordingStarted === false && value.mode === 'video'
            && value.video?.timestamp_semantics === 'remux_receipt_only' && /^[a-f0-9]{32}$/.test(value.video.generation);
        if (scoped && value.status === 'unavailable' && ['apartment_camera_media_stale','apartment_camera_catching_up'].includes(value.reason)
            && value.video.status === 'buffering' && generation === value.video.generation && sourceUrl === video?.src) {
            receiving = false;
            buffering('rgb_receipt_stale');
            return;
        }
        if (!scoped || value.status !== 'live' || value.video.status !== 'receiving') {
            resetSource();
            status(value?.status === 'connecting' ? 'connecting' : 'unavailable',
                value?.reason || (value?.mode === 'preview' && value.status === 'live' ? 'rgb_source_unqualified' : 'rgb_waiting'));
            return;
        }
        if (generation !== value.video.generation || sourceUrl !== video?.src) {
            resetSource(); generation = value.video.generation; sourceUrl = video?.src;
            // A shared decoder may already have a picture. Wait for it to advance so a
            // paused stream or the final frame of an earlier generation cannot look fresh.
            displayedFrame = presentedFrames();
            status('connecting', 'rgb_waiting_for_frame');
        } else if (!receiving) displayedFrame = presentedFrames();
        receiving = true;
    }
    function sample() {
        if (closed || document.hidden || !generation) return;
        const now = env.performance.now();
        if (!sourceUrl || video.src !== sourceUrl || video.currentSrc !== sourceUrl) { clearFrame(); return; }
        if (video.readyState >= 2 && (video.videoWidth !== profile.width || video.videoHeight !== profile.height)) {
            clearFrame(); status('unavailable', 'rgb_source_geometry_changed'); return;
        }
        if (!receiving) { buffering('rgb_receipt_stale'); return; }
        const frame = presentedFrames();
        if (video.readyState < 2 || video.seeking || video.paused || !(Number.isSafeInteger(frame) && frame > 0) || frame === displayedFrame) {
            if (lastNewFrameAt !== null && now - lastNewFrameAt > 1500) buffering('rgb_frame_stale');
            return;
        }
        try {
            context.resetTransform(); context.clearRect(0, 0, WIDTH, HEIGHT);
            context.setTransform(...profile.transform);
            context.drawImage(video, 0, 0, WIDTH, HEIGHT);
        } catch {
            clearFrame(); status('unavailable', 'rgb_frame_unavailable'); return;
        }
        lastNewFrameAt = now; displayedFrame = frame; hasFrame = true;
        onFrame?.({ image: canvas, width: WIDTH, height: HEIGHT, sequence: ++sequence,
            mediaTime: video.currentTime, generation, receivedAtMs: now, captureTimeKnown: false, source: 'rgb' });
        status('live', 'rgb_display_receipt');
    }
    function visibility() { if (document.hidden) dispose(); }
    function dispose() {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', dispose);
        document?.removeEventListener('visibilitychange', visibility);
        env.removeEventListener?.('pagehide', dispose);
        env.removeEventListener?.('home:logout', dispose);
        if (timer !== null) env.clearInterval(timer);
        resetSource(); owner?.destroy();
        owner = null;
        if (canvas) { canvas.width = 0; canvas.height = 0; }
        status('closed', 'rgb_closed');
    }
    if (signal?.aborted || document?.hidden) { dispose(); return { dispose }; }
    if (!profile || !env.HomeApartmentCameraSource?.create) {
        status('unavailable', !profile ? 'rgb_crop_unverified' : 'rgb_source_unavailable');
        return { dispose };
    }
    try {
        canvas = document.createElement('canvas'); canvas.width = WIDTH; canvas.height = HEIGHT;
        context = canvas.getContext('2d');
        if (!context) throw Error('rgb_decoder_unavailable');
        signal?.addEventListener('abort', dispose, { once: true });
        document.addEventListener('visibilitychange', visibility);
        env.addEventListener?.('pagehide', dispose, { once: true });
        env.addEventListener?.('home:logout', dispose, { once: true });
        status('connecting', 'rgb_connecting');
        const source = env.HomeApartmentCameraSource;
        if (source.acquireVideo) {
            owner = source.acquireVideo({ siteId: 'victoria', cameraId: 'den', env, source });
            video = owner.video;
            owner.subscribe(update);
        } else {
            video = document.createElement('video'); video.muted = true; video.playsInline = true; video.autoplay = true;
            owner = source.create({ siteId: 'victoria', cameraId: 'den', env, onUpdate: update });
            owner.attachVideo(video); owner.start();
        }
        if (typeof video.getVideoPlaybackQuality !== 'function') throw Error('rgb_decoder_unavailable');
        timer = env.setInterval(sample, 100);
    } catch {
        dispose(); status('unavailable', 'rgb_decoder_unavailable');
    }
    return { dispose };
}
