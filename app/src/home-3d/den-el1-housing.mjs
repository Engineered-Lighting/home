/* The EL-1's physical body supplies opacity and depth. One antialiased ribbon
 * follows its exact projection and changes ink with the interaction state. */
import * as THREE from 'three';

const INCH = .0254;
const ICE = [184,216,255], DARK = [18,22,26], LIT = [227,239,255];
const RIM_COLORS = { rest:null, hover:'#ffffff', selected:'#ffffff', focus:'#ededed' };
const RIM_FEATHER = .65;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const mix = (a, b, t) => a.map((v,i) => v + (b[i]-v)*t);
const dot = (a,b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const unit = v => { const n = Math.hypot(...v) || 1; return v.map(x => x/n); };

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

function coverageMap(width,height,coverage) {
    const data=new Uint8Array(width*height*4).fill(255);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
        const offset=(y*width+x)*4;
        data[offset+3]=Math.round(255*coverage(x/(width-1),height===1?.5:y/(height-1)));
    }
    const map=new THREE.DataTexture(data,width,height);
    map.minFilter=map.magFilter=THREE.LinearFilter;
    map.needsUpdate=true;
    return map;
}

function rimGeometry(capacity) {
    const geometry=new THREE.BufferGeometry(), uv=new Float32Array(capacity*4);
    for(let i=0;i<capacity;i++)uv.set([0,.5,1,.5],i*4);
    geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(capacity*6),3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('uv',new THREE.BufferAttribute(uv,2));
    geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(capacity*6),1).setUsage(THREE.DynamicDrawUsage));
    geometry.setDrawRange(0,0);
    return geometry;
}

function createHousing(maps,xrayLayer) {
    const body=new THREE.Mesh(bodyGeometry(),new THREE.MeshBasicMaterial({fog:false,toneMapped:false}));
    const halo=new THREE.Sprite(new THREE.SpriteMaterial({
        map:maps.halo, transparent:true, depthWrite:false, fog:false, toneMapped:false,
    }));
    const rim=new THREE.Mesh(rimGeometry(body.geometry.attributes.position.count),new THREE.MeshBasicMaterial({
        map:maps.rim, color:RIM_COLORS.hover, side:THREE.DoubleSide, forceSinglePass:true,
        transparent:true, depthWrite:false, fog:false, toneMapped:false,
    }));
    rim.name='EL-1 housing outline';
    rim.visible=false;
    rim.frustumCulled=false;
    rim.renderOrder=1;
    const group=new THREE.Group();
    group.name='Den EL-1 housing';
    group.add(body,halo,rim);
    // X-ray accumulates point samples in a separate framebuffer. Its private
    // layer needs the same surface depth before adding the visible samples.
    let depthBody=null;
    if (Number.isInteger(xrayLayer)) {
        depthBody=new THREE.Mesh(body.geometry,new THREE.MeshBasicMaterial({colorWrite:false,depthTest:true,depthWrite:true}));
        depthBody.name='Den EL-1 x-ray depth';
        depthBody.layers.set(xrayLayer);
        group.add(depthBody);
    }
    const points=Array.from({length:body.geometry.attributes.position.count},()=>({x:0,y:0,depth:0}));
    return {group,body,halo,rim,depthBody,points,dirty:true,matrix:new THREE.Matrix4(),inverse:new THREE.Matrix4(),viewport:[0,0],
        projection:null,outline:{state:'rest',color:null,width:0},drawnWidth:0};
}

// Project the exact mesh vertices, preserving each silhouette point's depth.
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
        h.points[i].depth=(e[2]*x+e[6]*y+e[10]*z+e[14])/w;
    }
    const hull=outline(h.points);
    const left=hull[0].x,right=Math.max(...hull.map(p=>p.x));
    const top=Math.min(...hull.map(p=>p.y)),bottom=Math.max(...hull.map(p=>p.y));
    const bounds={left,right,top,bottom,width:right-left,height:bottom-top};
    const radius=Math.max(bounds.width,bounds.height)*.83;
    if (!(radius>0)) return null;
    const projection=camera.projectionMatrix.elements;
    h.halo.scale.set(4*radius*centerW/(width*projection[0]),4*radius*centerW/(height*projection[5]),1);
    return {center,hull,bounds};
}

function updateRim(h,eye,vertex,toward) {
    const {hull}=h.projection, [width,height]=h.viewport;
    const {position}=h.rim.geometry.attributes, index=h.rim.geometry.index;
    const normals=hull.map((point,i)=>{
        const next=hull[(i+1)%hull.length],dx=next.x-point.x,dy=next.y-point.y;
        const length=Math.hypot(dx,dy)||1;
        return [dy/length,-dx/length];
    });
    // The inside feather overlaps the body edge. Unproject each side at the
    // silhouette's depth, then bias it a few millimetres along the same ray.
    // The room can still occlude the ribbon and its housing together.
    const edges=[-RIM_FEATHER,h.outline.width+RIM_FEATHER];
    hull.forEach((point,i)=>{
        const next=(i+1)%hull.length, a=normals[(i+hull.length-1)%hull.length],b=normals[i];
        const miter=Math.max(.35,1+a[0]*b[0]+a[1]*b[1]);
        edges.forEach((distance,side)=>{
            const x=point.x+(a[0]+b[0])*distance/miter,y=point.y+(a[1]+b[1])*distance/miter;
            vertex.set(2*x/width-1,1-2*y/height,point.depth).applyMatrix4(h.inverse);
            vertex.addScaledVector(toward.subVectors(eye,vertex).normalize(),.005);
            position.setXYZ(i*2+side,vertex.x,vertex.y,vertex.z);
        });
        index.array.set([i*2,i*2+1,next*2,next*2,i*2+1,next*2+1],i*6);
    });
    position.needsUpdate=index.needsUpdate=true;
    h.rim.geometry.setDrawRange(0,hull.length*6);
    h.drawnWidth=h.outline.width;
}

export function createDenEL1Housings(apartmentRoot,xrayLayer) {
    const housings=new Map(), mvp=new THREE.Matrix4();
    const eye=new THREE.Vector3(),vertex=new THREE.Vector3(),toward=new THREE.Vector3();
    const maps={
        rim:coverageMap(65,1,t=>clamp(Math.min(t,1-t)*4.4,0,1)),
        halo:coverageMap(64,64,(u,v)=>Math.max(0,1-Math.hypot(2*u-1,2*v-1))**2.6),
    };
    function remove(id) {
        const h=housings.get(id);
        if (!h) return;
        h.group.removeFromParent();
        h.body.geometry.dispose();h.body.material.dispose();h.halo.material.dispose();
        h.rim.geometry.dispose();h.rim.material.dispose();h.depthBody?.material.dispose();
        housings.delete(id);
    }
    function set(id,spec) {
        if (!spec) { remove(id); return; }
        let h=housings.get(id);
        if (!h) { h=createHousing(maps,xrayLayer);housings.set(id,h);apartmentRoot.add(h.group); }
        h.group.position.fromArray(el1HousingCenter(spec.mount));
        h.spec=spec;h.dirty=true;
    }
    function setInteraction(id,state,ink) {
        const h=housings.get(id);
        if(!h || !Object.hasOwn(RIM_COLORS,state))return;
        const color=state==='rest'?null:ink||RIM_COLORS[state];
        if(h.outline.state===state && h.outline.color===color)return;
        h.outline={state,color,width:color?(state==='focus'?2:1.5):0};
        h.rim.visible=!!color;
        if(color)h.rim.material.color.set(color);
        else h.drawnWidth=0;
        if(h.projection)h.projection.outline=h.outline;
    }
    function projected(id,camera,width,height) {
        const h=housings.get(id);
        if (!h || !(width>0 && height>0)) return null;
        h.group.updateWorldMatrix(true,false);
        mvp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(h.group.matrixWorld);
        const moved=!h.matrix.equals(mvp)||h.viewport[0]!==width||h.viewport[1]!==height;
        if (moved) {
            h.matrix.copy(mvp);h.viewport=[width,height];
            h.inverse.copy(mvp).invert();
            h.projection=projectHousing(h,mvp,camera,width,height);
            h.group.visible=!!h.projection;
        }
        const rebuildRim=h.rim.visible&&(moved||h.drawnWidth!==h.outline.width);
        if (h.projection && (moved||h.dirty||rebuildRim)) {
            h.group.worldToLocal(camera.getWorldPosition(eye));
            if(rebuildRim)updateRim(h,eye,vertex,toward);
            if(moved||h.dirty) {
                const light=el1HousingLight(h.spec,eye.toArray());
                h.body.material.color.setRGB(...light.fill.map(value=>value/255),THREE.SRGBColorSpace);
                h.halo.material.color.setRGB(...ICE.map(value=>value/255),THREE.SRGBColorSpace);
                h.halo.material.opacity=.2*light.intensity;
                h.halo.visible=light.intensity>0;
                Object.assign(h.projection,light,{outline:h.outline});
            }
        }
        h.dirty=false;
        return h.projection;
    }
    return {set,setInteraction,projected,hasHousings:()=>housings.size>0,frame(camera,width,height) {
        for (const id of housings.keys()) projected(id,camera,width,height);
    },dispose() {
        for (const id of housings.keys()) remove(id);
        maps.rim.dispose();maps.halo.dispose();
    }};
}
