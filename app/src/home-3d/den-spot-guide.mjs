import * as THREE from 'three';

// A 6/4 CSS-pixel dash with round caps sits in a continuous 4.5 px
// keyline. Both colours share a single depth-tested fragment.
function writeDash(map,foreground='#ffffff',background='#000000',solid=false) {
    const {width,height,data}=map.image;
    const colors=[background,foreground].map(value=>new THREE.Color(value).convertLinearToSRGB().toArray().map(v=>Math.round(255*v)));
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const dx=Math.max(0,Math.abs((x+.5)/8-3)-2.25),dy=(y+.5)/8-2.25;
        const ink=Math.hypot(dx,dy)<=.75;
        const i=4*(y*width+x);
        data.set(colors[ink?1:0],i);data[i+3]=ink||solid?255:240;
    }
    map.needsUpdate=true;
}

const length=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y);
const at=(a,b,t)=>a.clone().lerp(b,t);
const halfWidth=2.25;

function makeRibbon(name,map) {
    const material=new THREE.MeshBasicMaterial({map,color:0xb8d8ff,transparent:true,depthTest:true,depthWrite:false,
        fog:false,toneMapped:false,side:THREE.DoubleSide,forceSinglePass:true});
    const mesh=new THREE.Mesh(new THREE.BufferGeometry(),material);
    mesh.name=name;mesh.visible=false;mesh.renderOrder=4;mesh.frustumCulled=false;mesh.raycast=()=>{};
    return mesh;
}

function ensureCapacity(mesh,count) {
    if((mesh.geometry.attributes.position?.count||0)>=2*count)return;
    const capacity=2**Math.ceil(Math.log2(Math.max(8,count))),geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(capacity*6),3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(capacity*4),2).setUsage(THREE.DynamicDrawUsage));
    geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(capacity*6),1).setUsage(THREE.DynamicDrawUsage));
    mesh.geometry.dispose();mesh.geometry=geometry;
}

// Keep all trim, thickness and dash measurements in CSS pixels. Unprojecting
// the two sides at the original point's NDC depth makes the real housing and
// scene depth mask every fragment on both renderer backends.
function updateRibbon(mesh,runs,w,h,inverse) {
    const count=runs.reduce((n,r)=>n+r.length,0);
    mesh.visible=count>=2;
    if(!mesh.visible)return;
    ensureCapacity(mesh,count);
    const geom=mesh.geometry,pos=geom.attributes.position,uv=geom.attributes.uv,idx=geom.index;
    const local=new THREE.Vector3();
    let vertices=0,indices=0;
    for(const run of runs){
        if(run.length<2)continue;
        const closed=length(run[0],run.at(-1))<.01,arc=[0],normals=[];
        for(let j=1;j<run.length;j++){
            const a=run[j-1],b=run[j],d=length(a,b)||1;
            arc.push(arc[j-1]+d);normals.push({x:(a.y-b.y)/d,y:(b.x-a.x)/d});
        }
        const total=arc.at(-1),period=closed?total/Math.max(1,Math.round(total/10)):10;
        for(let j=0;j<run.length;j++){
            const p=run[j],a=normals[j-1]||(closed?normals.at(-1):normals[0]),b=normals[j]||(closed?normals[0]:a);
            const scale=halfWidth/Math.max(.25,1+a.x*b.x+a.y*b.y);
            const nx=(a.x+b.x)*scale,ny=(a.y+b.y)*scale;
            const first=vertices;
            for(const side of [-1,1]){
                local.set(2*(p.x+side*nx)/w-1,1-2*(p.y+side*ny)/h,p.z).applyMatrix4(inverse);
                pos.setXYZ(vertices,local.x,local.y,local.z);uv.setXY(vertices,arc[j]/period,(side+1)/2);vertices++;
            }
            if(j)for(const i of [first-2,first-1,first,first,first-1,first+1])idx.setX(indices++,i);
        }
    }
    geom.setDrawRange(0,indices);pos.needsUpdate=uv.needsUpdate=idx.needsUpdate=true;
}

// Clip long projected segments before tessellation, including a possible
// near-plane intersection. A partially visible outline stays in open runs.
function clipScreen(a,b,w,h) {
    let lo=0,hi=1;
    for(const [axis,max] of [['x',w],['y',h]]){
        const d=b[axis]-a[axis],min=-5,limit=max+5;
        if(Math.abs(d)<1e-8){if(a[axis]<min||a[axis]>limit)return null;continue;}
        const t0=(min-a[axis])/d,t1=(limit-a[axis])/d;
        lo=Math.max(lo,Math.min(t0,t1));hi=Math.min(hi,Math.max(t0,t1));
    }
    return hi>lo?[lo?at(a,b,lo):a,hi<1?at(a,b,hi):b]:null;
}

export function createDenSpotGuide(root) {
    const view=new THREE.Matrix4(),matrix=new THREE.Matrix4(),previous=new THREE.Matrix4(),inverse=new THREE.Matrix4();
    let owner=null,spec=null,last=null,oldW=0,oldH=0,group=null,map=null,beam=null,foot=null,palette=null;
    function set(id,value) {
        if(!value&&id!==owner)return;
        owner=value?id:null;spec=value;
        if(!spec){last=null;if(group)group.visible=false;}
    }
    function frame(camera,w,h) {
        if(!spec||!w||!h)return;
        root.updateWorldMatrix(true,false);
        view.multiplyMatrices(camera.matrixWorldInverse,root.matrixWorld);
        matrix.multiplyMatrices(camera.projectionMatrix,view);
        if(last&&last.runs===spec.runs&&last.trim===spec.trim&&last.source.every((n,i)=>n===spec.source[i])&&
            last.target.every((n,i)=>n===spec.target[i])&&last.invalid?.x===spec.invalid?.x&&last.invalid?.y===spec.invalid?.y&&
            last.systemInk===spec.systemInk&&last.systemBack===spec.systemBack&&oldW===w&&oldH===h&&previous.equals(matrix))return;
        previous.copy(matrix);inverse.copy(matrix).invert();oldW=w;oldH=h;last=spec;
        if(!group){
            map=new THREE.DataTexture(new Uint8Array(80*36*4),80,36);
            map.colorSpace=THREE.SRGBColorSpace;map.wrapS=THREE.RepeatWrapping;map.magFilter=map.minFilter=THREE.LinearFilter;
            group=new THREE.Group();group.name='EL-1 Spot guides';root.add(group);
            beam=makeRibbon('EL-1 Spot ray',map);foot=makeRibbon('EL-1 Spot footprint',map);
            foot.material.polygonOffset=true;foot.material.polygonOffsetFactor=-1;foot.material.polygonOffsetUnits=-2;
            group.add(beam,foot);
        }
        group.visible=true;group.userData.fixtureId=owner;
        const nextPalette=spec.systemInk?spec.systemInk+' '+spec.systemBack:'default';
        if(nextPalette!==palette){
            writeDash(map,spec.systemInk,spec.systemBack,!!spec.systemInk);palette=nextPalette;
            foot.material.color.setHex(spec.systemInk?0xffffff:0xb8d8ff);
        }
        const viewPoint=p=>new THREE.Vector3().fromArray(p).applyMatrix4(view);
        const project=p=>{
            const q=p.clone().applyMatrix4(camera.projectionMatrix);
            return q.set((q.x+1)*w/2,(1-q.y)*h/2,q.z);
        };
        const segment=(a,b)=>{
            const near=-camera.near;
            if(a.z>=near&&b.z>=near)return null;
            if(a.z>=near||b.z>=near){
                const contact=at(a,b,(near-a.z)/(b.z-a.z));if(a.z>=near)a=contact;else b=contact;
            }
            return [project(a),project(b)];
        };
        const start=viewPoint(spec.source),land=viewPoint(spec.target),ray=segment(start,land),beamRuns=[];
        if(ray){
            const [a,b]=ray;
            if(spec.invalid){b.x=spec.invalid.x;b.y=spec.invalid.y;}
            const d=length(a,b);
            if(d>spec.trim+6){
                const pair=clipScreen(at(a,b,spec.trim/d),at(a,b,1-6/d),w,h);
                if(pair){
                    const steps=Math.max(1,Math.ceil(length(...pair)/10));
                    beamRuns.push(Array.from({length:steps+1},(_,i)=>at(pair[0],pair[1],i/steps)));
                }
            }
        }
        beam.material.color.setHex(spec.systemInk?0xffffff:spec.invalid?0xff625f:0xb8d8ff);
        updateRibbon(beam,beamRuns,w,h,inverse);
        const runs=[];
        for(const curve of spec.invalid?[]:spec.runs){
            const points=curve.map(viewPoint),allInFront=points.every(p=>p.z < -camera.near);
            const projected=allInFront?points.map(project):[];
            const xs=projected.map(p=>p.x),ys=projected.map(p=>p.y);
            const small=spec.runs.length===1&&curve[0]===curve.at(-1)&&allInFront&&Math.min(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys))<22;
            if(small&&land.z < -camera.near){
                const c=project(land);
                runs.push(Array.from({length:49},(_,i)=>new THREE.Vector3(c.x+11*Math.cos(i*Math.PI/24),c.y+11*Math.sin(i*Math.PI/24),c.z)));
            }else{
                let run=null;
                for(let i=1;i<points.length;i++){
                    const pair=segment(points[i-1],points[i]);
                    const clipped=pair&&clipScreen(...pair,w,h);
                    if(!clipped||length(...clipped)<.01){if(!clipped)run=null;continue;}
                    if(!run||length(run.at(-1),clipped[0])>.01){run=[clipped[0]];runs.push(run);}
                    run.push(clipped[1]);
                }
            }
        }
        updateRibbon(foot,runs,w,h,inverse);
    }
    function dispose() {
        if(!group)return;
        group.removeFromParent();
        for(const mesh of [foot,beam]){mesh.geometry.dispose();mesh.material.dispose();}
        map.dispose();group=null;last=null;owner=null;spec=null;
    }
    return {set,frame,dispose};
}
