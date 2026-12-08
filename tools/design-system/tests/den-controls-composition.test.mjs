import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';
import {openScene} from '../tray-proof/tray-reference.mjs';

for (const [width,height] of [[1440,900],[390,844]]) {
  test('Controls lists, commands and graph-hidden navigation at '+width, async()=>{
    await withDen('den-controls-list-'+width,async({page,tray,replay})=>{
      const set=tray.getByRole('group',{name:'Installed',exact:true});
      const rows=set.locator('.ds-den-fixture');
      const group=set.getByRole('group',{name:'All four',exact:true});
      const camera=tray.getByRole('button',{name:/^Den camera/});
      const latest=tray.getByRole('button',{name:/^Latest decision.*open Light/});
      const phone=width===390;
      const screenshot=async name=>{
        if(!process.env.DEN_CONTROLS_PROOF) return;
        await mkdir(process.env.DEN_CONTROLS_PROOF,{recursive:true});
        await page.screenshot({path:path.join(process.env.DEN_CONTROLS_PROOF,width+'-'+name+'.png'),animations:'disabled'});
      };
      assert.equal(await rows.count(),4);
      assert.equal(await set.locator('.ds-den-fixture-set').count(),phone?1:0);
      const boxes=await rows.evaluateAll(elements=>elements.map(el=>{
        const r=el.getBoundingClientRect(); return {y:r.y,bottom:r.bottom,height:r.height};
      }));
      const rowHeight=phone?176:146;
      for(const [i,r] of boxes.entries()) {
        assert.equal(r.height,rowHeight);
        if(i) assert.equal(r.y,boxes[i-1].bottom);
      }
      assert.equal((await group.boundingBox()).y,boxes[3].bottom);
      assert.equal((await group.boundingBox()).height,phone?103:57);
      assert.equal(await latest.count(),0);
      assert.equal(await page.locator('.ds-den-controls-corner').isVisible(),false);
      await tray.getByRole('button',{name:/^Den camera, Empty, (Just now|\d+ s ago)/}).waitFor();
      await screenshot('controls');
      if(process.env.DEN_HANDOFF && phone){
        const reference=await openScene(page.context().browser(),{width,height,handoffRoot:process.env.DEN_HANDOFF,
          fontsDir:path.resolve('app/src/vendor/fonts')},'controls');
        try {
          const corner=reference.page.getByRole('button',{name:'Controls',exact:true});
          assert.equal(await corner.count(),0,'The open authored sheet hides the Controls corner');
          const boardClose=await reference.page.getByRole('button',{name:'Close controls',exact:true}).locator('svg:not(.hb-spin)').boundingBox();
          const liveClose=await tray.getByRole('button',{name:'Close controls',exact:true}).locator('svg').boundingBox();
          assert.deepEqual(liveClose,boardClose,'Close glyph placement in the half-height sheet');
          if(process.env.DEN_CONTROLS_PROOF){
            await reference.page.screenshot({path:path.join(process.env.DEN_CONTROLS_PROOF,'390-board-controls.png')});
            await writeFile(path.join(process.env.DEN_CONTROLS_PROOF,'390-board-controls.json'),
              JSON.stringify({board:reference.board,hashes:reference.hashes,visibleControlsCorners:await corner.count(),boardClose,liveClose},null,2));
          }
        } finally {await reference.close();}
      }
      await group.scrollIntoViewIfNeeded();
      await screenshot('group');

      await tray.getByRole('button',{name:'Close controls'}).click();
      await page.getByRole('button',{name:'View',exact:true}).click();
      await page.getByRole('checkbox',{name:'Inference graph'}).click();
      await page.keyboard.press('Escape');
      await page.getByRole('button',{name:'Controls',exact:true}).click();
      await latest.waitFor();
      assert.ok((await latest.boundingBox()).y<(await camera.boundingBox()).y);
      await latest.click();
      await tray.locator('.ds-den-detail[data-page=light]').waitFor();

      await tray.getByRole('button',{name:'Close controls'}).click();
      await page.getByRole('button',{name:'Virtual',exact:true}).click();
      await page.getByRole('button',{name:'Controls',exact:true}).click();
      const model=tray.getByRole('group',{name:'Virtual',exact:true});
      const all=model.getByRole('group',{name:'All four',exact:true});
      const spotlights=model.getByRole('group',{name:'Spotlights',exact:true});
      assert.ok(await spotlights.getByRole('button',{name:'Follow me'}).isDisabled());
      await spotlights.getByText('Follow me needs continuous tracking').waitFor();
      const before=replay.commands.length;
      await model.getByRole('button',{name:'04 Rear left fixture controls',exact:true}).click();
      const detail=tray.locator('[data-virtual-detail]');
      const zoneSummary=detail.getByRole('button',{name:/Change zone/});
      if(await zoneSummary.isVisible()) await zoneSummary.click();
      assert.equal(await detail.getByRole('group',{name:'Radial zone',exact:true}).getByRole('button').count(),6);
      await detail.getByRole('button',{name:/Spot, aimable spotlight/i}).click();
      await detail.getByRole('slider',{name:'Spotlight brightness',exact:true}).waitFor();
      await detail.getByRole('button',{name:'Aim at Floor',exact:true}).click();
      await page.waitForFunction(()=>{
        const spot=window.HomeDS.DenScanBus.get().fixtures.rows.find(r=>r.number==='04');
        const engine=window.__APT_ENGINE,target=engine.overlay.virtualFixtureLayoutDescriptor(spot.id)?.target;
        return target?.kind==='registered_mesh' && target.normal[2]>.65 && Math.abs(target.point[2]-engine.scanBounds().min[2])<.16;
      });
      await tray.getByRole('button',{name:'Back to Controls',exact:true}).click();
      for(const on of [false,true]){
        await all.getByRole('button',{name:on?'All on':'All off'}).click();
        assert.equal(await all.getByRole('status').textContent(),'All four '+(on?'on':'off')+', in the model.');
        const native=await page.evaluate(()=>window.HomeDS.DenScanBus.get().fixtures.rows.map(row=>{
          const state=window.__APT_ENGINE.overlay.virtualFixtureLayoutDescriptor(row.id).state;
          return [state.downward.on,state.spotlight.on,...state.radials.map(z=>z.on)];
        }));
        assert.deepEqual(native,Array(4).fill(Array(8).fill(on)));
        assert.equal(await all.locator('[aria-busy=true]').count(),0);
      }
      await spotlights.scrollIntoViewIfNeeded();
      await screenshot('modeled');
      assert.equal(replay.commands.length,before);
    },{width,height,scene:true});
  });
}
