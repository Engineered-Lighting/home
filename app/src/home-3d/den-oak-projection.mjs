/* The private survey supplies all metric geometry in apartment metres, Z up. */
const vector = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const point = p => vector(p, 3) && p.every(x => Math.abs(x) < 100);
const sha256 = s => typeof s === 'string' && /^[a-f\d]{64}$/.test(s);
const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const samePoint = (a, b, tolerance) => a.every((v, i) => near(v, b[i], tolerance));

function validPose(matrix, origin) {
    if (!Array.isArray(matrix) || matrix.length !== 4 || !matrix.every(row => vector(row, 4))
        || !samePoint(matrix[3], [0, 0, 0, 1], 1e-7)
        || !samePoint(matrix.slice(0, 3).map(row => row[3]), origin, 1e-4)) return false;
    const [x, y, z] = matrix.slice(0, 3).map(row => row.slice(0, 3));
    const cross = [x[1]*y[2] - x[2]*y[1], x[2]*y[0] - x[0]*y[2], x[0]*y[1] - x[1]*y[0]];
    return [x, y, z].every(axis => near(dot(axis, axis), 1, 1e-5))
        && near(dot(x, y), 0, 1e-5) && samePoint(cross, z, 1e-5);
}

/* Check the sampled inverse against the declared Brown-Conrady RGB distortion and native pixels. */
function matchesRgbPixel(roomRay, axes, uv, K, d) {
    const z = dot(roomRay, axes[2]);
    if (!near(z, 1, 1e-4)) return false;
    const x = dot(roomRay, axes[0])/z, y = dot(roomRay, axes[1])/z;
    const r2 = x*x + y*y, r4 = r2*r2, r6 = r2*r4;
    const radial = (1 + d[0]*r2 + d[1]*r4 + d[4]*r6) / (1 + d[5]*r2 + d[6]*r4 + d[7]*r6);
    const u = K[0][0]*(x*radial + 2*d[2]*x*y + d[3]*(r2+2*x*x)) + K[0][2];
    const v = K[1][1]*(y*radial + d[2]*(r2+2*y*y) + 2*d[3]*x*y) + K[1][2];
    return near(u, uv[0]*640-.5, .015) && near(v, uv[1]*360-.5, .015);
}

export function validateOakProjection(doc, binding) {
    if (doc?.schema !== 'den-oak-rgb-mesh-visibility-1' || doc.frame !== 'z_up_metric_floor0' || doc.units !== 'm'
        || !vector(doc.stream_size_px, 2) || doc.stream_size_px[0] !== 640 || doc.stream_size_px[1] !== 360
        || doc.metadata?.mode !== 'rgb' || doc.metadata.width !== 640 || doc.metadata.height !== 360 || !doc.metadata.scan_revision
        || !sha256(doc.metadata.depth_calibration_sha256) || doc.mesh?.name !== 'mesh.glb' || !sha256(doc.mesh.sha256)
        || doc.registration?.camera_id !== 'den-oak' || !doc.registration.id || doc.registration.id !== doc.metadata.transform_id
        || doc.registration.qualified !== true || doc.registration.held_out_passed !== true) return false;
    if (binding && (binding.scanRevision !== doc.metadata.scan_revision || binding.meshSha !== doc.mesh.sha256
        || binding.transformId !== doc.registration.id)) return false;
    // The depth registration can still be current while the colour frame has
    // moved relative to the scanned room. Require an independently checked
    // image-to-mesh fit for this scan before drawing either the FOV or video.
    const rgb = doc.rgb_registration;
    if (rgb?.schema !== 'den-oak-rgb-scan-fit-1' || !rgb.id || rgb.qualified !== true
        || rgb.source_transform_id !== doc.registration.id || rgb.scan_revision !== doc.metadata.scan_revision
        || rgb.mesh_sha256 !== doc.mesh.sha256 || !Number.isInteger(rgb.check_points) || rgb.check_points < 4
        || !Number.isFinite(rgb.median_px) || !Number.isFinite(rgb.p95_px)
        || rgb.median_px < 0 || rgb.p95_px < rgb.median_px) return false;

    const { K, distortion, room_from_rgb: pose } = doc.calibration || {};
    if (!point(doc.origin_m) || !validPose(pose, doc.origin_m) || !vector(distortion, 8)
        || !Array.isArray(K) || K.length !== 3 || !K.every(row => vector(row, 3))
        || K[0][0] <= 0 || K[1][1] <= 0 || K[0][2] <= 0 || K[0][2] >= 640 || K[1][2] <= 0 || K[1][2] >= 360
        || K[0][1] !== 0 || K[1][0] !== 0 || !samePoint(K[2], [0, 0, 1], 1e-8)) return false;
    const grid = doc.grid;
    if (!grid || ![grid.width, grid.height].every(n => Number.isInteger(n) && n >= 2 && n <= 256)) return false;
    const n = grid.width * grid.height;
    if (![grid.image_uv, grid.sheet_at_rgb_z1_m, grid.points_m, grid.range_m].every(a => Array.isArray(a) && a.length === n)
        || !Array.isArray(grid.indices) || grid.indices.length > 2*(grid.width-1)*(grid.height-1)) return false;
    const axes = [0, 1, 2].map(col => pose.slice(0, 3).map(row => row[col]));
    for (let i = 0; i < n; i++) {
        const uv = grid.image_uv[i], p = grid.points_m[i], sheet = grid.sheet_at_rgb_z1_m[i], range = grid.range_m[i];
        if (!vector(uv, 2) || !near(uv[0], (i % grid.width)/(grid.width-1), 1e-6)
            || !near(uv[1], Math.floor(i/grid.width)/(grid.height-1), 1e-6) || !point(sheet)) return false;
        const ray = sheet.map((v, j) => v - doc.origin_m[j]);
        if (!matchesRgbPixel(ray, axes, uv, K, distortion)) return false;
        if (p === null && range === null) continue;
        if (!point(p) || !Number.isFinite(range) || range <= 0 || range >= 100) return false;
        const scale = range / Math.hypot(...ray);
        if (!p.every((v, j) => near(v, doc.origin_m[j] + scale * ray[j], .001))) return false;
    }
    return grid.indices.every(tri => {
        if (!Array.isArray(tri) || tri.length !== 3 || !tri.every(i => Number.isInteger(i) && i >= 0 && i < n && grid.points_m[i])
            || new Set(tri).size !== 3) return false;
        const xs = tri.map(i => i % grid.width), ys = tri.map(i => Math.floor(i / grid.width));
        return Math.max(...xs) - Math.min(...xs) === 1 && Math.max(...ys) - Math.min(...ys) === 1;
    });
}

/** Frame in CSS viewport pixels. Keep some of the surrounding scan visible on every aspect. */
export function oakProjectionFrame(width, height, doc) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0
        || !vector(doc?.stream_size_px, 2) || doc.stream_size_px.some(n => n <= 0)) return null;
    const [w, h] = doc.stream_size_px, scale = .78 * Math.min(width/w, height/h);
    return { viewportWidth: width, viewportHeight: height, left: (width-w*scale)/2, top: (height-h*scale)/2,
        width: w*scale, height: h*scale };
}

function makeDevice(THREE, doc) {
    const pose = doc.calibration.room_from_rgb;
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().set(...pose.flat())).normalize().conjugate();
    const K = doc.calibration.K.map(row => row.slice());
    // engine.projectionFromIntrinsics measures from the image edge. Source K measures from pixel centre (0, 0).
    K[0][2] += .5; K[1][2] += .5;
    return { id: 'den-oak', name: 'OAK-D Pro', type: 'camera', pos: doc.origin_m.slice(),
        camera: { intrinsics: { K, image_size: doc.stream_size_px.slice() },
            extrinsics: { C: doc.origin_m.slice(), q_wxyz: [q.w, q.x, q.y, q.z] } } };
}

function geometry(THREE, points, triangles, uvs) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3));
    if (uvs) geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs.flat(), 2));
    geom.setIndex(triangles.flat());
    return geom;
}

function buildSheet(THREE, grid) {
    const indices = [];
    for (let y = 0; y < grid.height - 1; y++) {
        for (let x = 0; x < grid.width - 1; x++) {
            const a = y*grid.width + x, b = a + 1, c = a + grid.width, d = c + 1;
            indices.push([a,c,b], [b,c,d]);
        }
    }
    // flipY is false on the CanvasTexture so the first source row uses v=0.
    return geometry(THREE, grid.sheet_at_rgb_z1_m, indices, grid.image_uv);
}

function buildCoverage(THREE, doc) {
    const { points_m: points, indices, width, height } = doc.grid;
    const group = new THREE.Group();
    const faceGeometry = geometry(THREE, points.map(p => p || doc.origin_m), indices);
    const fill = new THREE.Mesh(faceGeometry, new THREE.MeshBasicMaterial({
        color: 0x57d7d1, transparent: true, opacity: .22, side: THREE.DoubleSide,
        depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false,
    }));
    fill.name = 'oak-visible-surfaces';
    group.add(fill);

    // Draw the edge of each connected patch. A missing mesh hit never receives an endpoint.
    const edgeCounts = new Map();
    for (const [a, b, c] of indices) {
        for (const [s, t] of [[a,b], [b,c], [c,a]]) {
            const key = Math.min(s,t) * points.length + Math.max(s,t);
            edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
        }
    }
    const lines = [];
    for (const [key, count] of edgeCounts) {
        if (count === 1) lines.push(points[Math.floor(key / points.length)], points[key % points.length]);
    }
    for (const i of [0, width-1, width*(height-1), points.length-1]) {
        if (points[i]) lines.push(doc.origin_m, points[i]);
    }
    const edges = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines.flat(), 3));
    group.add(new THREE.LineSegments(edges, new THREE.LineBasicMaterial({
        color: 0x88f0e7, transparent: true, opacity: .64, depthWrite: false, toneMapped: false,
    })));
    group.name = 'oak-registered-coverage';
    return group;
}

/** Parent owns mounting and only supplies frames after it admits the calibrated media source. */
export function createOakProjection(THREE, doc) {
    if (!validateOakProjection(doc)) throw new Error('invalid_oak_projection');
    const group = new THREE.Group();
    group.name = 'den-oak-projection';
    group.userData.noLightingAuthority = true;
    const coverage = buildCoverage(THREE, doc);
    const sheet = new THREE.Mesh(buildSheet(THREE, doc.grid), new THREE.MeshBasicMaterial({
        side: THREE.DoubleSide, transparent: true, opacity: 1, depthTest: false, depthWrite: false, toneMapped: false,
    }));
    sheet.name = 'oak-rgb-image'; sheet.visible = false; sheet.renderOrder = 1000;
    group.add(coverage, sheet);
    // These drawables are presentation only. Never let them mask mesh or equipment picking.
    group.traverse(o => { o.raycast = () => {}; });
    let canvas = null, texture = null, disposed = false;
    function clearFrame() {
        sheet.visible = false;
        if (texture) {
            sheet.material.map = null; sheet.material.needsUpdate = true;
            texture.dispose(); texture = null; canvas = null;
        }
    }
    return { group, device: makeDevice(THREE, doc),
        setCoverageVisible(value) { if (!disposed) coverage.visible = value === true; },
        setFrame(next) {
            if (disposed) return;
            if (!next) { clearFrame(); return; }
            if (next.width !== 640 || next.height !== 360) {
                clearFrame(); throw new Error('oak_rgb_frame_size_mismatch');
            }
            if (canvas !== next) {
                clearFrame(); canvas = next; texture = new THREE.CanvasTexture(canvas);
                texture.flipY = false; texture.colorSpace = THREE.SRGBColorSpace;
                texture.generateMipmaps = false; texture.minFilter = THREE.LinearFilter; texture.magFilter = THREE.LinearFilter;
                sheet.material.map = texture; sheet.material.needsUpdate = true;
            }
            texture.needsUpdate = true; sheet.visible = true;
        },
        setOpacity(value) { if (!disposed && Number.isFinite(value)) sheet.material.opacity = Math.max(0, Math.min(1, value)); },
        dispose() {
            if (disposed) return;
            disposed = true; clearFrame(); group.removeFromParent();
            group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
            group.clear();
        },
    };
}
