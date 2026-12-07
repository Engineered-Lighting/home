import * as THREE from 'three';

const {cutawayVertexDeclarations,cutawayFragmentDeclarations} =
    await import('./dollhouse-cutaway-material.js'+new URL(import.meta.url).search);

const fadeTime=.2, interval=1.2, lifetime=4.75;
const ramp=(a,b,x)=>THREE.MathUtils.smoothstep(x,a,b);
const point3=p=>Array.isArray(p) && p.length===3 && p.every(Number.isFinite);
export const pulseRadius=t=>1.28*t+.49*t*t/(t+.62);

function timeAtRadius(r) {
    // Positive root of 1.77 t² + (.7936 - r)t - .62 r = 0.
    const b=.7936-r;
    return (-b+Math.sqrt(b*b+4*1.77*.62*r))/(2*1.77);
}

const receiverFragment=cutawayFragmentDeclarations+`
    uniform sampler2D priorFrame;
    uniform vec2 bufferSize;
    uniform vec3 source;
    uniform vec4 radii, strengths;
    uniform float still, opacity;
    varying float floorFacing;
    void main(){
        float keep=homeDollhouseKeep();
        if(keep<=.001 || opacity<=0.) discard;
        float d=distance(vDollhouseLocal,source);
        float px=clamp(fwidth(d),.003,.10), band=0., edge=0., wake=0., under=0.;
        for(int i=0;i<4;i++){
            float behind=radii[i]-d, gain=strengths[i];
            if(still>.5){
                float width=abs(behind)/px;
                edge=max(edge,gain*(1.-smoothstep(.3,1.1,width)));
                under=max(under,gain*(1.-smoothstep(1.0,2.1,width)));
            }else{
                band=max(band,gain*smoothstep(-px,px,behind)*(1.-smoothstep(.07,.48,behind)));
                edge=max(edge,gain*(1.-smoothstep(0.,2.5*px,abs(behind))));
                wake=max(wake,gain*smoothstep(.02,.10,behind)*(1.-smoothstep(.35,.55,behind)));
            }
        }
        if(max(max(band,edge),max(wake,under))<.001)discard;
        vec4 room=texture2D(priorFrame,gl_FragCoord.xy/bufferSize);
        const vec3 ice=vec3(.72157,.84706,1.),weights=vec3(.3,.59,.11);
        float lum=dot(room.rgb,weights);
        // The scan's existing display pixels carry the grain, cutaways and openings.
        // A wave changes their hue while retaining the underlying luminance.
        if (lum<.004 && still<.5) discard;
        vec3 target=ice+(lum-dot(ice,weights));
        float low=min(min(target.r,target.g),target.b),high=max(max(target.r,target.g),target.b);
        if(low<0.)target=lum+(target-lum)*lum/max(lum-low,.0001);
        if(high>1.)target=lum+(target-lum)*(1.-lum)/max(high-lum,.0001);
        vec3 color=mix(room.rgb,target,band*mix(.70,.90,floorFacing))*(1.-.15*wake);
        color+=vec3(.89,.94,1.)*edge*.067*(1.-color);
        if(still>.5)color=mix(room.rgb*(1.-under*.8),ice,edge);
        gl_FragColor=vec4(color,opacity*keep);
    }`;

function roomReceiver(engine,group,center,radii,strengths,reduced) {
    const {renderer,camera,apartmentRoot,collision,cutawayUniforms}=engine;
    let meshCount=0;
    if(!renderer?.isWebGLRenderer || !collision || !cutawayUniforms)return null;
    const size=new THREE.Vector2();
    let texture=null,lastFrame=-1;
    const uniforms={...cutawayUniforms,source:{value:center},radii:{value:radii},strengths:{value:strengths},
        still:{value:Number(reduced)},opacity:{value:0},priorFrame:{value:null},bufferSize:{value:size}};
    const material=new THREE.ShaderMaterial({uniforms,transparent:true,depthWrite:false,depthTest:true,
        side:THREE.DoubleSide,forceSinglePass:true,toneMapped:false,
        vertexShader:cutawayVertexDeclarations+`
          varying float floorFacing;
          void main(){
            vec4 world=modelMatrix*vec4(position,1.);
            vDollhouseLocal=(uDollhouseWorldToLocal*world).xyz;
            vec3 n=mat3(uDollhouseWorldToLocal*modelMatrix)*normal;
            floorFacing=clamp(abs(n.z)*inversesqrt(max(dot(n,n),1.e-8)),0.,1.);
            gl_Position=projectionMatrix*viewMatrix*world;
          }`,fragmentShader:receiverFragment});
    apartmentRoot.updateWorldMatrix(true,false);collision.updateWorldMatrix(true,true);
    const inv=apartmentRoot.matrixWorld.clone().invert();
    function copyRoom(activeRenderer,scene,drawCamera) {
        if(drawCamera!==camera || activeRenderer.getRenderTarget() || activeRenderer.info.render.frame===lastFrame)return;
        lastFrame=activeRenderer.info.render.frame;
        activeRenderer.getDrawingBufferSize(size);
        if(!texture || texture.image.width!==size.x || texture.image.height!==size.y){
            texture?.dispose();texture=new THREE.FramebufferTexture(size.x,size.y);
            uniforms.priorFrame.value=texture;
        }
        activeRenderer.copyFramebufferToTexture(texture);
    }
    collision.traverse(obj=>{
        if(!obj.isMesh || !obj.geometry?.attributes.position)return;
        const receiver=new THREE.Mesh(obj.geometry,material);
        receiver.name='Pulse surfaces';receiver.matrixAutoUpdate=false;receiver.matrix.multiplyMatrices(inv,obj.matrixWorld);
        receiver.renderOrder=8;receiver.raycast=()=>{};receiver.onBeforeRender=copyRoom;
        group.add(receiver);meshCount++;
    });
    if(!meshCount){material.dispose();return null;}
    return {update(alpha){uniforms.opacity.value=alpha;},dispose(){texture?.dispose();material.dispose();}};
}

// A pack can supply a registered cloud without a collision mesh. Its own occupied
// samples remain the receivers, including on renderers without a readable framebuffer.
function pointReceiver(engine,group,center,radii,strengths,reduced) {
    const points=engine.residentScanPoints(),geometry=points.geometry,source=geometry.getAttribute('position');
    const colors=geometry.getAttribute('color'),intensity=geometry.getAttribute('intensity');
    const glow=points.material?.uniforms?.uGlowColor?.value;
    engine.apartmentRoot.updateWorldMatrix(true,false);points.updateWorldMatrix(true,false);
    const toRoom=engine.apartmentRoot.matrixWorld.clone().invert().multiply(points.matrixWorld);
    const slot=geometry.index,first=geometry.drawRange.start,limit=slot?.count??source.count;
    const end=Math.min(limit,first+geometry.drawRange.count),stride=Math.max(1,Math.ceil((end-first)/48000));
    const p=new THREE.Vector3(),samples=[],base=new THREE.Color();
    for(let i=first;i<end;i+=stride){
        const index=slot?slot.getX(i):i;
        p.fromBufferAttribute(source,index).applyMatrix4(toRoom);
        const distance=p.distanceTo(center);
        if(!Number.isFinite(distance) || distance>8)continue;
        if(colors)base.fromBufferAttribute(colors,index).convertLinearToSRGB();
        else {
            base.setRGB(glow?.r??.8,glow?.g??.8,glow?.b??.8);
            if(intensity)base.multiplyScalar(.55+.45*intensity.getX(index));
        }
        samples.push({xyz:p.toArray(),distance,lum:.3*base.r+.59*base.g+.11*base.b});
    }
    if(!samples.length)return null;
    const g=new THREE.BufferGeometry();
    const pos=new THREE.Float32BufferAttribute(new Float32Array(samples.length*3),3);
    const rgba=new THREE.Float32BufferAttribute(new Float32Array(samples.length*4),4);
    g.setAttribute('position',pos.setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color',rgba.setUsage(THREE.DynamicDrawUsage));
    const mat=new THREE.PointsMaterial({vertexColors:true,size:.024,transparent:true,depthWrite:false,toneMapped:false});
    const wave=new THREE.Points(g,mat);wave.name='Pulse surfaces';wave.raycast=()=>{};
    wave.frustumCulled=false;wave.renderOrder=8;group.add(wave);
    const ice=new THREE.Color(0xb8d8ff).convertLinearToSRGB(),color=new THREE.Color();
    const iceLum=.3*ice.r+.59*ice.g+.11*ice.b;
    return {update(alpha){
        const policy=engine.getCutaway?.();
        let n=0;
        for(const sample of samples){
            const {xyz,distance,lum}=sample;
            let band=0,edge=0,wake=0;
            for(let i=0;i<4;i++){
                const strength=strengths.getComponent(i);
                if(!strength)continue;
                const behind=radii.getComponent(i)-distance;
                if(reduced){
                    band=Math.max(band,strength*(1-ramp(.012,.035,Math.abs(behind))));
                }else{
                    band=Math.max(band,strength*ramp(-.025,.025,behind)*(1-ramp(.07,.48,behind)));
                    edge=Math.max(edge,strength*(1-ramp(0,.05,Math.abs(behind))));
                    wake=Math.max(wake,strength*ramp(.02,.10,behind)*(1-ramp(.35,.55,behind)));
                }
            }
            const weight=Math.max(band,edge,wake);
            if(weight<=.001)continue;
            const keep=policy?.enabled && engine.cutawayKeep?engine.cutawayKeep(xyz,policy):1;
            if(keep<=.001)continue;
            color.copy(ice);
            if(!reduced){
                color.addScalar(lum-iceLum);
                const low=Math.min(color.r,color.g,color.b),high=Math.max(color.r,color.g,color.b);
                if(low<0 || high>1){
                    const scale=low<0?lum/Math.max(.0001,lum-low):(1-lum)/Math.max(.0001,high-lum);
                    color.addScalar(-lum).multiplyScalar(scale).addScalar(lum);
                }
                color.multiplyScalar(1-.15*wake).lerp(ice,.20*edge);
            }
            color.convertSRGBToLinear();
            pos.setXYZ(n,xyz[0],xyz[1],xyz[2]);
            rgba.setXYZW(n++,color.r,color.g,color.b,weight*keep);
        }
        mat.opacity=alpha;pos.needsUpdate=true;rgba.needsUpdate=true;g.setDrawRange(0,n);
    },dispose(){g.dispose();mat.dispose();}};
}

function glowTexture() {
    const size=48,bytes=new Uint8Array(size*size*4);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
        const r=Math.hypot((x+.5)*2/size-1,(y+.5)*2/size-1),i=4*(y*size+x);
        const blend=ramp(.20,.46,r);
        bytes[i]=227-43*blend;bytes[i+1]=239-23*blend;bytes[i+2]=255;
        bytes[i+3]=255*(1-.4*ramp(.25,.42,r))*(1-ramp(.42,1,r));
    }
    return pulseTexture(bytes,size,size);
}

function pulseTexture(bytes,width,height) {
    const texture=new THREE.DataTexture(bytes,width,height);
    texture.colorSpace=THREE.SRGBColorSpace;
    texture.magFilter=THREE.LinearFilter;texture.minFilter=THREE.LinearFilter;texture.needsUpdate=true;
    return texture;
}

const echoAnchor=.64;
function returnTexture(moving) {
    const width=moving?84:60,height=moving?42:60,bytes=new Uint8Array(width*height*4);
    const anchor=moving?echoAnchor:.5;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
        const dx=((x+.5)/width-anchor)*(moving?28:20);
        const dy=Math.abs((y+.5)/height-.5)*(moving?14:20);
        const head=Math.hypot(dx/(moving?4.6:6),dy/(moving?3.8:6));
        const headInk=1-ramp(.70,.91,head);
        const headEdge=.93*(1-ramp(1.04,1.30,head));
        const taper=moving && dx<0?ramp(-16,-4,dx):0;
        const wake=taper*(1-ramp(.72*taper,1.25*taper,dy));
        const wakeEdge=.92*taper*(1-ramp(1.1*taper+.55,1.1*taper+1.1,dy));
        const ink=Math.max(headInk,wake),coverage=Math.max(headEdge,wakeEdge,ink);
        const ice=coverage>0?ink/coverage:0;
        const i=(y*width+x)*4;
        bytes[i]=12+(Math.max(184,227*headInk)-12)*ice;
        bytes[i+1]=18+(Math.max(216,239*headInk)-18)*ice;
        bytes[i+2]=25+230*ice;
        bytes[i+3]=255*coverage;
    }
    return pulseTexture(bytes,width,height);
}

function echoSprite(group,texture,name){
    const m=new THREE.SpriteMaterial({map:texture,transparent:true,depthWrite:false,depthTest:false,toneMapped:false});
    const sprite=new THREE.Sprite(m);sprite.name=name;sprite.renderOrder=27;sprite.visible=false;sprite.raycast=()=>{};group.add(sprite);
    return sprite;
}

// Contact points come exclusively from the existing measured-person layer. The
// held object and remembered or inferred points cannot start an illustrative echo.
function measuredSurface(root,body,head,origin) {
    if(!body?.parent?.visible || !body.visible || !body.material.uniforms?.uMeasuredOnly?.value)return null;
    const g=body.geometry,pos=g.getAttribute('position'),kind=g.getAttribute('aKind'),normals=g.getAttribute('normal');
    if(!pos || !kind)return null;
    const result=[],p=new THREE.Vector3(),n=new THREE.Vector3(),ray=new THREE.Vector3();
    const xform=root.matrixWorld.clone().invert().multiply(body.matrixWorld),normalMat=new THREE.Matrix3().getNormalMatrix(xform);
    const count=Math.min(pos.count,g.drawRange.count);
    let nearest=null,min=Infinity;
    for(let i=0;i<count;i++){
        if(kind.getX(i)!==0 || (g.getAttribute('aAlpha')?.getX(i)??1)<.02)continue;
        p.fromBufferAttribute(pos,i).applyMatrix4(xform);
        if(p.distanceToSquared(head)>4)continue;
        ray.subVectors(origin,p);const d=ray.length();
        if(normals && n.fromBufferAttribute(normals,i).applyMatrix3(normalMat).dot(ray)<0)continue;
        result.push([p.x,p.y,p.z,d]);
        if(d<min){min=d;nearest=p.clone();}
    }
    return nearest?{points:result,contact:nearest}:null;
}

function returnPath(head,center,measured) {
    if(!point3(head))return null;
    const top=new THREE.Vector3(...head);
    const struck=measured?.contact??top;
    const distance=struck.distanceTo(center),crestAt=timeAtRadius(distance),echoAt=crestAt+.16;
    const flight=Math.min(.9,.38+.18*distance);
    return {struck,distance,crestAt,echoAt,flight,arrivalAt:echoAt+flight};
}

export function createScanPulse(engine,origin,{reducedMotion=false,once=false,contact=null,getContact,onEnd,onDispose,now=()=>performance.now()}={}) {
    const root=engine?.apartmentRoot,points=engine?.residentScanPoints?.();
    if(engine?.siteId!=='victoria'||!root||!point3(origin)||!points?.geometry.getAttribute('position')?.count)return null;
    const center=new THREE.Vector3(...origin),radii=new THREE.Vector4(),strengths=new THREE.Vector4();
    const group=new THREE.Group();group.name='Illustrative pulse';group.userData.excludeFromApartmentCapture=true;
    root.add(group);
    const receiver=roomReceiver(engine,group,center,radii,strengths,reducedMotion) || pointReceiver(engine,group,center,radii,strengths,reducedMotion);
    if(!receiver){group.removeFromParent();return null;}
    const read=()=>typeof getContact==='function'?getContact():contact;
    let body=null,surface=null,lastVersion=-1;
    const lastHead=new THREE.Vector3(),headPosition=new THREE.Vector3();
    function currentSurface(head) {
        if(!point3(head)){lastVersion=-1;return null;}
        if(!body?.parent?.parent)body=root.getObjectByName('body-recording');
        if(!body?.visible || !body.parent?.visible){lastVersion=-1;return null;}
        const version=body.geometry.attributes.position.version;
        headPosition.fromArray(head);
        if(version!==lastVersion || !lastHead.equals(headPosition)){
            surface=measuredSurface(root,body,headPosition,center);
            lastVersion=version;lastHead.copy(headPosition);
        }
        return surface;
    }
    const initial=read(),first=returnPath(initial,center,currentSurface(initial)),returns=new Map([[0,first]]);
    const roomBounds=engine.scanBounds?.();
    let far=0;
    if(roomBounds)for(const x of [roomBounds.min[0],roomBounds.max[0]])for(const y of [roomBounds.min[1],roomBounds.max[1]])
        for(const z of [roomBounds.min[2],roomBounds.max[2]])far=Math.max(far,center.distanceTo(new THREE.Vector3(x,y,z)));
    const endAt=Math.max(far?Math.min(lifetime,timeAtRadius(far)):lifetime,first?first.arrivalAt+.64:0);
    Object.assign(group.userData,{distance:first?.distance??0,crestAt:first?.crestAt??null,echoAt:first?.echoAt??null,
        arrivalAt:first?.arrivalAt??null,endAt,contact:first?.struck.toArray()??null});
    const crestTexture=glowTexture(),echoTexture=returnTexture(true),arrivalTexture=returnTexture(false);
    const echo=echoSprite(group,echoTexture,'Sensor echo'),arrival=echoSprite(group,arrivalTexture,'Sensor arrival');
    echo.center.set(echoAnchor,.5);
    const crestGeo=new THREE.BufferGeometry();
    const capacity=root.getObjectByName('body-recording')?.geometry?.getAttribute('position')?.count??1;
    let pos=new THREE.Float32BufferAttribute(new Float32Array(capacity*3),3);
    pos.setUsage(THREE.DynamicDrawUsage);crestGeo.setAttribute('position',pos);crestGeo.setDrawRange(0,0);
    const crestMat=new THREE.PointsMaterial({color:0xb8d8ff,map:crestTexture,size:4.8,
        toneMapped:false,sizeAttenuation:false,transparent:true,depthWrite:false});
    const crest=new THREE.Points(crestGeo,crestMat);crest.name='Measured crest';crest.frustumCulled=false;crest.renderOrder=25;
    crest.raycast=()=>{};
    group.add(crest);arrival.position.copy(center);
    const projected=new THREE.Vector3(),next=new THREE.Vector3(),view=new THREE.Vector3();
    function spriteSize(sprite,w,h){
        const camera=engine.camera;if(!camera)return;
        const depth=-view.copy(sprite.position).applyMatrix4(root.matrixWorld).applyMatrix4(camera.matrixWorldInverse).z;
        const scale=2*Math.max(.1,depth)/(camera.projectionMatrix.elements[5]*(engine.renderer.domElement.clientHeight||1));
        sprite.scale.set(w*scale,h*scale,1);
    }
    const start=now();let stopped=null,disposed=false,raf=0,stillDrawn=false;
    function dispose(){
        if(disposed)return;disposed=true;cancelAnimationFrame(raf);group.removeFromParent();receiver.dispose();
        echo.material.dispose();arrival.material.dispose();
        crestTexture.dispose();echoTexture.dispose();arrivalTexture.dispose();crestGeo.dispose();crestMat.dispose();onDispose?.();
    }
    function flightPoint(struck,p,out){return out.copy(struck).lerp(center,p).setZ(struck.z+(center.z-struck.z)*p+.22*Math.sin(Math.PI*p));}
    function tick(){
        if(disposed)return;
        const time=now(),t=Math.max(0,(time-start)/1000),natural=once?t-endAt:-1;
        const fading=stopped!==null?(time-stopped)/1000:natural;
        if(fading>=fadeTime){dispose();onEnd?.();return;}
        const alpha=(1-ramp(0,fadeTime,Math.max(0,fading)))*ramp(0,reducedMotion?fadeTime:.12,t);
        const observed=read(),valid=point3(observed),current=currentSurface(observed);
        const lastEmissionTime=stopped===null?t:Math.max(0,(stopped-start)/1000);
        const latest=once?0:Math.floor(lastEmissionTime/interval);
        // Latch each outgoing wave to its measured contact. A later position
        // can start a new return without moving an echo already in flight.
        if(!returns.has(latest))returns.set(latest,returnPath(observed,center,current));
        for(const index of returns.keys())if(index<latest-3)returns.delete(index);
        const repeatStrength=valid && first ? .18+.82*ramp(first.arrivalAt,first.arrivalAt+.2,t) : .45;
        for(let i=0;i<4;i++){
            const wave=latest-i,age=t-wave*interval;
            radii.setComponent(i,reducedMotion?i+1:pulseRadius(age));
            const strength=wave===0?1:repeatStrength;
            strengths.setComponent(i,reducedMotion?([.60,.45,.30,0][i]):wave<0?0:
                strength*ramp(0,.12,age)*(1-ramp(lifetime-.58,lifetime,age)));
        }
        if(!reducedMotion||!stillDrawn||fading>=0||t<=fadeTime+.04){receiver.update(alpha);stillDrawn=t>=fadeTime;}
        let crestCount=0,returning=null,progress=0,bloom=0;
        const newest=returns.get(latest);
        for(let i=0;i<4;i++){
            const wave=latest-i;if(wave<0)break;
            const path=returns.get(wave);if(!path)continue;
            const age=t-wave*interval;
            if(!returning && age>=path.echoAt && age<path.arrivalAt){
                returning=path;progress=(age-path.echoAt)/path.flight;
            }
            const landed=age-path.arrivalAt;
            if(landed>=0 && landed<.64)bloom=Math.max(bloom,ramp(0,.10,landed)*(1-ramp(.44,.64,landed)));
        }
        if(current){
            if(current.points.length>pos.count){
                crestGeo.dispose();
                pos=new THREE.Float32BufferAttribute(new Float32Array(current.points.length*3),3);
                crestGeo.setAttribute('position',pos.setUsage(THREE.DynamicDrawUsage));
            }
            const stillRadius=current.contact.distanceTo(center)+.10;
            for(const [x,y,z,d] of current.points){
                for(let i=0;i<(reducedMotion?1:4);i++){
                    if(!reducedMotion && latest<i)break;
                    const behind=(reducedMotion?stillRadius:radii.getComponent(i))-d;
                    if(behind>=-.025&&behind<=.19){pos.setXYZ(crestCount++,x,y,z);break;}
                }
            }
        }
        pos.needsUpdate=true;crestGeo.setDrawRange(0,crestCount);crest.visible=crestCount>0;crestMat.opacity=.58*alpha;
        echo.visible=valid&&!reducedMotion&&!!returning;
        if(echo.visible){
            flightPoint(returning.struck,progress,echo.position);echo.material.opacity=alpha;spriteSize(echo,28-8*progress,14-4*progress);
            if(engine.camera){projected.copy(echo.position).applyMatrix4(root.matrixWorld).project(engine.camera);
                flightPoint(returning.struck,Math.min(1,progress+.015),next).applyMatrix4(root.matrixWorld).project(engine.camera);
                echo.material.rotation=Math.atan2(next.y-projected.y,(next.x-projected.x)*engine.camera.aspect);}
        }
        if(reducedMotion)bloom=newest ? .8 : 0;
        arrival.visible=valid&&bloom>0;
        if(arrival.visible){arrival.material.opacity=alpha*bloom;spriteSize(arrival,20,20);}
        raf=requestAnimationFrame(tick);
    }
    tick();
    return {dispose,stop(){if(stopped===null)stopped=now();}};
}
