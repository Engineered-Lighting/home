import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {withDen} from '../tray-proof/app-shell.mjs';

// A 96×64 synthetic canvas with one moving square, recorded as AVC. These are
// real MSE init/media segments: the mounted native video must actually decode them.
const bytes=await readFile(new URL('../../fixtures/den-camera-square.mp4',import.meta.url));
const segments=[];
let init;
for(let offset=0;offset<bytes.length;){
  const length=bytes.readUInt32BE(offset);
  const type=bytes.toString('ascii',offset+4,offset+8);
  assert.ok(length>=8 && length<=bytes.length-offset);
  if(type==='moof'){
    init??=bytes.subarray(0,offset).toString('base64');
    segments.push({offset});
  }
  if(type==='mdat')segments.at(-1).data=bytes.subarray(segments.at(-1).offset,offset+length).toString('base64');
  offset+=length;
}
assert.ok(init && segments.length>=8);
const avc=bytes.indexOf('avcC');
assert.ok(avc>0);
const mime='video/mp4; codecs="avc1.'+bytes.subarray(avc+5,avc+8).toString('hex')+'"';
const readOnly={contentType:'application/json',headers:{'X-Home-Lab-Access':'read-only'}};

test('a connected MP4 player needs advancing video to keep a picture current',async()=>{
  await withDen('den-camera-fragment-progress',async({page,tray,replay})=>{
    let phase='start',kind='empty',sequence=0,nextSegment=0,polls=0,generation='1'.repeat(32);
    const commands=[];
    await page.route('**/auth/status',route=>route.fulfill({json:{authenticated:true,authorityTag:'d'.repeat(64)}}));
    await page.route('**/api/perception-lab/v1/capabilities',route=>route.fulfill({...readOnly,json:{
      site_id:'victoria',cameras:[{id:'den'}],live_previews:{},live_videos:{den:true}
    }}));
    await page.route('**/api/perception-lab/v1/cameras/den/video*',async route=>{
      const request=route.request();
      commands.push([request.method(),request.headers()['x-home-lab-site']]);
      const initial=!new URL(request.url()).searchParams.has('after_sequence');
      let fragments=[];
      if(initial){
        // Reopening a frozen stream can return its cached bootstrap sequence.
        // Replaying the same generation and tail must not rejuvenate the image.
        sequence=3;
        fragments=segments.slice(0,3).map((s,i)=>({sequence:i+1,data_base64:s.data}));
      }else if(phase==='recover' && nextSegment<segments.length){
        fragments=[{sequence:++sequence,data_base64:segments[nextSegment++].data}];
      }else if(phase==='stall'){
        polls++;
        if(kind==='same timestamps')fragments=[{sequence:++sequence,data_base64:segments[2].data}];
      }
      await route.fulfill({...readOnly,json:{version:1,site_id:'victoria',camera_id:'den',recorded:false,
        codec_mime:mime,generation,reset:initial,init_base64:initial?init:null,fragments,
        timestamp_semantics:'remux_receipt_only',exposure_timing:'unverified',receipt_age_seconds:.05}});
    });
    const row=tray.getByRole('button',{name:/^Den camera/});
    const frame=tray.locator('.ds-den-camera-frame');
    const video=frame.locator('video');
    for(const fault of ['empty','same timestamps']){
      kind=fault;phase='start';polls=0;nextSegment=4;generation=(fault==='empty'?'1':'2').repeat(32);
      await row.click();
      await video.waitFor({state:'visible'});
      await page.waitForFunction(()=>{const v=document.querySelector('.ds-den-camera-frame video');
        return v?.videoWidth===96 && v.videoHeight===64 && v.currentTime>.05;});
      phase='stall';
      await tray.getByText(/^Buffering · \d+ s ago$/).first().waitFor();
      await tray.getByText(/^No picture since \d\d:\d\d$/).waitFor();
      await video.waitFor({state:'hidden'});assert.ok(polls>=6);
      if(kind==='empty'){
        await page.waitForTimeout(1600);
        assert.equal(await video.isVisible(),false,'a stale bootstrap after transport expiry must stay hidden');
        generation='3'.repeat(32);
      }
      phase='recover';
      await video.waitFor({state:'visible',timeout:16000});
      await page.waitForFunction(()=>{const v=document.querySelector('.ds-den-camera-frame video');return v && v.currentTime>1.6;});
      await tray.getByRole('button',{name:'Controls, back'}).click();
    }
    assert.ok(commands.length>15 && commands.every(([method,site])=>method==='GET' && site==='victoria'));
    assert.equal(replay.commands.length,0);
  },{width:1440,height:900,scene:true});
});
