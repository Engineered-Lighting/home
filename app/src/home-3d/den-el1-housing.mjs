/* The EL-1 has one unlit material across its entire physical envelope. Its
 * projected outline supplies the material's ice rim; triangles supply depth. */
import * as THREE from 'three';

const INCH = .0254;
const ICE = [184,216,255], DARK = [18,22,26], LIT = [227,239,255];
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const mix = (a, b, t) => a.map((v,i) => v + (b[i]-v)*t);
const dot = (a,b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const unit = v => { const n = Math.hypot(...v) || 1; return v.map(x => x/n); };
const css = rgb => 'rgb(' + rgb.map(Math.round).join(',') + ')';
const iceInk = css(ICE);

export const el1HousingCenter = mount => [mount[0], mount[1], mount[2]-2*INCH];

export function el1HousingLight({outputs,angles,white,solo,lighting,spotlights,direction}, eye) {
    const view = unit(eye), sum = [0,0,0];
    let total = 0;
    function add(id, weight) {
        const output = outputs[id];
        if (!output || lighting === false || (solo && solo !== id)) return;
        const power = weight * clamp(output.brightness/100, 0, 1);
        const color = white ? mix([254,207,144], [255,248,238], clamp((output.kelvin-2200)/2800,0,1)) : LIT;
        total += power;
        color.forEach((v,i) => { sum[i] += v*power; });
    }
    angles.forEach((a,i) => {
        const facing = Math.max(0,view[0]*Math.cos(a) + view[1]*Math.sin(a));
        add('r'+(i+1), facing*facing/1.5);
    });
    const down = Math.max(0,-view[2]);
    add('down', down*down);
    if (spotlights !== false) add('spot', down*Math.max(0,dot(unit(direction),view))**6);
    const intensity = Math.min(1,total);
    return {intensity, fill:mix(DARK,total ? sum.map(c => c/total) : LIT,Math.sqrt(intensity)).map(Math.round)};
}

// Same 64 meridians and eight one-inch shoulder subdivisions as the approved
// room study. Object space uses metres, with the apartment's Z axis vertical.
function bodyGeometry() {
    const positions = [], indices = [], segments = 64, steps = 8;
    for (const side of [-1,1]) {
        for (let k=0;k<=steps;k++) {
            const arc = (side<0 ? steps-k : k)*Math.PI/(2*steps);
            const r = (2+Math.cos(arc))*INCH, z = side*(1+Math.sin(arc))*INCH;
            for (let i=0;i<segments;i++) {
                const a = i*2*Math.PI/segments;
                positions.push(r*Math.cos(a),r*Math.sin(a),z);
            }
        }
    }
    const last = positions.length/3-segments, bottom = last+segments, top = bottom+1;
    positions.push(0,0,-2*INCH,0,0,2*INCH);
    for (let i=0;i<segments;i++) {
        const j = (i+1)%segments;
        indices.push(bottom,j,i,top,last+i,last+j);
        for (let row=0;row<last;row+=segments) {
            const a=row+i,b=row+j,c=b+segments,d=a+segments;
            indices.push(a,b,d,b,c,d);
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(indices);
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(positions.length/3*2),2).setUsage(THREE.DynamicDrawUsage));
    geometry.computeBoundingSphere();
    return geometry;
}

function outline(points) {
    const sorted = points.slice().sort((a,b) => a.x-b.x || a.y-b.y);
    const half = order => {
        const path = [];
        for (const p of order) {
            while (path.length>=2) {
                const a=path.at(-2), b=path.at(-1);
                if ((b.x-a.x)*(p.y-a.y) > (b.y-a.y)*(p.x-a.x)) break;
                path.pop();
            }
            path.push(p);
        }
        path.pop();
        return path;
    };
    return half(sorted).concat(half(sorted.reverse()));
}

function texture(colorSpace) {
    const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d');
    const map=new THREE.CanvasTexture(canvas);
    map.colorSpace=colorSpace; map.generateMipmaps=false; map.minFilter=THREE.LinearFilter;
    return {canvas,ctx,map};
}

function createHousing(colorSpace,xrayLayer) {
    const surface=texture(colorSpace), fringe=texture(colorSpace);
    const body=new THREE.Mesh(bodyGeometry(),new THREE.MeshBasicMaterial({
        map:surface.map, fog:false, toneMapped:false,
    }));
    const halo=new THREE.Sprite(new THREE.SpriteMaterial({
        map:fringe.map, transparent:true, depthWrite:false, fog:false, toneMapped:false,
    }));
    const group=new THREE.Group();
    group.name='Den EL-1 housing';
    group.add(body,halo);
    // X-ray accumulates point samples in a separate framebuffer. Its private
    // layer needs the same surface depth before adding the visible samples.
    let depthBody=null;
    if (Number.isInteger(xrayLayer)) {
        depthBody=new THREE.Mesh(body.geometry,new THREE.MeshBasicMaterial({colorWrite:false,depthTest:true,depthWrite:true}));
        depthBody.name='Den EL-1 x-ray depth';
        depthBody.layers.set(xrayLayer);
        group.add(depthBody);
    }
    const points=Array.from({length:body.geometry.attributes.position.count},()=>({x:0,y:0}));
    return {group,body,halo,depthBody,surface,fringe,points,dirty:true,matrix:new THREE.Matrix4(),viewport:[0,0],projection:null};
}

// Project the exact mesh vertices. The artwork is mapped onto the opaque mesh
// so furniture and other scan geometry can occlude any portion of the body.
// Only the feathered pixels outside the silhouette use a camera-facing sprite.
function projectHousing(h, matrix, camera, width, height) {
    const e=matrix.elements, positions=h.body.geometry.attributes.position;
    const centerW=e[15];
    if (centerW<=0) return null;
    const center={x:(1+e[12]/centerW)*width/2, y:(1-e[13]/centerW)*height/2};
    for (let i=0;i<positions.count;i++) {
        const x=positions.getX(i),y=positions.getY(i),z=positions.getZ(i);
        const w=e[3]*x+e[7]*y+e[11]*z+centerW;
        if (w<=0) return null;
        h.points[i].x=(1+(e[0]*x+e[4]*y+e[8]*z+e[12])/w)*width/2;
        h.points[i].y=(1-(e[1]*x+e[5]*y+e[9]*z+e[13])/w)*height/2;
    }
    const hull=outline(h.points);
    const left=hull[0].x,right=Math.max(...hull.map(p=>p.x));
    const top=Math.min(...hull.map(p=>p.y)),bottom=Math.max(...hull.map(p=>p.y));
    const bounds={left,right,top,bottom,width:right-left,height:bottom-top};
    const radius=Math.max(bounds.width,bounds.height)*.83;
    if (!(radius>0)) return null;
    const uv=h.body.geometry.attributes.uv;
    h.points.forEach((p,i)=>uv.setXY(i,.5+(p.x-center.x)/(2*radius),.5-(p.y-center.y)/(2*radius)));
    uv.needsUpdate=true;
    const projection=camera.projectionMatrix.elements;
    h.halo.scale.set(4*radius*centerW/(width*projection[0]),4*radius*centerW/(height*projection[5]),1);
    return {center,hull,bounds,radius};
}

function paint(h, light) {
    const {center,hull,bounds,radius}=h.projection;
    // Oversample the small native-size mark. Texture coordinates and all
    // line widths below are defined in the room viewport's CSS pixels.
    const size=clamp(2**Math.ceil(Math.log2(4*radius)),64,1024);
    const scale=size/(2*radius);
    for (const layer of [h.surface,h.fringe]) {
        if (layer.canvas.width!==size || layer.canvas.height!==size) {
            // The GPU allocation is immutable in WebGL2 and WebGPU. Release
            // the prior allocation before a zoom crosses a resolution step.
            layer.map.dispose();
            layer.canvas.width=size; layer.canvas.height=size;
        }
        const ctx=layer.ctx;
        ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,size,size);
        ctx.setTransform(scale,0,0,scale,size/2-center.x*scale,size/2-center.y*scale);
        ctx.beginPath();ctx.moveTo(hull[0].x,hull[0].y);
        for (let i=1;i<hull.length;i++) ctx.lineTo(hull[i].x,hull[i].y);
        ctx.closePath();ctx.lineJoin='round';
    }
    const ctx=h.surface.ctx, edge=h.fringe.ctx;
    ctx.fillStyle=iceInk;ctx.fillRect(center.x-radius,center.y-radius,2*radius,2*radius);
    ctx.fillStyle=css(light.fill);ctx.fill();
    ctx.lineWidth=2*Math.max(.75,bounds.width*1.5/21);
    ctx.strokeStyle=iceInk;ctx.stroke();
    const alpha=.22*light.intensity;
    if (alpha>0) {
        const glow=edge.createRadialGradient(center.x,center.y,0,center.x,center.y,radius);
        glow.addColorStop(0,'rgba(184,216,255,'+alpha+')');
        glow.addColorStop(.56,'rgba(184,216,255,'+(alpha*.38)+')');
        glow.addColorStop(1,'rgba(184,216,255,0)');
        edge.fillStyle=glow;edge.fillRect(center.x-radius,center.y-radius,2*radius,2*radius);
    }
    edge.strokeStyle='rgba(0,0,0,.6)';edge.lineWidth=2*Math.max(.65,bounds.width/21);edge.stroke();
    edge.save();edge.globalCompositeOperation='destination-out';edge.fillStyle='#000';edge.fill();edge.restore();
    h.surface.map.needsUpdate=true;h.fringe.map.needsUpdate=true;
}

export function createDenEL1Housings(apartmentRoot,colorSpace=THREE.SRGBColorSpace,xrayLayer) {
    const housings=new Map(), mvp=new THREE.Matrix4(), eye=new THREE.Vector3();
    function remove(id) {
        const h=housings.get(id);
        if (!h) return;
        h.group.removeFromParent();
        h.body.geometry.dispose();h.body.material.dispose();h.halo.material.dispose();
        h.depthBody?.material.dispose();
        h.surface.map.dispose();h.fringe.map.dispose();housings.delete(id);
    }
    function set(id,spec) {
        if (!spec) { remove(id); return; }
        let h=housings.get(id);
        if (!h) { h=createHousing(colorSpace,xrayLayer);housings.set(id,h);apartmentRoot.add(h.group); }
        h.group.position.fromArray(el1HousingCenter(spec.mount));
        h.spec=spec;h.dirty=true;
    }
    function projected(id,camera,width,height) {
        const h=housings.get(id);
        if (!h || !(width>0 && height>0)) return null;
        h.group.updateWorldMatrix(true,false);
        mvp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(h.group.matrixWorld);
        const moved=!h.matrix.equals(mvp)||h.viewport[0]!==width||h.viewport[1]!==height;
        if (moved) {
            h.matrix.copy(mvp);h.viewport=[width,height];
            h.projection=projectHousing(h,mvp,camera,width,height);
            h.group.visible=!!h.projection;
        }
        if (h.projection && (moved||h.dirty)) {
            h.group.worldToLocal(camera.getWorldPosition(eye));
            const light=el1HousingLight(h.spec,eye.toArray());
            paint(h,light);
            Object.assign(h.projection,light);
        }
        h.dirty=false;
        return h.projection;
    }
    return {set,projected,hasHousings:()=>housings.size>0,frame(camera,width,height) {
        for (const id of housings.keys()) projected(id,camera,width,height);
    },dispose() { for (const id of housings.keys()) remove(id); }};
}
