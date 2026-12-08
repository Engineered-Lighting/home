/* Den labels on the scan, in the den's apartment frame (z up, metres, floor at 0). Presentation only: no DOM, no network,
 * no lighting or identity API. home-den-labels-view.mjs holds the labels and calls set().
 *
 * Two looks. With the Labels tool open, each label is an upright box, a faint fill and its edges; the boxes share one unit
 * geometry, scaled per label, so a drag costs no new geometry. Outside the tool (the quiet look, the owner's pick of
 * 2026-11-14) each label is drawn by its corners alone: short ticks from each end of each edge (home-den-labels-core.mjs
 * labelEdges), brighter when the label is in use, and drawn in to whole edges with a faint fill while it has the pointer.
 * tick() eases between them. The fills are what a click or a hover hits to pick a label (meshes()), in both looks. */
import * as THREE from 'three';
import { labelEdges, edgeSegments } from '../home-den-labels-core.mjs';
const { DEN_SWELL_PRO_ID, isConfirmedDenSwellPro, isDenSwellSource } = await import(`../home-den-long-swell-clock.mjs${new URL(import.meta.url).search}`);

const COLORS = Object.freeze({ label: 0xb8d8ff, focus: 0xddeaff, selected: 0x45dfff, check: 0xffb224 });
/* The quiet look: k is how far the ticks are drawn in (0 corners, 1 whole edges), a their opacity, f the fill's. */
export const QUIET = Object.freeze({
    rest: Object.freeze({ k: 0, a: .34, f: 0 }),
    use: Object.freeze({ k: .1, a: .62, f: 0 }),
    focus: Object.freeze({ k: 1, a: .9, f: .045 }),
    off: Object.freeze({ k: 0, a: 0, f: 0 }),
});
const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitEdges = new THREE.EdgesGeometry(unitBox);
// Seconds to most of the way there: drawing in is quicker than letting go, so a pass of the pointer leaves no flicker.
const RISE_S = .05, FALL_S = .085;

// A regular mesh preserves the room depth test on both renderer backends.
// Across each 4.5 CSS-pixel strip, the middle three of nine texels form
// the 1.5px foreground. The other six supply its dark keyline.
function strokeProfile() {
    const data = new Uint8Array(9 * 4);
    for (let i = 0; i < 9; i++) {
        const ink = i >= 3 && i < 6 ? 255 : 0;
        data.set([ink, ink, ink, 255], i * 4);
    }
    const map = new THREE.DataTexture(data, 9, 1);
    map.magFilter = map.minFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    return map;
}

function labelStroke(segments, map) {
    const geometry = new THREE.BufferGeometry(), uv = [], indices = [];
    for (let i = 0; i < segments; i++) {
        const j = i * 4;
        uv.push(0, .5, 1, .5, 0, .5, 1, .5);
        indices.push(j, j+1, j+2, j+2, j+1, j+3);
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(segments * 12), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.setIndex(indices);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false,
        side: THREE.DoubleSide, forceSinglePass: true, toneMapped: false }));
    mesh.name = 'Virtual label strokes';
    mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.raycast = () => {};
    return mesh;
}

// The plate's local +Y axis points into the room. The rounded rim follows the
// saved face, with a soft falloff just outside its edge.
function createReceiverFace(pointMarker) {
    const size = 96, extent = 1.36, rgba = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const px = ((x + .5) / size - .5) * extent, pz = ((y + .5) / size - .5) * extent;
        const dx = Math.abs(px) - .448, dz = Math.abs(pz) - .448;
        const edge = pointMarker ? Math.hypot(px, pz) - .44
            : Math.hypot(Math.max(0, dx), Math.max(0, dz)) + Math.min(0, Math.max(dx, dz)) - .052;
        const rim = Math.exp(-Math.pow((edge + .031) / .058, 2));
        const center = Math.exp(-3 * (px * px + pz * pz));
        const light = edge <= 0 ? Math.max(rim, .66 * center) : 0;
        const i = (y * size + x) * 4;
        rgba[i] = 255;
        rgba[i + 1] = 150 + 101 * light;
        rgba[i + 2] = 39 + 177 * light;
        rgba[i + 3] = edge <= 0 ? 255 : 178 * Math.exp(-edge / .048);
    }
    const map = new THREE.DataTexture(rgba, size, size);
    map.colorSpace = THREE.SRGBColorSpace;
    map.minFilter = THREE.LinearFilter; map.magFilter = THREE.LinearFilter; map.needsUpdate = true;
    const options = { map, transparent: true, depthTest: true, depthWrite: false, toneMapped: false };
    let face;
    if (pointMarker) {
        // The radial pulse returns to the picked point. Its glow stays legible from any view.
        face = new THREE.Sprite(new THREE.SpriteMaterial(options));
        face.scale.set(extent, extent, 1);
    } else {
        const material = new THREE.MeshBasicMaterial({ ...options, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
        face = new THREE.Mesh(new THREE.PlaneGeometry(extent, extent), material);
        face.rotation.x = -Math.PI / 2;
        face.position.y = .502;
    }
    face.name = 'den-swell-receiver-face';
    face.raycast = () => {};
    face.renderOrder = 4; face.visible = false;
    return face;
}

function createProFacingArrow() {
    // Real apartment metres. The handle's pick-box size is unrelated to its saved yaw or to radar range.
    // Three's lathe axis is +Y, the same local forward axis as the saved label box.
    const profile = [[0, 0], [.014, 0], [.014, .29], [.056, .29], [0, .44]];
    const geometry = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 12);
    const material = new THREE.MeshBasicMaterial({ color: COLORS.selected, toneMapped: false, depthWrite: false });
    const arrow = new THREE.Mesh(geometry, material);
    arrow.name = 'den-pro-facing';
    arrow.raycast = () => {};
    arrow.renderOrder = 5;
    // While editing a wall mount, the tip can turn inside the wall. Keep just that
    // occluded part faintly visible until the owner turns it back into the room.
    const ghost = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color: COLORS.selected, toneMapped: false, transparent: true, opacity: .26,
        depthWrite: false, depthFunc: THREE.GreaterDepth,
    }));
    ghost.name = 'den-pro-facing-occluded';
    ghost.raycast = () => {};
    ghost.renderOrder = 5;
    arrow.add(ghost);
    return { arrow, ghost };
}
export function attachApartmentLabelsLayer(engine) {
    const parent = engine?.apartmentRoot;
    if (!parent || typeof parent.add !== 'function') throw Error('apartment_labels_root_missing');
    const root = new THREE.Group();
    root.name = 'home-den-labels-owned';
    root.userData.noLightingAuthority = true;
    parent.add(root);
    const boxes = new Map();
    let disposed = false, quiet = false, virtualMarks = null, profile = null;
    const localToView = new THREE.Matrix4(), projection = new THREE.Matrix4(), inverse = new THREE.Matrix4();
    const start = new THREE.Vector3(), end = new THREE.Vector3(), nearPoint = new THREE.Vector3(), corner = new THREE.Vector3();
    const viewport = new THREE.Vector2();
    let previousWidth = 0, previousHeight = 0;
    const previousRender = engine.scene?.onBeforeRender;
    function projectStrokes(renderer, scene, camera, target) {
        previousRender?.call(scene, renderer, scene, camera, target);
        if (!quiet || !virtualMarks || camera !== engine.camera) return;
        renderer.getSize(viewport);
        const width = viewport.x, height = viewport.y;
        if (!width || !height) return;
        localToView.multiplyMatrices(camera.matrixWorldInverse, root.matrixWorld);
        inverse.multiplyMatrices(camera.projectionMatrix, localToView);
        const moved = !projection.equals(inverse) || previousWidth !== width || previousHeight !== height;
        projection.copy(inverse);
        inverse.invert();
        previousWidth = width; previousHeight = height;
        for (const entry of boxes.values()) {
            const mesh = entry.stroke, source = entry.ticks.geometry.attributes.position;
            if (!mesh?.visible || !source || (!moved && mesh.userData.sourceVersion === source.version)) continue;
            const dest = mesh.geometry.attributes.position;
            let quads = 0;
            for (let i = 0; i < source.count; i += 2) {
                start.fromBufferAttribute(source, i).applyMatrix4(localToView);
                end.fromBufferAttribute(source, i + 1).applyMatrix4(localToView);
                // Clipping before the perspective divide prevents an edge behind the
                // eye from projecting backwards across the room.
                const near = -camera.near;
                if (start.z >= near && end.z >= near) continue;
                if (start.z >= near || end.z >= near) {
                    nearPoint.lerpVectors(start, end, (near-start.z)/(end.z-start.z));
                    (start.z >= near ? start : end).copy(nearPoint);
                }
                start.applyMatrix4(camera.projectionMatrix); end.applyMatrix4(camera.projectionMatrix);
                const dx = (end.x - start.x) * width, dy = (end.y - start.y) * height;
                const length = Math.hypot(dx,dy);
                if (length < .001) continue;
                const nx = -dy / length * 4.5 / width, ny = dx / length * 4.5 / height;
                for (let j = 0; j < 4; j++) {
                    const p = j < 2 ? start : end, side = j % 2 ? 1 : -1;
                    corner.set(p.x + side*nx, p.y + side*ny, p.z).applyMatrix4(inverse);
                    dest.setXYZ(4*quads+j, corner.x, corner.y, corner.z);
                }
                quads++;
            }
            dest.needsUpdate = true;
            mesh.geometry.setDrawRange(0, quads * 6);
            mesh.userData.sourceVersion = source.version;
        }
    }
    // Scene.onBeforeRender runs after the rig and before geometry upload.
    if (engine.scene) engine.scene.onBeforeRender = projectStrokes;

    function make(id) {
        const group = new THREE.Group();
        const fill = new THREE.Mesh(unitBox, new THREE.MeshBasicMaterial({ color: COLORS.label, transparent: true, opacity: .06, depthWrite: false }));
        const edges = new THREE.LineSegments(unitEdges, new THREE.LineBasicMaterial({ color: COLORS.label, transparent: true, opacity: .7, depthWrite: false }));
        const tickGeometry = new THREE.BufferGeometry();
        const ticks = new THREE.LineSegments(tickGeometry, new THREE.LineBasicMaterial({ color: COLORS.label, transparent: true, opacity: 0, depthWrite: false }));
        ticks.frustumCulled = false; ticks.visible = false;
        fill.userData.labelId = id;
        fill.renderOrder = edges.renderOrder = ticks.renderOrder = 3;
        group.add(fill, edges);
        root.add(group, ticks);
        return { id, group, fill, edges, ticks, stroke: null, shape: '', lines: [], positions: null, drawnK: -1,
            k: 0, a: 0, f: 0, want: QUIET.off, focus: false };
    }
    function drop(id) {
        const entry = boxes.get(id);
        if (!entry) return;
        if (entry.receiver) {
            if (entry.receiver.isMesh) entry.receiver.geometry.dispose();
            entry.receiver.material.map.dispose(); entry.receiver.material.dispose();
        }
        if (entry.facing) {
            const { arrow, ghost } = entry.facing;
            arrow.geometry.dispose();
            arrow.material.dispose();
            ghost.material.dispose();
            root.remove(arrow);
        }
        entry.fill.material.dispose(); entry.edges.material.dispose();
        entry.ticks.material.dispose(); entry.ticks.geometry.dispose();
        dropStroke(entry);
        root.remove(entry.group, entry.ticks);
        boxes.delete(id);
    }
    function dropStroke(entry) {
        if (!entry.stroke) return;
        root.remove(entry.stroke);
        entry.stroke.material.dispose(); entry.stroke.geometry.dispose();
        entry.stroke = null;
    }
    function drawTicks(entry) {
        edgeSegments(entry.lines, entry.k, entry.positions);
        entry.ticks.geometry.attributes.position.needsUpdate = true;
        entry.drawnK = entry.k;
    }
    function paintQuiet(entry) {
        entry.ticks.material.opacity = entry.a;
        entry.ticks.visible = !virtualMarks && !entry.scanOwnsRadar && entry.a > .003;
        entry.ticks.material.color.setHex(entry.focus ? COLORS.focus : COLORS.label);
        const drawStroke = !!virtualMarks && !virtualMarks.has(entry.id) && entry.a > .003;
        if (drawStroke && !entry.stroke) {
            profile ||= strokeProfile();
            entry.stroke = labelStroke(entry.positions.length / 6, profile);
            root.add(entry.stroke);
        }
        if (entry.stroke) {
            if (drawStroke && !entry.stroke.visible) entry.stroke.userData.sourceVersion = -1;
            entry.stroke.visible = drawStroke;
            entry.stroke.material.opacity = entry.a;
            entry.stroke.material.color.setHex(entry.focus ? 0xffffff : 0xdedede);
        }
        entry.fill.material.opacity = entry.f;
        entry.fill.material.visible = !entry.scanOwnsRadar && entry.f > .002;
        if (Math.abs(entry.k - entry.drawnK) > .001) drawTicks(entry);
    }

    /* labels: den-room-labels-1 labels.
     *   Without quiet: the Labels tool's look. selectedId is drawn bright; check draws them all amber ("check these");
     *   faint is the quieter drawing.
     *   quiet: a Map of label id → 'rest' | 'use' | 'focus' | 'off' (a label missing from it is 'rest'). The quiet look
     *   eases there in tick(); a label's first look, and every change between the two looks, is drawn at once. */
    function set(labels, { selectedId = null, check = false, faint = false, quiet: states = null, scanMarks = null,
        virtualScan = !!scanMarks, proFacingConfirmed = false, isolatePro = false } = {}) {
        if (disposed) return;
        const live = new Set(), wasQuiet = quiet, wasVirtual = !!virtualMarks;
        quiet = states instanceof Map;
        virtualMarks = quiet && virtualScan ? scanMarks : null;
        for (const label of labels || []) {
            const { centre_m: c, size_m: s, yaw_deg: yaw } = label.box;
            live.add(label.id);
            const fresh = !boxes.has(label.id);
            const entry = boxes.get(label.id) || make(label.id);
            boxes.set(label.id, entry);
            entry.scanOwnsRadar = quiet && !!scanMarks?.has(label.id) && isDenSwellSource(label.id);
            entry.receivesPulse = label.id === DEN_SWELL_PRO_ID
                ? isConfirmedDenSwellPro(label)
                : label.on_wall === true;
            if (entry.receiver && (!entry.receivesPulse || !quiet || states.get(label.id) !== 'focus')) entry.receiver.visible = false;
            entry.group.position.set(c[0], c[1], c[2]);
            entry.group.rotation.set(0, 0, yaw * Math.PI / 180);
            entry.group.scale.set(s[0], s[1], Math.max(s[2], .01));
            // Preserve the registered pick surfaces while the owner works on the Pro alone.
            entry.group.visible = quiet || !isolatePro || (label.id === DEN_SWELL_PRO_ID && selectedId === label.id);
            if (label.id === DEN_SWELL_PRO_ID) {
                const show = entry.receivesPulse && (quiet ? !entry.scanOwnsRadar && proFacingConfirmed && states.get(label.id) === 'focus' : label.id === selectedId);
                if (show && !entry.facing) {
                    entry.facing = createProFacingArrow();
                    root.add(entry.facing.arrow);
                }
                if (entry.facing) {
                    const { arrow, ghost } = entry.facing;
                    arrow.visible = show;
                    ghost.visible = !quiet;
                    arrow.position.copy(entry.group.position);
                    arrow.quaternion.copy(entry.group.quaternion);
                }
            }
            if (!quiet) {
                if (entry.stroke) entry.stroke.visible = false;
                const selected = label.id === selectedId, color = check ? COLORS.check : selected ? COLORS.selected : COLORS.label;
                entry.fill.material.color.setHex(color); entry.edges.material.color.setHex(color);
                entry.fill.material.opacity = selected ? .13 : faint ? .035 : .06;
                entry.fill.material.visible = true;
                entry.edges.material.opacity = selected ? 1 : faint ? .45 : .7;
                entry.edges.visible = true; entry.ticks.visible = false;
                continue;
            }
            entry.edges.visible = false;
            entry.fill.material.color.setHex(COLORS.label);
            const shape = JSON.stringify([label.box, label.on_wall]);
            if (shape !== entry.shape) {
                dropStroke(entry);
                entry.shape = shape;
                entry.lines = labelEdges(label);
                entry.positions = new Float32Array(entry.lines.length * 12);
                entry.ticks.geometry.setAttribute('position', new THREE.BufferAttribute(entry.positions, 3).setUsage(THREE.DynamicDrawUsage));
                entry.drawnK = -1;
            }
            const look = states.get(label.id) || 'rest';
            entry.want = QUIET[look] || QUIET.rest;
            if (virtualMarks && entry.want.a > 0) entry.want = {...entry.want, a: look === 'focus' ? 1 : .94};
            entry.focus = look === 'focus';
            if (fresh || !wasQuiet || wasVirtual !== !!virtualMarks) { entry.k = entry.want.k; entry.a = entry.want.a; entry.f = entry.want.f; }
            paintQuiet(entry);
        }
        for (const id of [...boxes.keys()]) if (!live.has(id)) drop(id);
    }

    /* Each frame: ease the quiet look towards what set() asked for. reduced (prefers-reduced-motion) jumps. */
    function tick(dt, { reduced = false } = {}) {
        if (disposed || !quiet) return;
        const step = (value, target) => {
            if (reduced || !(dt > 0)) return target;
            const next = value + (target - value) * (1 - Math.exp(-dt / (target > value ? RISE_S : FALL_S)));
            return Math.abs(next - target) < .002 ? target : next;
        };
        for (const entry of boxes.values()) {
            const { want } = entry;
            if (entry.k === want.k && entry.a === want.a && entry.f === want.f) continue;
            entry.k = step(entry.k, want.k); entry.a = step(entry.a, want.a); entry.f = step(entry.f, want.f);
            paintQuiet(entry);
        }
    }

    return {
        set,
        tick,
        setPlateArrival(id, gain) {
            const entry = boxes.get(id);
            if (!entry || disposed) return;
            const active = quiet && entry.focus && entry.receivesPulse && Number.isFinite(gain) && gain > .002;
            if (!active) { if (entry.receiver) entry.receiver.visible = false; return; }
            if (!entry.receiver) {
                entry.receiver = createReceiverFace(id === DEN_SWELL_PRO_ID);
                entry.group.add(entry.receiver);
            }
            entry.receiver.material.opacity = Math.min(1, gain);
            entry.receiver.visible = true;
        },
        meshes: () => [...boxes.values()].map(entry => entry.fill),
        count: () => boxes.size,
        /* For Home's tests: how each label is drawn now. */
        looks: () => Object.fromEntries([...boxes].map(([id, entry]) => [id, quiet
            ? { quiet: true, k: entry.k, opacity: entry.a, fill: entry.f, ticks: entry.ticks.visible || !!entry.stroke?.visible, edges: entry.edges.visible }
            : { quiet: false, opacity: entry.edges.material.opacity, fill: entry.group.visible ? entry.fill.material.opacity : 0,
                ticks: entry.ticks.visible, edges: entry.group.visible && entry.edges.visible }])),
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const id of [...boxes.keys()]) drop(id);
            if (engine.scene?.onBeforeRender === projectStrokes) engine.scene.onBeforeRender = previousRender;
            profile?.dispose();
            parent.remove(root);
        },
    };
}
