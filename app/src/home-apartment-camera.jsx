/* Owner camera display, separate from exact analyzed-frame pose presentation. */
(function(global){
  'use strict';
  if(global.HomeApartmentOwnerCamera)return;
  const {useEffect,useRef,useState}=React;
  const words=value=>String(value||'unavailable').replaceAll('_',' ');
  const note={fontSize:11,lineHeight:1.5,color:'var(--hg-fg-3, #a8b5c0)'};
  const fail=message=>Object.assign(Error(message),{name:message==='camera_decode_aborted'?'AbortError':'Error'});

  function browserDecode(value,{signal,descriptor,env=global}){
    if(value?.type!=='image/jpeg'||!ArrayBuffer.isView(value.bytes)||value.bytes.BYTES_PER_ELEMENT!==1
      ||!value.bytes.byteLength||value.bytes.byteLength>262144)return Promise.reject(fail('camera_preview_invalid'));
    if(!env.Blob||!env.Image||!env.URL?.createObjectURL||!env.URL?.revokeObjectURL)return Promise.reject(fail('camera_decoder_unavailable'));
    return new Promise((resolve,reject)=>{
      let url=null,image=null,done=false,released=false;
      const dispose=()=>{if(released)return;released=true;if(image){image.onload=image.onerror=null;image.src='';}
        if(url!==null)env.URL.revokeObjectURL(url);};
      const finish=error=>{if(done)return;done=true;signal.removeEventListener('abort',cancel);dispose();reject(error);};
      const cancel=()=>finish(fail('camera_decode_aborted'));
      const ready=()=>{if(done)return;if(signal.aborted)return cancel();
        if(image.naturalWidth!==descriptor.width||image.naturalHeight!==descriptor.height)return finish(fail('camera_preview_dimensions_mismatch'));
        done=true;signal.removeEventListener('abort',cancel);resolve({url,width:image.naturalWidth,height:image.naturalHeight,dispose});};
      if(signal.aborted)return cancel();
      try{url=env.URL.createObjectURL(new env.Blob([value.bytes],{type:value.type}));image=new env.Image();
        signal.addEventListener('abort',cancel,{once:true});image.onerror=()=>finish(fail('camera_preview_decode_failed'));
        if(typeof image.decode!=='function')image.onload=ready;image.src=url;
        if(typeof image.decode==='function')Promise.resolve(image.decode()).then(ready,()=>finish(fail('camera_preview_decode_failed')));
      }catch(_){finish(fail('camera_preview_decode_failed'));}
    });
  }
  function previewKey(value){return value&&typeof value.jpeg_base64==='string'
    ?JSON.stringify([value.sequence??null,value.capture_epoch??null,value.observed_at??null,value.width,value.height,value.jpeg_base64]):null;}
  function contextText(value){if(typeof value?.text==='string')return value.text.slice(0,4000);return 'No saved description supplied.';}
  function metadata(value){try{return JSON.stringify(value,null,2).slice(0,8192);}catch(_){return 'Metadata unavailable';}}
  const factLabels=[['people_visible','People'],['subject_posture','Posture'],['held_object','Held object'],['gaze_target','Gaze'],
    ['activity_hypothesis','Activity hypothesis'],['book_state','Book'],['typing_visible','Typing visible'],['screen_facing_subject','Screen visible']];
  const instant=value=>Number.isFinite(value)?new Date(value*1000).toISOString():'unavailable';
  function StructuredFacts({value}){
    const scoped=value?.schema==='home-camera-structured-context-1'&&value.site_id==='victoria'&&value.camera_id==='den'
      &&value.scope?.kind==='perceiver_daily'&&value.scope.lab_session_id===null&&value.qualification===null&&value.physical_commands===false;
    const receipt=scoped?value.latest?.receipt:null,provider=scoped?value.provider:null;
    const scopeId=scoped?value.scope.perceiver_session_id:null;
    const [history,setHistory]=useState([]);
    useEffect(()=>{
      if(!scopeId||!receipt){setHistory(previous=>previous.length?[]:previous);return;}
      const receivedAt=global.performance.now();
      setHistory(previous=>{
        const sameScope=previous.filter(row=>row.scopeId===scopeId);
        const key=receipt.request_id+':'+receipt.fingerprint;
        if(sameScope.some(row=>row.key===key))return sameScope.length===previous.length?previous:sameScope;
        const gap=sameScope.length?receivedAt-sameScope[0].receivedAt:null;
        return [{key,scopeId,receipt,receivedAt,gapMs:Number.isFinite(gap)&&gap>=0?gap:null},...sameScope].slice(0,20);
      });
    },[scoped,scopeId,receipt?.request_id,receipt?.fingerprint]);
    const current=scoped&&value.freshness==='current'&&receipt?.status==='valid',facts=receipt?.facts;
    const content=facts&&<dl style={{display:'grid',gridTemplateColumns:'auto 1fr',gap:'2px 12px',margin:'6px 0',fontSize:11}}>
      {factLabels.map(([key,label])=><React.Fragment key={key}><dt>{label}</dt><dd style={{margin:0}}>{words(facts[key])}</dd></React.Fragment>)}
      <dt>Visible basis</dt><dd style={{margin:0}}>{Array.isArray(facts.visible_basis)?facts.visible_basis.map(words).join(', ')||'none supplied':'unavailable'}</dd>
    </dl>;
    return <section aria-label="Structured camera facts" style={{marginTop:10}}>
      <strong style={{fontSize:11}}>Structured camera facts</strong>
      {receipt&&<div style={note}>Qwen · artifact {receipt.artifact_sha256?.slice(0,12)||'unavailable'} · engine {receipt.engine_epoch||'unavailable'}</div>}
      <div style={note}>Facts: {words(scoped?value.freshness:value?.reason?'invalid':'missing')}{value?.reason?` · ${words(value.reason)}`:''}</div>
      <div style={note}>Provider: {words(provider?.state)} · pump {words(provider?.pump_status)}
        {provider?.outstanding?' · request outstanding':''}{provider?.halted?' · halted':''}{provider?.last_reason?` · ${words(provider.last_reason)}`:''}</div>
      {current?content:<p style={{...note,margin:'5px 0'}}>No current validated structured facts.</p>}
      {!current&&facts&&<details style={note}><summary>Previous structured facts ({words(value.freshness)})</summary>{content}</details>}
      {receipt&&<div style={note}>Observed {instant(receipt.observed_at)} · available {instant(receipt.available_at)}<br/>
        Expires {instant(receipt.valid_until)} · age estimate {Number.isFinite(value.age_seconds)?value.age_seconds.toFixed(1)+' s':'unavailable'} · clock uncertainty unavailable</div>}
      <div style={note}>Daily perceiver · separate from Lab recordings. Model interpretation; qualification unavailable.</div>
      <details aria-label="Recent Qwen updates" style={{...note,marginTop:6}}>
        <summary>Qwen updates received here ({history.length}/20)</summary>
        <p>History only · original source times and expiry. These updates belong to the daily camera perceiver, independently of the Lab session.</p>
        <ol style={{paddingLeft:18}}>{history.map(row=><li key={row.key} data-qwen-update={row.receipt.request_id}>
          <details><summary>{words(row.receipt.facts?.activity_hypothesis||row.receipt.invalid_reason||row.receipt.status)} · {instant(row.receipt.observed_at)}</summary>
            <div>Source scope: perceiver_daily · {row.scopeId} · camera den</div>
            <div>Model artifact: {row.receipt.artifact_sha256} · engine {row.receipt.engine_epoch}</div>
            <div>Window {instant(row.receipt.window_start)} → {instant(row.receipt.observed_at)}</div>
            <div>Available {instant(row.receipt.available_at)} · expires {instant(row.receipt.valid_until)}</div>
            <div>{row.gapMs===null?'First update received in this view':`Gap between updates received in this view: ${(row.gapMs/1000).toFixed(2)} s`}. This is browser receipt cadence, not capture or inference latency.</div>
            <div>{row.receipt.facts?factLabels.map(([key,label])=>`${label}: ${words(row.receipt.facts[key])}`).join(' · '):`No validated facts · ${words(row.receipt.invalid_reason)}`}</div>
          </details></li>)}</ol>
      </details>
    </section>;
  }

  function HomeApartmentOwnerCamera({active=true,identityKey,source:providedSource,decodeFrame=browserDecode,renderMedia}){
    const source=providedSource||global.HomeApartmentCameraSource;
    const acquire=source?.acquireVideo||global.HomeApartmentCameraSource?.acquireVideo;
    const videoRef=useRef(null),generation=useRef(0),renderRef=useRef(null),ownedRef=useRef(null),pendingRef=useRef(null);
    const retired=useRef([]),admitted=useRef(null);
    const frameRef=useRef(null);
    const [fullscreen,setFullscreen]=useState(false);
    useEffect(()=>{
      const changed=()=>setFullscreen(!!frameRef.current&&global.document.fullscreenElement===frameRef.current);
      global.document.addEventListener('fullscreenchange',changed);
      return()=>global.document.removeEventListener('fullscreenchange',changed);
    },[]);
    const [snapshot,setSnapshot]=useState(null),[image,setImage]=useState(null),[mediaError,setMediaError]=useState(null);
    const state=snapshot?.identityKey===identityKey&&snapshot?.source===source?snapshot.value:null;
    renderRef.current={active,identityKey,source};
    React.useLayoutEffect(()=>{
      // React has committed the replacement src, so its predecessor can now be released.
      for(const old of retired.current.splice(0)){try{old.dispose();}catch(_){}}
    },[image]);
    useEffect(()=>{
      const token=++generation.current;let owner=null,detach=null,last=null,expiry=null,failedKey=null;
      const current=()=>generation.current===token&&renderRef.current.active
        &&renderRef.current.identityKey===identityKey&&renderRef.current.source===source;
      const setState=value=>setSnapshot(value?{identityKey,source,value}:null);
      const release=value=>{try{value?.dispose?.();}catch(_){}};
      const discardPicture=()=>{global.clearTimeout(expiry);release(ownedRef.current?.owned);ownedRef.current=null;setImage(null);};
      const clearImage=()=>{
        const job=pendingRef.current;pendingRef.current=null;
        if(job){global.clearTimeout(job.timeout);job.abort.abort();}
        for(const old of retired.current.splice(0))release(old);
        failedKey=null;discardPicture();
      };
      admitted.current=null;setState(null);setMediaError(null);clearImage();
      if(!active)return undefined;
      let lastVideoGeneration=null,lastVideoUrl=null;
      function update(value){
        if(!current())return;
        if(value?.schema!=='home-apartment-camera-view-1'||value.siteId!=='victoria'||value.cameraId!=='den'
          ||value.rawCamera!==true||value.exactAnalysis!==false){
          admitted.current=null;last=null;clearImage();setState({status:'refused',reason:'camera_scope_mismatch',context:null});generation.current++;
          try{detach?.();}catch(_){}detach=null;try{owner?.destroy?.();}catch(_){}owner=null;return;
        }
        const video=acquire?owner?.video:videoRef.current;
        if(value.status==='live'&&value.mode==='video'&&value.video?.status==='receiving'){
          lastVideoGeneration=value.video.generation;lastVideoUrl=video?.src;
        }
        const buffered=value.status==='unavailable'&&['apartment_camera_media_stale','apartment_camera_catching_up'].includes(value.reason)
          &&value.mode==='video'&&value.video?.status==='buffering'&&value.video.generation===lastVideoGeneration
          &&!!lastVideoUrl&&lastVideoUrl===video?.src&&video.currentSrc===lastVideoUrl&&video.readyState>=2;
        if(value.status!=='live'&&!buffered){lastVideoGeneration=null;lastVideoUrl=null;}
        last=value;setState(buffered?{...value,displayBufferedVideo:true}:value);
        const key=value.status==='live'&&value.mode==='preview'?previewKey(value.preview):null;
        if(!key){
          if(['refused','disconnected','paused'].includes(value.status))admitted.current=null;
          clearImage();setMediaError(null);return;
        }
        if(pendingRef.current || admitted.current?.key===key || failedKey===key)return;
        const at=Number.isFinite(value.mediaReadAt)?value.mediaReadAt:Date.now();
        const job={key,at,abort:new global.AbortController()};pendingRef.current=job;
        const valid=()=>current()&&pendingRef.current===job&&!job.abort.signal.aborted
          &&last?.status==='live'&&last?.mode==='preview';
        const finish=error=>{
          if(pendingRef.current!==job)return;
          global.clearTimeout(job.timeout);pendingRef.current=null;failedKey=error?key:null;
          setMediaError(error?.message||null);
          if(current() && last?.preview && previewKey(last.preview)!==key)update(last);
        };
        const remaining=()=>Math.min(3000,at+3000-Date.now());
        job.timeout=global.setTimeout(()=>{
          if(valid()){job.abort.abort();finish(fail('camera_preview_stale'));}
        },Math.max(0,remaining()));
        let frame;
        try{frame=owner.readFrame();}catch(error){finish(error);return;}
        Promise.resolve(frame).then(frame=>{
            if(!valid())throw fail('camera_decode_aborted');
            if(!frame || frame.descriptor?.jpeg_base64!==undefined && previewKey(frame.descriptor)!==key)throw fail('camera_preview_unavailable');
            return decodeFrame(frame,{signal:job.abort.signal,descriptor:value.preview,env:global});})
          .then(owned=>{if(!valid()){release(owned);return;}
            if(typeof owned?.url!=='string'||!owned.url.startsWith('blob:')||typeof owned.dispose!=='function'
              ||owned.width!==undefined&&owned.width!==value.preview.width||owned.height!==undefined&&owned.height!==value.preview.height){
              release(owned);throw fail('camera_preview_decode_invalid');}
            if(remaining()<=0){release(owned);throw fail('camera_preview_stale');}
            global.clearTimeout(expiry);
            if(ownedRef.current)retired.current.push(ownedRef.current.owned);
            ownedRef.current={owned};admitted.current={key,at,source,identityKey};
            setImage({url:owned.url,identityKey,source});expiry=global.setTimeout(discardPicture,remaining());finish();
          }).catch(error=>{if(valid())finish(error);});
      }
      try{
        if(typeof source?.create!=='function')throw fail('camera_source_unavailable');
        if(acquire){
          owner=acquire({siteId:'victoria',cameraId:'den',env:global,source,host:videoRef.current});
          owner.video.setAttribute('aria-label','Live Den camera video');
          Object.assign(owner.video.style,{width:'100%',height:'100%',objectFit:'contain'});
          owner.subscribe(update);
        }else{
          owner=source.create({siteId:'victoria',cameraId:'den',env:global,onUpdate:update});
          if(typeof owner?.attachVideo!=='function'||typeof owner.start!=='function'||typeof owner.destroy!=='function'
            ||typeof owner.readFrame!=='function')throw fail('camera_source_invalid');
          detach=owner.attachVideo(videoRef.current);owner.start();
        }
      }catch(error){generation.current++;clearImage();try{detach?.();}catch(_){}detach=null;
        try{owner?.destroy?.();}catch(_){}owner=null;
        setState({status:'unavailable',reason:error?.message||'camera_source_unavailable',context:null});}
      return()=>{generation.current++;last=null;clearImage();try{detach?.();}catch(_){}try{owner?.destroy?.();}catch(_){};};
    },[active,identityKey,source,acquire,decodeFrame]);
    if(!active)return null;
    const picture=image?.identityKey===identityKey&&image?.source===source?image:null;
    const videoVisible=state?.status==='live'&&state.mode==='video'||state?.displayBufferedVideo===true;
    const context=state?.context;
    if(renderMedia){
      const shown=admitted.current;
      const at=shown?.source===source && shown.identityKey===identityKey?shown.at:null;
      const renderedState=state?.mode==='preview'?{...state,mediaReadAt:at}:state;
      return renderMedia({state:renderedState,picture,videoVisible,videoRef,sharedVideo:!!acquire,mediaError:picture?null:mediaError});
    }
    return <section className="apt-den-owner-camera" aria-label="Live Den camera" style={{borderBottom:'1px solid #26323d',paddingBottom:12,marginBottom:14}}>
      <style>{`@media (pointer: coarse) {
        .apt-den-owner-camera summary { box-sizing: border-box; min-height: 44px; padding-block: 14px; }
      }`}</style>
      <h3 style={{fontSize:12,margin:'0 0 6px'}}>Live camera</h3>
      <div role="status" style={note}>{state?.displayBufferedVideo?'Buffered video · reconnecting':words(state?.status||'connecting')}
        {!state?.displayBufferedVideo&&state?.reason?` · ${words(state.reason)}`:''}
        {mediaError?` · ${words(mediaError)}`:''}</div>
      <div ref={frameRef} className="apt-den-live-picture" style={{position:'relative',marginTop:8,background:'#05090c',aspectRatio:'16 / 9'}}>
        {acquire?<div ref={videoRef} hidden={!videoVisible} style={{width:'100%',height:'100%'}}/>:
          <video ref={videoRef} aria-label="Live Den camera video" autoPlay muted playsInline hidden={!videoVisible}
            style={{width:'100%',height:'100%',objectFit:'contain'}}/>}
        {picture&&<img src={picture.url} alt="Live Den camera JPEG fallback" style={{width:'100%',height:'100%',objectFit:'contain'}}/>}
        {!videoVisible&&!picture&&<div style={{...note,color:'#a8b5c0',padding:12}}>Waiting for a current camera image</div>}
        {(videoVisible||picture||fullscreen)&&global.document.fullscreenEnabled&&
          <button type="button" className="apt-ui-button is-small apt-den-live-size"
            onClick={()=>{const request=fullscreen?global.document.exitFullscreen():frameRef.current?.requestFullscreen();request?.catch(()=>{});}}>
            {fullscreen?'Exit full screen':'Full screen'}
          </button>}
      </div>
      <div style={{...note,marginTop:6}}>{state?.mode==='video'?'Video · remux receipt only':'JPEG fallback · decode receipt only'} · exposure timing unverified</div>
      <StructuredFacts key={identityKey} value={state?.structuredContext}/>
      <section aria-label="Saved camera description" style={{marginTop:10}}>
        <details style={note} open={context?.status==='current'}><summary style={{cursor:'pointer'}}>Saved description{context?.status==='current'?'':' · historical or unavailable'}</summary>
          <div>Saved description status: {words(context?.status)}</div>
          <p style={{fontSize:11,lineHeight:1.5,whiteSpace:'pre-wrap',overflowWrap:'anywhere',margin:'5px 0'}}>{contextText(context)}</p>
          {context&&<details><summary>Saved description metadata</summary>
            <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:10}}>{metadata(context)}</pre></details>}
        </details><div style={note}>Saved prose is separate from structured facts and does not drive lights.</div>
      </section>
    </section>;
  }
  global.HomeApartmentOwnerCamera=HomeApartmentOwnerCamera;
})(typeof window!=='undefined'?window:globalThis);
