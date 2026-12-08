// The live body's label rules (app/src/home-3d/apartment-body-annotation-model.mjs): what the caption says, when it
// changes, and how the head direction is steadied.
//   node --test tools/test-apartment-body-annotation-model.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const M = await import(pathToFileURL(path.join(ROOT, 'app/src/home-3d/apartment-body-annotation-model.mjs')).href);
const { createBodyAnnotationState, createFacingFilter, captionLines, cardRows, detailFor, formatDuration } = M;

test('the measured Someone anchor stays with the same visible surface through changing shoulder support', () => {
    const anchor = M.createMeasuredCaptionAnchor();
    // First four measured surface centroids of the retained Victoria desk clip, in metres.
    const samples = [[0,5.042,3.986,.829],[.548,5.034,3.986,.816],[1.111,5.044,3.982,.825],[2.005,5.041,3.980,.821]];
    function frame(t, xyz, shoulder = null, id = 'desk', scope = 'one') {
        return {measurementScope:scope, trackId:id, captureTs:100+t, centroid:xyz, torso:{shoulder}};
    }
    const initial = samples[0].slice(1);
    for (const [i,[t,...xyz]] of samples.entries()) {
        const shoulder = i % 2 === 0 ? [4.99,3.92,.87] : null;
        assert.deepEqual(anchor(frame(t,xyz,shoulder)), initial);
    }
    const here = frame(2.005, samples[3].slice(1));
    assert.deepEqual(anchor(here, null, true), initial);
    const far = [1.062,.213,.8];
    const siteAt = (t, xyz) => ({at:100+t, xy:xyz.slice(0,2)});
    for (const t of [2.2,2.5]) assert.equal(anchor(frame(t,far),siteAt(t,far)), null, 'agreement cannot bypass the travel-time bound');
    for (const t of [3,6]) assert.equal(anchor(frame(t,far)), null, 'unconfirmed remote geometry cannot promote itself');
    assert.equal(anchor(frame(6,far), null, true), null);
    assert.equal(anchor(frame(6,far),siteAt(6,far)), null);
    assert.equal(anchor(frame(6.1,far),siteAt(6,far)), null, 'one stereo fix twice cannot rebind a person');
    assert.deepEqual(anchor(frame(6.2,far),siteAt(6.2,far)), far, 'two recent corroborated frames permit a separate reacquisition');
    assert.equal(anchor(here), null, 'an old frame cannot move the label back');
    assert.deepEqual(anchor(frame(6.4,[1.3,.21,.8])), [1.3,.21,.8], 'ordinary walking updates immediately');
    assert.deepEqual(anchor(frame(0,initial,null,'visitor')), initial, 'a different person starts at their own measurement');
    assert.equal(anchor(frame(0,far,null,'visitor','new'),siteAt(0,initial)), null, 'a conflicting independent position suppresses even a first frame');
    assert.equal(anchor(frame(0,far,null,'visitor','new')), null, 'losing the site cannot resurrect a contradicted packet');
    assert.deepEqual(anchor(frame(.2,far,null,'visitor','new')), far, 'a new measurement in this scope starts at its own location');
});

const DT = 0.1, DEG = Math.PI / 180;
// A seated person facing +x (pelvis at 0.5 m) unless told otherwise.
function joints({ az = 0, pelvis = 0.5, at = [0, 0] } = {}) {
    const head = [at[0], at[1], pelvis + 0.65], ear = 0.07, lx = -Math.sin(az), ly = Math.cos(az);   // the person's left
    return { left_hip: [at[0] + lx * 0.1, at[1] + ly * 0.1, pelvis], right_hip: [at[0] - lx * 0.1, at[1] - ly * 0.1, pelvis],
        left_shoulder: [at[0] + lx * 0.18, at[1] + ly * 0.18, pelvis + 0.45], right_shoulder: [at[0] - lx * 0.18, at[1] - ly * 0.18, pelvis + 0.45],
        left_ear: [head[0] - Math.sin(az) * ear, head[1] + Math.cos(az) * ear, head[2]], right_ear: [head[0] + Math.sin(az) * ear, head[1] - Math.cos(az) * ear, head[2]],
        nose: [head[0] + Math.cos(az) * 0.1, head[1] + Math.sin(az) * 0.1, head[2] - 0.02] };
}
function run(state, seconds, input, t0) {
    let out, t = t0;
    for (let i = 0; i < Math.round(seconds / DT); i++) { t += DT; out = state.step({ now: t, dt: DT, centroid: [0, 0, 0.8], joints: joints(), zoomT: 0.5, ...input(t) }); }
    return { out, t };
}

test('detail by zoom: everything up close, name and activity in the room, name at the overview', () => {
    assert.deepEqual([0, 0.34, 0.35, 0.79, 0.8, 1].map(detailFor), [2, 2, 1, 1, 0, 0]);
});

test('an activity shows at once and changes only after 2 s, but an expired one clears at once', () => {
    const s = createBodyAnnotationState();
    let r = run(s, 0.2, () => ({ activity: 'Reading' }), 0);
    assert.equal(r.out.activity, 'Reading', 'shown at once when nothing is shown');
    r = run(s, 0.1, () => ({ activity: null }), r.t);
    assert.equal(r.out.activity, '', 'the answer expired: the label never outlives it');
    r = run(s, 0.3, () => ({ activity: 'Reading' }), r.t);
    assert.equal(r.out.activity, 'Reading');
    r = run(s, 1.9, () => ({ activity: 'Phone' }), r.t);
    assert.equal(r.out.activity, 'Reading', 'a change under 2 s is not shown');
    r = run(s, 0.3, () => ({ activity: 'Phone' }), r.t);
    assert.equal(r.out.activity, 'Phone');
    assert.ok(r.out.since < 0.5, 'its duration starts when it is shown');
    r = run(s, 0.1, () => ({ activity: null }), r.t);
    assert.equal(r.out.activity, '');
});

test('the held-object tag stays 1.5 s past its last sighting', () => {
    const s = createBodyAnnotationState();
    let r = run(s, 0.3, () => ({ object: { label: 'Book', confidence: 0.9 } }), 0);
    assert.deepEqual(r.out.object, { label: 'Book', confidence: 0.9 });
    r = run(s, 1.3, () => ({ object: null }), r.t);
    assert.equal(r.out.object?.label, 'Book');
    r = run(s, 0.4, () => ({ object: null }), r.t);
    assert.equal(r.out.object, null);
});

test('the caption changes side only past 42% / 66% of the width', () => {
    const s = createBodyAnnotationState(), side = x => s.step({ now: 1, dt: DT, joints: joints(), centroid: [0, 0, 0.8], headScreenX: x, width: 1000 }).right;
    assert.equal(side(500), true, 'starts on the right');
    assert.equal(side(650), true);
    assert.equal(side(670), false);
    assert.equal(side(450), false, 'inside the band: no flip back');
    assert.equal(side(410), true);
});

test('posture from the pose: seated below a 0.72 m pelvis, walking above 0.25 m/s', () => {
    const s = createBodyAnnotationState();
    assert.equal(run(s, 0.5, () => ({}), 0).out.posture, 'Seated');
    const w = createBodyAnnotationState();
    const r = run(w, 2, t => ({ joints: joints({ pelvis: 0.95, at: [t * 0.8, 0] }), centroid: [t * 0.8, 0, 1] }), 0);
    assert.equal(r.out.posture, 'Walking');
    const still = run(createBodyAnnotationState(), 2, () => ({ joints: joints({ pelvis: 0.95 }), centroid: [0, 0, 1] }), 0);
    assert.equal(still.out.posture, 'Standing');
    assert.ok(Math.abs(still.out.ringZ - 0.01) < 1e-9, 'standing: the ring is on the floor');
    assert.ok(Math.abs(run(createBodyAnnotationState(), 3, () => ({}), 0).out.ringZ - 0.4) < 0.01, 'seated: on the seat');
});

test('facing: per-frame noise of about 12 degrees is steadied to well under a degree a frame', () => {
    const f = createFacingFilter();
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let prev = null, worst = 0;
    for (let i = 0; i < 300; i++) {
        const a = (rnd() - 0.5) * 2 * 12 * DEG, out = f.step([Math.cos(a), Math.sin(a), 0], 1 / 30), az = Math.atan2(out[1], out[0]);
        if (i > 60 && prev != null) worst = Math.max(worst, Math.abs(az - prev));
        prev = az;
    }
    assert.ok(worst < 1 * DEG, `steadied: ${(worst / DEG).toFixed(2)} deg per frame`);
});

test('facing: a real 150 degree turn lands within a second', () => {
    const f = createFacingFilter();
    for (let i = 0; i < 30; i++) f.step([1, 0, 0], 1 / 30);
    const target = 150 * DEG; let landed = null;
    for (let i = 1; i <= 60; i++) {
        const out = f.step([Math.cos(target), Math.sin(target), 0], 1 / 30), az = Math.atan2(out[1], out[0]);
        if (landed == null && Math.abs(az - target) < 10 * DEG) landed = i / 30;
    }
    assert.ok(landed != null && landed < 1, `landed after ${landed} s`);
});

test('facing comes from the skeleton: the shoulder and hip lines, not the noisy nose and ears', () => {
    const J = joints({ az: 30 * DEG });
    const f = M.facingOf(J);
    assert.ok(Math.abs(Math.atan2(f[1], f[0]) - 30 * DEG) < 1e-9);
    const noisyHead = { ...J, nose: [J.nose[0], J.nose[1] - 0.06, J.nose[2]] };   // a nose lift 6 cm off: about 35 degrees on nose-ears
    assert.ok(Math.abs(Math.atan2(M.facingOf(noisyHead)[1], M.facingOf(noisyHead)[0]) - 30 * DEG) < 1e-9, 'noise in the head does not move it');
    const swapped = { ...J, left_shoulder: J.right_shoulder, right_shoulder: J.left_shoulder, left_hip: J.right_hip, right_hip: J.left_hip };
    assert.ok(Math.abs(Math.atan2(M.facingOf(swapped)[1], M.facingOf(swapped)[0]) - 30 * DEG) < 1e-9, 'a left/right swap is settled by the nose');
    const headOnly = { nose: J.nose, left_ear: J.left_ear, right_ear: J.right_ear };
    assert.ok(Math.abs(Math.atan2(M.facingOf(headOnly)[1], M.facingOf(headOnly)[0]) - 30 * DEG) < 2 * DEG, 'without shoulders, the head');
    assert.equal(M.facingOf({}), null);
});

test('facing from the pose: the skeleton direction, with the sight-line origin smoothed', () => {
    const s = createBodyAnnotationState();
    const r = run(s, 3, () => ({ joints: joints({ az: 90 * DEG }) }), 0);
    assert.ok(Math.abs(r.out.facingAz - 90 * DEG) < 2 * DEG);
    assert.ok(r.out.eye && r.out.head);
});

test('the measured figure takes the clockwise torso bearing through the facing filter, and forgets it at once', () => {
    const s = createBodyAnnotationState();
    const update = (facingDeg, dt = 0.016) => s.step({ now: 1, dt, joints: {}, torso: { facingDeg, pelvisZ: 0.5 },
        centroid: [0, 0, 1], zoomT: 0 });
    assert.equal(update(0).facingAz, Math.PI / 2, 'the first bearing shows as it is');
    assert.ok(Math.abs(update(90).facingAz - Math.PI / 2) < 5 * DEG, 'one frame later it has barely moved');
    let az = null;
    for (let i = 0; i < 30; i++) az = update(90, 1 / 30).facingAz;
    assert.ok(Math.abs(az) < 10 * DEG, 'a real 90 degree turn lands within a second');
    assert.equal(update(null).facingAz, null, 'no bearing, no pointer');
    assert.equal(update(180).facingAz, -Math.PI / 2, 'after a gap the new bearing shows as it is, not blended with the old');
    assert.equal(update(180).posture, 'Seated');
});

test('the measured figure: seated bearing noise of a few degrees moves the pointer under a degree a frame', () => {
    const s = createBodyAnnotationState();
    let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let prev = null, worst = 0;
    for (let i = 0; i < 90; i++) {   // 30 s at den-live's 3 frames a second
        const out = s.step({ now: i / 3, dt: 1 / 3, joints: {}, torso: { facingDeg: 90 + (rnd() - 0.5) * 2 * 6, pelvisZ: 0.5 },
            centroid: [0, 0, 1], zoomT: 0 });
        if (i > 15 && prev != null) worst = Math.max(worst, Math.abs(out.facingAz - prev));
        prev = out.facingAz;
    }
    assert.ok(worst < 3 * DEG, `steadied: ${(worst / DEG).toFixed(2)} deg per update`);
});

test('the measured figure has no head; its sight line starts at the measured shoulders', () => {
    const s = createBodyAnnotationState();
    const out = s.step({ now: 1, dt: 0.016, joints: {}, torso: { facingDeg: 90, pelvisZ: 0.5, shoulder: [1, 2, 1.1] },
        centroid: [0, 0, 1], zoomT: 0 });
    assert.equal(out.head, null);
    assert.deepEqual(out.eye, [1, 2, 1.1]);
    const none = s.step({ now: 1.1, dt: 0.1, joints: {}, torso: { facingDeg: null, pelvisZ: 0.5, shoulder: [1, 2, 1.1] },
        centroid: [0, 0, 1], zoomT: 0 });
    assert.equal(none.eye, null, 'no facing, no sight line');
    const noShoulder = createBodyAnnotationState().step({ now: 1, dt: 0.016, joints: {}, torso: { facingDeg: 90, pelvisZ: 0.5 },
        centroid: [0, 0, 1], zoomT: 0 });
    assert.equal(noShoulder.eye, null, 'never a guessed origin');
});

test('one hand lift or one bad depth frame cannot move the seated ring, even across repeated paints', () => {
    const s = createBodyAnnotationState();
    function paint(seq, centroid, shoulder, pelvisZ, hz = 60) {
        let out;
        for (let i = 0; i < hz / 2; i++) out = s.step({ now: seq / 2 + i / hz, dt: 1 / hz, measurementSeq: seq,
            torso: { shoulder, pelvisZ }, centroid, joints: {} });
        return out;
    }
    paint(1, [0, 0, 1], [0, 0, 1.3], 0.69);
    for (const [seq, displaced] of [[2, true], [3, false], [4, true], [5, false]]) {
        const arm = displaced ? 0.18 : -0.14;
        const out = paint(seq, [arm, 0, 1], [0.01, 0, 1.3], displaced ? 0.73 : 0.69);
        assert.deepEqual(out.ringXY, [0, 0]);
        assert.equal(out.ringRadius, 0.42, 'a pelvis near the cutoff keeps the seat radius');
        assert.ok(out.ringZ > 0.57);
    }
    const bad = paint(6, [1, 1, 1], [1, 1, 1.3], null);
    assert.deepEqual(bad.ringXY, [0, 0]);
    assert.ok(bad.ringZ > 0.57, 'one missing pelvis cannot drop the circle to the floor');
    assert.deepEqual(paint(7, [0, 0, 1], null, 0.67).ringXY, [0, 0]);
});

test('the ring follows a sustained walk at camera cadence, settles and resets on a new lease', () => {
    function walk(hz) {
        const s = createBodyAnnotationState();
        let t = 0;
        function sample(seq, x) {
            let out;
            for (let i = 0; i < hz * 0.4; i++) out = s.step({ now: t += 1 / hz, dt: 1 / hz,
                measurementSeq: seq, centroid: [x, 0, 1], torso: { shoulder: null, pelvisZ: 0.96 }, joints: {} });
            return out.ringXY[0];
        }
        for (let i = 0; i < 8; i++) {
            const x = i * 0.4, ring = sample(i, x);
            if (i > 1) assert.ok(x - ring < 0.10 && ring <= x, 'the ring tracks a 1 m/s walker');
        }
        const stopped = sample(8, 2.8);
        assert.ok(stopped <= 2.8 && stopped > 2.77, 'settles without predicting past the person');
        s.reset();
        assert.equal(sample(0, -4), -4, 'a new person starts at their own measurement');
        return stopped;
    }
    assert.ok(Math.abs(walk(30) - walk(120)) < 0.01, 'camera votes are independent of display refresh rate');
});

test('seat height bridges missing hips only while live torso evidence supports it', () => {
    const s = createBodyAnnotationState();
    function sample(t, pelvisZ, shoulderZ) {
        return s.step({ now: t, dt: 0.2, measurementSeq: Math.round(t * 10), centroid: [0, 0, 1],
            joints: {}, torso: { shoulder: [0, 0, shoulderZ], pelvisZ } });
    }
    sample(0, null, 1);
    for (let i = 1; i <= 12; i++) sample(i / 5, 0.71, 1);
    assert.equal(sample(2.6, null, 1).ringRadius, 0.42, 'a missing first pelvis does not lock the circle to the floor');
    assert.ok(sample(4.6, null, 1.02).ringZ > 0.59, 'stable shoulders corroborate the measured seat');
    assert.equal(sample(4.8, null, 1.45).ringRadius, 0.45, 'rising shoulders release the old seat');
    sample(5, 0.66, 1.0);
    assert.equal(sample(9, null, 1.0).ringRadius, 0.42);
    assert.equal(sample(10.1, null, 1.0).ringRadius, 0.45, 'even steady shoulders cannot preserve an old hip indefinitely');
});

test('captions say less zoomed out, and name an unknown person "Someone"', () => {
    const st = { detail: 0, posture: 'Seated', activity: 'Reading', since: 754 };
    const resident = { name: 'Resident', known: true, source: 'face', confidence: 0.94 };
    assert.deepEqual(captionLines(resident, st, 'Reading light · 70%'), { name: 'Resident', doing: '', provenance: '', house: '', evidence: '' });
    assert.equal(captionLines(resident, { ...st, detail: 1 }).doing, 'Reading');
    assert.equal(captionLines(resident, { ...st, detail: 1, activity: '' }).doing, 'Seated');
    assert.deepEqual(captionLines(resident, { ...st, detail: 2 }, 'Reading light · 70%'),
        { name: 'Resident', doing: 'Seated · Reading · 13 min', provenance: 'face · 94%', house: 'Reading light · 70%', evidence: '' });
    assert.equal(captionLines(null, st).name, 'Someone');
    assert.equal(captionLines({ name: 'Resident', known: false }, { ...st, detail: 2 }).provenance, 'not recognised');
    assert.equal(captionLines({ name: '   ' }, st).name, 'Someone');
    const card = cardRows(resident, st, 'Reading light · 70%');
    assert.deepEqual(card, { name: 'Resident', confidence: '94%', posture: 'Seated', activity: 'Reading · 13 min', house: 'Reading light · 70%', known: true });
});

test('what Qwen saw shows up close only, and only beside a live activity word', () => {
    const st = { detail: 2, posture: 'Seated', activity: 'Reading', since: 30 };
    assert.equal(captionLines(null, st, null, '  book in hands ·\n pages open ').evidence, 'book in hands · pages open');
    assert.equal(captionLines(null, { ...st, detail: 1 }, null, 'book in hands').evidence, '', 'not at room zoom');
    assert.equal(captionLines(null, { ...st, activity: '' }, null, 'book in hands').evidence, '', 'gone with the expired word');
    assert.equal(captionLines(null, st, null, null).evidence, '');
    assert.equal(captionLines(null, st, null, 'x'.repeat(90)).evidence.length, 60);
});

test('durations read the way people say them', () => {
    assert.deepEqual([0, 0.4, 42, 61, 3599, 3600, 5000].map(formatDuration), ['', '1 s', '42 s', '1 min', '60 min', '1 h 0 min', '1 h 23 min']);
});
