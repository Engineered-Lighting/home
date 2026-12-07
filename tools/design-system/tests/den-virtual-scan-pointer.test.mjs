import test from 'node:test';
import assert from 'node:assert/strict';
import {withDen} from '../tray-proof/app-shell.mjs';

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

test('mounted Virtual scan on a phone-sized local room',async t=>{
  await withDen('den-virtual-scan-pointer',async({page,tray,replay})=>{
    const id='victoria-den-mount-04-virtual-fixture',commands=replay.commands.length;
    await tray.getByRole('button',{name:'Close controls'}).click();
    await page.getByRole('button',{name:'Virtual',exact:true}).click();
    const scan=page.locator('[data-virtual-fixture="'+id+'"]');
    const hub=scan.locator('[data-den-scan-device]'),panel=scan.locator('[data-virtual-panel]');
    await hub.focus();await hub.press('Enter');await panel.waitFor();
    assert.equal(await hub.evaluate(el=>getComputedStyle(el).outlineStyle),'solid','keyboard focus is visible on the socket');
    await t.test('fixed editor and six independent line pulls',async()=>{
      const center=el=>{const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};};
      const outputs=()=>page.evaluate(key=>window.HomeDS.DenScanBus.get().fixtures.custom(key).outputs,id);
      const frame=await panel.boundingBox();
      for(const family of ['down','spot','ring']){
        await panel.locator('[data-value="'+family+'"]').click();
        assert.deepEqual(await panel.boundingBox(),frame,'stable '+family+' editor');
      }
      assert.ok((await hub.evaluate(center)).y>frame.y+frame.height);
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
        const ch='r'+i,previous=await outputs(),tip=await scan.locator('[data-zone="'+ch+'"][transform] .ds-virtual-tip').evaluate(center);
        const source=await hub.evaluate(center),length=Math.hypot(tip.x-source.x,tip.y-source.y);
        const sign=previous[ch].brightness>50?-1:1,dx=sign*21*(tip.x-source.x)/length,dy=sign*21*(tip.y-source.y)/length;
        const owner=await page.evaluate(({x,y})=>document.elementsFromPoint(x,y).slice(0,3).map(el=>[el.tagName,el.getAttribute('class'),el.closest('[data-virtual-fixture]')?.dataset.virtualFixture]),tip);
        await page.mouse.move(tip.x,tip.y);await page.mouse.down();
        await page.mouse.move(tip.x+dx,tip.y+dy,{steps:4});await page.mouse.up();
        const current=await outputs();
        assert.notEqual(current[ch].brightness,previous[ch].brightness,ch+' from '+JSON.stringify({tip,owner,source,actual:await scan.getAttribute('data-family')}));
        for(const other of Object.keys(previous))if(ch!==other)assert.deepEqual(current[other],previous[other]);
        assert.deepEqual(await panel.boundingBox(),frame,'panel restored after '+ch);
        await hub.focus();await hub.press('Control+z');assert.deepEqual(await outputs(),previous);
      }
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
