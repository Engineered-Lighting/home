/* Demand-driven owner camera viewing, independent of Lab recordings. Raw video
 * has receipt timing only and never receives an analyzed-frame pose overlay.
 * This module uses the incumbent authenticated Lab read transport exclusively. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;
  else if(!root.HomeApartmentCameraSource)root.HomeApartmentCameraSource=api;})(typeof window!=='undefined'?window:globalThis,function(){
  'use strict';
  const copy=x=>x==null?x:JSON.parse(JSON.stringify(x)),finite=x=>typeof x==='number'&&Number.isFinite(x),
    fail=code=>{throw Object.assign(Error(code),{code});},B64=/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
  const LIMITS=Object.freeze({jpegBytes:262144,initBytes:262144,fragmentBytes:2097152,contextBytes:32768,requestMs:4000});
  const VIDEO_CONNECT_DELAYS=[250,500,750,1000,1250];
  const INITIAL_READ_RETRY_DELAYS=[250,500];
  const CURSOR_RETRY_DELAYS=[250,500,1000];
  const BUSY_RETRY_DELAYS=[250,500,1000,2000,4000];
  const PACED_DETAILS_MS=4000;
  const retryAfterPressure=Symbol('retry after room connection pressure');
  const pressuredOwners=new WeakMap();
  function isDenCameraConnectionPressured(env=globalThis){return pressuredOwners.has(env);}
  function setConnectionPressure(env,owner,waiting){
    const previous=pressuredOwners.get(env);
    if(!previous&&!waiting)return;
    const owners=previous||new Set(),wasWaiting=owners.size>0;
    if(waiting)owners.add(owner);else owners.delete(owner);
    if(owners.size)pressuredOwners.set(env,owners);else pressuredOwners.delete(env);
    if(wasWaiting!==(owners.size>0))env.dispatchEvent?.(new (env.CustomEvent||CustomEvent)(
      'home-den-camera-connection-pressure',{detail:{waiting:owners.size>0}}));
    return !wasWaiting&&owners.size>0;
  }
  const SLOW_FRAGMENT_MS=1200;
  // The Den muxer emits one AVC track with one independently decodable GOP per
  // moof/mdat. Only inspect this small header on a skip. Other mux layouts take
  // the ordinary full initialization path through the browser.
  function gopHeader(bytes){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),word=i=>view.getUint32(i);
    const typeAt=i=>String.fromCharCode(...bytes.subarray(i+4,i+8));
    const moof=word(0);
    if(moof<8||moof>8192||moof>bytes.length||typeAt(0)!=='moof')return null;
    function child(start,end,type){
      let found=0;
      for(let i=start;i<end;){
        const size=word(i);
        if(size<8||i+size>end)return 0;
        if(typeAt(i)===type){if(found)return 0;found=i;}
        i+=size;
      }
      return found;
    }
    const traf=child(8,moof,'traf');
    if(!traf)return null;
    const box=type=>child(traf+8,traf+word(traf),type);
    const tfhd=box('tfhd'),tfdt=box('tfdt'),trun=box('trun');
    if(!tfhd||!tfdt||!trun||word(tfhd)<16||word(tfdt)<16||word(trun)<24)return null;
    const version=word(tfdt+8);
    if(version!==0&&(version!==0x1000000||word(tfdt)<20))return null;
    const time=version?word(tfdt+12)*4294967296+word(tfdt+16):word(tfdt+12);
    return {word,typeAt,moof,tfhd,trun,time,track:word(tfhd+12)};
  }
  function independentForwardGop(previous,current){
    try{
      const before=gopHeader(previous),head=gopHeader(current);
      if(!before||!head||before.track!==head.track||!Number.isSafeInteger(head.time)||head.time<=before.time)return false;
      const {word,typeAt,moof,tfhd,trun}=head,flags=word(trun+8);
      const defaultBaseIsMoof=0x020000,baseOffsetPresent=1,dataOffsetAndFirstFlags=5;
      const dependsOnMask=0x03000000,independentSample=0x02000000,nonSyncSample=0x00010000;
      if((word(tfhd+8)&(defaultBaseIsMoof|baseOffsetPresent))!==defaultBaseIsMoof
        ||(flags&dataOffsetAndFirstFlags)!==dataOffsetAndFirstFlags||!word(trun+12)
        ||word(trun+16)!==moof+8||(word(trun+20)&(dependsOnMask|nonSyncSample))!==independentSample
        ||word(moof)!==current.length-moof||typeAt(moof)!=='mdat')return false;
      // Read length-prefixed SPS/PPS/SEI/AUD up to the first VCL NAL. A non-IDR
      // slice, an unsupported prefix or an inconsistent first sample is not a jump point.
      const sampleSizePresent=0x200,sampleDurationPresent=0x100;
      if(!(flags&sampleSizePresent))return false;
      const sizeAt=trun+24+((flags&sampleDurationPresent)?4:0);
      if(sizeAt+4>trun+word(trun))return false;
      const end=moof+8+word(sizeAt);
      if(end>current.length)return false;
      for(let i=moof+8,n=0;i+5<=end&&n<16;n++){
        const size=word(i),nal=current[i+4],type=nal&31;
        if(!size||i+4+size>end||(nal&128))return false;
        if(type===5)return !!(nal&96);
        if(type!==6&&type!==7&&type!==8&&type!==9)return false;
        i+=4+size;
      }
    }catch(_){}
    return false;
  }
  function transientVideoRead(error){
    const status=error?.status||0,code=error?.code;
    return !status&&(code==='apartment_camera_read_timeout'||code==='lab_unavailable')
      ||status===504&&code==='lab_read_timeout'
      ||status===502&&(code==='lab_upstream_unavailable'||code==='lab_upstream_interrupted');
  }
  const exact=(value,keys)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k)),
    token=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(value),
    hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value),
    instant=value=>finite(value)&&value>=0&&value<=1e12,
    stable=value=>Array.isArray(value)?'['+value.map(stable).join(',')+']':value&&typeof value==='object'?
      '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stable(value[k])).join(',')+'}':JSON.stringify(value);
  const FACTS=Object.freeze({people_visible:['none','one','multiple','unclear'],subject_posture:['sitting','standing','lying','walking','unclear'],
    held_object:['book','phone','cup','none','other','unclear'],book_state:['open','closed','not_visible','unclear'],
    gaze_target:['book','phone','screen','tv','person','elsewhere','unclear'],typing_visible:['yes','no','unclear'],screen_facing_subject:['yes','no','not_visible'],
    activity_hypothesis:['reading','phone_use','computer_work','resting','transition','other','unclear'],change_vs_prior:['no_change','changed','unclear','no_prior']});
  const BASIS=['person_visible','no_person_visible','multiple_people_visible','subject_partly_out_of_frame','seated_posture','standing_posture',
    'lying_or_reclined','moving_between_frames','still_between_frames','book_in_hands','book_pages_open','book_closed','phone_in_hands',
    'phone_screen_toward_face','cup_in_hands','hands_on_keyboard','hands_on_mouse','hands_resting','head_down','head_toward_monitor_side','eyes_closed','low_light_or_blur'];
  const INVALID_REASONS=['finish_not_stop','response_unbound','reply_too_long','not_json','not_object','keys_mismatch',
    'value_out_of_vocabulary','basis_invalid','change_vs_prior_mismatch'];
  const RECEIPT_KEYS=['schema','result_schema','site_id','camera_id','session_id','request_id','frame_ids','media_ids','capture_epoch','window_start',
    'observed_at','generated_at','valid_until','original_valid_until','max_age_seconds','prompt_version','context_digest','body_sha256','response_sha256',
    'engine_epoch','artifact_sha256','status','invalid_reason','facts','prior_supplied','origin','evidence_roots','text_scope','available_at','first_received_at','fingerprint'];
  function checkStructured(value,siteId,cameraId){
    const need=condition=>{if(!condition)fail('apartment_camera_invalid_structured_context');};
    need(exact(value,['schema','version','site_id','camera_id','provider','scope','latest','freshness','qualification','physical_commands','server_time'])
      &&value.schema==='home-camera-structured-context-1'&&value.version===1&&value.site_id===siteId&&value.camera_id===cameraId
      &&value.qualification===null&&value.physical_commands===false&&['current','stale','invalid','missing'].includes(value.freshness));
    const p=value.provider,s=value.scope;
    need(exact(p,['state','pump_status','last_reason','outstanding','halted'])&&token(p.state)&&token(p.pump_status)
      &&(p.last_reason===null||token(p.last_reason))&&typeof p.outstanding==='boolean'&&typeof p.halted==='boolean'
      &&exact(s,['kind','perceiver_session_id','lab_session_id'])&&s.kind==='perceiver_daily'&&s.lab_session_id===null
      &&(s.perceiver_session_id===null||typeof s.perceiver_session_id==='string'&&/^[a-f0-9]{32}$/.test(s.perceiver_session_id))
      &&(instant(value.server_time)||value.server_time===null&&['invalid','missing'].includes(value.freshness)));
    if(value.latest===null){need(s.perceiver_session_id===null&&['missing','invalid'].includes(value.freshness));return value;}
    need(exact(value.latest,['metadata','receipt']));
    const m=value.latest.metadata,r=value.latest.receipt;
    need(exact(m,['reference','frames','sent_at','profile'])&&exact(m.reference,['request_id','session_id','site_id','body_sha256','prompt_version'])
      &&exact(m.profile,['engine_epoch'])&&exact(r,RECEIPT_KEYS)&&r.schema==='qwen-observation-1'&&r.result_schema==='lab-live-scene-1'
      &&r.site_id===siteId&&r.camera_id===cameraId&&r.session_id===s.perceiver_session_id&&hash(r.request_id)
      &&r.prompt_version==='lab-live-scene-prompt-1'&&r.origin==='same_camera_visual'&&r.text_scope==='digest_only_reply_not_retained'
      &&token(r.capture_epoch)&&token(r.engine_epoch)&&typeof r.prior_supplied==='boolean'&&['valid','invalid'].includes(r.status)
      &&['body_sha256','context_digest','artifact_sha256','fingerprint'].every(k=>hash(r[k]))&&(r.response_sha256===null||hash(r.response_sha256))
      &&m.reference.request_id===r.request_id&&m.reference.session_id===r.session_id&&m.reference.site_id===siteId
      &&m.reference.body_sha256===r.body_sha256&&m.reference.prompt_version===r.prompt_version&&m.profile.engine_epoch===r.engine_epoch);
    need(Array.isArray(m.frames)&&m.frames.length>=2&&m.frames.length<=4&&Array.isArray(r.frame_ids)&&Array.isArray(r.media_ids)
      &&Array.isArray(r.evidence_roots)&&r.frame_ids.length===m.frames.length&&r.media_ids.length===m.frames.length&&r.evidence_roots.length===m.frames.length
      &&new Set(r.frame_ids).size===m.frames.length&&new Set(r.media_ids).size===m.frames.length);
    need(m.frames.every((f,i)=>exact(f,['media_id','frame_id','capture_epoch','observed_at'])&&token(f.media_id)&&token(f.frame_id)&&f.capture_epoch===r.capture_epoch
      &&instant(f.observed_at)&&(i===0||f.observed_at>m.frames[i-1].observed_at)&&f.frame_id===r.frame_ids[i]&&f.media_id===r.media_ids[i]
      &&r.evidence_roots[i]==='media:'+f.media_id)&&r.capture_epoch===m.frames.at(-1).capture_epoch
      &&r.window_start===m.frames[0].observed_at&&r.observed_at===m.frames.at(-1).observed_at&&r.observed_at-r.window_start<=6
      &&['window_start','observed_at','generated_at','available_at','first_received_at','valid_until'].every(k=>instant(r[k]))
      &&instant(m.sent_at)&&r.observed_at<=m.sent_at&&m.sent_at<=r.generated_at&&r.generated_at<=r.available_at&&r.first_received_at===r.available_at
      &&r.max_age_seconds===10&&(r.original_valid_until===null||instant(r.original_valid_until))
      &&r.valid_until===Math.min(r.observed_at+10,r.original_valid_until??Infinity));
    if(r.status==='valid')need(r.invalid_reason===null&&hash(r.response_sha256)&&exact(r.facts,[...Object.keys(FACTS),'visible_basis'])
      &&Object.entries(FACTS).every(([k,v])=>v.includes(r.facts[k]))&&Array.isArray(r.facts.visible_basis)&&r.facts.visible_basis.length<=6
      &&new Set(r.facts.visible_basis).size===r.facts.visible_basis.length&&r.facts.visible_basis.every(v=>BASIS.includes(v))
      &&(r.facts.change_vs_prior==='no_prior')===!r.prior_supplied);
    else need(r.facts===null&&INVALID_REASONS.includes(r.invalid_reason));
    if(value.freshness==='current'||value.freshness==='stale')need(r.status==='valid'&&instant(value.server_time)
      &&r.available_at<=value.server_time&&r.generated_at<=value.server_time&&r.observed_at<=value.server_time
      &&value.freshness===(value.server_time<r.valid_until?'current':'stale'));
    else need(value.freshness==='invalid');
    need(JSON.stringify(value).length<=LIMITS.contextBytes);return value;
  }
  function create({siteId='victoria',cameraId='den',transport,env=globalThis,onUpdate,onStatus}={}){
    transport=transport||env.HomePerceptionLabTransport;
    if(siteId!=='victoria'||cameraId!=='den'||typeof transport?.request!=='function')fail('apartment_camera_fixed_owner_required');
    const timers={set:(fn,ms)=>env.setTimeout(fn,ms),clear:id=>env.clearTimeout(id)},now=()=>env.performance?.now?.()??Date.now();
    const makeLane=()=>({scheduled:null,busy:false,pending:null,abort:null});
    const picture=makeLane(),details=makeLane();
    let wanted=false,destroyed=false,serial=0,expiry=null,recoveryExpiry=null,
      capabilities=null,nextCapabilities=0,nextMedia=0,nextContext=0,nextStructured=0,latest=null,video=null,media=null,videoRetryAt=0,connectingAttempts=0,initialReadRetries=0,cursorRetries=0,mode='preview',
      busyRetries=0,pictureTimeouts=0,detailsPermitAt=null,structuredExpiry=null,structuredTiming=null,structuredServerTime=null,
      lastVideoFragment=null,lastPreview=null;
    const structuredOriginals=new Map();
    const subscribers=new Set();
    function blank(status='idle',reason=null){return {schema:'home-apartment-camera-view-1',siteId,cameraId,status,reason,mode,
      rawCamera:true,exactAnalysis:false,recordingStarted:false,capabilities:null,preview:null,context:null,structuredContext:null,
      video:{status:'unavailable',generation:null,timestamp_semantics:'remux_receipt_only',exposure_timing:'unverified'}};}
    let state=blank();
    const snapshot=()=>{const value=copy(state);if(value.structuredContext?.latest&&structuredTiming){
      const elapsed=now()-structuredTiming.at;value.structuredContext.age_seconds=finite(structuredTiming.age)?Math.max(0,structuredTiming.age+Math.max(0,elapsed)/1000):null;
      value.structuredContext.remaining_seconds=Math.max(0,(structuredTiming.deadline-now())/1000);
      if(elapsed<0||value.structuredContext.freshness==='current'&&now()>=structuredTiming.deadline){value.structuredContext.freshness=elapsed<0?'invalid':'stale';value.structuredContext.remaining_seconds=0;}}
      return value;},selected=()=>env.HomeSpatialViewport?.getSelectedSiteId?.();
    const valid=token=>wanted&&!destroyed&&token===serial&&!env.document?.hidden&&(!selected()||selected()===siteId);
    function publish(){const value=snapshot();try{onUpdate?.(value);onStatus?.({status:state.status,reason:state.reason,mode:state.mode});}catch(_){}
      for(const fn of subscribers){try{fn(snapshot());}catch(_){}}}
    function disposeVideo(){
      timers.clear(recoveryExpiry);recoveryExpiry=null;
      if(media){if(media.frameCallback!=null)video?.cancelVideoFrameCallback?.(media.frameCallback);
        media.queue.length=0;timers.clear(media.jumpTimer);media.buffer?.removeEventListener?.('updateend',media.finished);media.buffer?.removeEventListener?.('error',media.error);
        for(const event of ['seeked','playing','timeupdate'])video?.removeEventListener?.(event,media.landed);
        media.source?.removeEventListener?.('sourceopen',media.open);if(media.url)env.URL?.revokeObjectURL?.(media.url);media=null;}
      if(video){try{video.pause();video.removeAttribute('src');video.load();}catch(_){}}
    }
    function releaseConnection(){pictureTimeouts=0;setConnectionPressure(env,picture,false);}
    function clear(status,reason){releaseConnection();timers.clear(expiry);expiry=null;timers.clear(structuredExpiry);structuredExpiry=null;structuredTiming=null;
      structuredOriginals.clear();structuredServerTime=null;detailsPermitAt=null;busyRetries=0;disposeVideo();latest=null;capabilities=null;
      lastVideoFragment=null;lastPreview=null;
      nextCapabilities=nextMedia=nextContext=nextStructured=videoRetryAt=connectingAttempts=initialReadRetries=cursorRetries=0;state=blank(status,reason);publish();}
    function abandon(status,reason){
      serial++;
      for(const lane of [picture,details]){timers.clear(lane.scheduled);lane.scheduled=null;lane.abort?.abort();}
      clear(status,reason);
    }
    function stop(reason='camera_view_stopped'){wanted=false;abandon('disconnected',reason);return snapshot();}
    function schedule(lane,delay){
      if(!wanted||destroyed||env.document?.hidden||lane.scheduled!==null||lane.busy||lane.pending)return;
      if(lane===details&&!capabilities)return;
      const due=lane===details?Math.max(detailsPermitAt??0,Math.min(nextContext,nextStructured)):capabilities?nextMedia:nextCapabilities;
      lane.scheduled=timers.set(()=>{lane.scheduled=null;void turn(lane,serial);},Math.max(0,delay??(due-now())));
    }
    async function read(lane,operation,args,token){
      if(!valid(token))fail('apartment_camera_read_abandoned');
      const controller=new (env.AbortController||AbortController)();lane.abort=controller;let timeout,deadlineError=null;
      const request=Promise.resolve().then(()=>transport.request(operation,{siteId,...args},{signal:controller.signal}));lane.pending=request;
      const settled=()=>{if(lane.pending===request){lane.pending=null;if(wanted&&!lane.busy)schedule(lane);}};request.then(settled,settled);
      try{const value=await Promise.race([request,new Promise((_,reject)=>{timeout=timers.set(()=>{
        deadlineError=Object.assign(Error('apartment_camera_read_timeout'),{code:'apartment_camera_read_timeout'});
        reject(deadlineError);controller.abort();},LIMITS.requestMs);})]);
        if(!valid(token))fail('apartment_camera_read_abandoned');return value;
      }finally{
        timers.clear(timeout);if(lane.abort===controller)lane.abort=null;
        if(valid(token)&&video&&env.MediaSource&&!env.__TAURI__&&!env.__TAURI_INTERNALS__
          &&(operation==='capabilities.get'||operation==='cameras.video')){
          // Only consecutive deadlines of this browser's own camera reads request a
          // connection. Once the room yields, keep it available until this owner leaves.
          if(!deadlineError)pictureTimeouts=0;
          else if(pictureTimeouts<2&&++pictureTimeouts===2&&setConnectionPressure(env,picture,true)){
            if(operation==='capabilities.get')nextCapabilities=now();
            else deadlineError[retryAfterPressure]=true;
          }
        }
      }
    }
    function decoded(value,maximum){
      if(typeof value!=='string'||!value||value.length>Math.ceil(maximum/3)*4||!B64.test(value))fail('apartment_camera_invalid_media');
      let raw;try{raw=env.atob(value);}catch(_){fail('apartment_camera_invalid_media');}
      if(!raw.length||raw.length>maximum)fail('apartment_camera_invalid_media');return Uint8Array.from(raw,c=>c.charCodeAt(0));
    }
    function checkCapabilities(value){
      if(!value||typeof value!=='object'||Array.isArray(value)||value.site_id!==undefined&&value.site_id!==siteId)fail('apartment_camera_scope_mismatch');
      const cameras=value.cameras;if(cameras!==undefined&&(!Array.isArray(cameras)||cameras.length>64||!cameras.some(c=>c?.id===cameraId||c?.id===undefined&&c?.camera_id===cameraId)))fail('apartment_camera_not_advertised');
      return {video:value.live_videos?.[cameraId]===true,preview:!!value.live_previews?.[cameraId],context:true};
    }
    function markMediaStale(token){
      timers.clear(expiry);expiry=null;
      const retained=media&&state.mode==='video'&&media.generation===state.video.generation&&media.url===video?.src;
      latest=null;state.preview=null;state.status='unavailable';state.reason='apartment_camera_media_stale';
      state.video.status=retained?'buffering':'stale';
      // Stop issuing live receipts while a cursor read is late. The decoder can still
      // play previously buffered video and accept the next qualified contiguous fragment.
      if(retained&&recoveryExpiry===null)recoveryExpiry=timers.set(()=>{
        if(valid(token)){disposeVideo();state.video.status='stale';state.video.generation=null;publish();}
      },LIMITS.requestMs);
    }
    function expireAfter(ms,token){
      timers.clear(recoveryExpiry);recoveryExpiry=null;
      timers.clear(expiry);expiry=timers.set(()=>{if(valid(token)){markMediaStale(token);publish();}},ms);
    }
    function adoptPreview(value,started,token){
      if(value?.version!==1||value.site_id!==siteId||value.camera_id!==cameraId||value.width!==640||value.height!==360
        ||value.content_type!=='image/jpeg'||value.recorded!==false)fail('apartment_camera_invalid_preview');
      const receipt=value.timestamp_semantics==='decode_receipt_only',age=receipt?value.decoded_age_seconds:value.source_age_seconds,
        uncertainty=receipt?0:value.uncertainty_seconds;
      if(!finite(age)||age<0||!finite(uncertainty)||uncertainty<0||uncertainty>1)fail('apartment_camera_invalid_preview');
      const clock=now();
      let remaining=3000-(age+uncertainty)*1000-(clock-started);
      const previous=lastPreview?.descriptor;
      if(previous && previous.sequence===value.sequence && previous.capture_epoch===value.capture_epoch &&
        previous.observed_at===value.observed_at && previous.jpeg_base64===value.jpeg_base64){
        remaining=Math.min(remaining,lastPreview.deadline-clock);
      }
      if(!finite(remaining)||remaining<=0)fail('apartment_camera_preview_stale');
      const bytes=decoded(value.jpeg_base64,LIMITS.jpegBytes);
      if(bytes.length<4||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)fail('apartment_camera_invalid_preview');
      disposeVideo();latest={bytes,type:'image/jpeg',descriptor:{...copy(value),timestamp_semantics:receipt?'decode_receipt_only':'source_reported_exposure'}};
      lastPreview={descriptor:latest.descriptor,deadline:clock+remaining};
      state.preview={...latest.descriptor};state.status='live';state.reason=null;state.mode='preview';
      state.mediaReadAt=Date.now()-(3000-remaining);
      state.video.status=capabilities?.video?'fallback':'not_advertised';expireAfter(remaining,token);
    }
    function videoFailure(){if(!media)return;media.failed=true;disposeVideo();videoRetryAt=now()+5000;state.video.status='recovering';state.status='unavailable';
      state.reason='apartment_camera_video_decode_failed';publish();}
    function startVideo(value,token){
      disposeVideo();const source=new env.MediaSource(),m={generation:value.generation,codec:value.codec_mime,init:value.init_base64,
        initBytes:decoded(value.init_base64,LIMITS.initBytes),cursor:undefined,source,buffer:null,queue:[],failed:false,
        singleHead:value.reset===true&&value.fragments.length===1,headNext:false,header:null,appending:null,jump:null,jumpTimer:null,receiptUntil:0,url:null,error:videoFailure};
      media=m;m.url=env.URL.createObjectURL(source);video.src=m.url;
      m.presentedTime=-1;
      if(typeof video.requestVideoFrameCallback==='function'){
        const presented=(_,frame)=>{
          if(media!==m||!valid(token))return;
          if(frame.mediaTime>m.presentedTime){m.presentedTime=frame.mediaTime;m.presentedAt=Date.now();}
          m.frameCallback=video.requestVideoFrameCallback(presented);
        };
        m.frameCallback=video.requestVideoFrameCallback(presented);
      }
      m.landed=()=>{
        const target=m.jump?.range;
        if(!valid(token)||media!==m||!target||video.seeking||video.readyState<2||video.currentTime<target[0]||video.currentTime>=target[1])return;
        if(now()>=m.jump.receiptUntil)return;
        m.jump=null;timers.clear(m.jumpTimer);m.jumpTimer=null;
        if(now()<m.receiptUntil){state.status='live';state.reason=null;state.video.status='receiving';publish();}
        m.drain();
      };
      for(const event of ['seeked','playing','timeupdate'])video.addEventListener(event,m.landed);
      m.finished=()=>{
        if(!valid(token)||media!==m)return;
        const bytes=m.appending;m.appending=null;
        if(bytes&&m.jump?.bytes===bytes){
          const ranges=m.buffer.buffered,last=ranges.length-1;
          if(last>=0&&ranges.end(last)>m.jump.previousEnd){
            const begin=Math.max(ranges.start(last),m.jump.previousEnd),end=ranges.end(last);
            m.jump.range=[begin,end];video.currentTime=Math.max(begin,end-1.25);
          }
        }
        m.drain();
      };
      m.drain=()=>{
        if(!valid(token)||media!==m||m.failed||!m.buffer||m.buffer.updating)return;
        try{const ranges=m.buffer.buffered;
          if(ranges?.length&&!m.jump){const last=ranges.length-1,end=ranges.end(last),begin=ranges.start(last);
            if(video.currentTime<begin||end-video.currentTime>2.5||video.currentTime===0)video.currentTime=Math.max(begin,end-1.25);
            const first=ranges.start(0);
            if(video.currentTime-first>5){m.buffer.remove(first,Math.min(ranges.end(0),video.currentTime-3));return;}}
          if(m.queue.length){m.appending=m.queue.shift();
            if(m.jump?.bytes===m.appending)m.jump.previousEnd=ranges?.length?ranges.end(ranges.length-1):0;
            m.buffer.appendBuffer(m.appending);}
          Promise.resolve(video.play()).catch(()=>{});
        }catch(_){if(media===m)videoFailure();}
      };
      m.open=()=>{if(!valid(token)||media!==m)return;try{m.buffer=source.addSourceBuffer(value.codec_mime);
        m.buffer.addEventListener('updateend',m.finished);m.buffer.addEventListener('error',m.error);m.drain();}catch(_){videoFailure();}};
      source.addEventListener('sourceopen',m.open,{once:true});m.queue.push(m.initBytes);return m;
    }
    function adoptVideo(value,started,token){
      if(value?.version!==1||value.site_id!==siteId||value.camera_id!==cameraId||value.recorded!==false
        ||!/^[a-f0-9]{32}$/.test(value.generation||'')||!/^video\/mp4; codecs="avc1\.[0-9a-fA-F]{6}"$/.test(value.codec_mime||'')
        ||!env.MediaSource?.isTypeSupported?.(value.codec_mime)||value.timestamp_semantics!=='remux_receipt_only'
        ||value.exposure_timing!=='unverified'||!finite(value.receipt_age_seconds)||value.receipt_age_seconds<0||value.receipt_age_seconds>=4
        ||!Array.isArray(value.fragments)||value.fragments.length>3)fail('apartment_camera_invalid_video');
      const remaining=(4-value.receipt_age_seconds)*1000-(now()-started);
      if(!finite(remaining))fail('apartment_camera_video_stale');
      const rows=value.fragments,reset=value.reset===true,head=rows[0];
      if(reset&&(!rows.length||!value.init_base64))fail('apartment_camera_video_initialization_missing');
      let fresh=!media||media.failed||media.generation!==value.generation||media.codec!==value.codec_mime;
      let jumpBytes=null;
      if(reset&&rows.length>1)fresh=true;
      else if(reset&&!fresh){
        fresh=value.init_base64!==media.init||head.sequence<media.cursor;
        if(!fresh&&head.sequence===media.cursor){media.headNext=false;return;}
        if(!fresh&&head.sequence>media.cursor+1){
          jumpBytes=decoded(head.data_base64,LIMITS.fragmentBytes);
          if(!independentForwardGop(media.header,jumpBytes)){fresh=true;jumpBytes=null;}
        }
      }
      if(remaining<=0&&fresh){disposeVideo();markMediaStale(token);return;}
      if(fresh&&(!value.init_base64||value.fragments.length===0))fail('apartment_camera_video_initialization_missing');
      // A verified single-head reset can deliberately reopen the decoder after
      // a transport outage. Older batched bootstrap responses cannot do so.
      if(fresh&&(!reset||rows.length>1)&&lastVideoFragment?.generation===value.generation&&lastVideoFragment.codec===value.codec_mime){
        const sequence=rows.at(-1).sequence;
        if(reset?value.init_base64===lastVideoFragment.init&&sequence===lastVideoFragment.sequence:sequence<=lastVideoFragment.sequence)
          fail('apartment_camera_video_stale');
      }
      const m=fresh?startVideo(value,token):media;
      // Older feeds can initialize with a contiguous batch and no reset support.
      // Use single-GOP reads only after this producer demonstrated that contract.
      m.headNext=m.singleHead&&(rows.length>1||rows.length>0&&now()-started>=SLOW_FRAGMENT_MS);
      if(!rows.length){refreshPlaybackTime(m);return;} // An unchanged GOP cannot renew the prior receipt.
      for(const fragment of rows){
        if(!Number.isSafeInteger(fragment.sequence)||fragment.sequence<1||!jumpBytes&&m.cursor!==undefined&&fragment.sequence!==m.cursor+1)fail('apartment_camera_video_gap');
        const bytes=jumpBytes||decoded(fragment.data_base64,LIMITS.fragmentBytes);
        if(jumpBytes){
          m.queue=m.queue.filter(queued=>queued===m.initBytes);
          m.jump={bytes,range:null,previousEnd:0,receiptUntil:now()+remaining};
          if(m.jumpTimer===null)m.jumpTimer=timers.set(()=>{
            if(valid(token)&&media===m&&m.jump){disposeVideo();markMediaStale(token);nextMedia=now();publish();}
          },LIMITS.requestMs);
        }
        m.queue.push(bytes);m.header=bytes.slice(0,8192);m.cursor=fragment.sequence;
      }
      if(m.queue.length>6)fail('apartment_camera_video_backpressure');
      // A validated delta may be too late to show but still be needed to decode the
      // next fragment. Advance the same-generation cursor without issuing a live receipt.
      m.receiptUntil=now()+remaining;
      if(remaining<=0){markMediaStale(token);m.drain();return;}
      initialReadRetries=INITIAL_READ_RETRY_DELAYS.length;
      connectingAttempts=cursorRetries=0;latest=null;state.preview=null;state.status=m.jump?'unavailable':'live';state.reason=m.jump?'apartment_camera_catching_up':null;state.mode='video';
      lastVideoFragment={generation:m.generation,codec:m.codec,init:m.init,sequence:m.cursor};
      m.readAt=Date.now()-(4000-remaining);m.firstReadAt??=m.readAt;
      refreshPlaybackTime(m);
      state.video={status:m.jump?'buffering':'receiving',generation:m.generation,timestamp_semantics:'remux_receipt_only',exposure_timing:'unverified',receipt_age_seconds:value.receipt_age_seconds};
      expireAfter(remaining,token);m.drain();
    }
    function refreshPlaybackTime(m){
      if(m.frameCallback==null&&video.readyState>=2&&!video.seeking&&video.currentTime>m.presentedTime){
        const quality=video.getVideoPlaybackQuality?.();
        const shown=quality?quality.totalVideoFrames-quality.droppedVideoFrames:null;
        if(shown===null||shown>(m.shownFrames??0)){
          m.shownFrames=shown;m.presentedTime=video.currentTime;m.presentedAt=Date.now();
        }
      }
      if(Number.isFinite(m.readAt))state.mediaReadAt=Math.min(m.readAt,m.presentedAt??m.firstReadAt);
    }
    function adoptContext(value){
      if(!value||typeof value!=='object'||Array.isArray(value)||value.site_id!==siteId||value.camera_id!==cameraId
        ||typeof value.status!=='string'||value.status.length>128)fail('apartment_camera_invalid_context');
      const raw=JSON.stringify(value);if(raw.length>LIMITS.contextBytes)fail('apartment_camera_context_limit');
      state.context=copy(value);
    }
    function adoptStructured(value,started,token){
      checkStructured(value,siteId,cameraId);const elapsed=now()-started;
      if(!finite(elapsed)||elapsed<0||instant(value.server_time)&&structuredServerTime!==null&&value.server_time<structuredServerTime)fail('apartment_camera_structured_clock_changed');
      if(instant(value.server_time))structuredServerTime=value.server_time;
      let deadline=now(),age=0;
      if(value.latest){const r=value.latest.receipt,key=r.session_id+':'+r.request_id,body=stable(value.latest),old=structuredOriginals.get(key);
        if(old&&old.body!==body)fail('apartment_camera_structured_original_changed');
        deadline=value.freshness==='current'?now()+(r.valid_until-value.server_time)*1000-elapsed:now();
        if(old)deadline=Math.min(old.deadline,deadline);
        age=instant(value.server_time)?Math.max(0,value.server_time-r.observed_at+elapsed/1000):null;
        if(old&&finite(old.age))age=finite(age)?Math.max(age,old.age+Math.max(0,now()-old.at)/1000):null;
        structuredOriginals.set(key,{body,deadline,age,at:now()});if(structuredOriginals.size>64)structuredOriginals.delete(structuredOriginals.keys().next().value);
      }
      timers.clear(structuredExpiry);structuredExpiry=null;state.structuredContext=copy(value);
      structuredTiming=value.latest?{at:now(),age,deadline}:null;
      if(value.freshness==='current'&&deadline<=now())state.structuredContext.freshness='stale';
      if(state.structuredContext.freshness==='current')structuredExpiry=timers.set(()=>{structuredExpiry=null;if(!valid(token))return;
        state.structuredContext.freshness='stale';publish();},deadline-now());
    }
    function videoUsable(){return capabilities?.video&&!!video&&!!env.MediaSource&&!!env.URL?.createObjectURL&&now()>=videoRetryAt;}
    async function turn(lane,token){
      if(!valid(token)||lane.busy||lane.pending)return;lane.busy=true;let operation;
      try{
        const time=now();
        if(lane===details){
          if(detailsPermitAt!==null){
            // A previously scheduled callback can wake during the new backoff.
            if(time<detailsPermitAt)return;
            detailsPermitAt=time+PACED_DETAILS_MS;
          }
          if(nextStructured<nextContext){operation='cameras.structuredContext';nextStructured=time+1000;
            adoptStructured(await read(lane,operation,{cameraId},token),time,token);}
          else{operation='cameras.context';nextContext=time+3000;adoptContext(await read(lane,operation,{cameraId},token));}
        }else if(!capabilities){operation='capabilities.get';nextCapabilities=time+5000;capabilities=checkCapabilities(await read(lane,operation,{},token));
          state.capabilities=copy(capabilities);nextMedia=nextContext=nextStructured=0;}
        else{
          const useVideo=videoUsable()&&(!media?.failed||!capabilities.preview);operation=useVideo?'cameras.video':'cameras.preview';nextMedia=time+(useVideo?250:1000);
          if(!useVideo&&!capabilities.preview){
            if(videoRetryAt>time)nextMedia=videoRetryAt;
            else{nextMedia=time+5000;state.status='unavailable';state.reason='apartment_camera_not_advertised';}
          }
          else{
            const requested=useVideo?media:null;
            const value=await read(lane,operation,{cameraId,...(requested&&!requested.headNext?{afterSequence:requested.cursor,videoGeneration:requested.generation}:{})},token);
            if(requested&&requested!==media&&!value?.init_base64){nextMedia=now();return;}
            if(useVideo){
              adoptVideo(value,time,token);busyRetries=0;
              if(detailsPermitAt!==null&&state.status==='live'){
                detailsPermitAt=null;timers.clear(details.scheduled);details.scheduled=null;
              }
            }else adoptPreview(value,time,token);
          }
        }
        if(valid(token))publish();
      }catch(error){if(valid(token)){
        if(error?.status===401||error?.status===403){wanted=false;abandon('refused','apartment_camera_owner_auth_required');}
        else{const reason=error?.code||'apartment_camera_unavailable';
          if(operation==='cameras.video'&&detailsPermitAt===null)detailsPermitAt=now()+1000;
          if(operation==='cameras.context')state.context={status:'unavailable',site_id:siteId,camera_id:cameraId,reason};
          else if(operation==='cameras.structuredContext'){timers.clear(structuredExpiry);structuredExpiry=null;structuredTiming=null;
            state.structuredContext={freshness:'invalid',reason,latest:null};}
          else if(operation==='cameras.video'&&error?.[retryAfterPressure]){
            nextMedia=now();
            if(media)media.headNext=media.singleHead;
            else if(!latest){state.status='connecting';state.reason=reason;state.video.status='connecting';}
          }else if(operation==='cameras.video'&&reason==='lab_read_busy'&&(error.status===429||error.status===503)){
            // The gateway declined admission; no camera bytes or new receipt were
            // observed. Keep the current decoder under its original expiry timers.
            const step=Math.min(Math.max(busyRetries,cursorRetries),BUSY_RETRY_DELAYS.length-1);
            busyRetries=Math.min(step+1,BUSY_RETRY_DELAYS.length-1);
            nextMedia=now()+BUSY_RETRY_DELAYS[step];
            if(media)media.headNext=media.singleHead;
            else{
              if(!latest){state.status='connecting';state.reason=reason;state.video.status='connecting';}
              if(capabilities.preview&&step>=2){videoRetryAt=nextMedia;nextMedia=now();}
            }
          }else if(operation==='cameras.video'&&media&&media.url===video?.src&&media.generation===state.video.generation
            &&transientVideoRead(error)&&cursorRetries<CURSOR_RETRY_DELAYS.length){
            // A failed read says nothing new about the last receipt. Its deadline and the
            // bounded buffering deadline continue to run. Request the one latest
            // independent fragment instead of retransferring an obsolete batch.
            media.headNext=media.singleHead;
            const step=Math.min(Math.max(cursorRetries,busyRetries),CURSOR_RETRY_DELAYS.length-1);
            cursorRetries++;nextMedia=now()+CURSOR_RETRY_DELAYS[step];
          }else if(operation==='cameras.video'&&!media&&!capabilities?.preview&&initialReadRetries<INITIAL_READ_RETRY_DELAYS.length
            &&transientVideoRead(error)){
            // A cold, video-only viewer has no picture to fall back to after a lost initialization read.
            nextMedia=now()+INITIAL_READ_RETRY_DELAYS[initialReadRetries++];state.status='connecting';state.reason=reason;state.video.status='connecting';
          }else{state.status='unavailable';state.reason=reason;latest=null;state.preview=null;timers.clear(expiry);expiry=null;
            if(operation==='cameras.video'){
              disposeVideo();
              // The gateway distinguishes a running remuxer waiting for its first fragment.
              // A bounded warm-up window keeps ordinary source/decode failures on their backoff.
              if(error.status===503&&reason==='preview_connecting'&&!capabilities?.preview&&connectingAttempts<VIDEO_CONNECT_DELAYS.length){
                nextMedia=now()+VIDEO_CONNECT_DELAYS[connectingAttempts++];state.status='connecting';state.video.status='connecting';
              }else{
                videoRetryAt=now()+5000;state.video.status='recovering';
                if(capabilities?.preview){mode='preview';nextMedia=now()+1000;}
              }
            }}
          publish();}
      }}finally{lane.busy=false;if(valid(serial)){schedule(lane);if(lane===picture)schedule(details);}}
    }
    function start(){if(destroyed)fail('apartment_camera_source_destroyed');if(wanted)return snapshot();wanted=true;serial++;
      if(selected()&&selected()!==siteId){stop('selected_site_changed');return snapshot();}
      clear(env.document?.hidden?'paused':'connecting',null);if(!env.document?.hidden&&!picture.pending)void turn(picture,serial);return snapshot();}
    function attachVideo(element){if(destroyed)fail('apartment_camera_source_destroyed');
      if(element!==null&&(!element||typeof element.addEventListener!=='function'||typeof element.removeAttribute!=='function'))fail('apartment_camera_video_element_required');
      video?.removeEventListener('error',videoFailure);disposeVideo();video=element;if(!video)releaseConnection();video?.addEventListener('error',videoFailure);nextMedia=0;
      if(wanted)schedule(picture,0);return()=>{if(video===element){video?.removeEventListener('error',videoFailure);disposeVideo();video=null;releaseConnection();nextMedia=0;if(wanted)schedule(picture,0);}};}
    function subscribe(fn,{signal}={}){if(typeof fn!=='function')fail('apartment_camera_callback_required');if(signal?.aborted)return()=>{};
      subscribers.add(fn);fn(snapshot());const close=()=>{subscribers.delete(fn);signal?.removeEventListener('abort',close);};signal?.addEventListener('abort',close,{once:true});return close;}
    function readFrame(){return latest?{bytes:new Uint8Array(latest.bytes),type:latest.type,descriptor:copy(latest.descriptor)}:null;}
    const visibility=()=>{if(env.document?.hidden){if(wanted)abandon('paused','page_hidden');}else if(wanted){serial++;if(!picture.pending)void turn(picture,serial);}},
      pagehide=()=>stop('page_hidden'),logout=()=>stop('owner_logout'),click=e=>{if(e.target?.closest?.('#logout'))logout();},siteChanged=()=>{if(selected()&&selected()!==siteId)stop('selected_site_changed');};
    env.document?.addEventListener?.('visibilitychange',visibility);env.document?.addEventListener?.('click',click,true);
    env.addEventListener?.('pagehide',pagehide);env.addEventListener?.('home:logout',logout);const unsubscribe=env.HomeSpatialViewport?.subscribe?.(siteChanged);
    function destroy(){if(destroyed)return;stop('camera_view_unmounted');destroyed=true;video?.removeEventListener('error',videoFailure);video=null;subscribers.clear();
      env.document?.removeEventListener?.('visibilitychange',visibility);env.document?.removeEventListener?.('click',click,true);
      env.removeEventListener?.('pagehide',pagehide);env.removeEventListener?.('home:logout',logout);unsubscribe?.();}
    return Object.freeze({start,stop,destroy,snapshot,subscribe,attachVideo,readFrame});
  }
  // The drawer mounts this video in its own DOM. The map samples that same decoder while
  // holding a separate lease. Parking it keeps the media element connected during handoffs.
  const playbacks=new WeakMap();
  function acquireVideo({siteId,cameraId,env=globalThis,source=env.HomeApartmentCameraSource,host=null}){
    if(siteId!=='victoria'||cameraId!=='den'||typeof source?.create!=='function')fail('apartment_camera_fixed_owner_required');
    const selected=env.HomeSpatialViewport?.getSelectedSiteId?.();
    if(selected&&selected!==siteId)fail('apartment_camera_fixed_owner_required');
    let sources=playbacks.get(env);
    if(!sources){sources=new WeakMap();playbacks.set(env,sources);}
    let entry=sources.get(source);
    if(!entry){
      const video=env.document.createElement('video'),parking=env.document.createElement('div');
      video.defaultMuted=true;video.muted=true;video.autoplay=true;video.playsInline=true;
      parking.hidden=true;parking.appendChild(video);env.document.body.appendChild(parking);
      entry={video,parking,owner:null,leases:new Set(),latest:null};
      const current=entry;
      try{
        entry.owner=source.create({siteId,cameraId,env,onUpdate(value){
          current.latest=value;
          if((value?.status==='refused'||value?.status==='disconnected')&&sources.get(source)===current)sources.delete(source);
          for(const lease of current.leases){try{lease.notify?.(value);}catch(_){}}
        }});
        entry.owner.attachVideo(video);
        sources.set(source,entry);entry.owner.start();
      }catch(error){
        if(sources.get(source)===entry)sources.delete(source);
        try{entry.owner?.destroy();}finally{parking.remove();}
        throw error;
      }
    }
    const lease={host,notify:null};
    entry.leases.add(lease);
    function moveTo(parent){
      if(parent===entry.video.parentNode)return;
      // A state-preserving DOM move keeps the active decoder playing as a drawer opens or closes.
      if(parent.moveBefore&&parent.isConnected&&entry.video.isConnected)parent.moveBefore(entry.video,null);
      else{
        parent.appendChild(entry.video);
        if(!env.document.hidden&&entry.video.src&&entry.latest?.mode==='video'&&entry.latest.status==='live'){
          entry.video.play()?.catch(()=>{});
        }
      }
    }
    try{if(host)moveTo(host);}catch(error){release();throw error;}
    function release(){
      if(!entry.leases.delete(lease))return;
      lease.notify=null;
      if(!entry.leases.size){
        if(sources.get(source)===entry)sources.delete(source);
        try{entry.owner.destroy();}finally{entry.video.remove();entry.parking.remove();entry.latest=null;}
      }else if(host&&entry.video.parentNode===host){
        const next=[...entry.leases].reverse().find(item=>item.host);
        moveTo(next?.host||entry.parking);
      }
    }
    return {video:entry.video,destroy:release,readFrame:()=>entry.leases.has(lease)?entry.owner.readFrame():null,
      subscribe(fn){
        if(!entry.leases.has(lease))return;
        lease.notify=fn;
        if(entry.latest)fn(entry.latest);
      }};
  }
  return Object.freeze({create,acquireVideo,isDenCameraConnectionPressured,LIMITS});
});
