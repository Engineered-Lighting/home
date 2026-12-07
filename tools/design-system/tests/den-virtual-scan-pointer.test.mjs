import test from 'node:test';
import assert from 'node:assert/strict';
import {withDen} from '../tray-proof/app-shell.mjs';

async function emptyRoomPoint(page){
  return page.evaluate(()=>{
    const canvas=window.__APT_ENGINE.renderer.domElement;
    for(const fy of [.58,.46,.7])for(const fx of [.32,.64,.48]){
      const x=Math.round(innerWidth*fx),y=Math.round(innerHeight*fy);
      if([0,20,40,60].every(dx=>document.elementFromPoint(x+dx,y)===canvas))return {x,y};
    }
    throw new Error('The room canvas has no clear test point');
  });
}

test('clicking empty scan space closes the fixture editor while orbiting and using controls preserve it',async()=>{
  await withDen('den-virtual-click-away',async({page,tray,replay})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    const hue=number=>page.locator('.ds-scan-fixture[data-scan-id="victoria-den-mount-'+number+'"]');
    const thirdHue=hue('03').locator('[data-hue-panel]'),fourthHue=hue('04').locator('[data-hue-panel]');
    await hue('03').locator('.ds-scan-mark').click();await thirdHue.waitFor();
    await hue('04').locator('.ds-scan-mark').click();await fourthHue.waitFor();
    assert.equal(await thirdHue.count(),0,'one click switches directly to another fixture');
    await fourthHue.locator('[data-op=kelvin]').click();
    await fourthHue.getByRole('slider').waitFor();
    const hueClear=await emptyRoomPoint(page);
    await page.mouse.click(hueClear.x,hueClear.y);
    await fourthHue.waitFor({state:'detached'});
    assert.equal(replay.commands.length,0,'dismissing the Hue warmth slider sends no command');

    await page.getByRole('button',{name:'Virtual',exact:true}).click();
    const rear=page.locator('[data-virtual-fixture$="04-virtual-fixture"]');
    const panel=rear.locator('[data-virtual-panel]');
    await rear.locator('.ds-virtual-hub').click();
    await panel.locator('[data-value=down]').click();
    await panel.getByRole('button',{name:/^Adjust Downlight brightness/i}).click();
    await panel.getByRole('slider',{name:'Downlight brightness'}).waitFor();
    await panel.getByRole('button',{name:'Done',exact:true}).click();
    await panel.locator('[data-value=down]').waitFor();

    for(const returnToStart of [true,false]){
      const {x,y}=await emptyRoomPoint(page);
      await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+60,y,{steps:4});
      if(returnToStart)await page.mouse.move(x,y,{steps:4});
      await page.mouse.up();
      assert.equal(await rear.locator('.ds-virtual-hub').getAttribute('aria-pressed'),'true','an orbit keeps its originating selection');
      assert.ok(await panel.isVisible());
    }
    const clear=await emptyRoomPoint(page);
    await page.mouse.click(clear.x,clear.y);
    await panel.waitFor({state:'detached'});
    assert.equal(await rear.locator('.ds-virtual-hub').getAttribute('aria-pressed'),'false');
    assert.equal(await page.locator('line[data-ray]').count(),0);
    assert.equal(replay.commands.length,0);
  },{width:1440,height:900,scene:true});
});

test('EL-1 returns Undo and Redo to the originating control; a cancelled sheet edit stays put',async()=>{
  await withDen('den-virtual-tray-history',async({page,tray,replay})=>{
    const id='victoria-den-mount-04-virtual-fixture',commands=replay.commands.length;
    const snapshot=()=>page.evaluate(id=>{
      const fixtures=HomeDS.DenScanBus.get().fixtures,m=fixtures.custom(id),h=fixtures.history(id);
      return {outputs:m.outputs,aim:m.aimedTarget,selection:m.selected,undo:h.undo.length,redo:h.redo.length};
    },id);
    const controls=page.getByRole('button',{name:'Controls',exact:true});
    const panel=page.locator('[data-virtual-panel]'),history=page.locator('[data-virtual-history]');
    await tray.getByRole('button',{name:'Close controls'}).click();
    await page.getByRole('button',{name:'Virtual',exact:true}).click();
    await page.locator('[data-virtual-fixture="'+id+'"]').getByRole('button',{name:'04 Rear left, modeled fixture'}).press('Enter');
    // The world editor waits for its camera fit before exposing its buttons.
    // A DOM selector can find the still-hidden markup and send Enter to the hub again.
    await panel.getByRole('button',{name:/^Adjust Zone 2 brightness/}).press('Enter');
    const ring=panel.getByRole('slider',{name:'Zone 2 brightness'});
    await ring.press('ArrowLeft');const first=await snapshot();
    await controls.click();
    await tray.locator('[data-value=down]').click();
    const warmth=tray.getByRole('slider',{name:'Downlight warmth'});
    await warmth.press('ArrowRight');const second=await snapshot();
    assert.equal(second.undo,first.undo+1);
    const detent=tray.getByRole('slider',{name:'Sheet height'});
    for(const [key,height] of [['End','Full height'],['Home','Half height']]){
      await detent.press(key);assert.equal(await detent.getAttribute('aria-valuetext'),height);
      assert.deepEqual(await snapshot(),second);
      assert.ok(await tray.getByRole('button',{name:'Undo',exact:true}).isEnabled());
    }
    await warmth.focus();await page.keyboard.down('ArrowRight');await page.keyboard.press('Escape');await page.keyboard.up('ArrowRight');
    assert.deepEqual(await snapshot(),second);assert.ok(await warmth.evaluate(el=>el===document.activeElement));
    await tray.getByRole('button',{name:'Close controls'}).click();
    await history.getByRole('button',{name:'Undo'}).click();
    await page.waitForFunction(()=>document.activeElement.getAttribute('aria-label')==='Downlight warmth');
    assert.equal((await snapshot()).outputs.down.kelvin,first.outputs.down.kelvin);
    await tray.getByRole('button',{name:'Undo',exact:true}).click();
    await page.waitForFunction(()=>document.activeElement.getAttribute('aria-label')==='Zone 2 brightness');
    assert.equal((await snapshot()).outputs.r2.brightness,first.outputs.r2.brightness+1);
    await history.getByRole('button',{name:'Redo',exact:true}).click();
    assert.deepEqual((await snapshot()).outputs,first.outputs);
    await history.getByRole('button',{name:'Redo',exact:true}).click();
    await page.waitForFunction(()=>document.activeElement.getAttribute('aria-label')==='Downlight warmth');
    assert.deepEqual(await snapshot(),second);
    await tray.getByRole('button',{name:'Close controls'}).click();
    await panel.locator('[data-value=spot]').click();await controls.click();
    const grips=tray.locator('.ds-slider-grip,.ds-slider-fill');
    assert.equal(await grips.count(),3);
    for(const grip of await grips.all())assert.ok(await grip.isVisible());
    assert.equal(replay.commands.length,commands);
  },{width:390,height:844,scene:true});
});

test('all six radial grips float clear of the projected fixture outline through orbit', async () => {
  await withDen('den-virtual-scan-orbit-registration', async ({page,tray}) => {
    await tray.getByRole('button',{name:'Close controls'}).click();
    await page.getByRole('button',{name:'Virtual',exact:true}).click();
    const id='victoria-den-mount-04-virtual-fixture';
    const fixture=page.locator('[data-virtual-fixture="'+id+'"]');
    await fixture.locator('.ds-virtual-hub').press('Enter');
    await fixture.locator('[data-virtual-panel]').waitFor();
    await fixture.locator('line[data-ray]').first().waitFor();
    const samples=await fixture.evaluate(async (el,id)=>{
      const engine=window.__APT_ENGINE, result=[];
      for(let turn=0;turn<3;turn++){
        // Use the room rig while keyboard focus remains on the socket.
        engine.rig.stepAzimuth(1);
        for(let i=0;i<5;i++){
          await new Promise(resolve=>requestAnimationFrame(resolve));
          const {center,hull}=engine.projectDenVirtualHousing(id);
          const outline=el.querySelector('.ds-virtual-housing-outline');
          if(!outline?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) || !outline.getTotalLength())
            throw new Error('Keyboard focus lost its projected housing outline');
          const stage=el.getBoundingClientRect(),outlineMatrix=outline.getScreenCTM();
          const outlineLength=outline.getTotalLength();
          const outlineUnder=outline.previousElementSibling;
          const outlineHalfWidth=parseFloat(getComputedStyle(outlineUnder).strokeWidth)/2;
          const outlinePoints=Array.from({length:Math.ceil(outlineLength*2)},(_,i)=>{
            const p=outline.getPointAtLength(i/2).matrixTransform(outlineMatrix);
            return {x:p.x-stage.left,y:p.y-stage.top};
          });
          const rays=[...el.querySelectorAll('.ds-vf-spoke')].map(line=>{
            const zone=line.closest('[data-zone]'),hit=zone.querySelector('[data-ray]');
            for(const axis of ['x1','y1','x2','y2']){
              if(line.getAttribute(axis)!==hit.getAttribute(axis))throw new Error('Detached '+zone.dataset.zone+' hit target');
            }
            const transform=line.getScreenCTM();
            const start=new DOMPoint(line.x1.baseVal.value,line.y1.baseVal.value).matrixTransform(transform);
            const x=start.x-stage.left,y=start.y-stage.top;
            const hullGap=Math.min(...hull.map((a,k)=>{
              const b=hull[(k+1)%hull.length],dx=b.x-a.x,dy=b.y-a.y;
              const t=Math.max(0,Math.min(1,((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy||1)));
              return Math.hypot(x-a.x-t*dx,y-a.y-t*dy);
            }));
            const end=new DOMPoint(line.x2.baseVal.value,line.y2.baseVal.value).matrixTransform(transform);
            const dx=end.x-start.x,dy=end.y-start.y,length=Math.hypot(dx,dy);
            const bearingError=Math.abs((x-center.x)*dy-(y-center.y)*dx)/length;
            const outlineDistance=Math.min(...outlinePoints.map(point=>Math.hypot(x-point.x,y-point.y)));
            const rayHalfWidth=parseFloat(getComputedStyle(zone.querySelector('.ds-vf-spoke-under')).strokeWidth)/2;
            return {zone:zone.dataset.zone,hullGap,clearGap:outlineDistance-outlineHalfWidth-rayHalfWidth,bearingError,length};
          });
          result.push({x:center.x,y:center.y,rays});
        }
      }
      return result;
    },id);
    assert.ok(samples.some(p=>Math.hypot(p.x-samples[0].x,p.y-samples[0].y)>5),'the projected socket moved');
    for(const sample of samples){
      assert.equal(sample.rays.length,6,'each room-facing bearing has a visible ray');
      for(const ray of sample.rays){
        assert.ok(ray.hullGap>=13.9&&ray.hullGap<=16,'registered 14px offset: '+JSON.stringify(ray));
        assert.ok(ray.clearGap>=5,'ink clears the hover outline: '+JSON.stringify(ray));
        assert.ok(ray.bearingError<.1&&ray.length>=16.9,'room-facing line retains its bearing and Off grip: '+JSON.stringify(ray));
      }
    }
  },{width:390,height:844,scene:true});
});

test('mounted Virtual scan on a phone-sized local room',async t=>{
  await withDen('den-virtual-scan-pointer',async({page,tray,replay})=>{
    const id='victoria-den-mount-04-virtual-fixture',commands=replay.commands.length;
    await tray.getByRole('button',{name:'Close controls'}).click();
    await page.getByRole('button',{name:'Virtual',exact:true}).click();
    const scan=page.locator('[data-virtual-fixture="'+id+'"]');
    const hub=scan.locator('[data-den-scan-device]'),panel=scan.locator('[data-virtual-panel]');
    const rays=scan.locator('line[data-ray]');
    const outlineStyles=()=>scan.locator('.ds-virtual-housing-outline').evaluateAll(nodes=>nodes
      .filter(node=>node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&node.getTotalLength()>0)
      .map(node=>({state:node.closest('[data-state]').dataset.state,width:getComputedStyle(node).strokeWidth})));
    const outlineShown=async()=>(await outlineStyles()).length>0;
    await t.test('selection leaves the room clear until a pointer or keyboard engages the socket',async()=>{
      const projectedHousing=()=>hub.evaluate(el=>{
        const id=el.closest('[data-virtual-fixture]').dataset.virtualFixture;
        return window.__APT_ENGINE.projectDenVirtualHousing(id).hull;
      });
      assert.equal(await panel.count(),0);
      const unselectedHousing=await projectedHousing();
      await hub.hover();await rays.first().waitFor();
      assert.deepEqual(await outlineStyles(),[{state:'hover',width:'1.5px'}],'one small ring follows an unselected housing');
      assert.equal(await panel.count(),0,'hover does not select a fixture');
      assert.deepEqual(await projectedHousing(),unselectedHousing,'the native housing retains its registered silhouette');
      const clearPoint=await emptyRoomPoint(page);
      await page.mouse.move(clearPoint.x,clearPoint.y);await rays.first().waitFor({state:'detached'});
      // The library opens the initial editor through this same selection path.
      await hub.evaluate(button=>button.click());await panel.waitFor();
      assert.equal(await rays.count(),0);
      assert.equal(await outlineShown(),false,'selecting from elsewhere does not leave a hover outline');
      await hub.hover();await rays.first().waitFor();
      assert.equal(await rays.count(),6);
      assert.equal(await outlineShown(),true,'hover traces the actual housing');
      await page.keyboard.press('Escape');
      await rays.first().waitFor({state:'detached'});
      await panel.hover();await hub.hover();await rays.first().waitFor();
      await panel.hover();await rays.first().waitFor({state:'detached'});
      assert.ok(await panel.isVisible(),'leaving the rays preserves the selected editor');
      assert.equal(await outlineShown(),false,'leaving the fixture clears the hover outline');
      const touch=await page.context().newCDPSession(page);
      async function tap(locator){
        const box=await locator.boundingBox();
        await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width/2,y:box.y+box.height/2}]});
        await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }
      try{
        await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
        await tap(hub);await rays.first().waitFor();
        assert.deepEqual(await outlineStyles(),[{state:'hover',width:'1.5px'}],'touch reveals the small ring');
        await tap(panel.locator('[data-value=ring]'));await rays.first().waitFor({state:'detached'});
        assert.ok(await panel.isVisible(),'a tap on Ring hides the touch handles and keeps the editor');
        await tap(hub);await rays.first().waitFor();
        const clear=await emptyRoomPoint(page);
        await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[clear]});
        await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await panel.waitFor({state:'detached'});await rays.first().waitFor({state:'detached'});
        assert.equal(await hub.getAttribute('aria-pressed'),'false');
        assert.equal(await outlineShown(),false,'tap outside clears the outline');
        await tap(hub);await panel.waitFor();
      }finally{
        await touch.send('Emulation.setTouchEmulationEnabled',{enabled:false});await touch.detach();
      }
      await hub.hover();await rays.first().waitFor();
      await page.getByRole('button',{name:'Controls',exact:true}).click();
      await tray.waitFor();await rays.first().waitFor({state:'detached'});
      await tray.getByRole('button',{name:'Close controls'}).click();await panel.waitFor();
      await hub.evaluate(button=>button.click());await panel.waitFor({state:'detached'});
    });
    await hub.focus();await hub.press('Enter');await panel.waitFor();
    assert.equal(await rays.count(),6,'keyboard selection exposes the six directions');
    assert.deepEqual(await outlineStyles(),[{state:'focus',width:'2px'}],'one stronger silhouette indicates keyboard focus');
    assert.equal(await hub.evaluate(el=>getComputedStyle(el).outlineStyle),'none','there is no second rectangular focus outline');
    await t.test('fixed editor and six independent line pulls',async()=>{
      const center=el=>{const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};};
      const outputs=()=>page.evaluate(key=>window.HomeDS.DenScanBus.get().fixtures.custom(key).outputs,id);
      const frame=await panel.boundingBox();
      for(const family of ['down','spot','ring']){
        await panel.locator('[data-value="'+family+'"]').click();
        assert.deepEqual(await panel.boundingBox(),frame,'stable '+family+' editor');
      }
      assert.ok((await hub.evaluate(center)).y>frame.y+frame.height);
      assert.equal(await rays.count(),0,'choosing Ring in the editor does not pin spatial handles');
      await hub.hover();
      // Read endpoints after the asynchronous room renderer has projected the
      // remounted Ring SVG and laid out its six on-screen controls.
      await page.waitForFunction(id=>{
        const tips=[...document.querySelectorAll('[data-virtual-fixture="'+id+'"] [data-zone] .ds-virtual-tip')];
        return tips.length===6&&tips.every(el=>{
          const r=el.getBoundingClientRect();
          return r.width>0&&r.height>0&&r.left+r.width/2>0&&r.top+r.height/2>0;
        });
      },id);
      for(let i=1;i<=6;i++){
        await hub.hover();await rays.first().waitFor();
        const ch='r'+i,previous=await outputs(),tip=await scan.locator('[data-zone="'+ch+'"][transform] .ds-virtual-tip').evaluate(center);
        const source=await hub.evaluate(center),length=Math.hypot(tip.x-source.x,tip.y-source.y);
        const sign=previous[ch].brightness>50?-1:1,dx=sign*21*(tip.x-source.x)/length,dy=sign*21*(tip.y-source.y)/length;
        const owner=await page.evaluate(({x,y})=>document.elementsFromPoint(x,y).slice(0,3).map(el=>[el.tagName,el.getAttribute('class'),el.closest('[data-virtual-fixture]')?.dataset.virtualFixture]),tip);
        await page.mouse.move(tip.x,tip.y,{steps:8});
        assert.equal(await rays.count(),6,'crossing the gap keeps '+ch+' available');
        assert.equal(await outlineShown(),true,'the hovered '+ch+' ray keeps the housing outlined');
        await page.mouse.down();
        await page.mouse.move(tip.x+dx,tip.y+dy,{steps:4});await page.mouse.up();
        const current=await outputs();
        assert.notEqual(current[ch].brightness,previous[ch].brightness,ch+' from '+JSON.stringify({tip,owner,source,actual:await scan.getAttribute('data-family')}));
        for(const other of Object.keys(previous))if(ch!==other)assert.deepEqual(current[other],previous[other]);
        assert.deepEqual(await panel.boundingBox(),frame,'panel restored after '+ch);
        await hub.focus();await hub.press('Control+z');assert.deepEqual(await outputs(),previous);
      }
      // After a lateral warmth pull the physical pointer can be well outside
      // the ink, even though the socket still owns pointer capture.
      await hub.hover();await rays.first().waitFor();
      const before=await outputs(),tip=await scan.locator('[data-zone=r1] .ds-virtual-tip').evaluate(center);
      const source=await hub.evaluate(center),dx=tip.x-source.x,dy=tip.y-source.y,length=Math.hypot(dx,dy);
      const landing=[1,-1].map(sign=>({x:tip.x-sign*dy*165/length,y:tip.y+sign*dx*165/length}))
        .find(p=>p.x>=4&&p.y>=4&&p.x<386&&p.y<840);
      assert.ok(landing,'perpendicular pull lands inside the room viewport');
      await page.mouse.move(tip.x,tip.y);await page.mouse.down();
      await page.mouse.move(landing.x,landing.y,{steps:6});await page.mouse.up();
      await rays.first().waitFor({state:'detached'});
      assert.notEqual((await outputs()).r1.kelvin,before.r1.kelvin);
      await hub.press('Control+z');assert.deepEqual(await outputs(),before);
    });
    await panel.getByRole('combobox').click();
    const firstOption=panel.getByRole('option').first();
    await firstOption.focus();await firstOption.press('End');
    await panel.getByRole('option',{name:'Sweep zones'}).press('Enter');
    assert.equal(await scan.getAttribute('data-technique'),'sweep');
    // Use the mounted editor to create the shallowest, most easily obscured handle.
    for(let i=0;i<6 && await scan.getAttribute('data-family')!=='r4';i++)await hub.press('ArrowRight');
    await hub.press('Home');
    await scan.locator('[data-zone="r4"][data-off=true]').waitFor();
    // The preceding keyboard edit creates the normal five-second receipt.
    // Measure the settled projection after that transient surface has closed.
    await scan.locator('[data-virtual-receipt]').waitFor({state:'hidden',timeout:9000});
    await scan.evaluate(async el=>{
      const mark=el.querySelector('[data-zone="r4"] .ds-virtual-tip');let previous,stable=0;
      for(let frame=0;frame<180 && stable<4;frame++){
        await new Promise(resolve=>requestAnimationFrame(resolve));
        const rect=mark.getBoundingClientRect(),pos=[rect.x,rect.y];
        stable=previous && Math.hypot(pos[0]-previous[0],pos[1]-previous[1])<.05?stable+1:0;
        previous=pos;
      }
    });
    const rect=el=>{const b=el.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2];};
    const tips=await scan.locator('.ds-virtual-tip').evaluateAll(nodes=>nodes.map(el=>{
      const b=el.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2];
    }));
    assert.equal(tips.length,6);
    for(const [x,y] of tips)assert.ok(x>0 && x<390 && y>0 && y<844,'every registered tip is visible');
    const [x,y]=tips[3],[cx,cy]=await hub.evaluate(rect);
    await page.mouse.move(x,y);
    await scan.getByText('Zone 4 · Off',{exact:true}).waitFor();
    const before=await scan.locator('.ds-virtual-contour').getAttribute('d');
    const camera=()=>page.evaluate(()=>[...window.__APT_ENGINE.camera.position.toArray(),...window.__APT_ENGINE.camera.quaternion.toArray()]);
    const startCamera=await camera(),length=Math.hypot(x-cx,y-cy);
    await page.mouse.down();await page.mouse.move(x+26*(x-cx)/length,y+26*(y-cy)/length,{steps:3});
    await scan.locator('[data-zone="r4"][data-off=false]').waitFor();
    assert.equal(await scan.locator('.ds-virtual-before').getAttribute('d'),before);
    assert.equal(await hub.evaluate(el=>getComputedStyle(el).outlineStyle),'none','the pointer stroke shows only the modeled contours');
    assert.deepEqual(await camera(),startCamera);
    await panel.waitFor({state:'hidden',timeout:3000});
    await page.mouse.up();await panel.waitFor();
    assert.equal(await scan.locator('.ds-virtual-before').getAttribute('d'),'');
    await panel.locator('[data-value=down]').click();
    await page.evaluate(()=>{
      const rig=window.__APT_ENGINE.rig,preview=rig.dragPreview.bind(rig);
      window.denTestOrbitMoves=[];
      rig.dragPreview=(dx,dy,w)=>{window.denTestOrbitMoves.push([dx,dy]);return preview(dx,dy,w);};
    });
    const [hx,hy]=await hub.evaluate(rect),sign=hx<195?1:-1;
    await page.mouse.move(hx,hy);await page.mouse.down();
    assert.deepEqual(await hub.evaluate(rect),[hx,hy],'a pressed socket keeps its registered screen position');
    for(const dx of [12,25,40])await page.mouse.move(hx+sign*dx,hy);
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(()=>window.denTestOrbitMoves),[12,25,40].map(dx=>[dx*sign,0]));
    assert.equal(replay.commands.length,commands);
    await t.test('simulated light keeps a textured triangle without vertex normals visible',async()=>{
      const samples=await page.evaluate(async()=>{
        const [THREE,points,cutaway]=await Promise.all([import('three'),import('/home-3d/pointcloud.js'),import('/home-3d/dollhouse-cutaway-material.js')]);
        const renderer=new THREE.WebGLRenderer(),target=new THREE.WebGLRenderTarget(8,8);
        const camera=new THREE.OrthographicCamera(-1,1,1,-1,.1,4),scene=new THREE.Scene();
        camera.position.z=1;
        const geometry=new THREE.PlaneGeometry(.8,.8);geometry.deleteAttribute('normal');
        const texture=new THREE.DataTexture(new Uint8Array([96,108,120,255]),1,1);texture.needsUpdate=true;
        const material=new THREE.MeshBasicMaterial({map:texture,toneMapped:false});
        const uniforms=THREE.UniformsUtils.clone({
          uDenCustom:{value:0},uDenSources:{value:Array.from({length:4},()=>new THREE.Vector4(0,0,0,0))},
          uDenAxes:{value:Array.from({length:32},()=>new THREE.Vector4(0,0,-1,0))},
          uDenTints:{value:Array.from({length:32},()=>new THREE.Color(1,1,1))}
        });
        material.onBeforeCompile=shader=>{
          cutaway.injectMeshCutaway(shader,cutaway.createCutawayUniforms());
          points.installCustomFixtureMeshLight(shader,uniforms);
        };
        uniforms.uDenSources.value[0].set(0,0,.65,1);uniforms.uDenAxes.value[6].w=.8;
        scene.add(new THREE.Mesh(geometry,material));renderer.setRenderTarget(target);
        function sample(flag){
          uniforms.uDenCustom.value=flag;renderer.render(scene,camera);
          const pixel=new Uint8Array(4);renderer.readRenderTargetPixels(target,4,4,1,1,pixel);
          return [...pixel].slice(0,3);
        }
        try{return {baseline:sample(0),lit:sample(1)};}
        finally{geometry.dispose();material.dispose();texture.dispose();target.dispose();renderer.dispose();}
      });
      assert.ok(samples.baseline.every(v=>v>0));
      assert.ok(samples.lit.every((v,i)=>v>samples.baseline[i]),JSON.stringify(samples));
    });
  },{width:390,height:844,scene:true});
});
