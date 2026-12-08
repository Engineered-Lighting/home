import assert from 'node:assert/strict';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';

test('the Den camera reads only on demand, separates exact analysis, retains confirmed time, and recovers in place',async()=>{
  await withDen('den-camera-source-demand',async({page,tray,replay})=>{
    const jpeg=await page.evaluate(()=>{
      const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    const media=[];let failing=false;
    let releaseAuth;
    const authority=new Promise(resolve=>{releaseAuth=resolve;});
    let signedIn=true;
    await page.route('**/auth/status',async route=>{
      await authority;return route.fulfill({json:signedIn?{authenticated:true,authorityTag:'c'.repeat(64)}:{authenticated:false}});
    });
    const options={contentType:'application/json',headers:{'X-Home-Lab-Access':'read-only'}};
    await page.route('**/api/perception-lab/v1/capabilities',route=>route.fulfill({...options,json:{
      site_id:'victoria',cameras:[{id:'den'}],live_previews:{den:true},live_videos:{}
    }}));
    await page.route('**/api/perception-lab/v1/cameras/den/preview',async route=>{
      const request=route.request();media.push([request.method(),request.headers()['x-home-lab-site']]);
      await route.fulfill({...options,status:failing?503:200,json:failing?{error:{code:'camera_unavailable'}}:{
        site_id:'victoria',camera_id:'den',version:1,sequence:media.length,width:640,height:360,content_type:'image/jpeg',
        recorded:false,timestamp_semantics:'decode_receipt_only',decoded_age_seconds:0.1,jpeg_base64:jpeg
      }});
    });
    assert.equal(media.length,0);
    const camera=tray.getByRole('button',{name:/^Den camera/});
    await camera.click();const group=tray.getByRole('group',{name:'Picture source'});
    const frame=tray.locator('.ds-den-camera-frame');
    await frame.getByText('Verifying access…').waitFor();assert.deepEqual(media,[]);
    assert.equal(await frame.locator('img,video').count(),0);
    releaseAuth();
    const action=tray.getByRole('button',{name:'Look through the camera',exact:true}).last();
    await action.waitFor();assert.equal(await frame.locator('img').evaluate(img=>img.naturalWidth),640);
    assert.deepEqual(media[0],['GET','victoria']);
    const noGrowth=async()=>{
      const requests=media.length;await new Promise(resolve=>setTimeout(resolve,1450));assert.equal(media.length,requests);
    };
    await group.getByRole('button',{name:'Analyzed',exact:true}).click();await frame.getByText('No analysis yet').waitFor();
    assert.equal(await frame.locator('img').count(),0);await noGrowth();
    await group.getByRole('button',{name:'Live',exact:true}).click();await action.waitFor();
    const coordinates=()=>page.evaluate(()=>window.__APT_ENGINE.camera.position.toArray());
    const before=await coordinates();
    const originalWidth=await page.evaluate(()=>window.__APT_ENGINE.renderer.domElement.clientWidth);
    await action.click();const view=page.getByRole('region',{name:'OAK-D Pro camera view'});
    await view.getByRole('img',{name:'Live picture from the OAK-D Pro'}).waitFor();
    assert.equal(await page.evaluate(()=>window.HomeCameraQuery.validateAuthority()),true);
    assert.equal(await page.evaluate(()=>window.__APT_ENGINE.rig.inCameraPose()),false);
    assert.deepEqual(await coordinates(),before);
    // Let the first focus attempt encounter the inert drawer. Restoring focus
    // when it clears must not wait behind another potentially slow room frame.
    const drawer=page.locator('.ds-den-tray');
    await drawer.evaluate(el=>{el.inert=true;});
    const pictureSelector='.ds-den-tray[data-open=true] .ds-den-camera-content > .ds-button';
    const pictureAction=page.locator(pictureSelector);
    await page.evaluate(selector=>{
      const closest=Element.prototype.closest;
      Element.prototype.closest=function(query) {
        const ancestor=closest.call(this,query);
        if(query==='[hidden],[inert]' && ancestor?.inert && this.matches(selector)) {
          const gate={held:document.activeElement!==this && this.getClientRects().length>0,focusBeforeFrame:null};
          window.__denCameraFocusGate=gate;
          let painted=false;
          requestAnimationFrame(()=>{painted=true;});
          function recordFocus(event) {
            if(event.target!==document.activeElement || !event.target.matches(selector))return;
            gate.focusBeforeFrame=!painted;
            document.removeEventListener('focusin',recordFocus);
          }
          document.addEventListener('focusin',recordFocus);
          Element.prototype.closest=closest;
          queueMicrotask(()=>{ancestor.inert=false;});
        }
        return ancestor;
      };
    },pictureSelector);
    await Promise.all([
      page.waitForFunction(()=>window.__denCameraFocusGate),
      page.getByRole('button',{name:'Return to room'}).click(),
    ]);
    const gate=await page.waitForFunction(()=>{
      const result=window.__denCameraFocusGate;
      return result.focusBeforeFrame===null?false:result;
    });
    const {held,focusBeforeFrame}=await gate.jsonValue();
    assert.equal(held,true,'the picture was ready before the drawer could accept focus');
    assert.equal(focusBeforeFrame,true,'the picture action receives native focus before the next room frame');
    assert.deepEqual(await coordinates(),before);
    await page.waitForFunction(width=>window.__APT_ENGINE.renderer.domElement.clientWidth===width,originalWidth);
    const settled=await page.evaluate(async()=>{
      const samples=[];for(let n=0;n<4;n++){await new Promise(requestAnimationFrame);samples.push(window.__APT_ENGINE.camera.position.toArray());}return samples;
    });
    for(const point of settled)assert.deepEqual(point,before);
    await action.click();await view.getByRole('img',{name:'Live picture from the OAK-D Pro'}).waitFor();
    failing=true;await view.locator('.ds-den-camera-view-status').getByText('Video unavailable',{exact:true}).waitFor();
    assert.equal(await view.getByRole('img').count(),0);
    await page.getByRole('button',{name:'Return to room'}).click();
    await frame.getByText(/^No picture since \d\d:\d\d$/).waitFor();
    await page.waitForFunction(()=>document.activeElement?.matches('.ds-den-camera-content .ds-segment-option[aria-pressed=true]'));
    assert.equal(await action.count(),0);
    await tray.getByRole('button',{name:'Controls, back'}).click();await noGrowth();
    failing=false;await camera.click();await action.waitFor();
    await action.click();const image=view.getByRole('img',{name:'Live picture from the OAK-D Pro'});await image.waitFor();
    const area=await image.boundingBox(),x=area.x+area.width/2,y=area.y+area.height/2;
    const touch=await page.context().newCDPSession(page);
    await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    const step=(type,point)=>touch.send('Input.dispatchTouchEvent',{type,touchPoints:point?[{id:1,x:point[0],y:point[1]}]:[]});
    await step('touchStart',[x,y]);await step('touchMove',[x+35,y+2]);await step('touchEnd');
    assert.ok(await view.isVisible(),'horizontal swipe remains in camera');
    await step('touchStart',[x,y]);await step('touchMove',[x,y+35]);await step('touchMove',[x,y+86]);await step('touchEnd');
    await view.waitFor({state:'detached'});await action.waitFor();await touch.detach();
    // Revocation still retires a pending return and every decoded picture.
    await action.click();await image.waitFor();
    await drawer.evaluate(el=>{el.inert=true;});
    await page.getByRole('button',{name:'Return to room'}).click();await pictureAction.waitFor();
    signedIn=false;await page.evaluate(()=>window.HomeCameraQuery.validateAuthority());
    await frame.waitFor({state:'detached'});
    await drawer.evaluate(el=>{el.inert=false;});await noGrowth();
    assert.equal(await action.count(),0);
    assert.ok(media.every(([method,site])=>method==='GET' && site==='victoria'));
    assert.equal(replay.commands.length,0);
  },{width:1440,height:900,scene:true});
});
