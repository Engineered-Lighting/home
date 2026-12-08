// Native desktop Cloud, including the point-feature worker, all six additive copies
// and the half-float exposure pass. The room, labels and receipt clock are authored.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const source = fileURLToPath(new URL('../app/src/', import.meta.url));
const imports = {three: '/vendor/three-0.180.0/three.module.js'};

test('desktop x-ray Cloud colours real point samples, preserves the opening and cut walls, and restores neutral exposure', async () => {
    const server = http.createServer((req,res) => {
        const route = new URL(req.url,'http://localhost').pathname;
        if (route === '/') {
            res.writeHead(200,{'content-type':'text/html'});
            return res.end('<script type="importmap">'+JSON.stringify({imports})+'</script><canvas></canvas>');
        }
        if (route !== '/home-den-long-swell-clock.mjs' && !/^\/(home-3d\/|vendor\/three-0\.180\.0\/)[\w./-]+\.m?js$/.test(route)) {
            res.writeHead(404); return res.end();
        }
        const file = path.resolve(source,'.'+route);
        if (!file.startsWith(path.resolve(source)+path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
        res.writeHead(200,{'content-type':'text/javascript'});
        fs.createReadStream(file).pipe(res);
    });
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    let browser;
    try {
        const args=['--disable-background-networking'];
        if (process.platform==='win32') args.push('--use-angle=d3d11');
        if (process.platform==='linux') args.push('--use-gl=angle','--use-angle=swiftshader-webgl','--enable-unsafe-swiftshader');
        browser=await chromium.launch({headless:true,args,...(process.platform==='win32'&&!fs.existsSync(chromium.executablePath())?{channel:'msedge'}:{})});
        const page=await browser.newPage();
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        page.on('console',m=>{ if(m.type()==='error'&&/THREE|shader/i.test(m.text()))errors.push(m.text()); });
        await page.goto('http://127.0.0.1:'+server.address().port);
        const result=await page.evaluate(async()=>{
            const T=await import('three');
            const cloud=await import('/home-3d/pointcloud.js');
            const {createSwellUniforms,createSwellPresentation}=await import('/home-3d/den-swell-material.mjs');
            const {updateCutawayUniforms}=await import('/home-3d/dollhouse-cutaway-material.js');
            const W=288, canvas=document.querySelector('canvas');
            const renderer=new T.WebGLRenderer({canvas,antialias:false,preserveDrawingBuffer:true});
            renderer.setSize(W,W,false); renderer.setClearColor(0,0);
            const gl=renderer.getContext(),scene=new T.Scene();
            const camera=new T.OrthographicCamera(-1.4,1.4,1.4,-1.4,.01,20);
            camera.position.set(0,0,4); camera.lookAt(0,0,0); camera.updateMatrixWorld();
            const positions=[];
            for(let i=-100;i<=100;i++) for(let j=-100;j<=100;j++) {
                const x=i*.012, y=j*.012;
                if(Math.abs(x)<.17 && Math.abs(y)<.17)continue;
                // A section of high wall on the camera side is discarded by the registered cutaway.
                positions.push(x,y,x>.78&&y>.1 ? .95 : 0);
            }
            const geometry=new T.BufferGeometry(), count=positions.length/3;
            geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
            geometry.setAttribute('intensity',new T.BufferAttribute(new Uint8Array(count).fill(175),1,true));
            geometry.setDrawRange(0,count);
            let ages=[];
            const clock={active:false,setHovered(v){this.active=v;},sample(timing){
                timing.elapsed=ages.at(-1)??0; timing.newestId=ages.length-1;
                return ages;
            }};
            const {DEN_SWELL_PLATE_ID,DEN_SWELL_PRO_ID}=await import('/home-den-long-swell-clock.mjs');
            const field=createSwellPresentation(createSwellUniforms(T),'fixture',clock,DEN_SWELL_PLATE_ID);
            const base=cloud.createPointsMaterial(field.uniforms), points=new T.Points(geometry,base);
            scene.add(points);
            const refs={confirmed:true,floor:{normal:[0,0,1],offset_m:0},
                walls:[[1,0,-1],[0,1,-1],[-1,0,-1],[0,-1,-1]].map(([nx,ny,offset_m])=>({normal_xy:[nx,ny],offset_m}))};
            const doc={home:'den',room_id:'den',content_revision:'fixture',labels:[
                {id:DEN_SWELL_PLATE_ID,box:{centre_m:[0,-1,.4]}},
                {kind:'opening',box:{centre_m:[.60,-1,.50],size_m:[.49,.04,1.1],yaw_deg:0}}]};
            const look=await cloud.attachXrayLook(points,base,{renderer,scene,camera});
            updateCutawayUniforms(base.uniforms,{enabled:true,center:[0,0,.5],halfExtent:[1,1,1],direction:[1,0],
                threshold:.76,feather:.02,floorZ:.2},new T.Matrix4());
            look.update({viewportPx:W,cssWidth:1000,cssHeight:760,cameraLocal:[0,0,4],targetLocal:[0,0,0],cut:true});
            const grab=()=>{
                look.prepass();renderer.render(scene,camera);
                const out=new Uint8Array(W*W*4);
                gl.readPixels(0,0,W,W,gl.RGBA,gl.UNSIGNED_BYTE,out);
                return out;
            };
            const baseline=grab();
            field.setHovered(true,doc,refs,1.8); const waiting=grab();
            ages=[.52,.91];field.update(refs);const crossing=grab();
            // The airborne echo has its own geometry. Advancing it must leave
            // every pixel on the blue-lit room point cloud unchanged.
            field.uniforms.uSwellEcho0.value.set(-.45,.85,1,.45);
            field.uniforms.uSwellEchoGains.value.x=1;
            const unchangedRoom=[0,.55,1.3].every(travel => {
                field.uniforms.uSwellEchoRadii.value.x=travel;
                return grab().every((value,i)=>value===crossing[i]);
            });
            const pro={id:DEN_SWELL_PRO_ID,kind:'other',made_by:'owner',status:'confirmed',on_wall:false,
                box:{centre_m:[0,-1,.4],size_m:[.1,.1,.1],yaw_deg:0}};
            field.setHovered(true,{...doc,labels:[...doc.labels,pro]},refs,1.8,DEN_SWELL_PRO_ID);
            const sameProWave=grab().every((value,i)=>value===crossing[i]);
            const moved={...pro,box:{...pro.box,centre_m:[.7,.7,.4]}};
            field.setHovered(true,{...doc,labels:[...doc.labels,moved]},refs,1.8,DEN_SWELL_PRO_ID);
            const otherWave=grab();
            let proMovedPixels=0;
            for(let i=0;i<otherWave.length;i+=4) if(Math.abs(otherWave[i]-crossing[i])>4)proMovedPixels++;
            field.stop();const idle=grab();
            let changed=0, coloured=0, restored=0, pending=0, peak=0, brightness=0;
            for(let i=0;i<baseline.length;i+=4){
                const difference=Math.max(...[0,1,2,3].map(c=>Math.abs(crossing[i+c]-baseline[i+c])));
                if(difference>=2)changed++;
                if(Math.max(crossing[i],crossing[i+1],crossing[i+2])-Math.min(crossing[i],crossing[i+1],crossing[i+2])>=5)coloured++;
                if(difference>peak)peak=difference;
                for(let c=0;c<4;c++){if(idle[i+c]!==baseline[i+c])restored++;if(waiting[i+c]!==baseline[i+c])pending++;}
                brightness+=baseline[i];
            }
            const at=(x,y,frame)=>{const j=4*(Math.floor((y/2.8+.5)*W)*W+Math.floor((x/2.8+.5)*W));return Array.from(frame.slice(j,j+4));};
            const probes=[[0,0],[.60,-.94],[-1.15,.35],[.95,.65]].map(([x,y])=>[at(x,y,baseline),at(x,y,crossing)]);
            const copies=points.getObjectByName('apartment-points-xray')?.children.length, classicHidden=!points.layers.isEnabled(0);
            look.detach();geometry.dispose();base.dispose();renderer.dispose();
            return {changed,coloured,restored,pending,probes,peak,brightness,copies,classicHidden,unchangedRoom,
                sameProWave,proMovedPixels};
        });
        assert.deepEqual(errors,[]);
        assert.equal(result.copies,6); assert.equal(result.classicHidden,true);
        assert.ok(result.brightness>10000);
        assert.ok(result.coloured>500 && result.changed>1000 && result.peak>20,JSON.stringify(result));
        for(const [before,during] of result.probes)assert.deepEqual(during,before);
        assert.equal(result.pending,0); assert.equal(result.restored,0);
        assert.equal(result.unchangedRoom,true);
        assert.equal(result.sameProWave,true,'identical synthetic mounts yield the same wave pixels');
        assert.ok(result.proMovedPixels>500,'moving only the Pro mount moves its pulse');
        console.log('x-ray swell',JSON.stringify(result));
    } finally {
        await browser?.close();
        server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
    }
});
