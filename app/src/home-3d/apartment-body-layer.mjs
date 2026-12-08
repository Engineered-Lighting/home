/* The live body in the apartment view, drawn in the owner-approved "Recording" look (2026-11-11): a projected memory in
 * warm light. Fine hot particles with interference bands, an analogue flicker and a rare glitch band, hotter where the
 * surface turns away and where it moves, two trailing frames, a soft glow, motes in the air and a faint floor pool.
 * - Provenance shows: back fill is a little dimmer, remembered limbs dimmer still, guessed limbs a little dimmer, never
 *   flickering (owner, 2026-11-12: guessed legs that blink read as bouncing, not as a guess).
 * - The head is drawn thinner (no face: the data is depth only).
 * - What the person holds is part of the house, not of the person: steady points in Home's accent blue (#4D9CFF), no
 *   glow, flicker or trails.
 * - Zoomed out it stays crisp: points grow at most 1.25x and the glow eases off.
 * Frames are den-live-body-1 (apartment-body-frame.mjs), drawn about one frame interval behind the newest and
 * interpolated per depth-pixel key. Presentation only: no network, identity, lighting or model API. Whoever holds the
 * stream calls update(). */
import * as THREE from 'three';
import { KIND, decodeBodyFrame, drawBuffers, mergeFrames, mergeJoints, zoomRatio, MAX_POINTS } from './apartment-body-frame.mjs';
import { SEATED_PELVIS_M } from './apartment-body-annotation-model.mjs';

const { createSwellUniforms, insideSwellRoom, measuredSwellVisibility, swellUniformGLSL, swellBodyGLSL } = await import(`./den-swell-material.mjs${new URL(import.meta.url).search}`);

export const RECORDING = Object.freeze({ tint: [1.0, 0.5, 0.16], core: [1.0, 0.88, 0.62], object: [0x4d / 255, 0x9c / 255, 0xff / 255],
    // No per-dot glow (glowGain 0): the design's glow was one bloom over the figure, and a halo behind every dot read
    // as haze on each dot (owner, 2026-11-12). Gain and trails as the design had them.
    world: 0.0105, minPx: 1.1, gain: 0.9, glowWorld: 0.05, glowGain: 0, trails: [0.4, 0.18], motes: 22, pool: 0.14 });
const CAPACITY = MAX_POINTS * 2, GONE_S = 2.5, FADE_S = 0.6;

// The measured sprite stays additive at rest. Its alpha carries transmission during
// contact, letting the same sprite put a blue crest over an already bright room.
// A screen-space minimum keeps that crest readable when the room is zoomed out.
const BODY_SWELL = {
    transfer: 8.0, minContactCssPx: 4.8, coreFalloff: 7.5, ice: [0.018, 0.44, 1.26],
    coreLight: [0.20, 0.32, 0.15], absorption: 0.96,
    blend: { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.SrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor },
};

// The return starts at one of the same exposed, plate-facing camera samples
// used for the blue crest. The cluster's transverse spread sets its width.
// Points outside the registered room/openings cannot light or seed a return.
function bodyContactSample(frame, draw, origin, floor, walls, gaps, candidates) {
    const positions = frame.pos, normals = frame.nrm;
    let count = 0, sumX = 0, sumY = 0, sumZ = 0;
    for (let i = 0; i < frame.n; i++) {
        if (!draw.swellVisible[i] || frame.alpha[i] < .05 || (draw.head[i] > .35 && draw.rand[i] > .45)) continue;
        const j = 3*i, x = positions[j], y = positions[j+1], z = positions[j+2];
        if (!insideSwellRoom(x,y,z,floor,walls,gaps)) continue;
        const dx = origin.x-x, dy = origin.y-y, dz = origin.z-z;
        const nx = normals[j], ny = normals[j+1], nz = normals[j+2];
        const normalLength = Math.hypot(nx,ny,nz);
        if (normalLength < .1 || dx*nx+dy*ny+dz*nz <= .12*normalLength*Math.hypot(dx,dy,dz)) continue;
        candidates[count++] = i;
        sumX += x; sumY += y; sumZ += z;
    }
    if (!count) return null;
    const x = sumX/count, y = sumY/count, z = sumZ/count;
    const dx = x-origin.x, dy = y-origin.y, dz = z-origin.z;
    const rangeSquared = Math.max(.0001, dx*dx+dy*dy+dz*dz);
    let nearest = -1, nearestSquared = Infinity, spreadSquared = 0;
    for (let c = 0; c < count; c++) {
        const i = candidates[c], j = 3*i;
        const ox = positions[j]-x, oy = positions[j+1]-y, oz = positions[j+2]-z;
        const distanceSquared = ox*ox+oy*oy+oz*oz, along = ox*dx+oy*dy+oz*dz;
        spreadSquared += Math.max(0, distanceSquared-along*along/rangeSquared);
        if (distanceSquared < nearestSquared) {
            nearest = i;
            nearestSquared = distanceSquared;
        }
    }
    const aperture = Math.min(.72, Math.max(.30, .14+2*Math.sqrt(spreadSquared/count)));
    return { index: nearest, aperture };
}

// A depth-pixel key identifies a camera ray. It only identifies the same surface across
// measurements when the new 3D sample is close, including in depth along that ray.
function measuredTransition(buffers) {
    const indices = new Uint16Array(buffers.capacity);
    const fromPosition = new Float32Array(buffers.capacity * 3), fromNormal = new Float32Array(buffers.capacity * 3);
    let target = null, count = 0, started = 0, duration = 0;

    function near(source, i, destination, j, limitSquared) {
        const x = source[i] - destination[j], y = source[i + 1] - destination[j + 1], z = source[i + 2] - destination[j + 2];
        return x * x + y * y + z * z <= limitSquared;
    }
    function prepare(frame, at, afterHold, allowMotion) {
        const previous = target, elapsed = at - started;
        const sameSurfaceScope = previous && frame.measurementScope && frame.measurementScope === previous.measurementScope
            && frame.trackId === previous.trackId;
        if (sameSurfaceScope && (frame.seq <= previous.seq || frame.captureTs < previous.captureTs)) return false;
        target = frame; started = at; count = 0;
        if (!allowMotion || !sameSurfaceScope) return true;
        const interval = frame.captureTs - previous.captureTs;
        if (interval <= 0 || elapsed < 0) return true;
        const longGap = Math.max(interval, elapsed) > 1;
        if (longGap && !afterHold) return true;
        const limit = longGap ? 0.01 : 0.04;
        const limitSquared = limit * limit;
        duration = Math.min(0.12, Math.max(0.04, interval / 2));
        let i = 0;
        for (let j = 0; j < frame.n && i < previous.n; j++) {
            const key = frame.keys[j];
            while (i < previous.n && previous.keys[i] < key) i++;
            if (previous.keys[i] !== key || previous.kind[i] !== KIND.measured || frame.kind[j] !== KIND.measured) continue;
            const a = 3 * i, b = 3 * j;
            if (!near(previous.pos, a, frame.pos, b, limitSquared) || !near(buffers.pos, a, frame.pos, b, limitSquared)) continue;
            const compatibleNormal = buffers.nrm[a] * frame.nrm[b] + buffers.nrm[a + 1] * frame.nrm[b + 1]
                + buffers.nrm[a + 2] * frame.nrm[b + 2] >= 0.5;
            let changed = false;
            for (let axis = 0; axis < 3; axis++) {
                const pos = buffers.pos[a + axis], normal = compatibleNormal ? buffers.nrm[a + axis] : frame.nrm[b + axis];
                fromPosition[3 * count + axis] = pos;
                fromNormal[3 * count + axis] = normal;
                if (pos !== frame.pos[b + axis] || normal !== frame.nrm[b + axis]) changed = true;
            }
            if (changed) indices[count++] = j;
        }
        return true;
    }
    function sample(at, finish = false) {
        if (!count) return false;
        const t = finish ? 1 : Math.max(0, Math.min(1, (at - started) / duration));
        const weight = t * t * (3 - 2 * t);
        for (let i = 0; i < count; i++) {
            const source = 3 * i, destination = 3 * indices[i];
            for (let axis = 0; axis < 3; axis++) {
                const a = source + axis, b = destination + axis;
                buffers.pos[b] = fromPosition[a] + (target.pos[b] - fromPosition[a]) * weight;
                buffers.nrm[b] = fromNormal[a] + (target.nrm[b] - fromNormal[a]) * weight;
            }
        }
        if (t === 1) count = 0;
        return true;
    }
    return { prepare, sample, reset() { target = null; count = 0; } };
}

const VERT = /* glsl */`
attribute float aKind, aAlpha, aMotion, aHead, aRand, aSwellVisible;
uniform float uScalePx, uWorld, uSizeMul, uMinPx, uMaxPx, uContactMinPx;
uniform vec3 uGlitch;
uniform bool uMeasuredOnly;
uniform bool uSwellBodyFresh, uSwellHeldProjection;
${swellUniformGLSL}
${swellBodyGLSL}
varying float vSwellBody;
varying float vAlpha, vRim, vKind, vMotion, vRand, vHead, vWz;
void main() {
  vec3 p = position, n = length(normal) > 0.1 ? normalize(normal) : vec3(0.0, 0.0, 1.0);
  if (!uMeasuredOnly && aKind < 4.5) {
    if (p.z > uGlitch.x && p.z < uGlitch.y) p.x += uGlitch.z;
    p += (vec3(fract(aRand * 13.7), fract(aRand * 71.3), fract(aRand * 37.1)) - 0.5) * 0.006;
  }
  vec4 world = modelMatrix * vec4(p, 1.0);
  vec4 mv = viewMatrix * world; float depth = -mv.z;
  float px = uWorld * uSizeMul * (1.0 + aHead * 0.6) * uScalePx / max(depth, 0.2);
  float weight = uMeasuredOnly && (uSwellBodyFresh || uSwellHeldProjection) && aSwellVisible>.5 ? homeSwellBodyWeight(position,normal,aKind) : 0.;
  vSwellBody = 1.0 - exp(-${BODY_SWELL.transfer.toFixed(1)} * weight);
  float diameter = clamp(px, uMinPx, uMaxPx);
  gl_PointSize = aAlpha < 0.01 ? 0.0 : mix(diameter, max(diameter, uContactMinPx), vSwellBody);
  vec3 nw = normalize(mat3(modelMatrix) * n);
  vRim = 1.0 - abs(dot(nw, normalize(cameraPosition - world.xyz)));
  vAlpha = aAlpha; vKind = aKind; vMotion = aMotion; vRand = aRand; vHead = aHead; vWz = p.z;
  gl_Position = projectionMatrix * mv;
}`;
const COMMON = /* glsl */`
uniform float uTime, uGain, uOpacity, uFlicker;
uniform float uScan;
uniform vec3 uTint, uCore;
varying float vSwellBody;
varying float vAlpha, vRim, vKind, vMotion, vRand, vHead, vWz;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float isBack() { return step(0.5, vKind) * (1.0 - step(2.5, vKind)); }
float isGuess() { return step(2.5, vKind) * (1.0 - step(3.5, vKind)); }
float isMem() { return step(3.5, vKind) * (1.0 - step(4.5, vKind)); }
float isObj() { return step(4.5, vKind); }
bool thinHead() { return vHead > 0.35 && vRand > 0.45; }
`;
// The person: hot particle cores, bands every ~4 cm of height drifting upward, brighter at the rim and where it moves.
const HOLO = COMMON + /* glsl */`
void main() {
  float d = length(gl_PointCoord - vec2(0.5)); if (d > 0.5 || thinHead() || isObj() > 0.5) discard;
  float g = isGuess();
  float contact = vSwellBody;
  float core = exp(-d * d * mix(18.0, ${BODY_SWELL.coreFalloff}, contact))
    * (1.0 - contact * smoothstep(0.37, 0.5, d));
  float band = 0.62 + 0.38 * pow(0.5 + 0.5 * sin(vWz * 150.0 + uTime * 2.2), 3.0);
  float e = (0.75 + 1.3 * vRim * vRim * (1.0 - vHead) + 1.1 * vMotion) * band * uFlicker * uGain * (1.0 - 0.3 * vHead);
  e *= 1.0 - 0.3 * g - 0.2 * isMem() - 0.35 * isBack();
  vec3 col = mix(uTint, uCore, clamp(vRim * vRim + vMotion * 0.8, 0.0, 1.0));
  float coverage = core * vAlpha * uOpacity * (1.0 - 0.35 * vHead * (1.0 - contact));
  float highlight = (0.35 + 0.65 * vRand) * (1.0 - smoothstep(0.05, 0.37, d));
  vec3 ice = vec3(${BODY_SWELL.ice.join(', ')}) + vec3(${BODY_SWELL.coreLight.join(', ')}) * highlight;
  vec3 rest = col * e * coverage;
  if (uScan > 0.5) {
    float light = mix(0.86, 1.0, smoothstep(0.55, 0.95, vRim));
    float provenance = 1.0 - 0.3 * g - 0.2 * isMem() - 0.35 * isBack();
    float dotMask = 1.0 - smoothstep(0.32, 0.5, d);
    rest = vec3(light * provenance * dotMask * uGain * uOpacity * vAlpha);
  }
  gl_FragColor = vec4(mix(rest, ice * coverage, contact), 1.0 - ${BODY_SWELL.absorption} * contact * coverage);
}`;
// A wide, faint gaussian of the same points: the glow a bloom pass would give, without one.
const GLOW = COMMON + /* glsl */`
void main() {
  float d = length(gl_PointCoord - vec2(0.5)); if (d > 0.5 || isObj() > 0.5) discard;
  gl_FragColor = vec4(uTint * exp(-d * d * 7.0) * vAlpha * uOpacity * uGain * uFlicker * (1.0 - 0.6 * isGuess()), 1.0);
}`;
// Over a lit room, additive light needs a slightly darker surround to read.
const HALO = COMMON + /* glsl */`
void main() {
  float d = length(gl_PointCoord - vec2(0.5)); if (d > 0.5 || isObj() > 0.5) discard;
  gl_FragColor = vec4(0.0, 0.0, 0.0, exp(-d * d * 6.0) * vAlpha * uOpacity);
}`;
// The held object: crisp, steady, matte-luminous, in the accent colour.
const OBJECT = COMMON + /* glsl */`
void main() {
  float d = length(gl_PointCoord - vec2(0.5)); if (d > 0.5 || isObj() < 0.5) discard;
  float g = 1.0 - smoothstep(0.28, 0.5, d);
  gl_FragColor = vec4(min(uTint * (0.75 + 0.45 * vRim) * uGain, vec3(0.95)), g * vAlpha * uOpacity);
}`;
const MOTE_VERT = /* glsl */`
attribute float aAlpha; uniform float uScalePx, uWorld, uMinPx; varying float vA;
void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = aAlpha < 0.01 ? 0.0 : clamp(uWorld * uScalePx / max(-mv.z, 0.2), uMinPx, 12.0); vA = aAlpha; gl_Position = projectionMatrix * mv; }`;
const MOTE_FRAG = /* glsl */`
uniform vec3 uTint; uniform float uGain, uOpacity; varying float vA;
void main() { float d = length(gl_PointCoord - vec2(0.5)); if (d > 0.5) discard; gl_FragColor = vec4(uTint * exp(-d * d * 12.0) * vA * uGain * uOpacity, 1.0); }`;
const POOL_FRAG = /* glsl */`
uniform vec3 uTint; uniform float uOpacity; varying vec2 vUv;
void main() { float r = length(vUv - 0.5) * 2.0; float a = exp(-r * r * 4.0) * (1.0 - smoothstep(0.85, 1.0, r)); gl_FragColor = vec4(uTint * a * uOpacity, 1.0); }`;

function release(root) {
    root.traverse(node => {
        node.geometry?.dispose?.();
        for (const material of Array.isArray(node.material) ? node.material : node.material ? [node.material] : []) material.dispose();
    });
    root.clear();
}

// Project a world-space circle to build constant-CSS-pixel strokes. The resulting
// ribbons live back in the scan's depth buffer, so the person and room occlude them.
function createDenBodyGuide(parent) {
    const root = new THREE.Group();
    root.name = 'body-scan-guide';
    root.visible = false;
    root.userData.presentation_only = true;
    parent.add(root);
    function ribbon(name, steps, width, color, opacity, order) {
        const geo = new THREE.BufferGeometry(), indices = [];
        const positions = new THREE.BufferAttribute(new Float32Array((steps + 1) * 6), 3).setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('position', positions);
        for (let i = 0; i < steps; i++) {
            const k = i * 2;
            indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
        }
        geo.setIndex(indices);
        const mat = new THREE.MeshBasicMaterial({color, opacity, transparent:true, depthWrite:false,
            depthTest:true, side:THREE.DoubleSide, toneMapped:false});
        mat.forceSinglePass = true;
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = name;
        mesh.raycast = () => {};
        mesh.frustumCulled = false;
        mesh.renderOrder = order;
        root.add(mesh);
        return {mesh, positions, width, steps};
    }
    const circle = [ribbon('body-seat-ring-under', 80, 3, 0x000000, .6, 22),
        ribbon('body-seat-ring', 80, 1, 0xffffff, .3, 23)];
    const facing = [ribbon('body-facing-arc-under', 16, 3.5, 0x000000, .6, 22),
        ribbon('body-facing-arc', 16, 1.5, 0xffffff, .6, 23)];
    const m = new THREE.Matrix4(), inverse = new THREE.Matrix4();
    const projected = new THREE.Vector3(), tangent = new THREE.Vector3(), q = new THREE.Vector3();
    let cached = null;
    function draw(parts, radius, start, end, width, height) {
        const steps = parts[0].steps;
        for (let i = 0; i <= steps; i++) {
            const a = start + (end - start) * i / steps;
            projected.set(Math.cos(a) * radius, Math.sin(a) * radius, 0).applyMatrix4(m);
            tangent.set(Math.cos(a + .001) * radius, Math.sin(a + .001) * radius, 0).applyMatrix4(m);
            const dx = (tangent.x - projected.x) * width, dy = (tangent.y - projected.y) * height;
            const len = Math.hypot(dx, dy) || 1;
            for (const {positions, width:stroke} of parts) {
                const ox = -dy / len * stroke / width, oy = dx / len * stroke / height;
                q.set(projected.x + ox, projected.y + oy, projected.z).applyMatrix4(inverse);
                positions.setXYZ(i * 2, q.x, q.y, q.z);
                q.set(projected.x - ox, projected.y - oy, projected.z).applyMatrix4(inverse);
                positions.setXYZ(i * 2 + 1, q.x, q.y, q.z);
            }
        }
        for (const part of parts) part.positions.needsUpdate = true;
    }
    return {root, update(camera, width, height, center, torso, emphasis) {
        root.visible = !!(camera && width > 0 && height > 0 && center);
        if (!root.visible) return;
        const seated = Number.isFinite(torso?.pelvisZ) && torso.pelvisZ < SEATED_PELVIS_M;
        const radius = seated ? .42 : .45;
        const angle = Number.isFinite(torso?.facingDeg) ? Math.PI / 2 - torso.facingDeg * Math.PI / 180 : null;
        root.position.set(center[0], center[1], seated ? Math.max(.02, torso.pelvisZ - .1) : .01);
        root.updateWorldMatrix(true, false);
        m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(root.matrixWorld);
        circle[1].mesh.material.opacity = emphasis ? 1 : .3;
        facing[1].mesh.material.opacity = emphasis ? 1 : .6;
        for (const part of facing) part.mesh.visible = angle !== null;
        if (cached && cached.matrix.equals(m) && cached.radius === radius && cached.angle === angle &&
            cached.width === width && cached.height === height) return;
        inverse.copy(m).invert();
        const halfArc = Math.PI / 6;
        draw(circle, radius, angle === null ? 0 : angle + halfArc,
            angle === null ? 2 * Math.PI : angle + 2 * Math.PI - halfArc, width, height);
        if (angle !== null) draw(facing, radius, angle - halfArc, angle + halfArc, width, height);
        cached = {matrix:m.clone(), radius, angle, width, height};
    }};
}

// Framebuffer geometry for the multi-person stream. Position-only rows get a small floor ring in the registered
// apartment frame. Every cloud owns its buffers and material state across updates to that same association.
export function attachApartmentBodyRoster(engine, options = {}) {
    const tracks = new Map();
    let visible = true, producerTime = 0, scanPalette = false, showGuide = false, guideEmphasis = false;
    function remove(entry) {
        entry.layer?.dispose();
        if (entry.marker) {
            entry.marker.removeFromParent();
            entry.marker.geometry.dispose();
            entry.marker.material.dispose();
        }
        tracks.delete(entry.id);
    }
    function clear() {
        for (const entry of tracks.values()) remove(entry);
    }
    function location(xy, held = false) {
        const marker = new THREE.Mesh(new THREE.RingGeometry(.12, .15, 36),
            new THREE.MeshBasicMaterial({ color: held ? 0xaaaaaa : 0x9dd9f2, transparent: true, opacity: held ? .4 : .75,
                depthWrite: false, side: THREE.DoubleSide }));
        marker.name = 'den-measured-person-location';
        marker.userData.noLightingAuthority = true;
        marker.userData.excludeFromApartmentCapture = true;
        marker.position.set(xy[0], xy[1], .035);
        engine.apartmentRoot.add(marker);
        return marker;
    }
    function update(rows, captured, expires) {
        const current = new Set(rows.map(row => row.id));
        for (const entry of tracks.values()) if (!current.has(entry.id)) remove(entry);
        for (const row of rows) {
            let entry = tracks.get(row.id);
            // An unresolved association immediately retires both the figure and its former position. A short depth
            // failure on the same association may show its last measured floor position until the original lease.
            const previous = entry?.revision === row.revision ? entry.lastPosition : null;
            const transient = ['pose_unavailable', 'insufficient_depth'].includes(row.reason);
            const held = row.status === 'unknown' && transient && previous && producerTime < previous.expires;
            const status = held ? 'last_location' : row.status;
            if (entry && (entry.revision !== row.revision || entry.status !== status)) { remove(entry); entry = null; }
            if (!entry) {
                entry = { id: row.id, revision: row.revision, status };
                if (row.status === 'ready') {
                    entry.layer = attachApartmentBodyLayer(engine, { ...options, measuredOnly: true, animate: false });
                    entry.layer.setScanPalette(scanPalette);
                    entry.layer.setScanGuide(showGuide, guideEmphasis);
                }
                if (row.status === 'location' || held) entry.marker = location(row.xy ?? previous.xy, !!held);
                tracks.set(row.id, entry);
            }
            let measuredXY = row.status === 'location' ? row.xy : null;
            if (entry.layer) {
                entry.layer.root.visible = visible;
                // A ready row carries the tracker's association coordinate alongside the
                // depth pixels. Place any later historical ring at the accepted surface.
                if (entry.layer.updateMeasured(row.decoded)) measuredXY = row.decoded.centroid?.slice(0, 2);
            }
            entry.lastPosition = measuredXY ? { xy: measuredXY, captured, expires } : held ? previous : null;
            if (entry.marker) {
                entry.marker.visible = visible;
                const xy = entry.lastPosition.xy;
                entry.marker.position.set(xy[0], xy[1], .035);
            }
        }
    }
    function currentMeasurements(read) {
        const result = [];
        for (const { id, status, layer, lastPosition } of tracks.values()) {
            if (status !== 'ready' || !layer?.root.visible || !lastPosition
                || producerTime < lastPosition.captured || producerTime >= lastPosition.expires) continue;
            const sample = read(layer);
            if (sample?.trackId === id) result.push(sample);
        }
        return result;
    }
    return { update, clear,
        soleLocation() {
            let point = null;
            for (const { status, marker } of tracks.values()) {
                if (status === 'unknown') continue;
                if (point || status !== 'location' || !marker?.visible) return null;
                point = marker.position;
            }
            return point;
        },
        captionSnapshot(id, revision) {
            const entry = tracks.get(id);
            return entry?.revision === revision ? entry?.layer?.captionSnapshot() ?? null : null;
        },
        measuredTops: () => currentMeasurements(layer => layer.measuredTop()),
        swellContacts: () => currentMeasurements(layer => layer.swellContact()),
        tick(delta, now) {
            producerTime = now;
            for (const entry of tracks.values()) {
                if (entry.status === 'last_location' && now >= entry.lastPosition.expires) {
                    entry.marker.removeFromParent(); entry.marker.geometry.dispose(); entry.marker.material.dispose();
                    entry.marker = null; entry.lastPosition = null; entry.status = 'unknown';
                }
                entry.layer?.tick(delta);
            }
        },
        setVisible(value) {
            visible = value;
            for (const entry of tracks.values()) {
                if (entry.layer) entry.layer.root.visible = visible;
                if (entry.marker) entry.marker.visible = visible;
            }
        },
        setScanPalette(active) {
            if (active === scanPalette) return;
            scanPalette = active;
            for (const entry of tracks.values()) entry.layer?.setScanPalette(active);
        },
        setScanGuide(active, emphasis) {
            if (active === showGuide && emphasis === guideEmphasis) return;
            showGuide = active;
            guideEmphasis = emphasis;
            for (const entry of tracks.values()) entry.layer?.setScanGuide(active, emphasis);
        },
        status: () => [...tracks.values()].sort((a, b) => a.id.localeCompare(b.id)).map(({ id, revision, status, layer, lastPosition }) =>
            ({ track_id: id, association_revision: revision, status, points: layer?.status().points ?? 0,
                last_seen_age_s: lastPosition ? Math.max(0, producerTime - lastPosition.captured) : null })),
    };
}

export function attachApartmentBodyLayer(engine, { now = () => performance.now() / 1000, animate = true, reducedMotion = false,
    zoomT = null, look = RECORDING, measuredOnly = false } = {}) {
    const parent = engine?.apartmentRoot;
    if (!parent || typeof parent.add !== 'function') throw Error('apartment_body_root_missing');
    const motionPreference = measuredOnly && globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    const reduced = () => motionPreference?.matches === true || (typeof reducedMotion === 'function' ? reducedMotion() : reducedMotion) === true;
    const root = new THREE.Group();
    root.name = 'home-apartment-body-owned';
    root.userData.noLightingAuthority = true;
    if (measuredOnly) root.userData.excludeFromApartmentCapture = true;
    parent.add(root);

    const shared = { ...(measuredOnly && engine.denSwellUniforms || createSwellUniforms(THREE)), uSwellBodyFresh: { value: false },
        uTime: { value: 0 }, uScan: { value: 0 }, uScalePx: { value: 600 }, uFlicker: { value: 1 }, uGlitch: { value: new THREE.Vector3(9, 9, 0) },
        uMeasuredOnly: { value: measuredOnly }, uContactMinPx: { value: BODY_SWELL.minContactCssPx },
        uSwellHeldProjection: { value: false },
        uSizeMul: { value: 1 }, uTint: { value: new THREE.Vector3(...look.tint) },
        uCore: { value: new THREE.Vector3(...look.core) } };
    const material = (fragmentShader, extra, options) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader,
        uniforms: { ...shared, uWorld: { value: look.world }, uMinPx: { value: look.minPx }, uMaxPx: { value: 24 }, uGain: { value: look.gain }, uOpacity: { value: 0 }, ...extra },
        transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, ...options });
    function geometry() {
        const g = new THREE.BufferGeometry(), B = drawBuffers(measuredOnly ? MAX_POINTS : CAPACITY);
        B.swellVisible = new Float32Array(B.capacity);
        g.setAttribute('aSwellVisible', new THREE.BufferAttribute(B.swellVisible,1).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('position', new THREE.BufferAttribute(B.pos, 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('normal', new THREE.BufferAttribute(B.nrm, 3).setUsage(THREE.DynamicDrawUsage));
        for (const [name, array] of [['aKind', B.kind], ['aAlpha', B.alpha], ['aMotion', B.motion], ['aHead', B.head], ['aRand', B.rand]])
            g.setAttribute(name, new THREE.BufferAttribute(array, 1).setUsage(THREE.DynamicDrawUsage));
        g.setDrawRange(0, 0);
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);   // points move every frame; never cull
        return { g, B };
    }
    const points = (geo, mat, name, order) => { const o = new THREE.Points(geo.g, mat); o.name = name; o.frustumCulled = false; o.renderOrder = order; root.add(o); return o; };
    const now0 = geometry(), ghostGeo = measuredOnly ? [] : [geometry(), geometry()];
    const holo = material(HOLO, {}, measuredOnly ? BODY_SWELL.blend : {});
    const glow = material(GLOW, { uWorld: { value: look.glowWorld }, uMinPx: { value: 2 }, uMaxPx: { value: 48 }, uGain: { value: look.glowGain } });
    const halo = material(HALO, { uWorld: { value: 0.07 }, uMinPx: { value: 2 }, uMaxPx: { value: 64 } }, { blending: THREE.NormalBlending });
    const objectMat = material(OBJECT, { uTint: { value: new THREE.Vector3(...look.object) }, uGain: { value: 1 } }, { blending: THREE.NormalBlending, depthWrite: true });
    const ghosts = ghostGeo.map(() => material(HOLO));
    points(now0, halo, 'body-halo', 18); points(now0, glow, 'body-glow', 19).visible = look.glowGain > 0;
    points(now0, holo, 'body-recording', 20); points(now0, objectMat, 'body-held-object', 21);
    ghostGeo.forEach((geo, i) => points(geo, ghosts[i], `body-trail-${i + 1}`, 17));

    // Motes: dust in the warm light around the person, drifting up.
    const MN = 600, mote = { pos: new Float32Array(MN * 3), vel: new Float32Array(MN * 3), age: new Float32Array(MN).fill(9), life: new Float32Array(MN).fill(1), a: new Float32Array(MN), next: 0, carry: 0 };
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(mote.pos, 3).setUsage(THREE.DynamicDrawUsage));
    moteGeo.setAttribute('aAlpha', new THREE.BufferAttribute(mote.a, 1).setUsage(THREE.DynamicDrawUsage));
    moteGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
    const moteMat = new THREE.ShaderMaterial({ vertexShader: MOTE_VERT, fragmentShader: MOTE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        uniforms: { uScalePx: shared.uScalePx, uWorld: { value: 0.006 }, uMinPx: { value: 1 }, uTint: { value: new THREE.Vector3(1, 0.62, 0.3) }, uGain: { value: 2.2 }, uOpacity: { value: 0 } } });
    const motes = new THREE.Points(moteGeo, moteMat); motes.name = 'body-motes'; motes.frustumCulled = false; motes.renderOrder = 22; root.add(motes);
    // A faint warm pool on the floor under the person (it seats the body in the room).
    const poolMat = new THREE.ShaderMaterial({ vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: POOL_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        uniforms: { uTint: { value: new THREE.Vector3(1, 0.55, 0.2) }, uOpacity: { value: 0 } } });
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), poolMat); pool.name = 'body-floor-pool'; pool.position.z = 0.012; pool.renderOrder = 3; root.add(pool);
    // The measured figure: the person's points, and what they hold in the accent blue (steady, no glow), nothing else.
    if (measuredOnly) for (const child of root.children) child.visible = child.name === 'body-recording' || child.name === 'body-held-object';
    const guide = measuredOnly ? createDenBodyGuide(root) : null;
    // Keep additive overlap between body samples, then seal just the drawn dots
    // in depth before the two guide strokes render.
    const depth = measuredOnly && !engine.renderer?.isWebGPURenderer ? points(now0,
        material(COMMON + `void main() {
            if (length(gl_PointCoord - vec2(0.5)) > 0.5 || thinHead() || isObj() > 0.5 || vAlpha < .01) discard;
            gl_FragColor = vec4(0.0);
        }`, {}, {colorWrite:false, depthWrite:true}), 'body-guide-depth', 21.5) : null;
    if (depth) depth.visible = false;

    // The WebGPU path (?renderer=webgpu) can't run the GLSL above: there the layer hides it and draws through the TSL
    // twin in apartment-body-webgpu.mjs, from the same buffers and uniforms (the particles and the held object).
    let twin = null;
    if (engine.renderer?.isWebGPURenderer === true) {
        for (const o of [...root.children]) o.visible = false;
        const cb = new URL(import.meta.url).search;
        import(`./apartment-body-webgpu.mjs${cb}`).then(({ createBodySprites }) => {
            if (disposed) return;
            twin = createBodySprites({ B: now0.B, shared, body: holo.uniforms, held: objectMat.uniforms,
                guideDepth: measuredOnly, bodySwell: measuredOnly ? BODY_SWELL : null });
            for (const o of twin.objects) root.add(o);
            twin.update(now0.B.n);
        }).catch(error => console.warn('[home-3d] body layer: WebGPU twin unavailable', error));
    }

    let disposed = false, rafId = null, last = null, frames = [], period = 0.15, presence = 0, centroid = null, joints = {}, trackId = null, seen = null, poolOn = true;
    let speed = 0, prevCentroid = null, object = null, torso = null, measuredTop = null, measurementSeq = null;
    let scanPalette = false, showGuide = false, guideEmphasis = false, guideXY = null, positionOnly = false;
    const transition = measuredOnly ? measuredTransition(now0.B) : null;
    const scratch = new THREE.Vector3(), camWorld = new THREE.Vector3();
    const clip = new THREE.Matrix4(), lastClip = new THREE.Matrix4();
    let lastProjectionVersion = -1, screenCrown = null, projectedSpan = 0;

    function measureProjection(camera) {
        if (!camera || !measuredTop) return;
        root.updateWorldMatrix(true, false);
        clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(root.matrixWorld);
        const version = now0.g.attributes.position.version;
        if (lastProjectionVersion === version && lastClip.equals(clip)) return;
        lastClip.copy(clip);
        lastProjectionVersion = version;
        // The highest physical sample and the top of the silhouette can be
        // different on an oblique view. The connector and dot gain use the latter.
        const m = clip.elements, b = now0.B;
        let high = -Infinity, low = Infinity, crown = -1;
        for (let i = 0; i < b.n; i++) {
            if (b.kind[i] !== KIND.measured || b.alpha[i] < .01 || (b.head[i] > .35 && b.rand[i] > .45)) continue;
            const j = i * 3, x = b.pos[j], y = b.pos[j+1], z = b.pos[j+2];
            const w = m[3]*x + m[7]*y + m[11]*z + m[15], depth = m[2]*x + m[6]*y + m[10]*z + m[14];
            if (w <= 0 || depth < -w || depth > w) continue;
            const ndc = (m[1]*x + m[5]*y + m[9]*z + m[13]) / w;
            if (ndc > high) { high = ndc; crown = j; }
            if (ndc < low) low = ndc;
        }
        screenCrown = crown < 0 ? null : Array.from(b.pos.subarray(crown, crown+3));
        projectedSpan = crown < 0 ? 0 : high-low;
    }

    // Each measured layer has room for a full packet, but only its current person's live points need uploading.
    function markWritten(attribute, count) {
        if (measuredOnly) {
            attribute.clearUpdateRanges();
            attribute.addUpdateRange(0, count * attribute.itemSize);
        }
        attribute.needsUpdate = true;
    }

    function write(F, geo, fade = 1) {
        const B = geo.B;
        if (!F) { B.n = 0; geo.g.setDrawRange(0, 0); return; }
        mergeFrames(null, F, 1, B);
        if (fade !== 1) for (let i = 0; i < B.n; i++) B.alpha[i] *= fade;
        for (const attribute of Object.values(geo.g.attributes)) markWritten(attribute, B.n);
        geo.g.setDrawRange(0, B.n);
    }

    /* One stream frame. Returns false, drawing nothing new, for one that isn't a valid den-live-body-1 frame. A new
     * track replaces the old one at once (one person per layer). */
    function update(frame) {
        if (disposed || measuredOnly) return false;
        const F = decodeBodyFrame(frame);
        if (!F) return false;
        const at = now();
        if (trackId !== F.trackId) frames = [];
        const prev = frames[frames.length - 1];
        if (prev && F.captureTs <= prev.captureTs) return false;          // out of order or repeated
        if (prev) period += (Math.max(0.06, Math.min(0.5, at - prev.at)) - period) * 0.3;
        F.at = at; frames.push(F); if (frames.length > 4) frames.shift();
        trackId = F.trackId; seen = at; object = F.object;
        write(frames[frames.length - 2] || null, ghostGeo[0]); write(frames[frames.length - 3] || null, ghostGeo[1]);
        return true;
    }

    let currentMeasurement = null, exposedMeasurement = null;
    const exposedOrigin = new THREE.Vector3();
    const contact = new THREE.Vector4(0,0,0,0);
    const candidates = measuredOnly ? new Uint32Array(MAX_POINTS) : null;
    const walls = [0,1,2,3].map(i => shared['uSwellWall'+i].value);
    const gaps = [0,1,2,3].map(i => shared['uSwellGap'+i].value);
    let contactSample = null;
    function clearContact() {
        contact.w = 0;
    }
    function updateExposure() {
        const from = shared.uSwellOrigin.value;
        if (!root.visible || from.w < .5 || !currentMeasurement || !(shared.uSwellBodyFresh.value || shared.uSwellHeldProjection.value)) {
            exposedMeasurement = null;
            clearContact(); return;
        }
        if (exposedMeasurement !== currentMeasurement || exposedOrigin.x !== from.x
            || exposedOrigin.y !== from.y || exposedOrigin.z !== from.z) {
            measuredSwellVisibility(currentMeasurement, from, now0.B.swellVisible);
            contactSample = bodyContactSample(currentMeasurement,now0.B,from,shared.uSwellFloor.value,walls,gaps,candidates);
            markWritten(now0.g.attributes.aSwellVisible, now0.B.n);
            twin?.updateExposure(now0.B.n);
            exposedMeasurement = currentMeasurement;
            exposedOrigin.set(from.x,from.y,from.z);
        }
        if (contactSample && shared.uSwellContact) {
            // Read the chosen key from the displayed, interpolated draw buffer. An
            // older layer may retire later; it clears only its own contact vector.
            const j=contactSample.index*3, pos=now0.B.pos;
            contact.set(pos[j],pos[j+1],pos[j+2],contactSample.aperture);
            shared.uSwellContact.value=contact;
        } else clearContact();
    }

    function updateMeasured(frame, { afterHold = false } = {}) {
        if (disposed || !measuredOnly) return false;
        const at = now();
        // Collect starting positions from the last actual draw, even if a newer packet
        // interrupts a transition. Only the incoming frame's keys enter the draw buffers.
        if (!transition.prepare(frame, at, afterHold, !reduced())) return false;
        shared.uSwellHeldProjection.value = false;
        shared.uSwellBodyFresh.value = true;
        currentMeasurement = frame;
        write(frame, now0);
        transition.sample(at);
        updateExposure();
        twin?.update(now0.B.n);
        // The graph ends at the top of the visible measured body. A carried object can be higher.
        let highest = -1;
        for (let i = 0; i < frame.n; i++) {
            if (frame.kind[i] !== KIND.measured || frame.alpha[i] <= 0) continue;
            if (highest < 0 || frame.pos[i*3+2] > frame.pos[highest*3+2]) highest = i;
        }
        measuredTop = highest < 0 ? null : Array.from(frame.pos.subarray(highest*3,highest*3+3));
        trackId = frame.trackId;
        seen = at;
        centroid = frame.centroid;
        torso = frame.torso;
        measurementSeq = frame.seq;
        object = frame.object ?? null;
        presence = 1;
        return true;
    }

    function presentMeasured(at, finish) {
        if (!transition?.sample(at, finish)) return;
        markWritten(now0.g.attributes.position, now0.B.n);
        markWritten(now0.g.attributes.normal, now0.B.n);
        twin?.update(now0.B.n, true);
    }

    function clear() {
        if (disposed) return;
        frames = []; trackId = null; seen = null; centroid = null; prevCentroid = null; joints = {};
        torso = null; measuredTop = null; screenCrown = null; measurementSeq = null; object = null; speed = 0; presence = 0; period = 0.15;
        if (guide) guide.root.visible = false;
        if (depth) depth.visible = false;
        twin?.setGuideDepth(false);
        transition?.reset();
        shared.uSwellBodyFresh.value = false;
        shared.uSwellHeldProjection.value = false;
        currentMeasurement = exposedMeasurement = null;
        contactSample = null;
        clearContact();
        write(null, now0);
        for (const geo of ghostGeo) write(null, geo);
        for (const mat of [holo, objectMat, glow, halo, ...ghosts, moteMat, poolMat]) mat.uniforms.uOpacity.value = 0;
        mote.a.fill(0); mote.age.fill(9); mote.next = 0; mote.carry = 0;
        twin?.update(0);
    }

    function spawnMotes(dt, n, B) {
        if (!n || reduced()) return;
        mote.carry += dt * look.motes;
        while (mote.carry >= 1) {
            mote.carry -= 1;
            const k = Math.floor(Math.random() * n); if (B.kind[k] > 4.5 || B.alpha[k] < 0.3) continue;
            const j = mote.next; mote.next = (mote.next + 1) % MN;
            for (let q = 0; q < 3; q++) mote.pos[j * 3 + q] = B.pos[k * 3 + q] + (Math.random() - 0.5) * 0.04;
            mote.vel[j * 3] = (Math.random() - 0.5) * 0.03; mote.vel[j * 3 + 1] = (Math.random() - 0.5) * 0.03; mote.vel[j * 3 + 2] = 0.05 + Math.random() * 0.03;
            mote.age[j] = 0; mote.life[j] = 1.5 + Math.random() * 2;
        }
    }
    function stepMotes(dt) {
        for (let j = 0; j < MN; j++) {
            if (mote.age[j] >= mote.life[j]) { mote.a[j] = 0; continue; }
            mote.age[j] += dt; for (let q = 0; q < 3; q++) mote.pos[j * 3 + q] += mote.vel[j * 3 + q] * dt;
            const t = mote.age[j] / mote.life[j]; mote.a[j] = Math.sin(Math.PI * Math.min(1, t)) * 0.6;
        }
        moteGeo.attributes.position.needsUpdate = true; moteGeo.attributes.aAlpha.needsUpdate = true;
    }

    function currentZoom() {
        if (typeof zoomT === 'function') { const z = zoomT(); if (Number.isFinite(z)) return Math.max(0, Math.min(1, z)); }
        if (!centroid || !engine.camera) return 1;
        parent.updateWorldMatrix(true, false);
        scratch.set(centroid[0], centroid[1], centroid[2]); parent.localToWorld(scratch);
        engine.camera.getWorldPosition(camWorld);
        return zoomRatio(camWorld.distanceTo(scratch));
    }

    /* Advance the interpolation, the flicker, the motes and the fades by dt seconds. */
    function tick(dt) {
        if (disposed) return;
        // A held measurement keeps its brightness and band phase between camera samples.
        const at = now(), step = Math.max(0, Math.min(0.1, dt)), still = measuredOnly || reduced();
        shared.uTime.value = still ? 0 : at;
        const camera = engine.camera, renderer = engine.renderer;
        if (camera?.fov) {
            const h = renderer?.getDrawingBufferSize ? renderer.getDrawingBufferSize(new THREE.Vector2()).y : 900;
            shared.uScalePx.value = h / (2 * Math.tan(camera.fov * Math.PI / 360));
        }
        if (measuredOnly) {
            shared.uContactMinPx.value = BODY_SWELL.minContactCssPx * (renderer?.getPixelRatio?.() ?? 1);
            presentMeasured(at, reduced());
            updateExposure();
            shared.uSizeMul.value = scanPalette ? 1 : 1 + 0.25 * currentZoom();
            const minPx = scanPalette ? 1.3 * (renderer?.getPixelRatio?.() || 1) : look.minPx;
            holo.uniforms.uMinPx.value = minPx;
            if (depth) depth.material.uniforms.uMinPx.value = minPx;
            shared.uFlicker.value = still || scanPalette ? 1 : 0.93 + 0.05 * Math.sin(at * 31) + 0.03 * Math.sin(at * 77);
            const {clientWidth:w, clientHeight:h} = renderer?.domElement || {};
            if (scanPalette && camera && h > 0 && measuredTop) {
                shared.uTime.value = 0;
                measureProjection(camera);
                const height = projectedSpan * h / 2;
                holo.uniforms.uGain.value = 1.12 * Math.sqrt(height / 182);
            }
            const guided = scanPalette && showGuide && (positionOnly || measuredTop) && root.visible;
            guide.update(camera, w, h, guided ? guideXY || centroid : null, positionOnly ? null : torso, guideEmphasis);
            if (depth) depth.visible = guide.root.visible && !positionOnly;
            twin?.setGuideDepth?.(guide.root.visible && !positionOnly);
            holo.uniforms.uOpacity.value = presence; objectMat.uniforms.uOpacity.value = presence;
            return;
        }
        const fresh = seen != null && at - seen < GONE_S;
        presence += ((fresh && frames.length ? 1 : 0) - presence) * (1 - Math.exp(-step / (fresh ? 0.35 : FADE_S)));
        if (!fresh && presence < 0.02 && frames.length) clear();

        let n = 0;
        if (frames.length) {
            const C = frames[frames.length - 1], P = frames.length > 1 ? frames[frames.length - 2] : null;
            const s = still || !P ? 1 : Math.min(1, (at - C.at) / period);
            n = mergeFrames(P, C, s, now0.B);
            for (const name of Object.keys(now0.g.attributes)) now0.g.attributes[name].needsUpdate = true;
            now0.g.setDrawRange(0, n);
            joints = mergeJoints(P, C, s);
            const target = C.centroid && P?.centroid ? P.centroid.map((x, k) => x + (C.centroid[k] - x) * s) : C.centroid;
            if (target) centroid = centroid ? centroid.map((x, k) => x + (target[k] - x) * (1 - Math.exp(-step / 0.3))) : target.slice();
            if (centroid && prevCentroid && step > 0) speed += (Math.hypot(centroid[0] - prevCentroid[0], centroid[1] - prevCentroid[1]) / step - speed) * Math.min(1, step / 0.4);
            if (centroid) prevCentroid = centroid.slice();
        }
        const zt = currentZoom();
        shared.uSizeMul.value = 1 + 0.25 * zt;
        const flicker = still ? 1 : 0.93 + 0.05 * Math.sin(at * 31) + 0.03 * Math.sin(at * 77) + (Math.random() < 0.02 ? -0.12 : 0);
        shared.uFlicker.value = flicker;
        const g = at % 6.5, z0 = 0.4 + 0.9 * ((Math.floor(at / 6.5) * 0.37) % 1);
        shared.uGlitch.value.set(!still && g < 0.16 ? z0 : 9, !still && g < 0.16 ? z0 + 0.1 : 9, 0.02 * Math.sin(at * 90));
        holo.uniforms.uOpacity.value = presence; objectMat.uniforms.uOpacity.value = presence;
        glow.uniforms.uOpacity.value = presence * (1 - 0.6 * zt); halo.uniforms.uOpacity.value = presence * 0.035;
        const trails = look.trails || [0.4, 0.18];
        ghosts[0].uniforms.uOpacity.value = still ? 0 : presence * trails[0]; ghosts[1].uniforms.uOpacity.value = still ? 0 : presence * trails[1];
        moteMat.uniforms.uOpacity.value = presence;
        poolMat.uniforms.uOpacity.value = poolOn ? presence * look.pool * (1 - 0.5 * zt) : 0;
        if (centroid) pool.position.set(centroid[0], centroid[1], 0.012);
        spawnMotes(step, n, now0.B); stepMotes(step);
        twin?.update(now0.B.n);
    }

    if (animate && typeof requestAnimationFrame === 'function') {
        const frame = time => {
            if (disposed) return;
            tick(last == null ? 0 : (time - last) / 1000);
            last = time;
            rafId = requestAnimationFrame(frame);
        };
        rafId = requestAnimationFrame(frame);
    }

    return {
        root,
        update,
        updateMeasured,
        setLastMeasured(held) {
            shared.uSwellHeldProjection.value = false;
            shared.uSwellBodyFresh.value = !held && !disposed && seen != null;
            if (held && !disposed) presentMeasured(now(), true);
            if (!disposed && measuredOnly) updateExposure();
        },
        setSwellHeldProjection(active) {
            // Projection only uses the retained camera geometry. Its freshness and lifetime belong to the body stream.
            shared.uSwellHeldProjection.value = active && !disposed && !!currentMeasurement && !shared.uSwellBodyFresh.value;
            if (!disposed && measuredOnly) updateExposure();
        },
        clear,
        tick,
        measuredTop: () => measuredTop && {trackId,point:measuredTop.slice()},
        swellContact: () => root.visible && shared.uSwellBodyFresh.value && contact.w > 0
            ? {trackId, point: contact.clone()} : null,
        measuredCrown() {
            if (!measuredTop) return null;
            measureProjection(engine.camera);
            return screenCrown && {trackId, point:screenCrown.slice()};
        },
        setScanGuide(visible, emphasis, xy = null, floorOnly = false) {
            showGuide = visible; guideEmphasis = emphasis; guideXY = xy; positionOnly = floorOnly;
        },
        setScanPalette(enabled) {
            scanPalette = enabled;
            shared.uScan.value = enabled ? 1 : 0;
            holo.uniforms.uGain.value = look.gain;
            shared.uTint.value.set(...(enabled?[1,1,1]:look.tint));
            shared.uCore.value.set(...(enabled?[1,1,1]:look.core));
            objectMat.uniforms.uTint.value.set(...(enabled?[237/255,237/255,237/255]:look.object));
        },
        /* The floor pool off (the Lighting view: a warm glow on the floor could read as a lamp's). */
        setPool(on) { poolOn = on !== false; },
        /* What the labels need, in the apartment frame: the interpolated joints, the smoothed centroid, ground speed,
         * the held object's points (every 3rd) and this frame's object label. */
        captionSnapshot() { return { trackId, presence, centroid, torso }; },
        snapshot() {
            const B = now0.B, objectPoints = [];
            for (let i = 0; i < B.n; i += 3) if (B.kind[i] === KIND.heldObject && B.alpha[i] > 0.3) objectPoints.push([B.pos[i * 3], B.pos[i * 3 + 1], B.pos[i * 3 + 2]]);
            // A located object always gets its marker: unnamed (the labels' "Held object" pill) when the frame names none.
            const held = objectPoints.length > 8 ? object ?? { label: null, confidence: null } : null;
            if (measuredOnly) return { trackId, presence, centroid: centroid && centroid.slice(), torso, measurementSeq,
                measurementScope: currentMeasurement?.measurementScope, captureTs: currentMeasurement?.captureTs,
                joints: {}, objectPoints, object: held };
            return { trackId, presence, centroid: centroid && centroid.slice(), joints: { ...joints }, speed, objectPoints, object: held };
        },
        status: () => ({ trackId, frames: measuredOnly ? Number(seen != null) : frames.length, points: now0.B.n, presence, period_s: period, since_s: seen == null ? null : now() - seen,
            webgpu: !!twin }),
        dispose() {
            if (disposed) return;
            disposed = true;
            clearContact();
            transition?.reset();
            if (rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
            parent.remove(root);
            if (twin) { root.remove(...twin.objects); twin.dispose(); }   // their quad is three's shared Sprite geometry
            release(root);
        },
    };
}
