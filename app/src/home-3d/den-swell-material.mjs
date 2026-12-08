/* The outgoing sweep colors the registered room and camera samples. A struck camera
 * surface starts an airborne return to the mapped switch face, in apartment metres. */
const { DEN_SWELL_PLATE_ID, DEN_SWELL_PRO_ID, isConfirmedDenSwellPro, isDenSwellSource } =
    await import(`../home-den-long-swell-clock.mjs${new URL(import.meta.url).search}`);
const smooth = (lo, hi, x) => { const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
export const swellRadius = t => 1.28 * t + .49 * t * t / (t + .62);
const finite3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const none = () => [1, -1, 1, -1];
export function registeredSwellRegion(doc, revision, refs, plateId) {
    if (!isDenSwellSource(plateId) || !revision || doc?.content_revision !== revision || !Array.isArray(doc.labels)
        || !refs?.confirmed || refs.walls?.length !== 4) return null;
    const matches = doc.labels.filter(l => l.id === plateId);
    if (matches.length !== 1) return null;
    const plate = matches[0];
    const origin = plate?.box?.centre_m;
    if (!finite3(origin)) return null;
    if (plateId === DEN_SWELL_PRO_ID && (doc.home !== 'den' || doc.room_id !== 'den'
        || !isConfirmedDenSwellPro(plate) || !finite3(plate.box.size_m)
        || !plate.box.size_m.every(size => size > 0) || !Number.isFinite(plate.box.yaw_deg))) return null;
    const walls = refs.walls.map(w => [...w.normal_xy, w.offset_m]);
    const floor = refs.floor;
    if (!walls.every(finite3) || !finite3(floor?.normal) || !Number.isFinite(floor.offset_m) || floor.normal[2] < .99) return null;
    const gaps = walls.map(none);
    for (const label of doc.labels) {
        if (label.kind !== 'opening') continue;
        const box = label.box;
        if (!finite3(box?.centre_m) || !finite3(box.size_m) || !Number.isFinite(box.yaw_deg)) return null;
        const [x,y,z] = box.centre_m, [w,d,h] = box.size_m, angle = box.yaw_deg * Math.PI / 180;
        const distances = walls.map(([nx,ny,offset]) => Math.abs(nx*x + ny*y - offset));
        const side = distances.indexOf(Math.min(...distances)), [nx,ny] = walls[side];
        const along = -ny*x + nx*y;
        const half = .5*(Math.abs(-ny*Math.cos(angle)+nx*Math.sin(angle))*w
            + Math.abs(ny*Math.sin(angle)+nx*Math.cos(angle))*d) + .025;
        const g = gaps[side], lo = z-h/2-.03, hi = z+h/2+.035;
        // A wall with adjacent labelled panes also excludes the gap between their boxes.
        gaps[side] = g[1] < g[0] ? [along-half,along+half,lo,hi]
            : [Math.min(g[0],along-half), Math.max(g[1],along+half), Math.min(g[2],lo), Math.max(g[3],hi)];
    }
    // The receiving surface is the saved box's +Y face, as drawn by the labels layer.
    // Legacy point-only markers use their center.
    const yaw = Number.isFinite(plate.box.yaw_deg) ? plate.box.yaw_deg * Math.PI / 180 : 0;
    const depth = finite3(plate.box.size_m) ? Math.max(0, plate.box.size_m[1]) * .502 : 0;
    // The illustrative Pro pulse is radial and returns to its saved mount centre for every heading.
    const face = plateId === DEN_SWELL_PRO_ID ? origin.slice()
        : [origin[0]-Math.sin(yaw)*depth, origin[1]+Math.cos(yaw)*depth, origin[2]];
    return { origin: origin.slice(), face, walls, gaps, floor: [...floor.normal,floor.offset_m] };
}

const echoNames = Array.from({length:4}, (_,i) => 'uSwellEcho'+i);
export const swellNames = ['uSwellOrigin','uSwellRadii','uSwellGains','uSwellFloor',
    ...Array.from({length:4}, (_,i) => 'uSwellWall'+i), ...Array.from({length:4}, (_,i) => 'uSwellGap'+i)];
export function createSwellUniforms(THREE) {
    // The outbound sweep is shared with the room shaders. The frozen contacts,
    // return travel and receiver envelope drive independent scene objects.
    const vectors = [...swellNames, 'uSwellContact', 'uSwellAirFace', 'uSwellEchoRadii', 'uSwellEchoGains', ...echoNames];
    return {
        ...Object.fromEntries(vectors.map(name => [name, { value: new THREE.Vector4(0,0,0,0) }])),
        uSwellReceiverGain: { value: 0 },
    };
}
export function insideSwellRoom(x,y,z,floor,walls,gaps) {
    if (z > walls[0].w || x*floor.x+y*floor.y+z*floor.z < floor.w) return false;
    for (let i=0;i<4;i++) {
        const wall=walls[i], gap=gaps[i];
        const depth=x*wall.x+y*wall.y-wall.z, along=y*wall.x-x*wall.y;
        if (depth < 0 || (depth < .17 && along>=gap.x && along<=gap.y && z>=gap.z && z<=gap.w)) return false;
    }
    return true;
}

function createSwellEchoes(u) {
    const hits = new Map(), timing = {elapsed:0,newestId:-1};
    const walls=[0,1,2,3].map(i=>u['uSwellWall'+i].value), gaps=[0,1,2,3].map(i=>u['uSwellGap'+i].value);
    let previousTime = null, previousRange = null, recoverAt = 4.75;
    function pulseGain(id, elapsed) {
        // Keep the opening echo legible. If there is no contact, recovery begins
        // when the opening outbound wave expires.
        return id === 0 ? 1 : .18 + .82 * smooth(recoverAt, recoverAt + .75, elapsed);
    }
    function clearOutput() {
        u.uSwellReceiverGain.value=0;
        u.uSwellEchoRadii.value.set(-1,-1,-1,-1);
        u.uSwellEchoGains.value.set(0,0,0,0);
        for (const name of echoNames) u[name].value.w=0;
    }
    function reset() {
        hits.clear(); previousTime=null; previousRange=null; recoverAt=4.75; clearOutput();
    }
    function update(ages, p) {
        clearOutput();
        const {elapsed,newestId}=timing, origin=u.uSwellOrigin.value;
        const supported=p?.w>0 && Number.isFinite(p.x+p.y+p.z+p.w) && insideSwellRoom(p.x,p.y,p.z,u.uSwellFloor.value,walls,gaps);
        const range=supported ? Math.hypot(origin.x-p.x,origin.y-p.y,origin.z-p.z) : null;
        const dt=previousTime===null ? Infinity : elapsed-previousTime;
        const continuous = dt >= 0 && dt <= .40;
        if (range!==null && range>.08 && continuous) {
            for (let i=0;i<ages.length;i++) {
                const id=newestId-i, radius=swellRadius(ages[i]);
                if (hits.has(id) || radius<range) continue;
                const lastRadius=swellRadius(Math.max(0,ages[i]-dt));
                const crossed=previousRange!==null && lastRadius<previousRange
                    && Math.abs(range-previousRange)<.50 && radius-range<radius-lastRadius+.13;
                if (radius-range>.13 && !crossed) continue;
                const fraction=crossed ? (previousRange-lastRadius)/Math.max(.001,(radius-range)+(previousRange-lastRadius)) : 1;
                const start = elapsed - dt * (1 - Math.min(1,fraction));
                const departure = start + .16, duration = .38 + .41 * range;
                if (id === 0) recoverAt = departure + duration;
                hits.set(id, { source:p.clone(), range, departure, duration, gain:pulseGain(id,start), active:true, caught:false });
            }
        }
        let slot=0;
        for (const [id,hit] of hits) {
            // Let the facing camera points register the hit before the return leaves.
            const travel = Math.max(0, elapsed - hit.departure) * hit.range / hit.duration;
            const arrival = hit.departure + hit.duration;
            if (!supported || !continuous) {
                if (id === 0 && hit.active && elapsed < arrival) recoverAt = 4.75;
                hit.active = false;
                hit.caught = false;
            }
            if (hit.active && previousTime < arrival && elapsed >= arrival) hit.caught = true;
            if (hit.caught) {
                const age = elapsed - arrival;
                const glow = hit.gain * smooth(0, .10, age) * (1 - smooth(.44, .64, age));
                u.uSwellReceiverGain.value = Math.max(u.uSwellReceiverGain.value, glow);
                if (age >= .64) hit.caught = false;
            }
            if (travel>hit.range+.40) hit.active=false;
            if (hit.active && slot<4) {
                u[echoNames[slot]].value.copy(hit.source);
                u.uSwellEchoGains.value.setComponent(slot,hit.gain);
                u.uSwellEchoRadii.value.setComponent(slot++,travel);
            } else if (!hit.active && !hit.caught && id<newestId-3) hits.delete(id);
        }
        previousTime=elapsed; previousRange=range;
    }
    return {timing,reset,update,pulseGain, pending: () => [...hits.values()].some(hit => hit.active || hit.caught)};
}
export function createSwellPresentation(uniforms, contentRevision, clock, defaultId = DEN_SWELL_PLATE_ID) {
    let bound = null, sourceId = null, single = false, readContact = null;
    const echoes=createSwellEchoes(uniforms);
    function stop() {
        clock.setHovered(false);
        uniforms.uSwellOrigin.value.w = 0;
        uniforms.uSwellAirFace.value.w = 0;
        uniforms.uSwellContact.value.w = 0;
        uniforms.uSwellRadii.value.set(-10,-10,-10,-10);
        uniforms.uSwellGains.value.set(0,0,0,0);
        sourceId = null;
        bound = null;
        single = false;
        readContact = null;
        echoes.reset();
    }
    function setHovered(hovered, doc, refs, scannedCeilingZ, selectedId, { once = false, getContact = null } = {}) {
        if (!hovered) {
            if (selectedId === undefined || selectedId === sourceId) stop();
            return false;
        }
        if (selectedId === undefined) selectedId = defaultId;
        const region = registeredSwellRegion(doc, contentRevision, refs, selectedId);
        if (!region) { stop(); return false; }
        if (clock.active && (selectedId !== sourceId || bound !== refs || single !== once
            || !region.origin.every((v, axis) => v === uniforms.uSwellOrigin.value.getComponent(axis))
            || !region.face.every((v, axis) => v === uniforms.uSwellAirFace.value.getComponent(axis)))) stop();
        sourceId = selectedId;
        bound = refs;
        single = once;
        readContact = getContact;
        uniforms.uSwellOrigin.value.set(...region.origin,1);
        uniforms.uSwellFloor.value.fromArray(region.floor);
        // Until a registered mesh has a floor/ceiling fit, limit the display to the height of
        // the known plate and saved openings. Empty space above those fixtures has no support.
        const supportedTop = Math.max(region.origin[2], ...region.gaps.map(g => g[1] >= g[0] ? g[3] : -Infinity));
        const top = Number.isFinite(scannedCeilingZ) && scannedCeilingZ > region.origin[2] ? scannedCeilingZ : supportedTop;
        uniforms.uSwellAirFace.value.set(...region.face,1);
        for (let i=0;i<4;i++) {
            uniforms['uSwellWall'+i].value.set(...region.walls[i],top);
            uniforms['uSwellGap'+i].value.fromArray(region.gaps[i]);
        }
        clock.setHovered(true, once);
        update(refs);
        return true;
    }
    function update(refs) {
        if (!clock.active) return;
        if (refs !== bound) { stop(); return; }
        const ages = clock.sample(echoes.timing);
        echoes.update(ages, readContact ? readContact() : uniforms.uSwellContact.value);
        if (single && !ages.length && !echoes.pending()) { stop(); return; }
        uniforms.uSwellOrigin.value.w = ages.length || echoes.pending() ? 1 : 0;
        for (let i=0;i<4;i++) {
            const age = ages[i], live = Number.isFinite(age) && age >= 0 && age < 4.75;
            uniforms.uSwellRadii.value.setComponent(i,live ? swellRadius(age) : -10);
            const gain=echoes.pulseGain(echoes.timing.newestId-i,echoes.timing.elapsed);
            uniforms.uSwellGains.value.setComponent(i,live ? gain*smooth(0,.12,age)*(1-smooth(4.17,4.75,age)) : 0);
        }
    }
    return { uniforms, setHovered, update, stop, get sourceId() { return sourceId; },
        get sourceLabel() { return clock.sourceLabel; }, get active() { return clock.active; } };
}

// A measured point can hide a farther sample only if both lie on almost the same
// ray from the switch. Missing depth never manufactures an occluder. The cache
// is rebuilt per measurement or mapped origin, independently of the orbit camera.
export function measuredSwellVisibility(frame, origin, visible) {
    const spacing = Math.PI / 360, close = Math.cos(.30 * Math.PI/180);
    const nearest = new Map(), bins = new Int32Array(frame.n), ranges = new Float32Array(frame.n);
    const {x,y,z} = origin, positions=frame.pos;
    for (let i=0;i<frame.n;i++) {
        const j=i*3, dx=positions[j]-x, dy=positions[j+1]-y, dz=positions[j+2]-z;
        const range=Math.hypot(dx,dy,dz);
        if (!range || frame.alpha[i] < .01) { bins[i]=-1; continue; }
        const az=Math.floor((Math.atan2(dy,dx)+Math.PI)/spacing);
        const el=Math.floor((Math.asin(Math.min(1,Math.max(-1,dz/range)))+Math.PI/2)/spacing);
        const bin=el*722+az, prior=nearest.get(bin);
        ranges[i]=range; bins[i]=bin;
        if (prior===undefined || range<ranges[prior]) nearest.set(bin,i);
    }
    for (let i=0;i<frame.n;i++) {
        const near=nearest.get(bins[i]);
        visible[i]=frame.kind[i]===0 && near!==undefined ? 1 : 0;
        if (!visible[i] || near===i || ranges[i]-ranges[near]<=.06) continue;
        const a=i*3,b=near*3;
        const dot=(positions[a]-x)*(positions[b]-x)+(positions[a+1]-y)*(positions[b+1]-y)
            +(positions[a+2]-z)*(positions[b+2]-z);
        if (dot>close*ranges[i]*ranges[near]) visible[i]=0;
    }
}

// Every graphics backend consumes these same two vec4s of eased radii and packet envelopes.
export const swellUniformGLSL = swellNames.map(name => 'uniform vec4 '+name+';').join('\n');
export const swellBoundaryGLSL = `
float homeSwellBoundary(vec3 p, vec4 w, vec4 gap) {
    float d = dot(p.xy,w.xy)-w.z;
    float along = dot(p.xy,vec2(-w.y,w.x));
    if (d<.17 && along>=gap.x && along<=gap.y && p.z>=gap.z && p.z<=gap.w) return -1.;
    return d;
}
`;
const swellEdgeExpression = `min(min(homeSwellBoundary(p,uSwellWall0,uSwellGap0),homeSwellBoundary(p,uSwellWall1,uSwellGap1)),
                   min(homeSwellBoundary(p,uSwellWall2,uSwellGap2),homeSwellBoundary(p,uSwellWall3,uSwellGap3)))`;
export const swellFieldGLSL = swellBoundaryGLSL + `
vec4 homeSwellLight(float range, float wall, vec4 radii, vec4 gains) {
    vec3 total=vec3(0.); float weight=0., trans=1.;
    for (int i=0;i<4;i++) {
        float lag=radii[i]-range;
        float narrow=lag/(lag<0. ? .124+.022*wall : .215+.038*wall);
        float broad=lag/(lag<0. ? .228+.022*wall : .51+.17*wall);
        float a=gains[i]*(.643-.095*wall)*(.70*exp(-narrow*narrow)+.30*exp(-broad*broad));
        vec3 pearl=mix(vec3(.24,.66,1.),vec3(.12,.48,.91),smoothstep(.3,4.25,radii[i]));
        vec3 wake=mix(vec3(.13,.35,.75),vec3(.09,.25,.60),smoothstep(.5,4.,radii[i]));
        total+=a*mix(pearl,wake,.94*smoothstep(.025,.39+.12*wall,lag));
        weight+=a; trans*=1.-a;
    }
    return vec4(total/max(weight,.00001),min(1.-trans,.74-.18*wall));
}
`;
export const swellRoomGLSL = `
vec3 homeSwellSurface(vec3 base, vec3 p) {
    if (uSwellOrigin.w<.5) return base;
    float edge=${swellEdgeExpression};
    float z=dot(p,uSwellFloor.xyz)-uSwellFloor.w;
    if (edge<=-.045 || z<=-.105 || p.z>uSwellWall0.w) return base;
    float wall=1.-smoothstep(.015,.17,edge);
    vec4 tint=homeSwellLight(distance(p,uSwellOrigin.xyz),wall,uSwellRadii,uSwellGains);
    float inside=smoothstep(-.045,-.012,edge)*smoothstep(-.105,-.06,z);
    vec3 lit=base*(1.-.33*tint.a)+tint.rgb*(.82*tint.a);
    return mix(base,lit,inside);
}
`;
export const swellBodyGLSL = swellBoundaryGLSL + `
float homeSwellBodyWeight(vec3 p, vec3 n, float kind) {
    if (uSwellOrigin.w<.5 || kind>.5 || length(n)<.1) return 0.;
    if (${swellEdgeExpression}<0. || dot(p,uSwellFloor.xyz)<uSwellFloor.w || p.z>uSwellWall0.w) return 0.;
    vec3 delta=uSwellOrigin.xyz-p;
    float range=length(delta);
    float facing=smoothstep(.05,.70,dot(n,delta)/max(length(n)*range,.0001));
    vec4 lag=uSwellRadii-range;
    // Hold the facing points blue while the return departs. At the room's
    // typical sweep speed the half-metre plateau lasts about 0.3 seconds.
    vec4 arrival=smoothstep(vec4(-.11),vec4(0.),lag);
    vec4 release=1.-smoothstep(vec4(.50),vec4(1.10),lag);
    vec4 strengths=uSwellGains*arrival*release*release;
    float amount=max(max(strengths.x,strengths.y),max(strengths.z,strengths.w))*facing;
    return .93*amount;
}
`;
