// Compare the two full Home applications on the same read-only, authored Victoria transport.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runFullUiShell } from '../../fixtures/home-full-ui-harness.mjs';

const root = fileURLToPath(new URL('../../../',import.meta.url));
process.env.M2_FULL_RASTER='1';
const stage = process.env.DEN_GATE_PHASE || 'rollout';
assert.ok(['phase-3','phase-4','phase-5','rollout'].includes(stage));
const out = stage === 'rollout' ? path.join(root,'.tmp','den-rollout-parity') : path.join(root,'docs/design-system',stage,'parity');
const source = path.join(root,'app/src');
const baseline = path.resolve(process.argv[2] || '');
assert.ok(process.argv[2] && (await stat(path.join(baseline,'index.html'))).isFile(),
  'Pass the clean phase-2 checkout app/src directory');
const ref = execFileSync('git',['-C',baseline,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(execFileSync('git',['-C',baseline,'status','--porcelain','--','.'],{encoding:'utf8'}).trim(),'',
  'Baseline app/src must be clean');
const baselineAppTree = execFileSync('git',['-C',baseline,'rev-parse','HEAD:app/src'],{encoding:'utf8'}).trim();
const sizes = [[1440,900],[1180,820],[390,844]];
const images = new Map(), files = new Map(), captures = [], runs = [];
const fixedTime = '2026-12-04T18:00:00Z';
// The hardware driver's additive-blend rounding varied by one color level at
// a handful of points between otherwise identical frames. Pin ANGLE's software
// backend for both applications, leaving the production shaders and renderer intact.
process.env.M2_SWIFTSHADER = '1';
const settingKey = 'home.den.scanFirst.v1';
const mime = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.jsx':'text/javascript','.mjs':'text/javascript',
  '.json':'application/json','.woff2':'font/woff2','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'};
const sha = data => createHash('sha256').update(data).digest('hex');
const exists = async f => (await stat(f).catch(()=>null))?.isFile();

async function compare(page,left,right) {
  return page.evaluate(async ([a,b])=>{
    async function rgba(data) {
      const image = new Image(); image.src='data:image/png;base64,'+data; await image.decode();
      const canvas=document.createElement('canvas'); canvas.width=image.width; canvas.height=image.height;
      const ctx=canvas.getContext('2d'); ctx.drawImage(image,0,0);
      return ctx.getImageData(0,0,image.width,image.height).data;
    }
    const [before,after]=await Promise.all([rgba(a),rgba(b)]);
    let count=0;
    for(let i=0;i<before.length;i+=4) {
      if(before[i]!==after[i] || before[i+1]!==after[i+1] || before[i+2]!==after[i+2] || before[i+3]!==after[i+3]) count++;
    }
    return count;
  },[left.toString('base64'),right.toString('base64')]);
}

await mkdir(out,{recursive:true});
for (const revision of ['phase-2',stage]) {
  await runFullUiShell('den-setting-off-'+revision,async ({page,origin,openShell,tab,homes,selectedHome,waitSite,receipt,writes})=>{
    const newResources=[];
    page.on('request',req=>{
      if (/\/design-system\/den-(?!layout-setting)|\/api\/den-live\/controls\//.test(new URL(req.url()).pathname)) newResources.push(req.url());
    });
    if(revision==='phase-2') {
      await page.route('**/*',async route=>{
        const u=new URL(route.request().url());
        if(u.origin!==origin) return route.fallback();
        const rel=decodeURIComponent(u.pathname.slice(1)) || 'index.html';
        // Backends, test packs, and the registration document are always the authored harness.
        if(/^(?:api|proxy|content-packs|assets\/apartment|data)\//.test(rel)) return route.fallback();
        const file=path.resolve(baseline,rel);
        assert.ok(file.toLowerCase().startsWith(baseline.toLowerCase()+path.sep));
        const contentType=mime[path.extname(file)];
        if(await exists(file)) return route.fulfill({path:file,...(contentType && {contentType})});
        if(await exists(path.resolve(source,rel))) return route.fulfill({status:404,body:''});
        return route.fallback();
      });
    } else {
      await page.addInitScript(key=>localStorage.setItem(key,'0'),settingKey);
    }
    await page.clock.install({time:new Date(fixedTime)});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.setViewportSize({width:1440,height:900});
    await openShell();
    await waitSite('echo');
    await homes().getByRole('button',{name:'Victoria',exact:true}).click();
    await waitSite('victoria');
    assert.equal(await selectedHome(),'Victoria');
    await tab('Controls');
    await page.waitForFunction(()=>window.__APT_ENGINE?.overlay.virtualFixturesReadback().fixtures.length===4);
    await page.getByRole('button',{name:'All off',exact:true}).waitFor();
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),settingKey),revision==='phase-2'?null:'0');
    if(revision===stage) assert.equal(await page.evaluate(()=>window.HomeDenLayout.read()),false);
    // The real scan animates even when CSS motion is reduced. Sample identical
    // renderer RAF timestamps in both runs, without masking or replacing the canvas.
    await page.clock.pauseAt(new Date('2026-12-04T18:01:00Z'));
    await page.evaluate(()=>{
      const raf=window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame=callback=>raf(t=>callback(window.__parityFrameMs ?? t));
    });
    await page.clock.runFor(1200);

    async function capture(state) {
      for (const [width,height] of sizes) {
        await page.setViewportSize({width,height});
        await page.mouse.move(0,0);
        await page.evaluate(()=>document.fonts.ready);
        await page.clock.runFor(360);
        // Shader time is measured from navigation start, which varies with local
        // compilation speed. Sample a specified animation time in both browsers.
        const sampleMs=(state==='controls-default'?62000:70000)+(1440-width);
        await page.evaluate(ms=>{window.__parityFrameMs=ms;},sampleMs);
        await page.clock.runFor(40);
        assert.equal(await page.locator('.ds-den-tray,.apt-home-shell[data-den-design]').count(),0);
        const key=state+'-'+width, file=revision+'-'+key+'.png';
        const data=await page.screenshot({animations:'disabled',caret:'hide',timeout:45000});
        files.set(file,data);
        const renderer=await page.evaluate(()=>{
          const engine=window.__APT_ENGINE;
          const status=document.querySelector('.apt-home-status-dot');
          return {mode:engine.modes.mode,camera:engine.camera.position.toArray(),timeMs:performance.now(),scanFrameSeconds:engine.pointsMaterial.uniforms.uTime.value,
            headerStatus:{rect:status.getBoundingClientRect().toJSON(),background:getComputedStyle(status).backgroundColor,state:status.dataset.state},
            pixelRatio:engine.renderer.getPixelRatio(),canvas:[engine.renderer.domElement.width,engine.renderer.domElement.height]};
        });
        await page.evaluate(()=>{delete window.__parityFrameMs;});
        const row={revision,state,width,height,file,sha256:sha(data),renderer};
        if(revision==='phase-2') images.set(key,data); else row.changedPixels=await compare(page,images.get(key),data);
        captures.push(row);
        console.log(revision,state,width,row.changedPixels ?? 'baseline');
      }
    }
    await capture('controls-default');
    await page.setViewportSize({width:1440,height:900});
    if(revision===stage) {
      await page.evaluate(()=>window.HomeDenLayout.set(false));
      assert.equal(await page.evaluate(key=>localStorage.getItem(key),settingKey),'0');
    }
    const fixture=await page.evaluate(()=>window.__APT_ENGINE.overlay.virtualFixturesReadback().fixtures[0]);
    await Promise.all([page.getByRole('button',{name:'Select '+(fixture.label || fixture.fixture_id),exact:true}).click(),
      page.clock.runFor(400)]);
    await page.locator('[aria-label="Fixture lighting inspector"]').waitFor();
    await capture('fixture-stored-off');
    assert.deepEqual(newResources,[]); assert.deepEqual(writes,[]);
    runs.push({revision,fixture:fixture.fixture_id,householdAssets:false,authoredRoom:receipt.authored_room,
      realRenderer:receipt.real_renderer,physicalCommands:receipt.physical_commands,addedTrayResourceRequests:newResources.length});
  });
}
const report={baselineRevision:ref,baselineAppTree,fixedTime,deviceScaleFactor:1,reducedMotion:true,
  renderer:'ANGLE SwiftShader; real Home point-cloud shader, synchronized animation frame, full unmasked viewport',
  states:{'controls-default':'Victoria legacy Controls. Phase 2 has no preference, and the candidate starts with the explicit stored-off preference.',
    'fixture-stored-off':'First authored fixture open in the legacy inspector with the candidate still opted out.'},
  captures,runs};
for(const [name,data] of files) await writeFile(path.join(out,name),data);
await writeFile(path.join(out,'setting-off-parity.json'),JSON.stringify(report,null,2)+'\n');
assert.ok(captures.filter(c=>c.revision===stage).every(c=>c.changedPixels===0),
  'All six full-window screenshot pairs must match pixel-for-pixel.');
