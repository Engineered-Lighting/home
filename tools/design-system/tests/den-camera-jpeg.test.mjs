import assert from 'node:assert/strict';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';

test('the owner player swaps decoded JPEGs atomically and expires held or repeated pictures',async()=>{
  await withDen('den-camera-jpeg-handoff',async({page,tray,replay})=>{
    const pictures=await page.evaluate(()=>{
      const canvas=document.createElement('canvas');
      canvas.width=640;canvas.height=360;
      return ['#627d48','#c28642','#467995'].map(color=>{
        const ctx=canvas.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,640,360);
        return canvas.toDataURL('image/jpeg').split(',')[1];
      });
    });
    const reads=[];
    let sequence=1,signedIn=true;
    const options={contentType:'application/json',headers:{'X-Home-Lab-Access':'read-only'}};
    await page.route('**/auth/status',route=>route.fulfill({json:signedIn?{authenticated:true,authorityTag:'d'.repeat(64)}:{authenticated:false}}));
    await page.route('**/api/perception-lab/v1/capabilities',route=>route.fulfill({...options,json:{
      site_id:'victoria',cameras:[{id:'den'}],live_videos:{},live_previews:{den:true}
    }}));
    await page.route('**/api/perception-lab/v1/cameras/den/preview',async route=>{
      reads.push([sequence,route.request().method(),route.request().headers()['x-home-lab-site']]);
      // This payload clears the transport's JPEG envelope check but fails the native decoder.
      const jpeg=sequence===3?'/9gAAAD/2Q==':pictures[sequence===4?2:(sequence-1)%3];
      await route.fulfill({...options,json:{site_id:'victoria',camera_id:'den',version:1,sequence,
        width:640,height:360,content_type:'image/jpeg',recorded:false,timestamp_semantics:'decode_receipt_only',
        decoded_age_seconds:.05,jpeg_base64:jpeg}});
    });
    await page.evaluate(()=>{
      const owned=new Set(),create=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);
      const decode=HTMLImageElement.prototype.decode;
      const control=window.jpegTest={delay:false,blocked:false,failed:0,revoked:[],blankFrames:0,watch:false};
      URL.createObjectURL=value=>{const url=create(value);if(value?.type==='image/jpeg')owned.add(url);return url;};
      URL.revokeObjectURL=url=>{
        if(owned.has(url))control.revoked.push([url,document.querySelector('.ds-den-camera-frame img')?.src]);
        revoke(url);
      };
      HTMLImageElement.prototype.decode=async function(){
        if(!owned.has(this.src))return decode.call(this);
        try{await decode.call(this);}catch(error){control.failed++;throw error;}
        if(control.delay){control.blocked=true;await new Promise(resolve=>{control.resume=resolve;});}
      };
      function check(){
        if(control.watch&&!document.querySelector('.ds-den-camera-frame img')?.naturalWidth)control.blankFrames++;
        requestAnimationFrame(check);
      }
      requestAnimationFrame(check);
    });
    await tray.getByRole('button',{name:/^Den camera/}).click();
    const frame=tray.locator('.ds-den-camera-frame'),image=frame.locator('img');
    await page.waitForFunction(()=>document.querySelector('.ds-den-camera-frame img')?.naturalWidth===640);
    const old=await image.getAttribute('src');
    await page.evaluate(()=>{window.jpegTest.watch=true;window.jpegTest.delay=true;});
    sequence=2;
    await page.waitForFunction(()=>window.jpegTest.blocked);
    assert.equal(await image.getAttribute('src'),old);
    await page.waitForTimeout(210);
    assert.equal(await image.getAttribute('src'),old);
    await page.evaluate(()=>{window.jpegTest.delay=false;window.jpegTest.resume();});
    await page.waitForFunction(previous=>{const img=document.querySelector('.ds-den-camera-frame img');
      return img?.naturalWidth===640 && img.src!==previous;},old);
    const updated=await image.getAttribute('src');
    const swap=await page.evaluate(()=>{window.jpegTest.watch=false;return {blanks:window.jpegTest.blankFrames,revoked:window.jpegTest.revoked};});
    assert.equal(swap.blanks,0,'the mounted camera stays visible during replacement decode');
    assert.deepEqual(swap.revoked.find(([url])=>url===old),[old,updated]);
    sequence=3;
    await page.waitForFunction(()=>window.jpegTest.failed>0);
    assert.equal(await image.getAttribute('src'),updated);
    await tray.getByText(/^Buffering · \d+ s ago$/).first().waitFor();
    const unavailable=tray.getByText(/^No picture since \d\d:\d\d$/);
    await unavailable.waitFor();assert.equal(await image.count(),0);
    sequence=4;
    await image.waitFor({state:'visible'});assert.notEqual(await image.getAttribute('src'),updated);
    await tray.getByText(/^Buffering · \d+ s ago$/).first().waitFor();
    await unavailable.waitFor();await page.waitForTimeout(1250);
    assert.equal(await image.count(),0);assert.ok(reads.filter(([id])=>id===4).length>=4);
    sequence=5;await image.waitFor({state:'visible'});
    await page.evaluate(()=>{window.jpegTest.delay=true;window.jpegTest.blocked=false;});
    sequence=6;await page.waitForFunction(()=>window.jpegTest.blocked);
    signedIn=false;await page.evaluate(()=>window.HomeCameraQuery.validateAuthority());
    await frame.waitFor({state:'detached'});
    await page.evaluate(()=>{window.jpegTest.delay=false;window.jpegTest.resume();});
    const count=reads.length;await page.waitForTimeout(1400);
    assert.equal(reads.length,count);assert.equal(await image.count(),0,'a late decode cannot restore a signed-out image');
    assert.ok(reads.every(([,method,site])=>method==='GET' && site==='victoria'));assert.equal(replay.commands.length,0);
  },{width:1440,height:900,scene:true});
});
