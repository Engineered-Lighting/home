import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const src = fileURLToPath(new URL('../app/src/', import.meta.url));
const origin = 'http://127.0.0.1:8787';

for (const backend of ['webgl', 'webgpu']) {
    test(`the orange Scan body, blue radar contact and depth-tested airborne return are visible on ${backend}`, async t => {
        const args = ['--disable-background-networking', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'];
        if (process.platform === 'win32') args.push('--use-angle=d3d11');
        if (process.platform === 'linux') args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
        const channel = process.platform === 'win32' ? 'msedge' : undefined;
        const browser = await chromium.launch({ headless: true, channel, args });
        try {
            const page = await browser.newPage();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            page.on('console', message => {
                if (message.type() === 'error' || /invalid.*(?:pipeline|WGSL)/i.test(message.text())) errors.push(message.text());
            });
            const three = backend === 'webgl' ? '/vendor/three-0.180.0/three.module.js' : '/vendor/three-0.186.1/three.webgpu.js';
            await page.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.origin !== origin) return route.abort();
                if (url.pathname === '/') {
                    const imports = { three, 'three/webgpu': three, 'three/tsl': '/vendor/three-0.186.1/three.tsl.js' };
                    return route.fulfill({ contentType: 'text/html', body: '<script type="importmap">' + JSON.stringify({ imports }) + '</script><canvas></canvas>' });
                }
                const file = path.resolve(src, '.' + url.pathname);
                if (!file.startsWith(path.resolve(src) + path.sep) || !fs.existsSync(file)) return route.abort();
                return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(file) });
            });
            await page.goto(origin);
            const result = await page.evaluate(async backend => {
                const T = await import('three');
                const { attachApartmentBodyLayer } = await import('/home-3d/apartment-body-layer.mjs');
                const { createSwellUniforms } = await import('/home-3d/den-swell-material.mjs');
                const { encodeBodyFrame, decodeBodyFrame } = await import('/home-3d/apartment-body-frame.mjs');
                const canvas = document.querySelector('canvas'), gpu = backend === 'webgpu', size = 256;
                if (gpu && !await navigator.gpu?.requestAdapter()) return null;
                const renderer = gpu ? new T.WebGPURenderer({ canvas, antialias: false }) : new T.WebGLRenderer({ canvas, antialias: false });
                if (gpu) {
                    await renderer.init();
                    if (!renderer.backend.isWebGPUBackend) throw Error('WGSL backend did not initialize');
                }
                renderer.setSize(size, size, false);
                renderer.setClearColor(0xd59965, 1);
                const target = gpu ? new T.RenderTarget(size, size) : new T.WebGLRenderTarget(size, size);
                const scene = new T.Scene(), camera = new T.PerspectiveCamera(35, 1, .1, 10);
                camera.position.set(0, 0, 2.2);
                camera.lookAt(0, 0, .4);
                camera.updateMatrixWorld();
                const u = createSwellUniforms(T);
                u.uSwellOrigin.value.set(0, -1, .4, 0);
                u.uSwellFloor.value.set(0, 0, 1, 0);
                [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([x, y], i) => {
                    u['uSwellWall' + i].value.set(x, y, -1, 1.8);
                    u['uSwellGap' + i].value.set(1, -1, 1, -1);
                });
                u.uSwellRadii.value.set(.7, -10, -10, -10);
                u.uSwellGains.value.set(1, 0, 0, 0);
                const layer = attachApartmentBodyLayer({ camera, renderer, apartmentRoot: scene, denSwellUniforms: u },
                    { measuredOnly: true, animate: false, now: () => 1 });
                const points = [];
                // Equal-sized sample groups, one facing the switch and one facing away.
                for (const sign of [-1, 1]) for (let column = 0; column < 12; column++) for (let row = 0; row < 10; row++) {
                    points.push({ key: points.length + 1, xyz_m: [sign * (.05 + .022 * column), (row - 4.5) * .023, .4],
                        normal: [0, sign, 0] });
                }
                const frame = decodeBodyFrame(encodeBodyFrame({ trackId: 'authored', seq: 1, captureTs: 1, points }));
                layer.updateMeasured(frame);
                if (gpu) for (let i = 0; i < 100 && !layer.status().webgpu; i++) await new Promise(r => setTimeout(r, 10));
                if (gpu && !layer.status().webgpu) throw Error('Measured WebGPU sprite did not mount');
                const material = scene.getObjectByName(gpu ? 'body-recording-webgpu' : 'body-recording').material;
                async function read() {
                    layer.tick(.016);
                    return renderPixels();
                }
                async function renderPixels() {
                    renderer.setRenderTarget(target);
                    if (gpu) await renderer.compileAsync(scene, camera);
                    renderer.render(scene, camera);
                    if (gpu) return renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
                    const data = new Uint8Array(4 * size * size);
                    renderer.readRenderTargetPixels(target, 0, 0, size, size, data);
                    return data;
                }
                // Isolate the Scan body's color from the room's own warm pixels.
                renderer.setClearColor(0x252525, 1);
                layer.setScanPalette(true);
                layer.root.visible = false;
                const emptyScan = await renderPixels();
                layer.root.visible = true;
                const idleScan = await read();
                u.uSwellOrigin.value.w = 1;
                u.uSwellRadii.value.x = 1.17;
                const crestScan = await read();
                u.uSwellOrigin.value.w = 0;
                u.uSwellRadii.value.x = .7;
                const cooledScan = await read();
                let scanPixels = 0, orangeScanPixels = 0, blueScanPixels = 0;
                for (let i = 0; i < idleScan.length; i += 4) {
                    const red = idleScan[i] - emptyScan[i];
                    const green = idleScan[i + 1] - emptyScan[i + 1];
                    const blue = idleScan[i + 2] - emptyScan[i + 2];
                    if (red > 12) {
                        scanPixels++;
                        if (red - green > 12 && green - blue > 6) orangeScanPixels++;
                    }
                    const litBlue = crestScan[i + 2] - crestScan[i];
                    if (litBlue > 10 && litBlue - (idleScan[i + 2] - idleScan[i]) > 10) blueScanPixels++;
                }
                // Preserve the original Recording and airborne return coverage.
                layer.setScanPalette(false);
                renderer.setClearColor(0xd59965, 1);
                const idle = await read();
                const blend = material.blending;
                material.blending = T.AdditiveBlending;
                material.needsUpdate = true;
                const original = await read();
                material.blending = blend;
                material.needsUpdate = true;
                u.uSwellOrigin.value.w = 1;
                const approaching = await read();
                u.uSwellRadii.value.x = 1.17;
                const crest = await read();
                u.uSwellRadii.value.x = 1.35;
                const contactHold = await read();
                u.uSwellRadii.value.x = 1.94;
                const releasing = await read();
                u.uSwellRadii.value.x = 2.25;
                const released = await read();
                u.uSwellRadii.value.x = 1.17;
                layer.setLastMeasured(true);
                const held = await read();
                layer.setSwellHeldProjection(true);
                const projected = await read();
                // Moving the wave away restores the held figure even while the pointer stays on the plate.
                u.uSwellRadii.value.x = -10;
                const afterWave = await read();
                u.uSwellRadii.value.x = 1.17;
                layer.setSwellHeldProjection(false);
                const afterHover = await read();
                let blue = 0, wrongSide = 0, changedAtRest = 0, changedWhenHeld = 0, crestShift = 0, releasingShift = 0;
                for (let i = 0; i < idle.length; i += 4) {
                    if (idle.slice(i, i + 4).some((v, k) => v !== original[i + k])) changedAtRest++;
                    if (held.slice(i, i + 4).some((v, k) => v !== original[i + k])) changedWhenHeld++;
                    const shift = (crest[i + 2] - crest[i]) - (idle[i + 2] - idle[i]);
                    crestShift += Math.max(0, shift);
                    releasingShift += Math.max(0, (releasing[i + 2] - releasing[i]) - (idle[i + 2] - idle[i]));
                    if (shift > 10 && crest[i + 2] > crest[i] + 10) blue++;
                    if ((i / 4) % size >= size / 2 && shift !== 0) wrongSide++;
                }
                layer.dispose();
                const { createDenAirEcho } = await import('/home-3d/den-air-echo.mjs');
                const air = createDenAirEcho(T,scene,u,()=>0);
                const leg = Math.hypot(1.8,.4,.4);
                camera.position.set(.9,-3,1.68);
                camera.up.set(0,0,1);
                camera.lookAt(0,0,1);
                camera.updateMatrixWorld();
                u.uSwellOrigin.value.set(.9,.2,1.2,1);
                u.uSwellAirFace.value.set(.9,.21,1.2,1);
                u.uSwellEcho0.value.set(-.9,-.2,.8,.47);
                u.uSwellEchoGains.value.x=1;
                const background = await renderPixels();
                const positions = [];
                for (const phase of [.25,.5,.75]) {
                    u.uSwellEchoRadii.value.x = phase * leg;
                    air.update(phase*1000,false);
                    const pixels = await renderPixels();
                    let amber=0, sumX=0;
                    for (let i=0;i<pixels.length;i+=4) {
                        if (Math.abs(pixels[i]-background[i])>10 && pixels[i]>pixels[i+1] && pixels[i+1]>pixels[i+2]) {
                            amber++; sumX+=(i/4)%size;
                        }
                    }
                    positions.push({amber, x:sumX/Math.max(1,amber)});
                }
                u.uSwellEchoRadii.value.x = .5 * leg;
                air.update(1000,false);
                const patch = scene.getObjectByName('den-air-echo-0');
                const midpoint = patch.position.toArray();
                // Real foreground geometry occludes the native surface even on a transparent material.
                const blocker = new T.Mesh(new T.PlaneGeometry(2.4,2.4),new T.MeshBasicMaterial({color:0x102132}));
                blocker.position.copy(patch.position).lerp(camera.position,.22);
                blocker.lookAt(camera.position);
                scene.add(blocker);
                const behind = await renderPixels();
                patch.visible=false;
                const blockerOnly = await renderPixels();
                scene.remove(blocker);
                air.update(1100,true); // The Photo camera's collision ray also finds foreground.
                const photoOccluded = !patch.visible;
                air.update(1101,false); // A view change immediately restores native mesh depth testing.
                const returnsInMesh = patch.visible;
                air.hide();
                const afterExit = await renderPixels();
                air.dispose(); blocker.material.dispose(); blocker.geometry.dispose();
                target.dispose(); renderer.dispose();
                return { scanPixels, orangeScanPixels, blueScanPixels,
                    scanColorRestored: cooledScan.every((v, i) => v === idleScan[i]),
                    blue, wrongSide, changedAtRest, changedWhenHeld, releaseFraction: releasingShift / crestShift,
                    positions,midpoint,photoOccluded,returnsInMesh,
                    depthOccluded:behind.every((v,i)=>v===blockerOnly[i]),
                    restoresAir:afterExit.every((v,i)=>v===background[i]),
                    removed:!scene.getObjectByName('den-air-echo-0'),
                    warmBeforeArrival: approaching.every((v,i) => v === idle[i]),
                    holdsAtContact: contactHold.every((v,i) => v === crest[i]),
                    warmBetweenPulses: released.every((v,i) => v === idle[i]),
                    sameCrest: projected.every((v, i) => v === crest[i]),
                    goldAfterWave: afterWave.every((v, i) => v === held[i]),
                    goldAfterHover: afterHover.every((v, i) => v === held[i]) };
            }, backend);
            if (!result) return t.skip('Native WebGPU adapter unavailable');
            assert.deepEqual(errors, []);
            assert.ok(result.scanPixels >= 240 && result.orangeScanPixels > .75 * result.scanPixels, JSON.stringify(result));
            assert.ok(result.blueScanPixels >= 3 * 120 && result.scanColorRestored, JSON.stringify(result));
            // The switch-facing patch has 120 points. A crest with only isolated
            // single blue pixels disappears at room scale on both renderers.
            assert.ok(result.blue >= 3 * 120, JSON.stringify(result));
            assert.equal(result.wrongSide, 0);
            assert.equal(result.changedAtRest, 0);
            assert.equal(result.changedWhenHeld, 0);
            assert.ok(result.sameCrest && result.goldAfterWave && result.goldAfterHover, JSON.stringify(result));
            assert.ok(result.warmBeforeArrival && result.holdsAtContact && result.warmBetweenPulses, JSON.stringify(result));
            assert.ok(result.releaseFraction > .03 && result.releaseFraction < .8, JSON.stringify(result));
            assert.ok(result.positions.every(p=>p.amber>30));
            assert.ok(result.positions[1].x>result.positions[0].x+20 && result.positions[2].x>result.positions[1].x+20);
            assert.ok(Math.hypot(result.midpoint[0],result.midpoint[1]-.005,result.midpoint[2]-1)<1e-6);
            assert.ok(result.photoOccluded && result.depthOccluded && result.returnsInMesh && result.restoresAir && result.removed);
            console.log(backend, result);
        } finally { await browser.close(); }
    });
}
