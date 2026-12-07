(() => {
  const DS = window.HomeDS;
  const {Toolbar, Popover} = window.BaseUI;
  const {useEffect, useId, useLayoutEffect, useRef, useState} = React;
  const stations = ['occupancy','camera','perception','activity','light'];
  const layers = [['graph','Inference graph'],['lighting','Lighting'],['body','Body'],
    ['surfaces','Labelled surfaces'],['spotlights','Show virtual spotlights in 3D']];
  const looks = [{value:'points',label:'Cloud'},{value:'splat',label:'Photo'},{value:'mesh',label:'Mesh'}];
  const activities = {reading:'Reading',working:'Working',computer_work:'Computer',phone_use:'Phone',hobby:'Hobby',transition:'Moving',other:'Other',resting:'Resting',napping:'Napping',
    sleeping:'Sleeping',seated:'Seated',standing:'Standing',walking:'Walking',watching:'Watching',unclear:'Unclear'};
  const waiting = {text:'—',tone:'waiting',spoken:'waiting for data'};
  const wrong = (text,glyph='offline') => ({text,tone:'wrong',glyph});
  const word = value => typeof value==='string' ? value[0]?.toUpperCase()+value.slice(1) : '';

  function readScene(now=Date.now(),api=window.HomeDenLiveView) {
    const status=api?.status?.();
    if(status?.siteId!=='victoria' || !status.mounted) return {};
    const facts=api.graphObservations?.(), body=status.body;
    const timestamp=Number.isFinite(facts?.age_s)?now-facts.age_s*1000:null;
    const bodyTime=body?.frames>0 && Number.isFinite(body.since_s)?now-body.since_s*1000:null;
    const pictureTime=facts?.camera_available ? Number.isFinite(facts.picture_age_s)?now-facts.picture_age_s*1000:timestamp : null;
    return {occupancy:{present:facts?.occupied,at:timestamp,source:'Frigate'},
      camera:{name:'OAK-D Pro',at:pictureTime,tooDark:facts?.too_dark,offline:facts?.camera_failed || status.stream==='closed' && body?.stream!=='open'},
      perception:{count:facts?.people,at:Number.isFinite(facts?.people_age_s)?now-facts.people_age_s*1000:pictureTime,
        offline:facts?.age_s>=60 && bodyTime!==null && now-bodyTime<3000},
      activity:{word:facts?.word,basis:facts?.activity_basis,at:Number.isFinite(facts?.word_age_s)?now-facts.word_age_s*1000:null,
        open:facts?.qwen==='off'?false:facts?.qwen==='asking'?true:null,failed:facts?.qwen==='unavailable'}};
  }

  function denRecording(lab) {
    if (lab?.mode!=='real' || lab.siteId!=='victoria' || lab.status!=='ready') return false;
    const isDen=session=>session?.site_id==='victoria' && session.camera_id==='den';
    const recording=session=>session?.state==='recording' || session?.state==='on';
    if (isDen(lab.activeSession)) return recording(lab.activeSession);
    return lab.sessions?.some(session=>isDen(session) && recording(session)) ?? false;
  }

  function graphGeometry(width,height,open) {
    const layout = DS.DenTray.layout(width,height);
    const side = open && !layout.sheet ? layout.width : 0;
    const phone = layout.sheet && !layout.tablet;
    const left = phone ? 12 : 160;
    const right = width - (phone ? 12 : side ? side+24 : 140);
    const minCard = (width-layout.width-24-160-96)/5;
    const large = !layout.sheet && minCard>=140;
    const card = Math.min(large?156:128,Math.floor((right-left-96)/5));
    const joined = layout.tablet || phone || card<112;
    const folded = phone || (joined && !layout.tablet && right-left<440);
    const margin = phone?12:16;
    const span = joined && folded && !phone ? width-side-2*margin : right-left;
    const rail = joined ? Math.min(span,phone||folded?Infinity:5*128) : card*5+96;
    const start = joined && folded ? margin : Math.max(left,Math.min((width-side-rail)/2,right-rail));
    return {phone,tablet:layout.tablet,sheet:layout.sheet,large,joined,folded,side,left:start,width:rail};
  }

  // No count, empty room, and an old observation have different meanings.
  // Source times remain attached to the reading; repaints do not refresh them.
  function graphValues({scene={},brain,coordinator,fixtures,correction,recording,cameraOpen,cameraHealth,pictureStatusVisible,offline,now=Date.now(),joined=false}) {
    const values=Object.fromEntries(stations.map(s=>[s,waiting]));
    if(offline) return values;
    const liveBrain=brain?.online===true && brain.state?.schema==='activity-lighting-state-1' ? brain.state : null;
    const generated=liveBrain?.generated_at;
    const brainAge=Number.isFinite(generated) ? Math.max(0,now/1000-generated) : Infinity;
    const brainInputAge=Number.isFinite(liveBrain?.inputs?.occupancy_age_s)?brainAge+liveBrain.inputs.occupancy_age_s:Infinity;
    const occ=scene.occupancy;
    const freshOccupancy=typeof occ?.present==='boolean' && Number.isFinite(occ.at) && now-occ.at<=3000;
    if(occ?.offline) values.occupancy=wrong('Offline');
    else if(freshOccupancy) values.occupancy={text:occ.present?'Occupied':'Empty'};
    else if(typeof liveBrain?.occupancy?.present==='boolean' && brainInputAge<=3) values.occupancy={text:liveBrain.occupancy.present?'Occupied':'Empty'};
    const cam=cameraHealth ? {...scene.camera,offline:false,...cameraHealth} : scene.camera;
    const age=Number.isFinite(cam?.at)?Math.max(0,(now-cam.at)/1000):null;
    const cameraOffline=cam?.offline || age!==null && age>=3;
    if(cameraOpen && cam?.name && (!joined || pictureStatusVisible)) values.camera={text:cam.name};
    else if(cameraOffline) values.camera=wrong('Offline');
    else if(age!==null) values.camera={text:recording?'Recording':cam.tooDark?'Too dark':'Live'};
    const frame=scene.perception;
    const hasCount=Number.isInteger(frame?.count) && Number.isFinite(frame?.at);
    const count=hasCount?frame.count:liveBrain?.occupancy?.people_count;
    const pAge=hasCount?Math.max(0,(now-frame.at)/1000):brainInputAge;
    if(Number.isInteger(count) && count>=0 && pAge<60) {
      const label=count===0?'No one':count===1?'1 person':count+' people';
      const step=pAge>=30?30:pAge>=10?10:pAge>=3?3:0;
      values.perception=step?{text:joined?step+' s ago':label+' · '+step+' s',tone:'stale',spoken:label+', '+step+' seconds ago, out of date'}:{text:label};
    } else if(frame?.offline===true && values.camera.text==='Live') values.perception=wrong('Offline');
    if(joined && !pictureStatusVisible && ['Offline','Recording','Too dark'].includes(values.camera.text)) {
      values.perception=values.camera.text==='Offline'?wrong('No video'):values.camera;
    }
    const gate=scene.activity;
    const reported=liveBrain?.activity;
    let activitySource=null;
    if(age!==null && !cameraOffline && !frame?.offline) {
      activitySource='Qwen';
      if(gate?.failed) values.activity=wrong('No reply','alert');
      else if(gate?.word && activities[gate.word] && Number.isFinite(gate.at) && now-gate.at<10000) values.activity={text:activities[gate.word]};
      else if(activities[reported?.label] && Number.isFinite(reported.age_s) && reported.age_s+brainAge<10) {
        values.activity={text:activities[reported.label]};activitySource='Lighting brain';
      }
      else if(typeof gate?.open==='boolean') values.activity={text:gate.open?'Asking':'Not asked'};
    }
    if(['reading','working','resting'].includes(correction)) {
      const saved=fixtures?.mode==='installed' && (fixtures.savedCorrection?.(correction) ?? fixtures.rows?.some(row=>{
        const entry=fixtures.receipt?.(row.id);
        return entry?.op==='save' && entry.task===correction && !!entry.preference && entry.delivery?.getState().phase==='confirmed';
      }));
      values.activity={text:activities[correction],tone:saved?'you':undefined,observer:activitySource};activitySource='You';
    }
    const manual=fixtures?.mode==='installed' && fixtures.rows?.some(row=>{
      if (fixtures.ownerChange) return !!fixtures.ownerChange(row.id);
      const entry=fixtures.receipt?.(row.id);
      return entry?.op==='send' && entry.actual?.status==='confirmed' && entry.delivery?.getState().phase==='confirmed';
    });
    const state=coordinator?.state ?? coordinator;
    const decision=DS.denCompletedDecision?.(state);
    const outcome=DS.denDecisionOutcome?.(decision);
    if(manual) values.light={text:'Yours',tone:'you'};
    else if(outcome?.state==='failed') values.light=wrong('Failed','alert');
    else if(outcome?.state==='trial' || outcome?.state==='kept') values.light={text:'No change'};
    else if(outcome?.state==='adjusted') values.light={text:'Adjusted'};
    const sources={occupancy:freshOccupancy || occ?.offline?occ.source:'Lighting brain',camera:'OAK-D Pro',
      perception:hasCount || frame?.offline?'den-live':'Lighting brain',activity:activitySource,light:manual?'Installed control':'Coordinator'};
    return Object.fromEntries(stations.map(key=>[key,{...values[key],source:values[key]===waiting?null:sources[key]}]));
  }

  function keys(touch,virtual) {
    const mac=/Mac|iPhone|iPad/.test(navigator.platform), mod=mac?'⌘':'Ctrl', shift=mac?'⇧':'Shift';
    return touch ? [['Orbit','Drag'],['Zoom','Pinch'],[virtual?'Aim or paint it':'Its level',virtual?'Hold a light, drag':'Hold a light, drag out'],
      ['One pulse','Tap a sensor'],['Look through it','Tap the lens']] :
      [['Reset view',['H']],['This list',['?']],['Orbit','Drag'],['Pan',[shift,'drag']],['Zoom','Wheel'],
        [virtual?'Aim or paint it':'Its level',virtual?'Drag a light':'Drag from a light'],['Look through it','Click the lens'],
        [virtual?'Orbit, or aim a light':'Orbit',['←','→']],['Tilt, or a light’s level',['↑','↓']],['Zoom',['+','−']],
        ['Step through devices',['N','P']],['Undo',[mod,'Z']],['Redo',mac?[shift,mod,'Z']:[mod,shift,'Z']],['Step back',['Esc']]];
  }

  function KeyLegend({label,value}) {
    if(!Array.isArray(value))return value;
    const glyphs={'←':['key-left','Left arrow'],'→':['key-right','Right arrow'],'↑':['key-up','Up arrow'],'↓':['key-down','Down arrow'],
      '+':['plus','Plus'],'−':['minus','Minus'],'⇧':['key-shift','Shift'],'⌘':['key-command','Command']};
    const chord=['Pan','Undo','Redo'].includes(label);
    const contents=value.map((key,i)=><React.Fragment key={key}>
      {chord && i>0 && <><span aria-hidden="true">+</span><span className="ds-den-sr"> plus </span></>}
      {key==='drag' ? key : <kbd data-glyph={glyphs[key] ? true : undefined}>{glyphs[key] ?
        <><DS.ControlIcon name={glyphs[key][0]} small/><span className="ds-den-sr">{glyphs[key][1]}</span></> : key}</kbd>}
    </React.Fragment>);
    return chord ? <kbd className="ds-scan-chord">{contents}</kbd> : contents;
  }

  function FlowArrow({value,lit,empty,upstream}) {
    const arrow=useRef(null), previous=useRef(value);
    useEffect(()=>{
      const last=previous.current;previous.current=value;
      if(empty || last.text===value.text || last.source==='You' || value.source==='You' || last.tone==='you' || value.tone) return;
      const el=arrow.current;
      const style=getComputedStyle(el);
      const rise=parseFloat(style.getPropertyValue('--ds-motion-fade-quick-duration'));
      const fall=parseFloat(style.getPropertyValue('--ds-motion-fade-light-duration'));
      const animation=el.animate([{color:style.color},{color:'white',offset:rise/(rise+fall)},{color:style.color}],
        {duration:rise+fall,easing:'ease-out'});
      return ()=>animation.cancel();
    },[value.text,value.tone,empty]);
    const weak=['waiting','wrong','stale'].includes(upstream?.tone);
    return <svg ref={arrow} aria-hidden="true" className="ds-scan-wire" data-lit={lit || undefined} data-weak={weak || undefined} viewBox="0 0 24 12">
      {!empty && <g fill="none" strokeLinecap="round" strokeLinejoin="round"><path d="M6 6h12l-4-3.5M18 6l-4 3.5" stroke="black" strokeOpacity=".6" strokeWidth="3.5"/>
        <path d="M6 6h12l-4-3.5M18 6l-4 3.5" stroke="currentColor" strokeWidth="1.5"/></g>}</svg>;
  }

  // The button owns the spoken value. Only changed glyphs move in this visual copy.
  function StationValue({value}) {
    const host=useRef(null),before=useRef(null);
    const parts=value.text.match(/\d|[^\d]+/g) || [];
    useLayoutEffect(()=>{
      const prior=before.current;
      before.current={parts,text:value.text,color:getComputedStyle(host.current).color};
      if(!prior || prior.text===value.text)return;
      const previousNumber=parseInt(prior.text,10),nextNumber=parseInt(value.text,10);
      const down=Number.isFinite(previousNumber) && nextNumber<previousNumber || prior.text==='Yours';
      const reduced=matchMedia('(prefers-reduced-motion:reduce)').matches;
      const style=getComputedStyle(host.current);
      const duration=parseFloat(style.getPropertyValue('--ds-motion-spring-control-duration'));
      const fade=parseFloat(style.getPropertyValue('--ds-motion-fade-quick-duration'));
      const easing=style.getPropertyValue('--ds-motion-spring-control-easing').trim();
      const animations=[],clones=[];
      Array.from(host.current.children).forEach((slot,i)=>{
        const next=slot.firstElementChild,old=prior.parts[i];
        const digit=/^\d$/.test(parts[i]);
        if(old===parts[i] || reduced && digit)return;
        const distance=(down?-1:1)*(digit?100:6),unit=digit?'%':'px';
        const enter=delta=>'translateY('+delta+unit+')';
        animations.push(next.animate([{opacity:0},{opacity:1}],{duration:fade,easing:'ease-out'}));
        if(!reduced)animations.push(next.animate([{transform:enter(distance)},{transform:'none'}],{duration,easing}));
        if(old===undefined)return;
        const shadow=next.cloneNode(false);shadow.textContent=old;shadow.className='ds-scan-old-value';shadow.style.color=prior.color;
        slot.append(shadow);clones.push(shadow);
        if(!reduced)animations.push(shadow.animate([{transform:'none'},{transform:enter(-distance)}],{duration,easing}));
        const exiting=shadow.animate([{opacity:1},{opacity:0}],{duration:fade,easing:'ease-out',fill:'forwards'});
        exiting.onfinish=()=>shadow.remove();animations.push(exiting);
      });
      return ()=>{animations.forEach(a=>a.cancel());clones.forEach(el=>el.remove());};
    },[value.text]);
    return <span className="ds-scan-value">{value.glyph && <DS.ControlIcon name={value.glyph} small/>}
      <span ref={host} aria-hidden="true">{parts.map((part,i)=><span key={i} className="ds-scan-piece"
        data-digit={/^\d$/.test(part) || undefined}><span>{part}</span></span>)}</span></span>;
  }

  function StationAnnouncements({values,shown}) {
    const [message,setMessage]=useState(''),last=useRef(new Map());
    const snapshot=JSON.stringify(stations.map(key=>values[key].tone==='waiting'?null:
      values[key].tone==='wrong' && !(key==='perception' && values[key].text==='No video')?values[key].text:''));
    useEffect(()=>{
      if(!shown){last.current.clear();setMessage('');return;}
      const settled=JSON.parse(snapshot);
      const timer=setTimeout(()=>{
        const notices=[];
        stations.forEach((key,i)=>{
          const fault=settled[i],prior=last.current.get(key);
          if(fault===null || fault===prior)return;
          if(fault)notices.push(word(key)+' '+fault.toLowerCase());
          else if(prior)notices.push(word(key)+' back');
          last.current.set(key,fault);
        });
        if(notices.length)setMessage(notices.join('. '));
      },1000);
      return ()=>clearTimeout(timer);
    },[snapshot,shown]);
    return <span role="status" aria-atomic="true" className="ds-den-sr">{message}</span>;
  }

  function ScanView({geometry,mode,view,onViewChange,actions,open,hide,cameraOpen,onViewFocus}) {
    const [shown,setShown] = useState(false), [help,setHelp]=useState(false);
    const [resetCount,setResetCount]=useState(0);
    const [,refreshZoom]=useState(0);
    const trigger=useRef(null), first=useRef(null), list=useRef(null), foot=useRef(null), popup=useRef(null);
    const [pages,setPages]=useState(null);
    const previousHeight=useRef(null);
    const uid=useId(), keyboardOpen=useRef(false), focusAfter=useRef(null);
    const touch=geometry.phone || matchMedia('(pointer:coarse)').matches;
    const size=geometry.sheet || touch?'phone':'desktop';
    const limit=typeof actions.zoomAt==='function'?actions.zoomAt():null;
    useEffect(()=>{setShown(false);setHelp(false);},[open,hide,cameraOpen]);
    useLayoutEffect(()=>{
      if(shown && help && keyboardOpen.current)list.current?.focus({preventScroll:true});
    },[shown,help]);
    useLayoutEffect(()=>{
      const body=pages, page=body?.querySelector('.ds-scan-view-scroll:not([data-off])');
      if(!shown || !page)return;
      const from=previousHeight.current;
      previousHeight.current=null;
      const to=body.getBoundingClientRect().height;
      const style=getComputedStyle(body);
      const anim=from!=null && from!==to && !matchMedia('(prefers-reduced-motion:reduce)').matches
        ? body.animate([{height:from+'px'},{height:to+'px'}],{
          duration:200,easing:style.getPropertyValue('--ds-motion-spring-control-easing').trim()}) : null;
      function edges(){
        const end=page.scrollHeight-page.clientHeight-page.scrollTop;
        page.style.setProperty('--fade-start',Math.min(24,Math.max(0,page.scrollTop))+'px');
        page.style.setProperty('--fade-end',Math.min(24,Math.max(0,end))+'px');
      }
      edges();
      const observer=new ResizeObserver(edges);observer.observe(page);
      page.addEventListener('scroll',edges,{passive:true});
      return ()=>{anim?.cancel();observer.disconnect();page.removeEventListener('scroll',edges);};
    },[shown,help,mode,size,pages]);
    function close() {setShown(false);setHelp(false);}
    function reset() {
      if(!actions.reset || actions.locked) return;
      actions.reset();setResetCount(n=>n+1);
      const focusScan=()=>trigger.current?.closest('.apt-home-shell')?.querySelector('[data-den-scan-room]')?.focus({preventScroll:true});
      if(shown) focusAfter.current=focusScan;else focusScan();
      close();
    }
    function toggleHelp(keyboard) {
      keyboardOpen.current=keyboard;
      if(help && keyboard)foot.current?.focus({preventScroll:true});
      previousHeight.current=shown ? pages?.getBoundingClientRect().height : null;
      setHelp(!help);setShown(true);
    }
    useEffect(()=>{
      function key(e) {
        if(hide || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey ||
          e.target.closest?.('input:not([data-den-scan-device]),textarea,select,[contenteditable=true]')) return;
        const stage=e.target.matches?.('[data-den-scan-room],[data-home-apartment-view],canvas');
        const scope=e.target.closest?.('.ds-scan-view,.ds-scan-view-popup,[data-den-scan-device],[data-scan-mark]');
        if(!scope && !(stage && e.target.closest('.apt-home-shell[data-den-design=on]'))) return;
        if(e.key==='Escape' && shown){
          e.preventDefault();e.stopPropagation();focusAfter.current=()=>trigger.current?.focus({preventScroll:true});close();
        }else if(e.key==='?') {e.preventDefault();e.stopPropagation();if(!e.repeat)toggleHelp(true);}
        else if((e.key.toLowerCase()==='h' || e.key==='Home' && stage) &&
          actions.reset && !actions.locked) {e.preventDefault();e.stopPropagation();if(!e.repeat)reset();}
      }
      document.addEventListener('keydown',key,true);
      return ()=>document.removeEventListener('keydown',key,true);
    });
    function change(key,next) {
      onViewChange?.({...view,[key]:next});
      if(key==='graph' && !next) onViewFocus?.();
    }
    function step(label,callback,minus,plus,low,high) {
      return <div className="ds-scan-step" role="group" aria-label={label}><span>{label}</span>
        {[-1,1].map(dir=><DS.Button key={dir} kind="ghost" iconOnly layout={size} label={label+' '+(dir<0?minus[0]:plus[0])}
          icon={dir<0?minus[1]:plus[1]} disabled={!callback || actions.locked} render={<button aria-disabled={(dir<0?low:high) || undefined}/>}
          onPress={()=>{callback?.(dir);if(label==='Zoom')refreshZoom(n=>n+1);}}/>)}</div>;
    }
    return <div className="ds-scan-view" hidden={hide} style={{'--ds-scan-side':geometry.side+'px'}}>
      <span className="ds-den-sr" role="status" aria-atomic="true">{resetCount>0 && <span key={resetCount}>View reset</span>}</span>
      <Popover.Root open={shown && !hide} onOpenChange={(val,details)=>{
        if(val) keyboardOpen.current=details.event?.type==='keydown'||details.event?.detail===0;
        setShown(val);if(!val)setHelp(false);
      }}>
        <DS.Button kind="secondary" surface="glass" icon="layers" label="View" layout={size} buttonRef={trigger}
          haspopup="dialog" expanded={shown && !hide} aria-controls={shown?uid+'-view':undefined} render={<Popover.Trigger/>}/>
        {shown && ReactDOM.createPortal(<div className="ds-scan-view-dismiss" onPointerDown={e=>{e.preventDefault();e.stopPropagation();
          focusAfter.current=()=>trigger.current?.focus({preventScroll:true});close();}}/>,trigger.current?.closest('.apt-home-shell') || document.body)}
        <Popover.Portal><Popover.Positioner className="ds-scan-view-position" side="top" align="end" sideOffset={8}
          collisionAvoidance={{side:'none',align:'shift'}}
          collisionPadding={{top:geometry.phone?(view.graph?120:64):(view.graph?76:56),bottom:8,left:8,right:8}}>
          <Popover.Popup ref={popup} id={uid+'-view'} className="ds-scan-view-popup" aria-label="View" data-size={size}
            onKeyDownCapture={DS.controlInputs.preventRepeat}
            initialFocus={()=>{(keyboardOpen.current?(help?list.current:first.current):popup.current)?.focus({preventScroll:true});return false;}}
            finalFocus={()=>{if(!focusAfter.current)return true;const fn=focusAfter.current;focusAfter.current=null;fn();return false;}}>
            <div ref={setPages} className="ds-scan-view-pages">
            <div className="ds-scan-view-scroll" data-off={help || undefined} inert={help ? '' : undefined} aria-hidden={help || undefined}>
              <button type="button" ref={first} className="ds-scan-command" aria-keyshortcuts="H" disabled={actions.locked || !actions.reset} onClick={reset}>Reset view</button>
              {step('Turn',actions.turn,['left','chevron-left'],['right','chevron-right'])}
              {step('Zoom',actions.zoom,['out','minus'],['in','plus'],limit==='min',limit==='max')}
              <hr/><DS.Segmented surface="menu" width="fill" size={size} ariaLabel="Scan look"
                options={actions.pointsOnly?looks.map(option=>({...option,disabled:option.value!=='points'})):looks}
                value={actions.pendingLook || actions.look || ''} disabled={!actions.setLook || actions.locked} onValueChange={v=>actions.setLook?.(v)}/>
              <span className="ds-den-sr" role="status">{actions.pendingLook ? 'Loading '+looks.find(option=>option.value===actions.pendingLook)?.label :
                actions.failedLook ? (looks.find(option=>option.value===actions.failedLook)?.label || 'View')+' unavailable' : ''}</span>
              <div role="group" aria-label="Layers">{layers.map(([key,label])=><DS.Choices kind="checkbox" label={label} key={key} size={size}
                checked={view[key]===true} onCheckedChange={next=>change(key,next)}/>)}</div>
            </div>
            <dl id={uid} ref={list} data-off={!help || undefined} inert={!help ? '' : undefined} aria-hidden={!help || undefined} tabIndex={-1}
              aria-label={touch?'Gestures':'Gestures and keys'} className="ds-scan-keys ds-scan-view-scroll">
              {keys(touch,mode==='virtual').map(([label,value],i)=><div key={label+String(value)} data-gap={!touch && (i===2 || i===7) || undefined}>
                <dt>{label}</dt><dd><KeyLegend label={label} value={value}/></dd></div>)}
            </dl></div>
            <div className="ds-scan-foot"><hr data-faded={help || undefined}/><button type="button" className="ds-scan-command" ref={foot}
              aria-expanded={help} aria-controls={uid} aria-keyshortcuts="?" onClick={e=>toggleHelp(e.detail===0)}>{touch?'Gestures':'Gestures and keys'}</button></div>
          </Popover.Popup>
        </Popover.Positioner></Popover.Portal>
      </Popover.Root>
    </div>;
  }

  function DenScanChrome({room,fixtures,mode,coordinator,correction,open,page,view,onViewChange,onNavigate,onStationToggle,onHideGraphDetail,
    onEcho,echo,scanActions=room?.scanActions || {},cameraOpen=false,cameraHealth,pictureStatusVisible=false,recording=false,scene=room?.scanReadings,offline=false}) {
    const [windowSize,setWindowSize]=useState(()=>[window.innerWidth,window.innerHeight]);
    const [now,setNow]=useState(()=>Date.now());
    const dwell=useRef(null);
    useLayoutEffect(()=>{const size=()=>setWindowSize([window.innerWidth,window.innerHeight]);
      window.addEventListener('resize',size);return ()=>window.removeEventListener('resize',size);},[]);
    useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return ()=>{clearInterval(timer);clearTimeout(dwell.current);};},[]);
    const geometry=graphGeometry(...windowSize,open);
    const values=graphValues({scene:scene || readScene(now),brain:scanActions.brain,coordinator,fixtures,correction,recording,cameraOpen,cameraHealth,pictureStatusVisible,now,joined:geometry.folded,
      offline:offline || coordinator?.offline===true});
    const roles=stations.filter(key=>key!=='camera' || !geometry.folded);
    const touchStation=useRef(null);
    useEffect(()=>{
      if(touchStation.current && (!open || touchStation.current!==page?.kind)) {
        touchStation.current=null;onEcho?.(null);
      }
    },[open,page?.kind]);
    const hideCorner=geometry.sheet && open || cameraOpen;
    const stop=()=>{clearTimeout(dwell.current);onEcho?.(null);};
    function station(key) {
      if(onStationToggle) onStationToggle(key);else onNavigate?.({kind:key});
    }
    function railKey(e) {
      if(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !['Home','End'].includes(e.key)) return;
      const buttons=e.currentTarget.querySelectorAll('button.ds-scan-card');
      e.preventDefault();e.stopPropagation();
      buttons[e.key==='Home'?0:buttons.length-1]?.focus({preventScroll:true});
    }
    return <><Toolbar.Root hidden={!view.graph || (cameraOpen && windowSize[1]<500)} aria-label="Inference graph" data-apt-view-inset={view.graph?'top':undefined}
      loopFocus={false} className="ds-scan-rail" onKeyDownCapture={railKey} data-joined={geometry.joined || undefined} data-large={geometry.large || undefined}
      data-phone={geometry.phone || undefined} style={{width:geometry.width,left:geometry.left,'--ds-scan-stations':roles.length}}>
      {!geometry.joined && ['occupancy','activity'].includes(echo) && <svg className="ds-scan-gate" aria-hidden="true" width={geometry.width} height="10">
        {(()=>{const card=(geometry.width-96)/5, a=card/2,b=(card+24)*3+card/2;return <>
          <path d={`M ${a} 10 V 2 H ${b} V 10`} stroke="black" strokeOpacity=".6" strokeWidth="3" fill="none"/>
          <path d={`M ${a} 10 V 2 M ${b} 2 V 10`} stroke="white"/><path d={`M ${a+1} 2 H ${b-1}`} stroke="white" strokeDasharray="2 2"/></>;})()}
      </svg>}
      {roles.map((key,i)=>{
        const value=values[key], title=word(key), selected=open && page?.kind===key;
        return <React.Fragment key={key}>{i>0 && !geometry.joined && <FlowArrow value={value} upstream={values[roles[i-1]]} empty={i===1} lit={echo===key || echo===roles[i-1]}/>}
          <Toolbar.Button className="ds-scan-card" data-role={key} data-tone={value.tone} data-lit={echo===key || undefined}
            aria-label={title+': '+(value.spoken||value.text)} aria-expanded={!!selected} aria-controls="den-ds-tray"
            aria-current={key==='camera' && cameraOpen?'true':undefined} onClick={e=>{
              if(e.nativeEvent.pointerType==='touch') {touchStation.current=selected?null:key;onEcho?.(touchStation.current);}
              station(key);
            }}
            onPointerEnter={e=>{if(e.pointerType==='mouse'||e.pointerType==='pen'){clearTimeout(dwell.current);dwell.current=setTimeout(()=>onEcho?.(key),200);}}}
            onPointerLeave={e=>{if(e.pointerType!=='touch'&&!e.currentTarget.matches(':focus-visible'))stop();}}
            onFocus={e=>{if(e.currentTarget.matches(':focus-visible'))onEcho?.(key);}} onBlur={()=>{if(!touchStation.current)stop();}}>
            <span className="ds-scan-role">{title}</span><StationValue value={value}/>
          </Toolbar.Button></React.Fragment>;
      })}
    </Toolbar.Root><StationAnnouncements values={values} shown={view.graph && !offline}/>
    <ScanView geometry={geometry} mode={mode} view={view} onViewChange={onViewChange} actions={scanActions} open={open}
      hide={hideCorner} cameraOpen={cameraOpen} onViewFocus={()=>{if(open && stations.includes(page?.kind))onHideGraphDetail?.();}}/>
    </>;
  }
  DS.DenScanChrome=DenScanChrome;
  DS.denScanGraph={geometry:graphGeometry,values:graphValues,readScene,denRecording};
})();
