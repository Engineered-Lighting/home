/* Ordinary Apartment presentation of saved equipment proposals.
 * A socket anchor can display a symbolic fixture before its optical offset is
 * measured. The fixture body and aim preview are display models, never registered
 * fixture geometry, live execution, photometry or a physical command. */
import * as THREE from 'three';
const [Spotlight] = await Promise.all([
    import(`./equipment-spotlight-visual.mjs${new URL(import.meta.url).search}`),
    import(`../home-den-fixtures.js${new URL(import.meta.url).search}`),
    import(`../home-apartment-aiming.js${new URL(import.meta.url).search}`),
]);

const Den = globalThis.HomeDenFixtures;
const Aiming = globalThis.HomeApartmentAiming;
const PROFILE = Den.defaultFixture();
const DEG = Math.PI / 180;
const copy = value => JSON.parse(JSON.stringify(value));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const MAX_EQUIPMENT = 32;
const MAX_SPAN = 100;
// Ordinary viewing has no commissioned mechanical travel. Do not inherit a
// prototype gimbal's travel limits into this display-only exploration control.
const VIRTUAL_LIMITS = Object.freeze({ pan_min_deg: -180, pan_max_deg: 180,
    tilt_min_deg: -90, tilt_max_deg: 90, limit_role: 'virtual_preview', physical_travel: 'unknown' });
// Illustrative exterior proportions, not surveyed or manufactured dimensions. The tube isn't drawn; sources, picks and
// receivers keep these values (the radial strips' centreline at -TUBE_HEIGHT / 2, the downlight at the tube's foot).
const TUBE_RADIUS = .04, TUBE_HEIGHT = .16;
const DISPLAY_PIVOT_Z = -.14;
// The drawn fixture (the owner, 2026-11-14): a short cylinder of frosted, almost opaque white glass, 6 in across and
// 3 in tall: minimal, never a lifelike lamp. The robotic spot under it isn't drawn; its beam is, from a small glow
// where it starts. The body is centred on the radial strips' centreline, the pick's centre. Lit, the glass glows from
// inside in the channel's warm white, hottest at the middle, and the light blooms out past it: each radial zone across
// its 60 degrees of the side, its edges shared softly with its neighbours' so all six on read as one band; the
// downlight across the base and below it. A flat collar around it marks
// a fixture a person's hand holds (solid, ice, the colour Home gives people) or a spot aimed and waiting dark
// (dashed, warm). Echo's spot-only fixtures are a small glass orb. Drawing only: none of this moves a source, pick,
// handle or receiver.
const BODY_RADIUS = .0762, BODY_HEIGHT = .0762, BODY_OPACITY = .93, BODY_TINT = 0xf2f4f6, ORB_CORE_RADIUS = .03, ORB_OFF = 0xa3a9b0;
const MARK_HELD = 0xb8d8ff, MARK_AIMED = 0xffb066;
const COLLAR = { body: [.098, .108], orb: [.046, .053] }, COLLAR_DASHES = 16;
// A zone's glow is even across 2 x ZONE_FLAT_DEG and fades over ZONE_EDGE_DEG each side, where its neighbour's rises.
const ZONE_FLAT_DEG = 22, ZONE_EDGE_DEG = 16;
// The inner light's colour: the channel's display white, softened toward white; its strength eases up from the level
// so a dim channel still reads as on.
const GLOW_WHITENESS = .3, SIDE_GLOW = .8, BASE_GLOW = .75, SPOT_GLOW = .5, SPOT_GLOW_SIZE = .09;
// The bloom: a soft camera-facing glow where a zone's light leaves the glass (at its middle on the side, just below the
// base for the downlight), warmer than the glass, so the light reads as filling the air around the fixture.
const BLOOM_WHITENESS = .15, BLOOM_OPACITY = .42, BLOOM_SIZE = .3, ORB_BLOOM_SIZE = .26, BASE_BLOOM_OPACITY = .38, BASE_BLOOM_SIZE = .34, BASE_BLOOM_DROP = .03;
const glowWhite = (kelvin, target) => target.setRGB(1, 1, 1).lerp(displayWhite(kelvin), 1 - GLOW_WHITENESS);
const bloomWhite = (kelvin, target) => target.setRGB(1, 1, 1).lerp(displayWhite(kelvin), 1 - BLOOM_WHITENESS);
const glowStrength = level => Math.pow(clamp(level, 0, 1), .6);
const RADIAL_FADE_MS = 160, RADIAL_SETTLED_LEVEL = .0005, RADIAL_SETTLED_KELVIN = 2;
// The coordinator's spot (den-live's light direction): its level arrives as the level train's committed steps, about
// one a 0.1 s tick, and is eased between them over this time; its glide is drawn on the board's S-curve every frame.
const SPOT_EASE_MS = 120, SPOT_SETTLED_LEVEL = .002;
// A person's hand on a fixture the coordinator owns. The owner's principle (2026-11-14): the coordinator coexists with
// the person, predicts the best light, never blocks a change, and learns from it. So no change is refused: a person's
// change holds its fixture, and the coordinator's rows, room glow and Stop pass it by until den-live has a new reason
// to act (home-den-spot-playback.mjs ends the hold from den-live's snapshot), Resume, or the coordinator turning on.
// Changes to one fixture that follow each other within this long are one settled change, reported once to
// onHandChange's listeners: {phase: 'settled', fixture_id, label, reason, before, after, at_ms}, with only the keys that
// changed (and {phase: 'start', fixture_id} as the burst starts).
export const HAND_SETTLE_MS = 800;
// den-live's reasons for a spot aimed at its target and dark, waiting: the fixture shows them with its dashed collar.
const AIMED_REASONS = new Set(['pre_aim', 'standby']);
const RADIAL_OFF_COLOR = new THREE.Color(0x283039);
// SPEC Aim lifecycle: Set aim moves the warm beam to its new target with a
// 650 ms sweep (ease-out cubic, as in the prototype), instant under reduced
// motion. Drawing only: state, targets, readback, the descriptor, the pick and
// the aim handle take the new aim at once.
export const AIM_SWEEP_MS = 650;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const vector = (value, length = 3) => Array.isArray(value) && value.length === length && value.every(finite);
const unit = value => vector(value) && Math.abs(Math.hypot(...value) - 1) < 1e-6;
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 160;
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const bindingKeys = ['content_revision', 'registration_version', 'manifest_digest', 'frame_digest', 'canonical_collision_digest'];
const sameBinding = (a, b) => bindingKeys.every(key => a[key] === b[key]);
const metadata = Object.freeze({ truth_role: 'virtual_preview', presentation: 'symbolic_fixture',
    geometry_role: 'non_metric_decoration', metric_geometry: false, physical_commands: false,
    optical_registration: 'unavailable', photometry: 'unmeasured', receiving_surface: false });

function prepare(document, expectedBinding, siteId) {
    const echo = siteId === 'echo';
    const admitted = echo
        ? document?.schema === 'home-echo-virtual-lighting-1' && document.scope?.site_id === 'echo'
            && document.scope?.map_id === 'echo-apartment' && document.scope?.room_id === 'apartment'
            && document.references?.provenance?.source === 'saved_echo_layout' && hash(document.digest)
        : siteId === 'victoria' && document?.schema === 'home-equipment-registration-1'
            && document.scope?.site_id === 'victoria' && document.scope?.map_id === 'victoria-den' && document.scope?.room_id === 'den';
    if (!admitted || document.version !== 1
        || !Number.isSafeInteger(document.revision) || document.revision < 0
        || !(document.digest === null && document.revision === 0 || hash(document.digest))) throw Error('equipment_document_identity');
    const binding = document.binding, refs = document.references;
    if (!binding || !identifier(binding.content_revision) || !Number.isSafeInteger(binding.registration_version) || binding.registration_version < 0
        || !bindingKeys.slice(2).every(key => hash(binding[key])) || expectedBinding && !sameBinding(binding, expectedBinding)) throw Error('equipment_binding_mismatch');
    if (refs?.frame !== 'z_up_metric_floor0' || refs.units !== 'm' || !unit(refs.floor?.normal)
        || refs.floor.normal[2] <= 1e-8 || !finite(refs.floor.offset_m)
        || !Array.isArray(refs.walls) || refs.walls.length < 3 || refs.walls.length > 32
        || refs.walls.some(wall => !vector(wall.normal_xy, 2) || Math.abs(Math.hypot(...wall.normal_xy) - 1) > 1e-6 || !finite(wall.offset_m))) throw Error('equipment_references_invalid');
    if (!Array.isArray(document.equipment) || document.equipment.length > MAX_EQUIPMENT
        || document.equipment.some(record => !identifier(record?.id)
            || !['mount', 'fixture', 'camera'].includes(record.kind)
            || !(record.position_m === null || vector(record.position_m))
            || !['missing', 'approximate', 'measured', 'modeled'].includes(record.position_status)
            || record.kind === 'fixture' && (!identifier(record.mounted_at_ref)
                || !(record.mount_offset_m === null || vector(record.mount_offset_m)))
            || !record.orientation || !(record.orientation.direction_unit === null || unit(record.orientation.direction_unit)))
        || new Set(document.equipment.map(record => record.id)).size !== document.equipment.length) throw Error('equipment_records_invalid');
    if (echo && (document.equipment.length > 26 || document.equipment.some(record =>
        record.kind === 'camera' || !vector(record.position_m) || typeof record.label !== 'string' || !record.label.trim()
        || record.kind === 'fixture' && (!vector(record.mount_offset_m) || record.mount_offset_m.some(value => value !== 0))))) {
        throw Error('equipment_saved_layout_invalid');
    }

    const floor = new THREE.Plane(new THREE.Vector3(...refs.floor.normal), -refs.floor.offset_m);
    const inside = point => refs.walls.every(wall => wall.normal_xy[0] * point.x + wall.normal_xy[1] * point.y >= wall.offset_m - 1e-6);
    const floorAt = (x, y) => (refs.floor.offset_m - refs.floor.normal[0] * x - refs.floor.normal[1] * y) / refs.floor.normal[2];
    const corners = [];
    for (let i = 0; i < refs.walls.length; i++) for (let j = i + 1; j < refs.walls.length; j++) {
        const a = refs.walls[i], b = refs.walls[j], det = a.normal_xy[0] * b.normal_xy[1] - a.normal_xy[1] * b.normal_xy[0];
        if (Math.abs(det) < 1e-6) continue;
        const x = (a.offset_m * b.normal_xy[1] - a.normal_xy[1] * b.offset_m) / det;
        const y = (a.normal_xy[0] * b.offset_m - a.offset_m * b.normal_xy[0]) / det;
        const corner = new THREE.Vector3(x, y, floorAt(x, y));
        if (vector(corner.toArray()) && inside(corner) && !corners.some(other => other.distanceTo(corner) < 1e-6)) corners.push(corner);
    }
    if (corners.length < 3) throw Error('equipment_room_unbounded');
    const center = corners.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(corners.length);
    if (corners.some(point => point.distanceTo(center) > MAX_SPAN)) throw Error('equipment_room_budget');
    const records = new Map(document.equipment.map(record => [record.id, record]));
    const fixtures = [], omitted = [];
    const linked = new Map();
    for (const record of document.equipment) if (record.kind === 'fixture') {
        // One visual assembly per socket; preserve the first linked record's
        // stable identity if an imported document contains multiple proposals.
        if (!linked.has(record.mounted_at_ref)) linked.set(record.mounted_at_ref, record);
        if (records.get(record.mounted_at_ref)?.kind !== 'mount') omitted.push({ fixture_id: record.id, reason: 'mount_position_missing' });
    }
    if (echo && (omitted.length || linked.size * 2 !== document.equipment.length || document.equipment.some(record =>
        record.kind === 'fixture' && !record.position_m.every((value, axis) => records.get(record.mounted_at_ref)?.position_m[axis] === value)))) {
        throw Error('equipment_saved_layout_invalid');
    }
    for (const mount of document.equipment) {
        if (mount.kind !== 'mount') continue;
        const saved = linked.get(mount.id);
        // A positioned socket without a proposed-fixture record gets a stable,
        // display-only fixture. The authoritative registration is never edited.
        const record = saved || { id: mount.id + '-virtual-fixture', label: mount.label + ' fixture', position_m: null, mount_offset_m: null };
        if (mount?.kind !== 'mount' || !vector(mount.position_m) || mount.position_status === 'missing') {
            omitted.push({ fixture_id: record.id, reason: 'mount_position_missing' }); continue;
        }
        // A resolved fixture origin is usable for presentation; an unresolved
        // optical/mount offset deliberately falls back only to its saved socket.
        const resolved = vector(record.position_m) && vector(record.mount_offset_m) && record.position_status !== 'missing';
        const anchor = new THREE.Vector3(...(resolved ? record.position_m : mount.position_m));
        if (!inside(anchor) || floor.distanceToPoint(anchor) < -.001 || anchor.distanceTo(center) > MAX_SPAN) {
            omitted.push({ fixture_id: record.id, reason: 'anchor_outside_room' }); continue;
        }
        let aimSource = 'modeled_room_preview';
        const towardCenter = center.clone().sub(anchor); towardCenter.z = 0;
        if (towardCenter.lengthSq() < 1e-8) towardCenter.set(1, 0, 0); else towardCenter.normalize();
        let across = MAX_SPAN;
        for (const wall of refs.walls) {
            const denominator = wall.normal_xy[0] * towardCenter.x + wall.normal_xy[1] * towardCenter.y;
            if (denominator < -1e-7) across = Math.min(across,
                (wall.offset_m - wall.normal_xy[0] * anchor.x - wall.normal_xy[1] * anchor.y) / denominator);
        }
        let target = anchor.clone().addScaledVector(towardCenter, across);
        target.z = floorAt(target.x, target.y) + .6 * (anchor.z - floorAt(anchor.x, anchor.y));
        let direction = target.clone().sub(anchor).normalize();
        if (record.orientation?.status === 'approximate' && unit(record.orientation.direction_unit)) {
            direction = new THREE.Vector3(...record.orientation.direction_unit);
            aimSource = echo ? 'modeled_room_preview' : 'owner_approximate';
            const denominator = floor.normal.dot(direction);
            const length = denominator < -1e-6 ? -floor.distanceToPoint(anchor) / denominator : -1;
            target = length > .3 && length < MAX_SPAN ? anchor.clone().addScaledVector(direction, length) : null;
            if (target && !inside(target)) target = null;
        }
        if (direction.lengthSq() < .99) direction.set(0, 0, -1);
        const reference = center.clone().sub(anchor); reference.z = 0;
        if (reference.lengthSq() < 1e-8) reference.set(1, 0, 0); else reference.normalize();
        const right = new THREE.Vector3(reference.y, -reference.x, 0);
        let pan = Math.atan2(direction.dot(right), direction.dot(reference)) / DEG;
        let tilt = Math.atan2(-direction.z, Math.hypot(direction.x, direction.y)) / DEG;
        pan = clamp(pan, VIRTUAL_LIMITS.pan_min_deg, VIRTUAL_LIMITS.pan_max_deg);
        tilt = clamp(tilt, VIRTUAL_LIMITS.tilt_min_deg, VIRTUAL_LIMITS.tilt_max_deg);
        fixtures.push({ id: record.id, mountId: mount.id, label: echo ? record.label
                : typeof record.label === 'string' ? record.label.slice(0, 160) : 'Virtual fixture',
            anchor, direction, target: target && anchor.distanceTo(target) > .35 ? target : null, floor,
            walls: refs.walls.map(wall => ({ normal: new THREE.Vector3(...wall.normal_xy, 0), offset: wall.offset_m })),
            reference, initialPan: pan, initialTilt: tilt, displayOnly: echo || !saved, spotOnly: echo,
            roomId: echo ? record.room_id : null,
            originRole: echo ? 'saved_layout_position' : resolved ? 'registered_fixture_position' : 'mount_anchor', aimSource });
    }
    return { fixtures, omitted, revision: document.revision, digest: document.digest, binding: { ...binding } };
}

function disposeChildren(group) {
    const geometries = new Set(), materials = new Set(), textures = new Set();
    group.traverse(node => {
        if (node.geometry && !node.isSprite) geometries.add(node.geometry);   // a sprite's quad is shared by every sprite
        for (const material of Array.isArray(node.material) ? node.material : node.material ? [node.material] : []) materials.add(material);
    });
    group.clear();
    geometries.forEach(geometry => geometry.dispose());
    materials.forEach(material => { if (material.map && !material.map.userData.fixture_shared) textures.add(material.map); material.dispose(); });
    textures.forEach(texture => texture.dispose());
}

function initialState(item) {
    const channel = () => ({ on: !item.spotOnly, brightness: .75, color_temp_kelvin: 3000 });
    return { radials: PROFILE.radials.zones.map(zone => ({ number: zone.number, ...channel(), azimuth_deg: zone.azimuth_deg })),
        downward: channel(), spotlight: { ...channel(), on: true, brightness: 1 }, pan_deg: Math.round(item.initialPan), tilt_deg: Math.round(item.initialTilt) };
}

// Display colour only: this approximation makes the virtual channel controls
// legible, and is not a measured spectrum or a photometric output estimate.
function displayWhite(kelvin) {
    const t = kelvin / 100;
    const red = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -.1332047592);
    const green = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -.0755148492);
    const blue = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
    return new THREE.Color(clamp(red, 0, 255) / 255, clamp(green, 0, 255) / 255, clamp(blue, 0, 255) / 255);
}

function nextState(current, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)
        || Object.keys(patch).some(key => !['radials', 'downward', 'spotlight', 'pan_deg', 'tilt_deg'].includes(key))) throw Error('equipment_preview_patch_invalid');
    const next = copy(current);
    function channel(target, update, cctRange) {
        if (!update || typeof update !== 'object' || Array.isArray(update)
            || Object.keys(update).some(key => !['on', 'brightness', 'color_temp_kelvin'].includes(key))) throw Error('equipment_preview_channel_invalid');
        if ('on' in update && typeof update.on !== 'boolean'
            || 'brightness' in update && (!finite(update.brightness) || update.brightness < 0 || update.brightness > 1)
            || 'color_temp_kelvin' in update && (!finite(update.color_temp_kelvin) || update.color_temp_kelvin < cctRange[0] || update.color_temp_kelvin > cctRange[1])) throw Error('equipment_preview_channel_range');
        Object.assign(target, update);
    }
    if ('radials' in patch) {
        if (!Array.isArray(patch.radials) || patch.radials.length > 6 || new Set(patch.radials.map(zone => zone?.number)).size !== patch.radials.length) throw Error('equipment_preview_radials_invalid');
        for (const zone of patch.radials) {
            if (!zone || !Number.isInteger(zone.number) || zone.number < 1 || zone.number > 6) throw Error('equipment_preview_radial_number');
            const { number, ...update } = zone;
            channel(next.radials[number - 1], update, PROFILE.radials.cct_range_k);
        }
    }
    if ('downward' in patch) channel(next.downward, patch.downward, PROFILE.downlight_ring.cct_range_k);
    if ('spotlight' in patch) channel(next.spotlight, patch.spotlight, PROFILE.spot.cct_range_k);
    for (const [key, min, max] of [['pan_deg', VIRTUAL_LIMITS.pan_min_deg, VIRTUAL_LIMITS.pan_max_deg], ['tilt_deg', VIRTUAL_LIMITS.tilt_min_deg, VIRTUAL_LIMITS.tilt_max_deg]]) {
        if (key in patch) {
            if (!finite(patch[key]) || patch[key] < min || patch[key] > max) throw Error('equipment_preview_aim_range');
            next[key] = patch[key];
        }
    }
    return next;
}

function receivingPoint(item, origin, direction) {
    let best = null;
    const surfaces = [{ normal: item.floor.normal, offset: -item.floor.constant, kind: 'floor', index: -1 },
        ...item.walls.map((wall, index) => ({ ...wall, kind: 'wall', index }))];
    for (const surface of surfaces) {
        const denominator = surface.normal.dot(direction);
        if (denominator >= -1e-7) continue;
        const distance = (surface.offset - surface.normal.dot(origin)) / denominator;
        if (distance >= -1e-7 && distance < MAX_SPAN && (!best || distance < best.distance)) best = {
            distance: Math.max(0, distance), position: origin.clone().addScaledVector(direction, Math.max(0, distance)), normal: surface.normal,
            kind: surface.kind, index: surface.index,
        };
    }
    return best;
}

// Convex wall and floor halfspaces are also used for receiver patches. This
// prevents a display footprint from spilling through the registered room edge.
function clipPolygon(item, points) {
    let polygon = points;
    for (const surface of [{ normal: item.floor.normal, offset: -item.floor.constant }, ...item.walls]) {
        const next = [];
        for (let i = 0; i < polygon.length; i++) {
            const a = polygon[i], b = polygon[(i + 1) % polygon.length];
            const da = surface.normal.dot(a) - surface.offset, db = surface.normal.dot(b) - surface.offset;
            if (da >= -1e-8) next.push(a);
            if ((da >= 0) !== (db >= 0)) next.push(a.clone().lerp(b, da / (da - db)));
        }
        polygon = next;
        if (polygon.length < 3) return [];
    }
    return polygon;
}

function putGeometry(geometry, points, capacity) {
    const position = geometry.attributes.position;
    for (let i = 0; i < capacity; i++) {
        const point = points[i] || points[0] || new THREE.Vector3();
        position.setXYZ(i, point.x, point.y, point.z);
    }
    position.needsUpdate = true;
    geometry.setDrawRange(0, points.length);
    geometry.computeBoundingSphere();
}

function triangleFan(points) {
    const triangles = [];
    for (let i = 1; i < points.length - 1; i++) triangles.push(points[0], points[i], points[i + 1]);
    return triangles;
}

/* The fixture's drawn maps, made once and shared by every fixture (disposeChildren keeps them). Glows are white with
 * the shape in alpha, so a material's colour tints them; the matcap shades the glass with no light in the scene, the
 * same on the WebGL and WebGPU paths. Fixed noise in the alpha keeps faint glows from banding. */
const fixtureMaps = new Map();
let fixtureMapUsers = 0;   // fixture layers alive; the last one to go disposes the maps
const smooth = (edge0, edge1, value) => { const t = clamp((value - edge0) / (edge1 - edge0), 0, 1); return t * t * (3 - 2 * t); };
function fixtureMap(kind) {
    if (fixtureMaps.has(kind)) return fixtureMaps.get(kind);
    const matcap = kind === 'matcap-glass', size = matcap ? 128 : 256, pixels = new Uint8Array(size * size * 4), opaque = matcap || kind === 'side' || kind === 'cap';
    let seed = 7;
    const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - .5; };
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const u = (x + .5) / size * 2 - 1, v = (y + .5) / size * 2 - 1, r = Math.hypot(u, v);
        let rgb = [1, 1, 1], a = 0;
        if (matcap) {
            // u, v: the view-space normal. Frosted glass: a soft light from above and to the left, light gathering
            // toward the silhouette as glass does, a tall soft sheen down one side of a cylinder and a faint one on
            // the other, and a thin darker edge so the form holds against a light wall.
            const nz = Math.sqrt(Math.max(0, 1 - Math.min(1, r * r)));
            const diffuse = Math.max(0, -.3 * u + .6 * v + .74 * nz), rim = Math.pow(1 - nz, 2.4);
            const sheen = .1 * Math.exp(-(((u + .46) / .22) ** 2)) * (1 - .3 * Math.abs(v));
            const value = (.64 + .16 * diffuse + .16 * rim + sheen) * (1 - .22 * smooth(.97, 1, r));
            rgb = [.98, .987, 1].map(tint => value * tint);
            a = 1;
        } else if (kind === 'zone') {
            // across the zone (u, 0..1 over its 60 degrees and both soft edges) and up the side (v)
            const degrees = Math.abs(((x + .5) / size - .5) * 2 * (ZONE_FLAT_DEG + ZONE_EDGE_DEG)), up = (y + .5) / size;
            const across = degrees <= ZONE_FLAT_DEG ? 1 : Math.cos(Math.PI / 2 * (degrees - ZONE_FLAT_DEG) / ZONE_EDGE_DEG) ** 2;
            a = across * (.3 + .7 * Math.pow(1 - (2 * up - 1) ** 2, 1.4));   // hottest at the middle of the side
        } else if (kind === 'side') {
            // the frosted side, lit from above: a touch brighter at the top, a soft shade toward the base
            const up = (y + .5) / size;
            rgb = [1, 1, 1].map(() => .8 + .2 * up - .1 * Math.exp(-((up / .12) ** 2)));
            a = 1;
        } else if (kind === 'cap') {
            // a cap: a little lighter at the middle, a soft shade toward its rim
            rgb = [1, 1, 1].map(() => .84 + .16 * (1 - r * r) - .06 * smooth(.85, 1, r));
            a = 1;
        } else if (kind === 'disc') a = (.35 + .65 * Math.pow(1 - r * r, 1.5)) * (1 - smooth(.88, 1, r));
        else if (kind === 'glow') a = Math.exp(-((r / .32) ** 2)) * (1 - Math.min(1, r * r)) ** 2;
        const index = (y * size + x) * 4;
        for (let i = 0; i < 3; i++) pixels[index + i] = Math.round(255 * clamp(rgb[i], 0, 1));
        pixels[index + 3] = opaque ? 255 : clamp(Math.round(255 * clamp(a, 0, 1) + noise()), 0, 255);
    }
    const texture = new THREE.DataTexture(pixels, size, size);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = matcap ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = !matcap;
    if (matcap) texture.colorSpace = THREE.SRGBColorSpace;
    texture.userData = { fixture_shared: true };
    texture.needsUpdate = true;
    fixtureMaps.set(kind, texture);
    return texture;
}

function featherMap() {
    const pixels = new Uint8Array(32 * 32 * 4);
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
        const index = (y * 32 + x) * 4, radius = Math.hypot((x + .5 - 16) / 16, (y + .5 - 16) / 16);
        pixels[index] = pixels[index + 1] = pixels[index + 2] = 255;
        pixels[index + 3] = Math.round(255 * Math.pow(Math.max(0, 1 - radius * radius), 2));
    }
    const texture = new THREE.DataTexture(pixels, 32, 32);
    texture.magFilter = texture.minFilter = THREE.LinearFilter; texture.needsUpdate = true;
    return texture;
}

function buildFixture(item, state, depth, reducedMotion, floorDepth) {
    const root = new THREE.Group();
    root.name = 'equipment-virtual-fixture:' + item.id;
    root.position.copy(item.anchor);
    root.userData = { ...metadata, fixture_id: item.id, mount_id: item.mountId, origin_role: item.originRole,
        label: item.label, aim_source: item.aimSource, label_suffix: 'Virtual preview', optical_origin_m: null,
        display_only: item.displayOnly, fixture_kind: PROFILE.kind, spot_only: item.spotOnly,
        radial_zone_count: item.spotOnly ? 0 : 6, downward_zone_count: item.spotOnly ? 0 : 1, robotic_spotlight_count: 1 };
    const material = (color, opacity = .98, additive = false, depthTest = true) => new THREE.MeshBasicMaterial({
        color, transparent: true, opacity, depthWrite: false, depthTest, side: THREE.DoubleSide, toneMapped: false,
        forceSinglePass: true,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const mesh = (parent, name, geometry, color, opacity, additive, depthTest) => {
        const node = new THREE.Mesh(geometry, material(color, opacity, additive, depthTest));
        node.name = name; node.renderOrder = 30; parent.add(node); return node;
    };
    const buffer = capacity => new THREE.BufferGeometry().setAttribute('position',
        new THREE.BufferAttribute(new Float32Array(capacity * 3), 3));
    const assembly = new THREE.Group(); assembly.name = 'symbolic-engineered-fixture-assembly'; root.add(assembly);
    // The drawn body, never a hit target (the pick below is): on the den, the white cylinder; on Echo's spot-only
    // fixtures, a small orb. Flat and opaque; it sits on the radial strips' centreline, the pick's centre.
    const unpicked = node => { node.raycast = () => {}; return node; };
    // Drawn in the transparent pass after the beams (renderOrder 21, no depth test), so a beam passing behind the body
    // doesn't paint over it. The glass writes depth.
    const flat = (color, extra = {}) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, toneMapped: false,
        transparent: true, opacity: 1, depthWrite: true, ...extra });
    const glass = (color, map = null) => new THREE.MeshMatcapMaterial({ matcap: fixtureMap('matcap-glass'), map, color, side: THREE.FrontSide,
        toneMapped: false, transparent: true, opacity: BODY_OPACITY, depthWrite: true });
    const bloom = (name, size) => {
        const node = unpicked(new THREE.Sprite(new THREE.SpriteMaterial({ map: fixtureMap('glow'), color: 0xffffff, transparent: true, opacity: 0,
            blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true, toneMapped: false })));
        // drawn just before the glass (30), which then covers it cleanly: only the light around the body shows
        node.name = name; node.scale.setScalar(size); node.renderOrder = 29; node.visible = false;
        node.userData = { body_part: 'bloom', visual_dimensions_only: true };
        return node;
    };
    const glow = (map, extra = {}) => new THREE.MeshBasicMaterial({ map, color: 0xffffff, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true, side: THREE.FrontSide, toneMapped: false, dithering: true,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, ...extra });
    let body, core = null, coreBloom = null, baseGlow = null, baseBloom = null, spotGlow = null;
    if (item.spotOnly) {
        body = new THREE.Group(); body.name = 'fixture-orb'; assembly.add(body);
        core = unpicked(new THREE.Mesh(new THREE.SphereGeometry(ORB_CORE_RADIUS, 32, 24), glass(ORB_OFF)));
        core.name = 'fixture-orb-core'; core.renderOrder = 30; body.add(core);
        core.userData = { body_part: 'core', visual_dimensions_only: true };
        coreBloom = bloom('fixture-orb-bloom', ORB_BLOOM_SIZE); body.add(coreBloom);
    } else {
        body = new THREE.Group(); body.name = 'symbolic-fixture-housing'; body.position.z = -TUBE_HEIGHT / 2; assembly.add(body);
        const side = unpicked(new THREE.Mesh(new THREE.CylinderGeometry(BODY_RADIUS, BODY_RADIUS, BODY_HEIGHT, 96, 1, true), glass(BODY_TINT, fixtureMap('side'))));
        side.name = 'tubular-diffuser'; side.rotation.x = Math.PI / 2; side.renderOrder = 30; body.add(side);
        side.userData = { enclosure: 'diffuser', visual_dimensions_only: true };
        for (const [name, z, flip] of [['diffuser-top', BODY_HEIGHT / 2, false], ['diffuser-base', -BODY_HEIGHT / 2, true]]) {
            const cap = unpicked(new THREE.Mesh(new THREE.CircleGeometry(BODY_RADIUS, 96), glass(BODY_TINT, fixtureMap('cap'))));
            cap.name = name; cap.position.z = z; if (flip) cap.rotation.x = Math.PI; cap.renderOrder = 30; body.add(cap);
            cap.userData = { enclosure: 'diffuser', visual_dimensions_only: true };
        }
        // a thin bright edge around the top, where frosted glass catches the light
        const edge = unpicked(new THREE.Mesh(new THREE.RingGeometry(BODY_RADIUS - .0016, BODY_RADIUS + .0002, 128),
            new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .55, depthWrite: false, toneMapped: false,
                polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
        edge.name = 'fixture-top-edge'; edge.position.z = BODY_HEIGHT / 2 + .0003; edge.renderOrder = 31; body.add(edge);
        edge.userData = { body_part: 'edge', visual_dimensions_only: true };
        // the downlight's glow through the base and its bloom below, and the spot's small glow where its beam starts
        baseBloom = bloom('fixture-downlight-bloom', BASE_BLOOM_SIZE); baseBloom.position.z = -BODY_HEIGHT / 2 - BASE_BLOOM_DROP; body.add(baseBloom);
        baseGlow = unpicked(new THREE.Mesh(new THREE.CircleGeometry(BODY_RADIUS, 96), glow(fixtureMap('disc'))));
        baseGlow.name = 'fixture-downlight-glow'; baseGlow.position.z = -BODY_HEIGHT / 2 - .0006; baseGlow.rotation.x = Math.PI;
        baseGlow.renderOrder = 31; baseGlow.visible = false; body.add(baseGlow);
        baseGlow.userData = { body_part: 'downlight_glow', visual_dimensions_only: true };
        // Home's camera is always above the fixtures (its stops are 35 and 60 degrees), where the base hides this point.
        // So it draws after the glass, ignoring depth, at a modest strength: light seen through the frosted glass.
        spotGlow = unpicked(new THREE.Sprite(new THREE.SpriteMaterial({ map: fixtureMap('glow'), color: 0xffffff, transparent: true, opacity: 0,
            blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false })));
        spotGlow.name = 'fixture-spot-glow'; spotGlow.position.z = DISPLAY_PIVOT_Z + TUBE_HEIGHT / 2; spotGlow.scale.setScalar(SPOT_GLOW_SIZE);
        spotGlow.renderOrder = 33; spotGlow.visible = false; body.add(spotGlow);
        spotGlow.userData = { body_part: 'spot_glow', visual_dimensions_only: true };
    }
    // The mark: a flat collar around the body, level with its middle: solid ice when held, dashed and warm when aimed.
    const [collarIn, collarOut] = COLLAR[item.spotOnly ? 'orb' : 'body'];
    const dashes = [];
    for (let i = 0; i < COLLAR_DASHES; i++) {
        const dash = new THREE.RingGeometry(collarIn, collarOut, 6, 1, i * 2 * Math.PI / COLLAR_DASHES, .6 * 2 * Math.PI / COLLAR_DASHES).toNonIndexed();
        dashes.push(...dash.attributes.position.array); dash.dispose();
    }
    const mark = new THREE.Group(); mark.name = 'fixture-mark'; mark.visible = false; body.add(mark);
    mark.userData = { body_part: 'mark', mark: null, visual_dimensions_only: true };
    const collars = Object.fromEntries([['held', new THREE.RingGeometry(collarIn, collarOut, 96), MARK_HELD],
        ['aimed', new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(dashes, 3)), MARK_AIMED]]
        .map(([kind, geometry, color]) => {
            const collar = unpicked(new THREE.Mesh(geometry, flat(color)));
            collar.name = 'fixture-mark-' + kind; collar.renderOrder = 32; collar.visible = false; mark.add(collar);
            collar.userData = { body_part: 'mark', visual_dimensions_only: true };
            return [kind, collar];
        }));
    const radialViews = state.radials.map(zone => {
        const group = new THREE.Group(); group.name = 'radial-zone-' + zone.number; root.add(group);
        const angle = zone.azimuth_deg * DEG, direction = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
        const port = mesh(group, 'radial-emitter-' + zone.number, new THREE.PlaneGeometry(.008, .10), 0xffdfab);
        port.position.copy(direction).multiplyScalar(.032); port.position.z = -TUBE_HEIGHT / 2;
        port.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
            new THREE.Vector3(-direction.y, direction.x, 0), new THREE.Vector3(0, 0, 1), direction));
        port.visible = false;
        port.userData = { enclosed: true, source_kind: 'led_strip' };
        // The zone's light through the glass: across its 60 degrees of the side, its soft edges shared with its
        // neighbours'. Shown while the zone gives light; its drawn level (eased with the zone) is userData.drawn_level.
        const half = (ZONE_FLAT_DEG + ZONE_EDGE_DEG) * DEG;
        const sector = unpicked(new THREE.Mesh(new THREE.CylinderGeometry(BODY_RADIUS + .0006, BODY_RADIUS + .0006, BODY_HEIGHT, 24, 1, true,
            angle + Math.PI / 2 - half, 2 * half), glow(fixtureMap('zone'))));
        sector.name = 'radial-diffuser-sector-' + zone.number; sector.renderOrder = 31; group.add(sector);
        sector.rotation.x = Math.PI / 2; sector.position.z = -TUBE_HEIGHT / 2;
        sector.userData = { channel_number: zone.number, drawn_level: 0 };
        const start = new THREE.Vector3(0, 0, -TUBE_HEIGHT / 2), worldStart = start.clone().add(item.anchor);
        const centerHit = receivingPoint(item, worldStart, direction);
        const patchPoints = [], samples = [];
        // A diffuser strip spreads outward through its 60-degree sector. The
        // authored display fan is illustrative, not a measured beam envelope.
        for (const elevation of [-24, -8, 8]) {
            const row = [];
            for (let i = 0; i <= 8; i++) {
                const azimuth = angle + (-30 + 60 * i / 8) * DEG, pitch = elevation * DEG;
                const ray = new THREE.Vector3(Math.cos(azimuth) * Math.cos(pitch), Math.sin(azimuth) * Math.cos(pitch), Math.sin(pitch));
                const hit = receivingPoint(item, worldStart, ray);
                row.push(hit);
            }
            samples.push(row);
        }
        for (let j = 0; j < 2; j++) for (let i = 0; i < 8; i++) {
            const cell = [samples[j][i], samples[j][i + 1], samples[j + 1][i + 1], samples[j + 1][i]];
            if (cell.some(hit => !hit) || cell.some(hit => hit.kind !== cell[0].kind || hit.index !== cell[0].index)) continue;
            const polygon = clipPolygon(item, cell.map(hit => hit.position.clone().addScaledVector(hit.normal, .006)));
            patchPoints.push(...triangleFan(polygon).map(point => point.clone().sub(item.anchor)));
        }
        const patch = mesh(group, 'radial-receiver-patch-' + zone.number, buffer(192), 0xffdfab, .025, true);
        patch.renderOrder = 20;
        putGeometry(patch.geometry, patchPoints, 192);
        patch.geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(192 * 2), 2));
        const uv = patch.geometry.attributes.uv;
        for (let i = 0; i < 192; i++) {
            const ray = (patchPoints[i] || start).clone().sub(start).normalize();
            const azimuth = Math.atan2(Math.sin(Math.atan2(ray.y, ray.x) - angle), Math.cos(Math.atan2(ray.y, ray.x) - angle));
            uv.setXY(i, .5 + azimuth / (60 * DEG), (Math.asin(clamp(ray.z, -1, 1)) / DEG + 24) / 32);
        }
        patch.material.map = featherMap();
        Spotlight.attachEquipmentReceiverDepth(patch, depth);
        const illumination = { illumination_role: 'modeled_outward_strip', direction_unit: direction.toArray(),
            beam_origin_m: worldStart.toArray(), endpoint_m: centerHit?.position.toArray() || null,
            reach_m: centerHit?.distance || null, receiver_kind: centerHit?.kind || 'unavailable' };
        patch.userData = { ...patch.userData, ...illumination, presentation: 'feathered_outward_wash' };
        let zoneBloom = null;
        if (!item.spotOnly) {
            zoneBloom = bloom('fixture-zone-bloom-' + zone.number, BLOOM_SIZE);
            zoneBloom.position.copy(direction).multiplyScalar(BODY_RADIUS); body.add(zoneBloom);
        }
        return { port, sector, patch, group, bloom: zoneBloom, tone: displayWhite(zone.color_temp_kelvin), colorTemp: zone.color_temp_kelvin };
    });

    let floorPool = null, registeredMesh = null;
    function beam(parent) {
        const visual = Spotlight.createEquipmentSpotlightVisual(parent, depth, item);
        const disc = mesh(parent, 'modeled-aim-receiver-glow', buffer(192), 0xffdb9c, .18, true);
        disc.geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(192 * 2), 2));
        disc.material.map = featherMap(); disc.renderOrder = 21;
        Spotlight.attachEquipmentReceiverDepth(disc, depth, { ...floorDepth, anchor: item.anchor,
            localPlane: item.floor.clone().translate(item.anchor.clone().negate()), active: () => floorPool,
            mesh: () => registeredMesh?.() });
        return { ...visual, disc };
    }
    const downwardGroup = new THREE.Group(); downwardGroup.name = 'downward-zone'; root.add(downwardGroup);
    const downwardEmitter = mesh(downwardGroup, 'downward-emitter', new THREE.RingGeometry(.014, .037, 48), 0xfff1db);
    downwardEmitter.position.z = -TUBE_HEIGHT - .0005;
    const downGlow = mesh(downwardGroup, 'downward-source-glow', new THREE.CylinderGeometry(.018, .05, .12, 24, 1, true), 0xfff1db, .035, true);
    downGlow.rotation.x = Math.PI / 2; downGlow.position.z = -TUBE_HEIGHT - .06;
    downGlow.userData.illumination_role = 'short_source_cue';
    // The cylinder's base shows the downlight: its ring and cone aren't drawn. The emitter's node and position stay,
    // because the Lit view reads that position as the downlight's source.
    downwardEmitter.visible = false; downGlow.visible = false;
    const roboticGroup = new THREE.Group(); roboticGroup.name = 'robotic-spotlight'; root.add(roboticGroup);
    const panStage = new THREE.Group(); panStage.name = 'robotic-spotlight-pan-stage'; panStage.position.z = -.12;
    panStage.visible = false; panStage.userData = { enclosed: true }; roboticGroup.add(panStage);
    const head = new THREE.Group(); head.name = 'robotic-spotlight-head'; head.position.z = item.spotOnly ? 0 : DISPLAY_PIVOT_Z;
    head.visible = false; head.userData = { enclosed: true }; roboticGroup.add(head);
    const headBody = mesh(head, 'robotic-spotlight-housing', new THREE.CylinderGeometry(.012, .016, .025, 20), 0x71818c);
    headBody.position.y = -.002;
    const spotEmitter = mesh(head, 'robotic-spotlight-emitter', new THREE.CircleGeometry(.011, 20), 0xffe5bc);
    spotEmitter.position.y = -.015; spotEmitter.rotation.x = Math.PI / 2;
    const spotBeam = beam(roboticGroup);

    // Keep selection and direct aiming picks separate. The visible receiver
    // can be grabbed for aiming without becoming a generic selection target.
    const pick = new THREE.Mesh(new THREE.SphereGeometry(.13, 12, 8), new THREE.MeshBasicMaterial({ visible: false }));
    pick.name = 'virtual-fixture-pick'; pick.position.z = body.position.z; root.add(pick);
    pick.userData = { interaction_role: 'fixture', fixture_id: item.id, mount_id: item.mountId };
    const handle = mesh(root, 'virtual-fixture-aim-handle', new THREE.SphereGeometry(.075, 12, 8), 0xb8dcff, .9, false, false);
    handle.renderOrder = 40; handle.visible = false;
    handle.userData = { interaction_role: 'aim_handle', fixture_id: item.id, mount_id: item.mountId };
    const handlePick = new THREE.Mesh(new THREE.SphereGeometry(.14, 12, 8), new THREE.MeshBasicMaterial({ visible: false }));
    handlePick.name = 'virtual-fixture-aim-pick'; root.add(handlePick);
    handlePick.userData = { interaction_role: 'aim_handle', fixture_id: item.id, mount_id: item.mountId };
    let spotLevel = 0, spotKelvin = 3000, drawLight = true;
    // The downlight glows through the base, and the spot where its beam starts; Echo's orb takes its spot's light.
    // Then the mark.
    function paintBody(downward) {
        if (baseGlow && downward) {
            const level = drawLight && downward.on ? downward.brightness : 0;
            baseGlow.visible = level > 0;
            if (level > 0) { glowWhite(downward.color_temp_kelvin, baseGlow.material.color); baseGlow.material.opacity = BASE_GLOW * glowStrength(level); }
            baseBloom.visible = level > 0;
            if (level > 0) { bloomWhite(downward.color_temp_kelvin, baseBloom.material.color); baseBloom.material.opacity = BASE_BLOOM_OPACITY * glowStrength(level); }
        }
        if (spotGlow) {
            spotGlow.visible = drawLight && spotLevel > 0;
            if (spotLevel > 0) { glowWhite(spotKelvin, spotGlow.material.color); spotGlow.material.opacity = SPOT_GLOW * glowStrength(spotLevel); }
        }
        if (core && drawLight && spotLevel > 0) glowWhite(spotKelvin, core.material.color).multiplyScalar(.85 + .35 * glowStrength(spotLevel));
        else if (core) core.material.color.setHex(ORB_OFF);
        if (coreBloom) {
            coreBloom.visible = drawLight && spotLevel > 0;
            if (spotLevel > 0) { bloomWhite(spotKelvin, coreBloom.material.color); coreBloom.material.opacity = BLOOM_OPACITY * glowStrength(spotLevel); }
        }
        const kind = mark.userData.mark;
        mark.visible = kind !== null; collars.held.visible = kind === 'held'; collars.aimed.visible = kind === 'aimed';
    }
    /* The mark: 'held' (a person's hand holds the fixture: a solid ice collar), 'aimed' (the coordinator holds the spot
     * aimed and dark, ready: a dashed warm collar), or null. */
    function setMark(kind) {
        const next = kind === 'held' || kind === 'aimed' ? kind : null;
        if (mark.userData.mark === next) return;
        mark.userData.mark = next;
        paintBody(null);
    }
    let selected = false;

    function updateBeam(view, channel, origin, direction, fullAngle, target) {
        const worldOrigin = origin.clone().add(item.anchor);
        const hit = target && unit(target.normal) ? { position: new THREE.Vector3(...target.point), normal: new THREE.Vector3(...target.normal),
            distance: worldOrigin.distanceTo(new THREE.Vector3(...target.point)), kind: target.kind || 'registered_mesh', index: -1 }
            : receivingPoint(item, worldOrigin, direction);
        const reach = hit ? hit.distance : 3;
        drawBeam(view, channel, origin, direction, fullAngle, reach, hit);
        const aim = { beam_origin_m: worldOrigin.toArray(), direction_unit: direction.toArray(), reach_m: reach,
            endpoint_m: worldOrigin.clone().addScaledVector(direction, reach).toArray(),
            receiver_kind: hit?.kind || 'unavailable', receiver_role: hit ? 'registered_reference_surface' : 'bounded_guide_only' };
        for (const node of [roboticGroup, view.volume, view.glow, view.disc]) Object.assign(node.userData, aim);
        return { channel, origin, direction, fullAngle, reach, hit, aim };
    }
    function drawBeam(view, channel, origin, direction, fullAngle, reach, hit) {
        const active = channel.on && channel.brightness > 0 && reach > .001;
        view.update(origin, direction, reach, fullAngle, channel);
        // The spot's glow (orb-halo-spotlight) is the glow at the source: the beam's flat source glow isn't drawn beside it.
        view.glow.visible = false;
        // Draw the granted floor pool at the current joint ray's floor hit.
        let grant = null;
        if (!active && floorPool && head.visible && hit?.kind === 'floor') {
            // Lighting registers its route in the canonical z=0 frame. The enrolled Home scan
            // floor can be slightly tilted/offset. Follow the same committed aim ray between
            // those planes, verifying both its direction and its actual registered receiver.
            const reference = new THREE.Vector3(...(floorPool.center_m ?? floorPool.target_m));
            const optical = !!floorPool.optical_aim_deg;
            if ((optical || Math.abs(item.floor.distanceToPoint(reference)) <= .05)
                && direction.z < -.1 && item.floor.normal.dot(direction) < -.1) {
                const delta = (reference.z - hit.position.z) / direction.z;
                const distance = hit.distance + delta;
                const atCanonicalFloor = hit.position.clone().addScaledVector(direction, delta);
                // In the registered room the two floor heights vary with XY. Match the forward ray on Lighting's
                // plane. The displayed disc is clipped and depth-tested on the enrolled scan's actual floor.
                if (distance > 0 && distance < MAX_SPAN && atCanonicalFloor.distanceTo(reference) <= (floorPool.travel_radius_m ?? 0) + .01) grant = floorPool;
            }
        }
        view.disc.visible = !!hit && (active || !!grant);
        // In simulation the shader tests the actual foreground and registered floor depths.
        // The reference disc's fixed-function depth would instead clip on small scan-height variations.
        view.disc.material.depthTest = !grant;
        if (!view.disc.visible) return;
        const color = Spotlight.displaySpotlightWhite(grant?.cct_k ?? channel.color_temp_kelvin);
        const radius = grant?.radius_m ?? Aiming.beamRadius(reach, fullAngle);
        if (hit) {
            const patchU = new THREE.Vector3().crossVectors(hit.normal, Math.abs(hit.normal.z) < .9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0)).normalize();
            const patchV = new THREE.Vector3().crossVectors(hit.normal, patchU).normalize();
            const center = hit.position.clone().addScaledVector(hit.normal, .006), polygon = [];
            for (let i = 0; i < 32; i++) polygon.push(center.clone().addScaledVector(patchU, Math.cos(i / 32 * Math.PI * 2) * radius)
                .addScaledVector(patchV, Math.sin(i / 32 * Math.PI * 2) * radius));
            const points = triangleFan(clipPolygon(item, polygon));
            putGeometry(view.disc.geometry, points.map(point => point.clone().sub(item.anchor)), 192);
            const uv = view.disc.geometry.attributes.uv;
            for (let i = 0; i < 192; i++) {
                const offset = (points[i] || center).clone().sub(center);
                uv.setXY(i, .5 + patchU.dot(offset) / (2 * radius), .5 + patchV.dot(offset) / (2 * radius));
            }
            uv.needsUpdate = true;
            view.disc.material.color.copy(color);
            // A small floor pool must read against the baked light in the room scan, even from the overview.
            view.disc.material.opacity = grant ? 1 - (1 - grant.level) ** 5 : .18 * channel.brightness;
        }
    }
    /* The aim sweep: the endpoint drawn last, and while sweeping the from and
     * to beams. Metadata is re-asserted from the exact beam after every eased
     * draw, so nothing but pixels ever sees the in-between aim. */
    let drawnSpot = null, sweep = null;
    function endpointOf(beamState) {
        return beamState.hit ? beamState.hit.position.clone()
            : beamState.origin.clone().add(item.anchor).addScaledVector(beamState.direction, beamState.reach);
    }
    function drawSweep(nowMs) {
        const k = clamp((nowMs - sweep.at) / AIM_SWEEP_MS, 0, 1), eased = 1 - Math.pow(1 - k, 3);
        const to = sweep.to, worldOrigin = to.origin.clone().add(item.anchor);
        const point = sweep.from.clone().lerp(endpointOf(to), eased), delta = point.clone().sub(worldOrigin);
        const reach = delta.length();
        if (k >= 1 || !(reach > 1e-6)) { finishSweep(); return; }
        const direction = delta.divideScalar(reach);
        const normal = to.hit ? sweep.fromNormal.clone().lerp(to.hit.normal, eased) : null;
        const hit = to.hit ? { ...to.hit, position: point, distance: reach,
            normal: normal.lengthSq() > 1e-12 ? normal.normalize() : to.hit.normal.clone() } : null;
        drawBeam(spotBeam, to.channel, to.origin, direction, to.fullAngle, reach, hit);
        for (const node of [roboticGroup, spotBeam.volume, spotBeam.glow, spotBeam.disc]) Object.assign(node.userData, to.aim);
        drawnSpot = { point, normal: hit ? hit.normal.clone() : sweep.fromNormal.clone() };
    }
    function finishSweep() {
        if (!sweep) return;
        const to = sweep.to;
        sweep = null;
        drawBeam(spotBeam, to.channel, to.origin, to.direction, to.fullAngle, to.reach, to.hit);
        for (const node of [roboticGroup, spotBeam.volume, spotBeam.glow, spotBeam.disc]) Object.assign(node.userData, to.aim);
        drawnSpot = { point: endpointOf(to), normal: to.hit ? to.hit.normal.clone() : new THREE.Vector3(0, 0, 1) };
    }
    const shownLevels = new Float64Array(state.radials.map(zone => zone.on ? zone.brightness : 0));
    const targetLevels = shownLevels.slice();
    const shownKelvins = new Float64Array(state.radials.map(zone => zone.color_temp_kelvin));
    const targetKelvins = shownKelvins.slice();
    let radialMoving = false, radialAt = performance.now();
    function paintRadials() {
        for (let i = 0; i < radialViews.length; i++) {
            const view = radialViews[i], level = shownLevels[i], active = drawLight && level > 0;
            if (view.colorTemp !== shownKelvins[i]) {
                view.tone.copy(displayWhite(shownKelvins[i])); view.colorTemp = shownKelvins[i];
            }
            view.port.material.color.copy(active ? view.tone : RADIAL_OFF_COLOR);
            view.port.material.opacity = active ? .4 + level * .6 : .65;
            view.sector.visible = active; view.sector.userData.drawn_level = level;
            if (active) { glowWhite(shownKelvins[i], view.sector.material.color); view.sector.material.opacity = SIDE_GLOW * glowStrength(level); }
            if (view.bloom) {
                view.bloom.visible = active;
                if (active) { bloomWhite(shownKelvins[i], view.bloom.material.color); view.bloom.material.opacity = BLOOM_OPACITY * glowStrength(level); }
            }
            view.patch.visible = active; view.patch.material.color.copy(view.tone); view.patch.material.opacity = .06 * level;
        }
    }
    function snapPresentation(nowMs) {
        shownLevels.set(targetLevels); shownKelvins.set(targetKelvins); radialMoving = false; radialAt = nowMs; paintRadials();
        finishSweep();
    }
    function updateRadials(radials) {
        let retarget = false;
        for (const zone of radials) {
            const index = zone.number - 1, view = radialViews[index], level = zone.on ? zone.brightness : 0;
            if (targetLevels[index] !== level) { targetLevels[index] = level; retarget = true; }
            if (targetKelvins[index] !== zone.color_temp_kelvin) { targetKelvins[index] = zone.color_temp_kelvin; retarget = true; }
            // Metadata describes the exact target, never the eased drawing.
            view.group.userData.channel = copy(zone);
        }
        if (retarget) {
            // Pointer updates can outnumber rendered frames. Keep the last
            // drawn clock while moving so retargeting cannot starve the fade.
            if (!radialMoving) radialAt = performance.now();
            radialMoving = false;
            for (let i = 0; i < shownLevels.length; i++) if (shownLevels[i] !== targetLevels[i] || shownKelvins[i] !== targetKelvins[i]) radialMoving = true;
        }
        if (reducedMotion?.matches) snapPresentation(performance.now());
        else paintRadials();
    }
    function advancePresentation(nowMs) {
        if (sweep) {
            if (reducedMotion?.matches) { snapPresentation(nowMs); return true; }
            drawSweep(nowMs);
            if (!radialMoving) return true;
        }
        if (!radialMoving) return false;
        if (reducedMotion?.matches) { snapPresentation(nowMs); return true; }
        const elapsed = nowMs - radialAt;
        if (!(elapsed > 0)) return false;
        const alpha = -Math.expm1(-elapsed / RADIAL_FADE_MS);
        radialAt = nowMs; radialMoving = false;
        for (let i = 0; i < shownLevels.length; i++) {
            const next = shownLevels[i] + (targetLevels[i] - shownLevels[i]) * alpha;
            shownLevels[i] = Math.abs(targetLevels[i] - next) <= RADIAL_SETTLED_LEVEL ? targetLevels[i] : next;
            const kelvin = shownKelvins[i] + (targetKelvins[i] - shownKelvins[i]) * alpha;
            shownKelvins[i] = Math.abs(targetKelvins[i] - kelvin) <= RADIAL_SETTLED_KELVIN ? targetKelvins[i] : kelvin;
            if (shownLevels[i] !== targetLevels[i] || shownKelvins[i] !== targetKelvins[i]) radialMoving = true;
        }
        paintRadials(); return true;
    }
    function update(next, target = null, { sweep: sweepAim = false } = {}) {
        const lit = channel => channel.on && channel.brightness > 0 ? channel.brightness : 0;
        spotLevel = lit(next.spotlight); spotKelvin = next.spotlight.color_temp_kelvin;
        updateRadials(next.radials);
        downwardEmitter.material.color.copy(next.downward.on && next.downward.brightness > 0 ? displayWhite(next.downward.color_temp_kelvin) : new THREE.Color(0x283039));
        downwardEmitter.material.opacity = next.downward.on && next.downward.brightness > 0 ? .4 + .6 * next.downward.brightness : .65;
        downwardGroup.userData.channel = copy(next.downward);
        downGlow.material.color.copy(displayWhite(next.downward.color_temp_kelvin)); downGlow.material.opacity = .035 * next.downward.brightness;
        paintBody(next.downward);
        const direction = new THREE.Vector3(...Aiming.directionFromAim(next.pan_deg, next.tilt_deg, { horizontal_world_reference: item.reference.toArray() }));
        head.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), direction);
        panStage.rotation.z = Math.atan2(item.reference.y, item.reference.x) - next.pan_deg * DEG;
        const origin = head.position.clone();
        spotEmitter.material.color.copy(next.spotlight.on && next.spotlight.brightness > 0 ? displayWhite(next.spotlight.color_temp_kelvin) : new THREE.Color(0x283039));
        spotEmitter.material.opacity = next.spotlight.on && next.spotlight.brightness > 0 ? .4 + .6 * next.spotlight.brightness : .65;
        roboticGroup.userData.channel = copy(next.spotlight); roboticGroup.userData.pan_deg = next.pan_deg; roboticGroup.userData.tilt_deg = next.tilt_deg;
        const from = sweepAim ? drawnSpot : null;
        const beamState = updateBeam(spotBeam, next.spotlight, origin, direction, PROFILE.spot.fwhm_deg, target);
        sweep = null;
        drawnSpot = { point: endpointOf(beamState), normal: beamState.hit ? beamState.hit.normal.clone() : new THREE.Vector3(0, 0, 1) };
        if (from && from.point.distanceTo(drawnSpot.point) > 1e-4) {
            sweep = { at: performance.now(), from: from.point.clone(), fromNormal: from.normal.clone(), to: beamState };
            drawSweep(sweep.at);
        }
        const handlePoint = target ? new THREE.Vector3(...target.point).sub(item.anchor)
            : origin.clone().addScaledVector(direction, Math.min(1, roboticGroup.userData.reach_m || 1));
        handle.position.copy(handlePoint); handlePick.position.copy(handlePoint);
        handle.visible = selected;
    }
    root.traverse(node => { if (node !== root) node.userData = { ...metadata, ...node.userData, fixture_id: item.id, mount_id: item.mountId, origin_role: item.originRole, aim_source: item.aimSource, optical_origin_m: null }; });
    if (item.spotOnly) {
        downwardGroup.visible = false;
        for (const view of radialViews) view.group.visible = false;
    }
    update(state);
    function poolSample() {
        const disc = spotBeam.disc;
        const level = floorPool?.level ?? spotLevel;
        if (floorPool && (performance.now() >= floorPool.deadline || !disc.userData.depthReady?.())) return null;
        if (!head.visible || !disc.visible || !disc.material.visible || disc.geometry.drawRange.count < 3
            || disc.userData.receiver_kind !== 'floor' || !(level > 0) || !drawnSpot
            || Math.abs(item.floor.distanceToPoint(drawnSpot.point)) > .001) return null;
        return { floor_hit_m: drawnSpot.point.toArray(), drawn_level: level,
            ...(floorPool ? { output_surface: 'floor_pool_only', radius_m: floorPool.radius_m } : {}) };
    }
    return { root, update, updateRadials, advancePresentation, snapPresentation, presentationActive: () => radialMoving || !!sweep,
        setScanLightLayers(lighting, spots) {
            drawLight = lighting;
            roboticGroup.visible = lighting && spots;
            paintRadials();
            paintBody(downwardGroup.userData.channel);
        },
        setWalkingHead(active, grant = null, mesh = null) {
            if (floorPool && !grant) spotBeam.disc.visible = false;
            floorPool = active ? grant : null; registeredMesh = active ? mesh : null;
            // Make the existing joint-driven head legible at room scale, including its dark approach.
            head.visible = active; head.scale.setScalar(active ? 2.5 : 1);
        },
        poolSample,
        pick, handlePick, spotPool: spotBeam.disc, spotVolume: spotBeam.volume, setMark, setSelected(value) { selected = value; handle.visible = value; } };
}

export function createEquipmentVirtualFixtures(parent, { binding = null, siteId = 'victoria',
    later = (fn, ms) => setTimeout(fn, ms), cancel = id => clearTimeout(id) } = {}) {
    if (!parent?.isObject3D) throw TypeError('equipment_preview_parent_required');
    const expectedBinding = binding && { ...binding };
    fixtureMapUsers++;
    const root = new THREE.Group();
    root.name = 'equipment-virtual-fixtures'; root.userData = { ...metadata };
    parent.add(root);
    const depth = Spotlight.createEquipmentSpotlightDepth(root);
    const floorDepth = { registeredDepth: Spotlight.createEquipmentSpotlightDepth(root, { requireVisibleColor: true }),
        foregroundDepth: Spotlight.createEquipmentSpotlightDepth(null, { blockTranslucent: true }) };
    const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    const visibilityDocument = globalThis.document;
    let disposed = false, signature = null, scopeIdentity = null, status = 'empty', reason = null, omitted = [], revision = null, digest = null;
    let fixtures = [], views = new Map(), states = new Map(), targets = new Map(), generation = 0, selectedId = null;
    let presentationActive = false, coordinatorOwned = false, layoutPreview = false;
    let scanLighting = true, scanSpotlights = true;
    // Editable scan-first previews belong to this registration. Streamed playback,
    // remembered classic aims and manual-hold reporting continue to use states/targets.
    const layoutFixtures = new Map();
    // The coordinator's spots as drawn: {pan, tilt, glide, target, shown, cct, at} per fixture; and each fixture's own
    // glow and downlight before the coordinator's ambient, to put back when it stops directing the room.
    const coordinatorPlays = new Map();
    let houseRoom = null;
    // fixture id → {reason, since, before, timer}: the fixtures a person holds. before is the state at the first change
    // of a burst not reported yet, and timer its HAND_SETTLE_MS.
    const handHolds = new Map(), handListeners = new Set();
    const channel = value => ({ on: value.on, brightness: value.brightness, color_temp_kelvin: value.color_temp_kelvin });
    /* A fixture's state in den-manual-1's shapes (pan_deg, tilt_deg, target, spotlight, downward, radials). */
    function handState(id) {
        const state = states.get(id), target = targets.get(id), item = fixtures.find(candidate => candidate.id === id);
        const out = { pan_deg: state.pan_deg, tilt_deg: state.tilt_deg, target: target ? copy({ point: target.point, normal: target.normal,
            surface_id: target.surface_id ?? null, kind: target.kind ?? null }) : null, spotlight: channel(state.spotlight) };
        if (!item?.spotOnly) {
            out.downward = channel(state.downward);
            out.radials = state.radials.map(zone => ({ number: zone.number, ...channel(zone) }));
        }
        return out;
    }
    /* Only what changed: whole keys, and radials zone by zone. */
    function handDiff(from, to) {
        const before = {}, after = {};
        for (const key of ['pan_deg', 'tilt_deg', 'target', 'spotlight', 'downward']) {
            if (!(key in from) && !(key in to) || JSON.stringify(from[key]) === JSON.stringify(to[key])) continue;
            before[key] = from[key] ?? null; after[key] = to[key] ?? null;
        }
        const zones = (to.radials || []).filter(zone => JSON.stringify(zone) !== JSON.stringify((from.radials || []).find(old => old.number === zone.number)));
        if (zones.length) {
            before.radials = zones.map(zone => (from.radials || []).find(old => old.number === zone.number)).filter(Boolean);
            after.radials = zones;
        }
        return Object.keys(after).length ? { before, after } : null;
    }
    function settleHand(id, hold) {
        if (disposed || handHolds.get(id) !== hold) return;
        hold.timer = null;
        const from = hold.before;
        hold.before = null;
        const change = from && states.has(id) ? handDiff(from, handState(id)) : null;
        const event = copy({ phase: 'settled', fixture_id: id, label: fixtures.find(item => item.id === id)?.label || id,
            reason: hold.reason, before: change?.before || {}, after: change?.after || {}, held_state: handState(id), at_ms: Date.now() });
        for (const listener of [...handListeners]) try { listener(event); } catch (_) { /* a listener never blocks the hand */ }
    }
    function releaseHold(id) {
        const hold = handHolds.get(id);
        if (!hold) return false;
        views.get(id)?.setMark(null);
        if (hold.timer !== null) cancel(hold.timer);
        handHolds.delete(id);
        // What the hand left becomes the fixture's own glow, to put back when the coordinator stops directing the room.
        const state = states.get(id);
        if (houseRoom?.has(id) && state) houseRoom.set(id, { radials: state.radials.map(({ azimuth_deg, ...zone }) => zone),
            downward: copy(state.downward) });
        return true;
    }
    function clearHolds() {
        for (const hold of handHolds.values()) if (hold.timer !== null) cancel(hold.timer);
        handHolds.clear();
    }
    function coordinatorFrame(id, nowMs, snap) {
        const play = coordinatorPlays.get(id), state = states.get(id), view = views.get(id);
        if (!play || !state || !view) return false;
        let pan = play.pan, tilt = play.tilt;
        if (play.glide && !snap) {
            [pan, tilt] = play.glide.at(nowMs);
            if (nowMs >= play.glide.endMs) { [play.pan, play.tilt] = play.glide.to; play.glide = null; }
        } else play.glide = null;
        const elapsed = nowMs - play.at;
        play.at = nowMs;
        // A spot coming on from dark shows its first step at once, as the board does: the ease only smooths between
        // the steps of a light already on, so it never delays first light (the paint stamp's light-on).
        if (snap || (play.shown <= 0 && play.target > 0)) play.shown = play.target;
        else if (elapsed > 0) {
            const next = play.shown + (play.target - play.shown) * -Math.expm1(-elapsed / SPOT_EASE_MS);
            play.shown = Math.abs(play.target - next) <= SPOT_SETTLED_LEVEL ? play.target : next;
        }
        const next = nextState(state, { pan_deg: clamp(pan, VIRTUAL_LIMITS.pan_min_deg, VIRTUAL_LIMITS.pan_max_deg),
            tilt_deg: clamp(tilt, VIRTUAL_LIMITS.tilt_min_deg, VIRTUAL_LIMITS.tilt_max_deg),
            spotlight: { on: play.shown > 0, brightness: play.shown, color_temp_kelvin: play.cct } });
        view.update(next);
        states.set(id, next);
        return !!play.glide || play.shown !== play.target;
    }
    function roomPatch(ambient) {
        const channel = cctRange => ({ on: ambient.level > 0, brightness: ambient.level,
            color_temp_kelvin: clamp(ambient.cct_k, cctRange[0], cctRange[1]) });
        return { radials: PROFILE.radials.zones.map(zone => ({ number: zone.number, ...channel(PROFILE.radials.cct_range_k) })),
            downward: channel(PROFILE.downlight_ring.cct_range_k) };
    }
    function directRoom(ambient) {
        if (ambient === undefined) return;
        if (ambient === null) {
            if (houseRoom) for (const [id, room] of houseRoom) if (states.has(id) && !handHolds.has(id)) states.set(id, nextState(states.get(id), room));
            houseRoom = null;
            return;
        }
        // Only fixtures with a glow of their own: a spot-only fixture has no glow zones or downlight to dim. A held
        // fixture keeps what the hand painted.
        const glowing = [...states].filter(([id]) => !fixtures.find(item => item.id === id)?.spotOnly);
        houseRoom ??= new Map(glowing.map(([id, state]) => [id, { radials: state.radials.map(({ azimuth_deg, ...zone }) => zone),
            downward: copy(state.downward) }]));
        const patch = roomPatch(ambient);
        for (const [id, state] of glowing) if (!handHolds.has(id)) states.set(id, nextState(state, patch));
    }
    const snapPresentation = nowMs => {
        for (const id of coordinatorPlays.keys()) coordinatorFrame(id, nowMs, true);
        for (const view of views.values()) view.snapPresentation(nowMs);
        presentationActive = false;
    };
    const trackPresentation = view => {
        if (!root.visible || visibilityDocument?.hidden || reducedMotion?.matches) view.snapPresentation(performance.now());
        if (view.presentationActive()) presentationActive = true;
    };
    const visibilityChanged = () => { if (!disposed) snapPresentation(performance.now()); };
    visibilityDocument?.addEventListener?.('visibilitychange', visibilityChanged);
    const readback = () => ({ status, reason, visible: root.visible && !disposed, disposed, fixture_count: root.children.length,
        visual_implementation: 'equipment-spotlight-scattering-1', scattering_steps: 32, depth: depth.readback(),
        revision, digest, fixtures: fixtures.map(item => ({ fixture_id: item.id, mount_id: item.mountId, label: item.label, display_only: item.displayOnly,
            spot_only: item.spotOnly, room_id: item.roomId,
            origin_role: item.originRole, aim_source: item.aimSource, fixture_kind: PROFILE.kind,
            radial_zone_count: item.spotOnly ? 0 : 6, downward_zone_count: item.spotOnly ? 0 : 1, robotic_spotlight_count: 1, state: copy(states.get(item.id)),
            limits: { ...VIRTUAL_LIMITS },
            color_temp_ranges: { radials: [...PROFILE.radials.cct_range_k], downward: [...PROFILE.downlight_ring.cct_range_k], spotlight: [...PROFILE.spot.cct_range_k] },
            profile_status: 'display_model', geometry_status: 'symbolic', optical_origin_m: null,
        })), omitted: omitted.map(item => ({ ...item })), physical_commands: false });
    const clear = () => {
        presentationActive = false; coordinatorPlays.clear(); layoutFixtures.clear(); houseRoom = null;
        clearHolds(); disposeChildren(root); depth.reset(); floorDepth.registeredDepth.reset(); floorDepth.foregroundDepth.reset();
        views.clear(); fixtures = []; signature = null; revision = null; digest = null; omitted = []; generation++;
    };
    const interactionDescriptor = fixtureId => {
        const item = fixtures.find(candidate => candidate.id === fixtureId);
        if (disposed || !item) return null;
        return copy({ schema: 'home-virtual-fixture-interaction-1', generation, fixture_id: item.id, mount_id: item.mountId,
            binding: JSON.parse(scopeIdentity), equipment_revision: revision, equipment_digest: digest,
            display_anchor_m: item.anchor.toArray(),
            display_origin_m: item.anchor.clone().add(new THREE.Vector3(0, 0, item.spotOnly ? 0 : DISPLAY_PIVOT_Z)).toArray(),
            horizontal_world_reference: item.reference.toArray(), origin_role: item.originRole, optical_origin_m: null,
            state: states.get(item.id), target: targets.get(item.id) || null,
            truth_role: 'virtual_preview', physical_commands: false });
    };
    function solveAim(descriptor, target) {
        if (!target || !vector(target.point) || !unit(target.normal) ||
            target.surface_id != null && !identifier(target.surface_id) || target.kind != null && !identifier(target.kind)) {
            return {ok:false, reason:'equipment_preview_target_invalid'};
        }
        const direction = new THREE.Vector3(...target.point).sub(new THREE.Vector3(...descriptor.display_origin_m));
        if (direction.length() < .015 || direction.length() > MAX_SPAN) return {ok:false,reason:'equipment_preview_target_distance'};
        const reference = new THREE.Vector3(...descriptor.horizontal_world_reference), right = new THREE.Vector3(reference.y,-reference.x,0);
        const pan = Math.hypot(direction.x,direction.y) < 1e-8 ? descriptor.state.pan_deg : Math.atan2(direction.dot(right),direction.dot(reference)) / DEG;
        const tilt = Math.atan2(-direction.z,Math.hypot(direction.x,direction.y)) / DEG;
        const state = nextState(descriptor.state,{pan_deg:pan,tilt_deg:tilt});
        return {ok:true,state,target:{point:target.point.slice(),normal:target.normal.slice(),
            surface_id:target.surface_id || null,kind:target.kind || 'registered_mesh'}};
    }
    function layoutDescriptor(id) {
        if (!layoutPreview || disposed || siteId !== 'victoria' || status !== 'ready' || handHolds.has(id) ||
            !fixtures.some(item=>item.id === id && !item.spotOnly)) return null;
        const descriptor = interactionDescriptor(id);
        if (!layoutFixtures.has(id)) layoutFixtures.set(id,{state:descriptor.state,target:descriptor.target});
        return {...descriptor,...copy(layoutFixtures.get(id))};
    }
    function editLayout(id, expectedGeneration, change) {
        if (expectedGeneration !== generation) return {ok:false,reason:'equipment_preview_generation_changed'};
        const descriptor = layoutDescriptor(id);
        if (!descriptor) return {ok:false,reason:'equipment_preview_fixture_missing'};
        try {
            const result = change(descriptor);
            if (!result.ok) return result;
            layoutFixtures.set(id,{state:result.state,target:result.target});
            return {ok:true,descriptor:layoutDescriptor(id),physical_commands:false};
        } catch (error) { return {ok:false,reason:error.message}; }
    }
    const setDocument = (document, { coordinator = false } = {}) => {
        if (disposed) throw Error('equipment_preview_disposed');
        if (document == null) { clear(); states.clear(); targets.clear(); selectedId = null; scopeIdentity = null; status = 'empty'; reason = null; return readback(); }
        try {
            const next = prepare(document, expectedBinding, siteId);
            const nextScope = JSON.stringify(next.binding);
            const nextSignature = JSON.stringify({ revision: next.revision, digest: next.digest, binding: next.binding, coordinator,
                fixtures: next.fixtures.map(item => ({ id: item.id, mountId: item.mountId, label: item.label, anchor: item.anchor.toArray(),
                    reference: item.reference.toArray(), pan: item.initialPan, tilt: item.initialTilt,
                    floor: [item.floor.normal.toArray(), item.floor.constant], walls: item.walls.map(wall => [wall.normal.toArray(), wall.offset]),
                    displayOnly: item.displayOnly, originRole: item.originRole, aimSource: item.aimSource })), omitted: next.omitted });
            if (signature !== nextSignature) {
                const nextStates = new Map(next.fixtures.map(item => [item.id, nextScope === scopeIdentity && states.has(item.id) ? states.get(item.id) : initialState(item)]));
                const nextTargets = new Map(next.fixtures.filter(item => !coordinator && nextScope === scopeIdentity && targets.has(item.id)
                    && fixtures.find(previous => previous.id === item.id)?.anchor.distanceTo(item.anchor) < 1e-9)
                    .map(item => [item.id, targets.get(item.id)]));
                const nextViews = new Map();
                try { for (const item of next.fixtures) {
                    const state = nextStates.get(item.id);
                    if (coordinator) nextStates.set(item.id, nextState(state, { spotlight: { on: false, brightness: 0 } }));
                    const view = buildFixture(item, nextStates.get(item.id), depth, reducedMotion, floorDepth);
                    view.setScanLightLayers(scanLighting, scanSpotlights);
                    if (coordinator) view.root.userData.coordinator_spot = true;
                    view.update(nextStates.get(item.id), nextTargets.get(item.id)); view.setSelected(item.id === selectedId); nextViews.set(item.id, view);
                } }
                catch (error) { for (const view of nextViews.values()) disposeChildren(view.root); throw error; }
                clear(); states = nextStates; targets = nextTargets; views = nextViews; fixtures = next.fixtures;
                root.add(...[...views.values()].map(view => view.root)); signature = nextSignature; scopeIdentity = nextScope;
            }
            revision = next.revision; digest = next.digest; omitted = next.omitted; coordinatorOwned = coordinator;
            if (!coordinator) clearHolds();
            status = next.fixtures.length ? 'ready' : 'empty'; reason = null;
        } catch (error) {
            clear(); states.clear(); targets.clear(); selectedId = null; scopeIdentity = null; status = 'unavailable'; reason = error.message;
        }
        return readback();
    };
    function coordinatorSpotScope() {
        if (!coordinatorOwned || status !== 'ready' || !scopeIdentity) return null;
        return { generation, binding: JSON.parse(scopeIdentity), equipment_revision: revision, equipment_digest: digest,
            fixture_ids: fixtures.map(item => item.id) };
    }
    /* rows: den-virtual-spots-1's fixtures (null blanks every spot at once: Stop, expiry, a lost stream). A row's level
     * is eased toward over SPOT_EASE_MS and a row's glide_local is drawn every frame, except that Stop and Off blank at
     * once. ambient: the coordinator's room glow, on every fixture's glow zones and downlight ({level, cct_k}); null puts
     * each fixture's own back; undefined leaves them. A fixture a person holds is passed by: its row is checked, never
     * drawn, and neither the room glow nor a blank reaches it. */
    function applyCoordinatorSpots(rows, expectedGeneration = generation, { ambient, walkingFixtureId = null, floorPool = null, registeredMesh = null } = {}) {
        if (!coordinatorOwned || disposed || status !== 'ready' || expectedGeneration !== generation) return false;
        try {
            if (rows && (rows.length !== states.size || new Set(rows.map(row => row.fixture_id)).size !== states.size)) return false;
            if (!rows) {
                coordinatorPlays.clear();
                for (const [id, view] of views) {
                    view.setWalkingHead(false);
                    if (!handHolds.has(id)) view.setMark(null);
                }
                directRoom(null);
                const next = [...states].filter(([id]) => !handHolds.has(id))
                    .map(([id, state]) => [id, nextState(state, { spotlight: { on: false, brightness: 0 } })]);
                for (const [id, state] of next) {
                    views.get(id).update(state);
                    states.set(id, state);
                    trackPresentation(views.get(id));   // the room glow put back eases in, like any other change
                }
                return true;
            }
            for (const row of rows) nextState(states.get(row.fixture_id), {   // every row checked before any is drawn
                pan_deg: row.pan_deg, tilt_deg: row.tilt_deg,
                spotlight: { on: row.on, brightness: row.on ? row.level : 0, color_temp_kelvin: row.cct_k },
            });
            directRoom(ambient);
            const nowMs = performance.now(), still = reducedMotion?.matches || !root.visible || visibilityDocument?.hidden;
            let moving = false;
            for (const row of rows) {
                const walking = row.fixture_id === walkingFixtureId && !handHolds.has(row.fixture_id);
                views.get(row.fixture_id).setWalkingHead(walking, walking && !row.on && floorPool?.fixture_id === row.fixture_id ? floorPool : null, registeredMesh);
                if (handHolds.has(row.fixture_id)) continue;
                // aimed and dark, ready for the task (den-live's pre_aim, standby): the dashed collar
                views.get(row.fixture_id)?.setMark(!row.on && AIMED_REASONS.has(row.reason) ? 'aimed' : null);
                const play = coordinatorPlays.get(row.fixture_id) || { shown: 0, at: nowMs, cct: row.cct_k };
                // The registered virtual projector can turn on each observation, independently of the simulated motor.
                // Drive the visible head and its floor intersection from this one optical direction.
                const optics = walking && floorPool?.fixture_id === row.fixture_id ? floorPool.optical_aim_deg : null;
                play.pan = optics ? optics[0] : row.pan_deg;
                play.tilt = optics ? optics[1] : row.tilt_deg;
                play.target = row.on ? row.level : 0;
                if (row.on) play.cct = row.cct_k;
                play.glide = optics ? null : row.glide_local || null;
                coordinatorPlays.set(row.fixture_id, play);
                // A dark walking slew must extinguish immediately while still following its real glide.
                const walkingMove = row.reason === 'walking_lead' && row.target_basis === 'walking_floor';
                if (!row.on && (walkingMove || play.walking)) play.shown = 0;
                play.walking = walkingMove;
                const blank = !row.on && (row.reason === 'stopped' || row.reason === 'off');
                if (coordinatorFrame(row.fixture_id, nowMs, still || blank)) moving = true;
                // The room glow (directRoom) eases each fixture's zones: keep drawing until they land.
                trackPresentation(views.get(row.fixture_id));
            }
            if (moving) presentationActive = true;
            return true;
        } catch (_) {
            if (rows) applyCoordinatorSpots(null);
            else {
                clear(); states.clear(); targets.clear(); status = 'unavailable'; reason = 'coordinator_spot_clear_failed';
            }
            return false;
        }
    }
    /* A person's change to a fixture the coordinator owns (home-apartment.jsx releaseFixtureForHandChange, called just
     * before the change): hold it, and report the burst once it settles. Its spot stays where the coordinator left it
     * until the hand moves it. */
    function holdForHand(fixtureId, { reason = 'change' } = {}) {
        if (disposed || !coordinatorOwned || status !== 'ready' || !states.has(fixtureId)) return false;
        const hold = handHolds.get(fixtureId) || { since: Date.now(), before: null, timer: null };
        hold.reason = typeof reason === 'string' && reason ? reason.slice(0, 40) : 'change';
        if (!hold.before) {
            hold.before = handState(fixtureId);
            // A burst starts: listeners note what they were drawing before the change ({phase: 'start', fixture_id}).
            for (const listener of [...handListeners]) try { listener({ phase: 'start', fixture_id: fixtureId }); } catch (_) { /* as below */ }
        }
        if (hold.timer !== null) cancel(hold.timer);
        hold.timer = later(() => settleHand(fixtureId, hold), HAND_SETTLE_MS);
        handHolds.set(fixtureId, hold);
        coordinatorPlays.delete(fixtureId);
        views.get(fixtureId)?.setWalkingHead(false);
        views.get(fixtureId)?.setMark('held');
        return true;
    }
    /* Hand one fixture back (den-live released it), or every one (Resume, the coordinator turning on): the next
     * snapshot directs it again. A burst not settled yet is not reported. Returns the fixture ids handed back. */
    function releaseHand(fixtureId) { return releaseHold(fixtureId) ? [fixtureId] : []; }
    function releaseHands() { return [...handHolds.keys()].filter(releaseHold); }
    function cancelHandReport(fixtureId) {
        const hold = handHolds.get(fixtureId);
        if (!hold) return;
        if (hold.timer !== null) cancel(hold.timer);
        hold.timer = null; hold.before = null;
    }
    // A producer restart or a new viewer restores a durable hand without reporting another correction.
    function restoreHand(fixtureId, hand) {
        if (disposed || !coordinatorOwned || status !== 'ready' || !states.has(fixtureId)
            || !hand?.state || typeof hand.state !== 'object' || Array.isArray(hand.state)) return false;
        const { target, ...patch } = hand.state;
        if (target != null && (!vector(target.point) || target.normal != null && !unit(target.normal)
            || target.surface_id != null && !identifier(target.surface_id)
            || target.kind != null && !identifier(target.kind))) return false;
        try {
            const state = nextState(states.get(fixtureId), patch);
            const savedTarget = target ? copy(target) : null;
            cancelHandReport(fixtureId);
            handHolds.set(fixtureId, { since: Date.now(), reason: 'restored', before: null, timer: null });
            coordinatorPlays.delete(fixtureId);
            states.set(fixtureId, state);
            if (savedTarget) targets.set(fixtureId, savedTarget); else if ('target' in hand.state) targets.delete(fixtureId);
            const view = views.get(fixtureId);
            view.setWalkingHead(false);
            view.update(state, targets.get(fixtureId)); view.setMark('held'); trackPresentation(view);
            return true;
        } catch (_) { return false; }
    }
    /* Read-only: the fixtures a person holds. */
    function handHoldsReadback() {
        return [...handHolds].map(([id, hold]) => ({ fixture_id: id, label: fixtures.find(item => item.id === id)?.label || id,
            reason: hold.reason, since_ms: hold.since }));
    }
    /* listener({phase: 'start', fixture_id}) as a burst of changes starts, and listener({phase: 'settled', fixture_id,
     * label, reason, before, after, at_ms}) once it settles; returns the unsubscribe. */
    function onHandChange(listener) {
        if (typeof listener !== 'function') return () => {};
        handListeners.add(listener);
        return () => handListeners.delete(listener);
    }
    return { root, setDocument, readback, interactionDescriptor, coordinatorSpotScope, applyCoordinatorSpots,
        setLayoutPreview(active) {
            layoutPreview = active === true && !disposed && siteId === 'victoria';
            return layoutPreview;
        },
        layoutDescriptor,
        setLayoutState(id,patch,{expectedGeneration} = {}) {
            return editLayout(id,expectedGeneration,d=>{
                if (!patch || Object.keys(patch).some(key=>!['radials','downward','spotlight'].includes(key))) {
                    return {ok:false,reason:'equipment_preview_channel_invalid'};
                }
                return {ok:true,state:nextState(d.state,patch),target:d.target};
            });
        },
        aimLayoutAtTarget(id,target,{expectedGeneration} = {}) {
            return editLayout(id,expectedGeneration,d=>solveAim(d,target));
        },
        restoreLayoutAim(id,aim,{expectedGeneration} = {}) {
            return editLayout(id,expectedGeneration,d=>{
                if (aim?.target !== null || !finite(aim.pan_deg) || !finite(aim.tilt_deg)) return {ok:false,reason:'equipment_preview_target_invalid'};
                return {ok:true,state:nextState(d.state,{pan_deg:aim.pan_deg,tilt_deg:aim.tilt_deg}),target:null};
            });
        },
        walkingFloorReceiver(id) {
            const view = views.get(id);
            if (!view || disposed || !coordinatorOwned || handHolds.has(id)) return null;
            return { mesh: view.spotPool, read: () => root.visible && views.get(id) === view && !handHolds.has(id)
                && view.spotPool.userData.depthReady?.() ? view.poolSample() : null };
        },
        holdForHand, restoreHand, cancelHandReport, releaseHand, releaseHands, handHolds: handHoldsReadback, onHandChange,
        advancePresentation(nowMs) {
            // The settled RAF path creates no arrays, iterators or snapshots.
            if (disposed || !presentationActive || !finite(nowMs)) return false;
            if (!root.visible || visibilityDocument?.hidden) { snapPresentation(nowMs); return false; }
            let changed = false; presentationActive = false;
            for (const [id, view] of views) {
                if (coordinatorPlays.has(id) && coordinatorFrame(id, nowMs, false)) { changed = true; presentationActive = true; }
                if (view.advancePresentation(nowMs)) changed = true;
                if (view.presentationActive()) presentationActive = true;
            }
            return changed;
        },
        /* Read-only: a beam sweep or radial ease is still drawing (Lit's
         * bounce re-bake waits for the Set sweep to land). */
        presentationActive() { return !disposed && presentationActive; },
        pickObjects() { return disposed || !root.visible ? [] : [...views].flatMap(([id, view]) => id === selectedId ? [view.pick, view.handlePick] : [view.pick]); },
        aimPickObjects() { return disposed || !root.visible || !scanLighting || !scanSpotlights ? [] : [...views.values()].map(view => view.spotPool).filter(pool => pool.visible); },
        setScanLightLayers(lighting, spots) {
            if (scanLighting === lighting && scanSpotlights === spots) return;
            scanLighting = lighting; scanSpotlights = spots;
            for (const view of views.values()) view.setScanLightLayers(lighting, spots);
        },
        scanSpotReceiver() {
            if (!scanLighting || !scanSpotlights) return null;
            const item = fixtures.find(item => item.mountId === 'victoria-den-mount-03');
            const pool = item && views.get(item.id)?.spotPool;
            if (!pool?.visible || pool.userData.receiver_role !== 'registered_reference_surface') return null;
            return { origin: pool.userData.beam_origin_m, direction: pool.userData.direction_unit, target: pool.userData.endpoint_m,
                level: states.get(item.id).spotlight.brightness };
        },
        beamPickObjects() {
            if (disposed || !root.visible || !scanLighting || !scanSpotlights || depth.readback().status !== 'bounded_visible_opaque_depth') return [];
            return [...views.values()].map(view => view.spotVolume).filter(volume => volume.visible);
        },
        visibleSpotlightBeamDistance: Spotlight.visibleSpotlightBeamDistance,
        setSelected(fixtureId) {
            selectedId = views.has(fixtureId) ? fixtureId : null;
            for (const [id, view] of views) view.setSelected(id === selectedId);
            return interactionDescriptor(selectedId);
        },
        /* `sweep: true` (Set aim) draws the AIM_SWEEP_MS beam sweep; every
         * other caller, such as a live preview following a target, moves the
         * beam at once exactly as before. */
        aimAtTarget(fixtureId, target, { expectedGeneration = generation, sweep = false } = {}) {
            const descriptor = interactionDescriptor(fixtureId);
            if (!descriptor) return { ok: false, reason: disposed ? 'equipment_preview_disposed' : 'equipment_preview_fixture_missing' };
            if (expectedGeneration !== generation) return { ok: false, reason: 'equipment_preview_generation_changed' };
            const result = solveAim(descriptor,target);
            if (!result.ok) return result;
            const {state,target:savedTarget} = result;
            states.set(fixtureId, state); targets.set(fixtureId, savedTarget);
            const view = views.get(fixtureId); view.update(state, savedTarget, { sweep: sweep === true }); trackPresentation(view);
            return { ok: true, descriptor: interactionDescriptor(fixtureId), physical_commands: false };
        },
        restoreAim(fixtureId, snapshot) {
            if (!snapshot || snapshot.fixture_id !== fixtureId || snapshot.generation !== generation || !states.has(fixtureId)) return { ok: false, reason: 'equipment_preview_generation_changed' };
            try {
                const { pan_deg, tilt_deg, spotlight } = snapshot.state;
                const patch = siteId === 'echo' ? { pan_deg, tilt_deg, spotlight } : { ...snapshot.state,
                    radials: snapshot.state.radials.map(({ number, on, brightness, color_temp_kelvin }) => ({ number, on, brightness, color_temp_kelvin })) };
                const state = nextState(states.get(fixtureId), patch);
                states.set(fixtureId, state);
                if (snapshot.target) targets.set(fixtureId, copy(snapshot.target)); else targets.delete(fixtureId);
                const view = views.get(fixtureId); view.update(state, targets.get(fixtureId)); trackPresentation(view);
                return { ok: true, descriptor: interactionDescriptor(fixtureId), physical_commands: false };
            } catch (error) { return { ok: false, reason: error.message }; }
        },
        setFixtureState(fixtureId, patch, { expectedGeneration = generation } = {}) {
            if (disposed) return { ...readback(), ok: false, reason: 'equipment_preview_disposed' };
            if (expectedGeneration !== generation) return { ok: false, reason: 'equipment_preview_generation_changed' };
            if (!states.has(fixtureId)) return { ...readback(), ok: false, reason: 'equipment_preview_fixture_missing' };
            if (siteId === 'echo' && patch && typeof patch === 'object' && ('downward' in patch || 'radials' in patch)) {
                return { ...readback(), ok: false, reason: 'equipment_preview_spotlight_only' };
            }
            try {
                const state = nextState(states.get(fixtureId), patch);
                if ('pan_deg' in patch || 'tilt_deg' in patch) targets.delete(fixtureId);
                // Property presence preserves inherited/mixed-patch semantics:
                // even an unchanged pan retires its old target and must take
                // the full aim/downward/receiver update path.
                const radialOnly = Object.hasOwn(patch, 'radials') && Object.keys(patch).length === 1
                    && !('downward' in patch || 'spotlight' in patch || 'pan_deg' in patch || 'tilt_deg' in patch);
                const view = views.get(fixtureId);
                if (radialOnly) view.updateRadials(state.radials);
                else view.update(state, targets.get(fixtureId));
                trackPresentation(view);
                states.set(fixtureId, state);
                return { ...readback(), ok: true };
            } catch (error) { return { ...readback(), ok: false, reason: error.message }; }
        },
        setVisible(visible) { if (disposed) return; if (typeof visible !== 'boolean') throw TypeError('equipment_preview_visibility_boolean');
            snapPresentation(performance.now()); root.visible = visible; },
        dispose() { if (disposed) return; visibilityDocument?.removeEventListener?.('visibilitychange', visibilityChanged);
            clear(); depth.dispose(); floorDepth.registeredDepth.dispose(); floorDepth.foregroundDepth.dispose(); states.clear(); targets.clear(); selectedId = null; scopeIdentity = null; root.removeFromParent(); disposed = true; status = 'disposed'; reason = null;
            if (--fixtureMapUsers === 0) { for (const texture of fixtureMaps.values()) texture.dispose(); fixtureMaps.clear(); } },
    };
}

