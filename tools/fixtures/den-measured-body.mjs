import { encodeBodyFrame, KIND, LIVE_BODY_SCHEMA } from '../../app/src/home-3d/apartment-body-frame.mjs';

export function measuredBodyEvent({ revision = 'authored-scan', runId = 'authored-run', epoch = 1, seq = 1,
    captured = 100, reason, x = 1.2, mode = 'rgb', held = null, keyOffset = 0 } = {}) {
    const common = { schema: LIVE_BODY_SCHEMA, home: 'den', run_id: runId, track_epoch: epoch,
        content_revision: revision, transform_id: 'authored-transform', seq, mode };
    if (reason) return { ...common, status: 'clear', reason };
    const positions = [];
    for (let row = 0; row < 100; row++) {
        const z = 0.25 + row * 0.013;
        const width = z > 0.77 ? 0.48 : 0.31;
        for (let column = 0; column < 30; column++) {
            const dx = width * (column / 29 - 0.5);
            if (z < 0.72 && Math.abs(dx) < 0.028) continue;
            positions.push({ key: (row + 110) * 640 + column + 200, xyz_m: [x + dx, 1.5 - 0.07 * Math.cos(dx * 11), z], normal: [0, -1, 0] });
        }
    }
    if (held) {   // an authored book in front of the chest: kind heldObject, after the body's keys
        for (let i = 0; i < 60; i++) positions.push({ key: 200000 + i, xyz_m: [x - 0.1 + (i % 10) * 0.02, 1.35, 1.0 + Math.floor(i / 10) * 0.025],
            normal: [0, -1, 0], kind: KIND.heldObject });
    }
    const { count, key, position_mm, normal, kind } = encodeBodyFrame({
        points: positions.map(point => ({ ...point, key: point.key + keyOffset })) }).points;
    return { ...common, status: 'ready', track_id: 'authored-track', capture_ts: captured, expires_ts: captured + 1,
        points: { count, key, position_mm, normal, kind }, facing_deg: 90, shoulder_midpoint_m: [x, 1.46, 1.51], pelvis_z_m: 0.78,
        ...(held === null ? {} : { object: held === true ? { label: 'book', confidence: 0.91, source: 'detector' } : held }) };
}

// Three independent depth clouds, with a position-only middle row in the next capture.
// All coordinates, capture times, keys and identities are authored here.
export function authoredBodyTrio() {
    const scope = { home:'den', run_id:'authored-trio', track_epoch:1, content_revision:'authored-trio-scan',
        transform_id:'authored-trio-transform', mode:'rgb' };
    const subjects = [
        ['authored-left', -1.72, 2.65, 1.67], ['authored-middle', -.6, 2.73, 1.52], ['authored-right', .52, 2.60, 1.73],
    ];
    return [false, true].map((missingMiddle, i) => {
        const seq = i + 1, capture_ts = 130 + i * .2, timing = {seq, capture_ts, expires_ts:capture_ts + 2};
        const people = subjects.map(([track_id, x, y, height], slot) => {
            const identity = {track_id, association_revision:1, xy_m:[x,y]};
            if (missingMiddle && slot === 1) return {...identity, status:'location', reason:'head_mask_unavailable'};
            const cloud = [];
            for (let row = 0; row < 64; row++) {
                const z = .63 + (height - .63) * row / 63;
                const width = row >= 50 ? .27 : .56;
                for (let col = 0; col < 32; col++) {
                    const side = 2 * col / 31 - 1;
                    cloud.push({key:10000 * (slot + 1) + row * 32 + col,
                        xyz_m:[x + side * width / 2, y - .07 * (1 - side * side), z], normal:[0,-1,0]});
                }
            }
            const {count, key, position_mm, normal, kind} = encodeBodyFrame({points:cloud}).points;
            return {...identity, status:'ready', frame:{...scope, ...timing, schema:LIVE_BODY_SCHEMA, status:'ready',
                track_id, points:{count,key,position_mm,normal,kind}, facing_deg:90,
                shoulder_midpoint_m:[x,y,height-.24], pelvis_z_m:.84}};
        });
        return {schema:'den-live-body-roster-1', ...scope, ...timing, people};
    });
}
