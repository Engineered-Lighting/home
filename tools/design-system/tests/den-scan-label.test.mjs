import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {APP_SRC,loadBabel,loadPrecompiledRuntime,compileJsx} from '../../lib/precompiled-jsx.mjs';

test('fixture labels keep a clean slot before compacting and keep fingers, targets and receipt hits clear',async()=>{
  const source=await readFile(new URL('../../../app/src/design-system/den-scan-fixtures.jsx',import.meta.url),'utf8');
  const runtime=loadPrecompiledRuntime(),context={React:{},window:{HomeDS:{}}};
  vm.runInNewContext(compileJsx(loadBabel(APP_SRC,runtime),runtime,'den-scan-fixtures.jsx',source).code,context);
  const {placeScanLabel}=context.window.HomeDS.denScanFixtureGeometry;
  const base={anchor:{x:180,y:180,left:161,right:199,top:160,bottom:200},safe:{left:12,top:68,right:378,bottom:360},
    blocks:[],targets:[],lines:[],finger:null,priority:4,prior:null,coarse:false,
    measure:{name:60,id:15,words:67,action:0,wordStart:-33,glyph:null}};
  const above=placeScanLabel(base);
  assert.equal(above.side,'above');assert.equal(above.align,'center');assert.equal(above.box.bottom,152);
  const blocked={left:117,right:130,top:114,bottom:150};
  const shifted=placeScanLabel({...base,blocks:[blocked]});
  assert.equal(shifted.side,'above');assert.notEqual(shifted.align,'center');
  assert.ok(shifted.footprint.left>=blocked.right+8);
  const held=placeScanLabel({...base,prior:shifted});
  assert.equal(held.align,shifted.align);assert.equal(held.offset,shifted.offset);
  const phone={...base,priority:1,coarse:true,finger:{x:180,y:155}};
  const lifting=placeScanLabel(phone);
  assert.ok(lifting.footprint.bottom<=phone.finger.y-46);
  const withAction={...base,priority:2,coarse:true,measure:{...base.measure,action:32,glyph:'alert'}};
  const full=placeScanLabel(withAction);
  assert.equal(full.form,'pair');assert.equal(full.hit.bottom-full.hit.top,44);
  assert.ok(full.hit.left<=full.word.left && full.hit.right>=full.word.right);
  const thin={...withAction,coarse:false,safe:{left:12,top:127,right:378,bottom:155}};
  assert.equal(placeScanLabel(thin).form,'status');
  const tiny={...thin,safe:{left:163,right:197,top:136,bottom:154}};
  assert.equal(placeScanLabel(tiny).form,'glyph');
  assert.equal(placeScanLabel({...tiny,priority:4}),null);
  assert.equal(placeScanLabel({...tiny,blocks:[tiny.safe]}),null);
  const lines=Array.from({length:30},(_,n)=>[{x:0,y:70+n*10},{x:390,y:70+n*10}]);
  assert.equal(placeScanLabel({...base,lines}),null);
  assert.equal(placeScanLabel({...base,lines,priority:1}).pinned,true);
  const neighbor={x:180,y:135,radius:22};
  const clear=placeScanLabel({...withAction,targets:[neighbor]});
  const r=clear.footprint,x=Math.max(r.left,Math.min(r.right,neighbor.x)),y=Math.max(r.top,Math.min(r.bottom,neighbor.y));
  assert.ok(Math.hypot(x-neighbor.x,y-neighbor.y)>=neighbor.radius);
});

test('scan receipt and failure paint the authored ink on both the live SVG path and the retry word',async()=>{
  const {withDen}=await import('../tray-proof/app-shell.mjs');
  await withDen('den-scan-label-status-ink',async({page,tray,replay})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    const fixture=page.locator('.ds-scan-fixture[data-scan-id="victoria-den-mount-03"]');
    const slider=fixture.getByRole('slider');
    async function checkInk(tone,color,action,actionColor) {
      const label=fixture.locator('.ds-scan-label[data-tone='+tone+']');
      await label.getByRole('button',{name:action+' Rear right'}).waitFor();
      await page.waitForFunction(({tone,color,actionColor})=>{
        const label=document.querySelector('.ds-scan-fixture[data-scan-id="victoria-den-mount-03"] .ds-scan-label[data-tone='+tone+']');
        if(!label)return false;
        const icon=label.querySelector('.ds-status-glyph > svg:not(.ds-status-understroke) path');
        const word=label.querySelector('button > span');
        return icon && word && getComputedStyle(icon).stroke===color && getComputedStyle(word).color===actionColor;
      },{tone,color,actionColor},{timeout:4000});
      assert.deepEqual(await label.evaluate(el=>[...el.querySelectorAll('.ds-status-glyph svg')].map(svg=>{ const p=svg.querySelector('path');
        const s=getComputedStyle(p);return [s.stroke,s.strokeWidth];
      })),[['rgb(0, 0, 0)','3.5px'],[color,'1.5px']]);
    }
    await slider.press('ArrowUp');
    await checkInk('you','rgb(255, 180, 95)','Undo','rgb(255, 255, 255)');
    await page.waitForFunction(()=>!window.HomeDS.DenScanBus.get().fixtures.busy);
    replay.failures.add(replay.lights[2].id);
    await slider.press('ArrowUp');
    await checkInk('wrong','rgb(255, 98, 95)','Try again','rgb(255, 98, 95)');
  },{width:1440,height:900,scene:true});
});
