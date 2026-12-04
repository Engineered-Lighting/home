import * as THREE from 'three';

// Draw the illustrative wave at sampled positions from the currently resident
// scan. This presentation object never opens a transport or invokes a sensor.
export function createScanPulse(engine, origin, {reducedMotion=false, once=false, now=()=>performance.now()}={}) {
    const points=engine?.residentScanPoints?.(), source=points?.geometry?.getAttribute('position');
    if (!source?.count || engine.siteId!=='victoria' || !Array.isArray(origin) || origin.length!==3 ||
        !origin.every(Number.isFinite) || !engine.apartmentRoot) return null;
    const root=engine.apartmentRoot;
    root.updateWorldMatrix(true,false);
    points.updateWorldMatrix(true,false);
    const toRoom=root.matrixWorld.clone().invert().multiply(points.matrixWorld);
    const stride=Math.max(1,Math.ceil(source.count/24000)), samples=[];
    const point=new THREE.Vector3(), center=new THREE.Vector3(...origin);
    for (let i=0;i<source.count;i+=stride) {
        point.fromBufferAttribute(source,i).applyMatrix4(toRoom);
        const distance=point.distanceTo(center);
        if (distance<=8 && Number.isFinite(distance)) samples.push([point.x,point.y,point.z,distance]);
    }
    if (!samples.length) return null;
    const positions=new THREE.BufferAttribute(new Float32Array(samples.length*3),3).setUsage(THREE.DynamicDrawUsage);
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',positions);
    const material=new THREE.PointsMaterial({color:0xb8d8ff,size:0.025,transparent:true,opacity:0.35,
        depthTest:true,depthWrite:false,sizeAttenuation:true,polygonOffset:true,polygonOffsetFactor:-1});
    const wave=new THREE.Points(geometry,material);
    wave.name='Illustrative pulse'; wave.frustumCulled=false; wave.renderOrder=3;
    root.add(wave);
    let disposed=false,raf=0;
    const start=now();
    function tick() {
        if (disposed) return;
        const t=reducedMotion?0.8:(now()-start)/1000;
        const age=once?t:t%1.2, bands=once?1:Math.min(4,Math.floor(t/1.2)+1);
        let count=0;
        for (const [x,y,z,d] of samples) {
            for(let i=0;i<bands;i++){
                const phase=age+i*1.2;
                const radius=1.28*phase+0.49*phase*phase/(phase+0.62);
                if (phase<4.75 && Math.abs(d-radius)<0.12) {
                    positions.setXYZ(count++,x,y,z); break;
                }
            }
        }
        positions.needsUpdate=true; geometry.setDrawRange(0,count);
        if (!reducedMotion) raf=requestAnimationFrame(tick);
    }
    tick();
    return {dispose(){disposed=true; cancelAnimationFrame(raf);wave.removeFromParent();geometry.dispose();material.dispose();}};
}
