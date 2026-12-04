// Native EventSource consumes these local, revision-bound den-live-people-1 messages.
export async function installPeopleReplay(page,revision,endpoint) {
  let occupied=false, activity=null, stale=false, seq=0;
  await page.route('**'+endpoint,async route=>{
    const emitted=Date.now()/1000,captured=emitted-(stale?65:0);
    const tracks=occupied?[{track_id:'synthetic-person-01',state:'confirmed',xy_m:[0.65,0.35],sigma_m:0.14,
      ...(activity?{activity:{word:activity,at:captured,valid_for_s:8}}:{})}]:[];
    const event={schema:'den-live-people-1',home:'den',site:'victoria',content_revision:revision,service_run_id:'local-replay',
      camera_epoch:1,seq:++seq,transform_id:'authored-transform',emitted_ts:emitted,capture_ts:captured,
      mode:'rgb',camera:{status:'ok',source:'OAK-D Pro'},tracks,
      health:{occupancy:{effective:occupied?'on':'off',why:null},qwen:{state:occupied?'asking':'off'}}};
    await route.fulfill({contentType:'text/event-stream',headers:{'Cache-Control':'no-store'},
      body:'retry: 300\nevent: people\ndata: '+JSON.stringify(event)+'\n\n'});
  });
  return {set(next) {occupied=next.occupied===true; activity=next.activity||null; stale=next.stale===true;},
    count:()=>seq};
}
