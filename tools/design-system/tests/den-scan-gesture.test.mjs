import test from 'node:test';
import assert from 'node:assert/strict';
import {withDen} from '../tray-proof/app-shell.mjs';
import {previewFixtureDrag} from '../tray-proof/fixture-gesture.mjs';

test('cancel settles the ring with its surface light and crossfades in reduced motion',async()=>{
  await withDen('den-scan-return-motion',async({page,tray,replay})=>{
    const {fixture,slider,ring}=await inspectThirdSocket(page,tray);
    await slider.focus();
    for(const [reduced,slow] of [[false,false],[true,false],[false,true]]){
      await page.emulateMedia({reducedMotion:reduced?'reduce':'no-preference'});
      // Closing the drawer and measuring the inference graph can independently refit the room.
      // Compare the return with the same camera fit the owner sees under the graph.
      const baseline=await ring.evaluate(async el=>{
        const deadline=performance.now()+8000;
        let previous='',since=0,stable=0;
        while(performance.now()<deadline){
          const now=await new Promise(requestAnimationFrame);
          const engine=window.__APT_ENGINE,{camera,renderer,rig}=engine;
          const {x,y,width,height}=renderer.domElement.getBoundingClientRect();
          const rail=el.closest('[data-den-design="on"]')?.querySelector('[data-apt-view-inset="top"]')?.getBoundingClientRect();
          const topInset=engine.viewInsets().top;
          const ringWidth=el.getBBox().width;
          const matrix=[...camera.projectionMatrix.elements,...camera.matrixWorld.elements].map(value=>value.toFixed(6));
          const ready=rail?.width>0 && rail.height>0 && topInset>0 && !rig.isTweening() &&
            ringWidth>0 && width>0 && height>0 && Math.abs(camera.aspect-width/height)<.01;
          const key=ready?[ringWidth,x,y,width,height,topInset,...matrix].join(','):'';
          if(!key || key!==previous){previous=key;since=now;stable=0;continue;}
          if(++stable>=4 && now-since>=120)return {ringWidth,topInset};
        }
        throw Error('The focused scan ring did not settle into one projection');
      });
      const {ringWidth:start}=baseline;
      await page.keyboard.down('PageUp');await page.keyboard.down('PageUp');
      await fixture.getByText('40 → 60%').waitFor();
      await page.waitForFunction(()=>Math.abs(window.__APT_ENGINE.pointsMaterial.uniforms.uDenBulbs.value[2].w-.60*.85*2.4)<.001);
      const high=await ring.evaluate(el=>el.getBBox().width);
      assert.ok(high>start*1.2,JSON.stringify({high,start,reduced}));
      // Drive the real return frames from the browser's native Escape input.
      // Keep animation timestamps independent of runner compositor throughput.
      await page.evaluate(slow=>{
        window.__scanReturnSamples=[];
        const el=document.querySelector('[data-scan-id="victoria-den-mount-03"]');
        window.addEventListener('keydown',()=>{
          const nativeFrame=window.requestAnimationFrame,nativeCancel=window.cancelAnimationFrame;
          const nowDescriptor=Object.getOwnPropertyDescriptor(performance,'now');
          const realNow=performance.now.bind(performance),began=realNow();
          const steps=slow?[0,240,740,1240,1740]:[0,32,80,140,240,350,600,1000,1350];
          const pending=new Map();
          let ticket=0,step=0,time=began;
          Object.defineProperty(performance,'now',{configurable:true,value:()=>time});
          window.requestAnimationFrame=callback=>{const id=--ticket;pending.set(id,callback);return id;};
          window.cancelAnimationFrame=id=>{if(id<0)pending.delete(id);else nativeCancel.call(window,id);};
          const tick=()=>{
            time=began+steps[step++];
            const batch=[...pending.keys()];
            for(const id of batch){
              const callback=pending.get(id);
              if(!callback)continue;
              pending.delete(id);callback(time);
            }
            if(step<steps.length){nativeFrame.call(window,tick);return;}
            setTimeout(()=>{
              if(nowDescriptor)Object.defineProperty(performance,'now',nowDescriptor);
              else delete performance.now;
              window.requestAnimationFrame=nativeFrame;
              const forwarded=new Map();
              for(const [id,callback] of pending){
                forwarded.set(id,nativeFrame.call(window,time=>{forwarded.delete(id);callback(time);}));
              }
              window.cancelAnimationFrame=id=>{
                const forwardedId=forwarded.get(id);
                if(id>=0 || forwardedId!==undefined)nativeCancel.call(window,forwardedId??id);
                forwarded.delete(id);
              };
              window.__scanReturnDone=true;
            },Math.max(0,time-realNow()));
          };
          const sample=t=>{
            const ring=el.querySelector('.ds-scan-ring:not(.ds-scan-start) .over'),trail=el.querySelector('.ds-scan-trail');
            const engine=window.__APT_ENGINE,w=engine.pointsMaterial.uniforms.uDenBulbs.value[2].w;
            window.__scanReturnSamples.push({ms:t-began,width:ring.getBBox().width,level:w*100/(.85*2.4),
              topInset:engine.viewInsets().top,
              trail:getComputedStyle(trail).display!=='none',alpha:Number(el.querySelector('.ds-scan-ring:not(.ds-scan-start)').style.opacity)});
            if(t-began<1300)requestAnimationFrame(sample);
          };
          window.__scanReturnDone=false;requestAnimationFrame(sample);
          nativeFrame.call(window,tick);
        },{capture:true,once:true});
      },slow);
      await page.keyboard.press('Escape');await page.keyboard.up('PageUp');
      await page.waitForFunction(()=>window.__scanReturnDone);
      const frames=await page.evaluate(()=>window.__scanReturnSamples);
      if(slow){
        assert.ok(frames.some((f,i)=>i>0 && f.ms-frames[i-1].ms>=450),'the return receives a long frame interval');
        for(const [index,frame] of frames.entries()){
          assert.ok(frame.level>=40 && frame.level<=60 && frame.width>=start && frame.width<=high);
          if(index)assert.ok(frame.width<=frames[index-1].width && frame.level<=frames[index-1].level,
            'the returning ring and receiver progress together on sparse frames');
        }
      }
      if(reduced){
        assert.ok(frames.some(f=>f.trail && f.alpha<1));
      }else{
        assert.ok(frames.some(f=>f.width>start+1 && f.width<high-1 && f.level>40.1 && f.level<59.9));
        assert.ok(frames.every(f=>!f.trail));
      }
      assert.ok(Math.abs(frames.at(-1).width-start)<1 && Math.abs(frames.at(-1).level-40)<.1,
        JSON.stringify({reduced,slow,baseline,high,first:frames[0],last:frames.at(-1),frameCount:frames.length}));
      if(slow)console.log('Sparse-frame ring return '+JSON.stringify({start,high,samples:frames}));
      assert.equal(replay.commands.length,0);
    }
  },{width:1440,height:900,scene:true});
});

async function inspectThirdSocket(page,tray) {
  await tray.getByRole('button',{name:'Close controls'}).click();
  const fixture=page.locator('.ds-scan-fixture[data-scan-id="victoria-den-mount-03"]');
  const mark=fixture.locator('.ds-scan-mark');
  await mark.waitFor();
  // The drawer reclaims camera space. Wait until the socket's projection is
  // stationary so the synthetic pointer lands in the same place as the user.
  await mark.evaluate(async el=>{
    let previous='',stable=0;
    while(stable<5) {
      await new Promise(requestAnimationFrame);
      const box=el.getBoundingClientRect(),key=box.x+','+box.y;
      stable=previous===key && box.width>0 ?stable+1:0;previous=key;
    }
  });
  return {fixture,mark,slider:fixture.locator('input'),ring:fixture.locator('.ds-scan-ring:not(.ds-scan-start) .over')};
}

test('fine pointer hits the round bulb, and a held level excludes wheel zoom until release',async()=>{
  await withDen('den-scan-round-hit-and-wheel',async({page,tray,replay})=>{
    const {fixture,mark,slider,ring}=await inspectThirdSocket(page,tray);
    const box=await mark.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
    assert.deepEqual(await mark.evaluate(el=>{
      const b=el.getBoundingClientRect();
      return [[1,1],[b.width/2,b.height/2],[b.width-2,b.height/2]].map(([dx,dy])=>
        el.contains(document.elementFromPoint(b.x+dx,b.y+dy)));
    }),[false,true,true]);
    await page.mouse.move(x,y);
    await ring.waitFor();
    const top=await ring.evaluate(p=>({start:p.getPointAtLength(0).y,bound:p.getBBox().y,dir:
      p.getPointAtLength(1).x-p.getPointAtLength(0).x}));
    assert.ok(Math.abs(top.start-top.bound)<.02 && top.dir>0,'An arming sweep starts at the screen top and runs clockwise');
    const release=await previewFixtureDrag({page,slider,touch:false,level:60});
    assert.ok(await fixture.locator('.ds-scan-handle[data-caught=true] .over').isVisible());
    assert.equal(await fixture.locator('.ds-scan-handle .over').getAttribute('r'),'5');
    const zoom=()=>page.evaluate(()=>window.__APT_ENGINE.rig.zoomIndex());
    const heldZoom=await zoom();
    await page.mouse.wheel(0,-160);
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    assert.equal(await zoom(),heldZoom);
    assert.equal(replay.commands.length,0);
    await release();
    await fixture.getByText('Confirmed 60%').waitFor();
    assert.equal(replay.commands.length,1);
    await page.mouse.wheel(0,-160);
    await page.waitForFunction(last=>window.__APT_ENGINE.rig.zoomIndex()!==last,heldZoom);
  },{width:1440,height:900,scene:true});
});

test('phone holds at the finger, waits for travel to show a handle, and releases from its stable touch sample',async()=>{
  await withDen('den-scan-phone-contact',async({page,tray,replay})=>{
    const {fixture,mark,slider}=await inspectThirdSocket(page,tray);
    const box=await mark.boundingBox(),x=box.x+box.width/2+4,y=box.y+box.height/2;
    const session=await page.context().newCDPSession(page);
    const touch=(type,points)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:points});
    try {
      await session.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
      const contact=page.evaluate(()=>new Promise(resolve=>window.addEventListener('pointerdown',
        e=>resolve({x:e.clientX,y:e.clientY}),{once:true,capture:true})));
      await touch('touchStart',[{id:1,x,y}]);
      const finger=await contact;
      await page.waitForFunction(()=>document.querySelector('[data-scan-id="victoria-den-mount-03"]')?.hasAttribute('data-holding'));
      await page.waitForFunction(()=>document.querySelector('[data-scan-id="victoria-den-mount-03"]')?.dataset.gesture==='armed');
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const afterHold=await fixture.evaluate(el=>{
        const mark=el.querySelector('.ds-scan-mark').getBoundingClientRect();
        const glyph=el.querySelector('.ds-scan-glyph').getBoundingClientRect();
        const engine=window.__APT_ENGINE,canvas=engine.renderer.domElement;
        const model=engine.overlay.virtualFixturesReadback().fixtures.find(f=>f.mount_id===el.dataset.scanId);
        const pos=engine.overlay.virtualFixtureInteractionDescriptor(model.fixture_id).display_anchor_m;
        const socket=engine.apartmentRoot.position.clone().set(pos[0],pos[1],pos[2]-.12);
        const screen=engine.picking.projectToScreen(engine.apartmentRoot.localToWorld(socket));
        return {x:mark.x+mark.width/2,unscaledX:screen.x+el.parentElement.getBoundingClientRect().left,
          zoom:Number(canvas.style.scale),origin:canvas.style.transformOrigin,width:glyph.width,
          handle:getComputedStyle(el.querySelector('.ds-scan-handle')).display};
      });
      assert.ok(afterHold.zoom>=1.5 && afterHold.zoom<=2.6);
      assert.ok(Math.abs(afterHold.x-(finger.x+(afterHold.unscaledX-finger.x)*afterHold.zoom))<=1.5,JSON.stringify({x,finger,afterHold}));
      assert.equal(afterHold.width,9);
      assert.equal(afterHold.handle,'none');
      await touch('touchMove',[{id:1,x:x+11,y}]);
      await fixture.locator('.ds-scan-handle[data-caught=false]').waitFor({state:'visible'});
      const second=page.locator('.ds-scan-fixture[data-scan-id="victoria-den-mount-02"] .ds-scan-mark');
      const b=await second.boundingBox();
      if(b && b.x>0 && b.x+b.width<390 && b.y>0 && b.y+b.height<844) {
        await touch('touchStart',[{id:1,x:x+11,y},{id:2,x:b.x+b.width/2,y:b.y+b.height/2}]);
        assert.equal(await second.locator('..').getAttribute('data-gesture'),null);
      }
      await touch('touchCancel',[]);
      await page.waitForFunction(()=>window.__APT_ENGINE.renderer.domElement.style.scale==='');
      assert.equal(await slider.getAttribute('aria-valuenow'),'40');
      assert.equal(replay.commands.length,0);
    }finally{await session.detach();}
    const release=await previewFixtureDrag({page,slider,touch:true,level:60});
    assert.equal(replay.commands.length,0);
    await release();await fixture.getByText('Confirmed 60%').waitFor();
    assert.equal(replay.commands.length,1);
    assert.equal(replay.commands[0].value,60);
  },{width:390,height:844,scene:true});
});
