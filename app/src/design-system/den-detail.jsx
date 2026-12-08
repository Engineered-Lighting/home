(() => {
  const DS = window.HomeDS;
  const text = value => typeof value === 'string' ? value.trim() : '';
  const scalar = value => typeof value === 'number' && Number.isFinite(value) ? String(value) : text(value);
  const words = value => text(value).replaceAll('_', ' ');
  const fixtureLabel = row => row?.name || 'Fixture';
  const writeClipboard = value => navigator.clipboard.writeText(value);

  function DenLinkRow({label, meta, onPress, href, id, ariaLabel, metaTone}) {
    return <div className="ds-den-link-row" id={id} data-meta-tone={metaTone}><DS.Button kind="link" size="row"
      label={label} meta={meta} ariaLabel={ariaLabel} onPress={onPress} href={href}/></div>;
  }

  function DenFacts({items = [],size='desktop'}) {
    const facts = items.filter(row => row && scalar(row.value));
    if (!facts.length) return null;
    const hasCopy = facts.some(row => row.copy || row.onCopy);
    return <dl className="ds-den-facts" data-copy={hasCopy || undefined}>
      {facts.map(row => <div key={row.key} data-tone={row.tone} data-copy-row={(row.copy || row.onCopy) ? true : undefined}><dt>{row.key}</dt><dd><span>{row.value}</span>
        {(row.copy || row.onCopy) && <DS.Button kind="ghost" iconOnly behavior="copy" icon="copy" layout={size} hang={row.hang}
          label={row.copyLabel || 'Copy ' + row.key} onPress={row.onCopy || (() => writeClipboard(String(row.value)))}/>}
      </dd></div>)}</dl>;
  }

  function DenDisclosure({label, children}) {
    return <details className="ds-den-disclose"><summary>{label}<DS.ControlIcon name="chevron-right" small/></summary>{children}</details>;
  }

  function Heading({role, source, title, line, hidden = false}) {
    return <header className="ds-den-detail-head">
      {(role || source) && <p className="ds-den-eyebrow">{role && <span>{role}</span>}{source}</p>}
      <h2 className={hidden?'ds-den-visually-hidden':undefined} tabIndex="-1">{title}</h2>
      {line && <p className="ds-den-detail-lead">{line}</p>}
    </header>;
  }

  function links(entries, open) {
    return <div className="ds-den-detail-links">{entries.filter(Boolean).map(([label, kind, extra, meta]) =>
      <DenLinkRow key={label} label={label} meta={meta} onPress={() => open(kind,extra)}/>)}</div>;
  }

  const evidence = entry => entry?.decision && typeof entry.decision === 'object' ? entry.decision : entry;
  const percent = raw => Number.isInteger(raw) && raw >= 0 && raw <= 255 ? Math.round(raw * 100 / 255) : null;
  function decisionOutcome(decision) {
    const none = {state:'unavailable',confirmed:[]};
    if (!decision) return none;
    if (decision.mode === 'shadow' || decision.actuation === 'shadow') return {...none,state:'trial'};
    const receipt = decision.receipt;
    const matched = !!decision.decision_id && receipt?.decision_id === decision.decision_id;
    if ((matched && ['refused','expired','lost_ownership'].includes(receipt.status)) || decision.actuation === 'failed') {
      return {...none,state:'failed'};
    }
    if (decision.decision === 'keep') return {...none,state:'kept'};
    if (decision.decision !== 'adjust') return none;
    if (!receipt && ['confirmed','applied'].includes(decision.actuation)) return {...none,state:'adjusted'};
    if (!matched || receipt.status !== 'accepted' || decision.mode !== 'live') return {...none,state:'pending'};
    const confirmed = Object.entries(receipt.confirmed_entities || {});
    const validReadback = ([entity,actual]) => entity.startsWith('light.') &&
      (actual?.on === false || actual?.on === true && percent(actual.brightness) !== null);
    if (!confirmed.length || confirmed.length !== receipt.confirmed_count || !confirmed.every(validReadback)) {
      return {...none,state:'pending'};
    }
    const areas = decision.local_reading?.areas;
    if (areas) {
      const targets = Array.isArray(decision.targets) ? decision.targets : [];
      if (!targets.length || targets.some(target=>!Array.isArray(areas[target?.area]) || !areas[target.area].length)) {
        return {...none,state:'pending'};
      }
      const expected = new Set(targets.flatMap(target=>areas[target.area]));
      if (confirmed.length !== expected.size || confirmed.some(([entity])=>!expected.has(entity))) return {...none,state:'pending'};
    }
    return {state:'adjusted',confirmed};
  }
  function decisionTitle(decision,rows=[]) {
    const {state,confirmed} = decisionOutcome(decision);
    if (!decision) return 'No decision yet';
    if (state === 'trial') return 'Previewed a lighting decision';
    if (state === 'failed') return 'Couldn’t confirm the lighting change';
    if (state === 'pending') return 'Proposed a lighting change';
    if (confirmed.length === 1) {
      const [entity,actual] = confirmed[0], local = decision.local_reading;
      const socket = local?.sockets?.[entity];
      const number = /(?:^|mount-)(\d\d)$/.exec(socket)?.[1];
      const name = (number && rows.find(row=>row.number===number)?.name || (number?'socket '+number:'the light')).toLowerCase();
      if (!actual.on) return 'Turned '+name+' off';
      const previous = local?.before?.[entity], level = percent(actual.brightness), from = percent(previous?.brightness);
      if (previous?.on === true && from !== null && from !== level) return (level>from?'Raised ':'Lowered ')+name+' to '+level+'%';
      return 'Set '+name+' to '+level+'%';
    }
    if (confirmed.length > 1) return 'Adjusted '+confirmed.length+' lights';
    if (text(decision.summary)) return decision.summary;
    if (state === 'kept') return 'Kept the lighting scene';
    if (state === 'adjusted') return 'Adjusted the lighting scene';
    return 'Latest lighting decision';
  }

  function activityWord(value) {
    const word = typeof value === 'string' ? value : value?.word || value?.activity;
    return word === 'computer_work' ? 'working' : words(word);
  }

  function activityHeading(data) {
    const station = data.stations?.activity, observation = data.observedActivity;
    const source = station?.source || 'Qwen';
    if (source === 'You') return {source:station.observer || source,title:'You chose '+station.text.toLowerCase()};
    const basis = observation?.basis || [];
    if (source === 'Qwen' && observation?.word && Number.isFinite(observation.at)) {
      const age = Math.max(0,(Date.now()-observation.at)/1000);
      if (age < 10 && !station?.glyph && station?.text !== '—') {
        const openBook = observation.word === 'reading' && basis.includes('book_in_hands') && basis.includes('book_pages_open');
        const title = openBook ? (basis.includes('seated_posture')?'Seated with an open book':'Holding an open book') :
          'Reported '+activityWord(observation.word);
        return {source,title,line:'Asked '+Math.round(age)+' s ago.'};
      }
    }
    const title = source === 'Lighting brain' && station?.text ? 'Reported '+station.text.toLowerCase() :
      station?.text === 'Not asked' ? 'No activity requested' : 'Waiting for an activity report';
    return {source,title};
  }

  function seatedAtSofa(decision) {
    return decision?.local_reading?.status === 'ready' && decision.local_reading.location === 'sofa';
  }

  function decisionFacts(decision) {
    const local = decision?.local_reading, activity = activityWord(decision?.activity);
    const captureMs = local?.activity_source === 'vision' ? local.timing?.visual_capture_to_judgment_ms : null;
    const ago = Number.isFinite(captureMs) && captureMs >= 0 ? ', '+Math.round(captureMs/1000)+' s before' : '';
    const seat = seatedAtSofa(decision);
    return [
      {key:'Activity',value:activity && activity[0].toUpperCase()+activity.slice(1)+ago},
      {key:'Where',value:seat?'On the sofa':''},
      {key:'People',value:seat?'1, seated':''},
      {key:'Reason',value:text(decision?.why) || text(decision?.reason)},
    ];
  }

  function decisionLine(decision) {
    const when = timeOf(decision);
    if (!when) return '';
    return seatedAtSofa(decision) ? 'You were on the sofa at '+when+'.' : 'Decided at '+when;
  }

  function lightReadback(row) {
    if (row.reason === 'offline') return 'Offline';
    if (row.readback === false) return 'Unavailable';
    if (row.on === false) return 'Off';
    return [Number.isFinite(row.brightness)?row.brightness+'%':'',Number.isFinite(row.kelvin)?row.kelvin+' K':''].filter(Boolean).join(' · ');
  }

  function Observations({decision}) {
    const notes=Array.isArray(decision?.notes) ? decision.notes.filter(note=>text(note?.reason)) : [];
    if (!notes.length) return null;
    return <DenDisclosure label="Fixture observations"><DenFacts items={notes.map((note,i)=>({
      key:'Observation '+(i+1),value:[text(note.fixture),words(note.reason)].filter(Boolean).join(' · ')}))}/></DenDisclosure>;
  }

  function technicalFacts(decision, state, row, source) {
    if (source === 'device' || source === 'fixture') return deviceFacts(row);
    const ha = state?.home_assistant;
    return [{key:'Source',value:{camera:'OAK-D Pro',activity:'Qwen',light:'Coordinator'}[source]},
      {key:'Decision',value:text(decision?.decision_id),copy:true},{key:'Version',value:text(decision?.version)},
      {key:'Delivery',value:words(decision?.actuation)},{key:'Receiver',value:ha?.fresh === true ? 'Fresh' : ha?.fresh === false ? 'Stale' : ''},
      {key:'Last report',value:Number.isFinite(ha?.age_s)?Math.round(ha.age_s)+' s ago':''},
      {key:'Receipt',value:text(row?.receipt?.id),copy:true}];
  }

  function deviceFacts(row, socket) {
    const channels = row?.channels || [];
    const entity = socket?.entity || row?.entityId;
    const low = row?.minKelvin, high = row?.maxKelvin;
    const proved = socket && typeof socket.verified === 'boolean' ? socket.verified :
      typeof row?.verified === 'boolean' ? row.verified : undefined;
    const supported=channels.filter(x=>x!=='power').map(x => x === 'kelvin' ? (Number.isFinite(low)&&Number.isFinite(high)?
      'Warmth '+low+'–'+high+' K':'Warmth') : x === 'brightness' ? 'Brightness 1–100%' : words(x)).join('\n');
    return [{key:'Model',value:text(row?.model) || 'Not reported'},
      {key:'Verified',value:proved === true?'Socket verified':''},
      {key:'Supports',value:proved === true && row?.reason!=='receiver_operator_approval_required'?supported:''},
      {key:'Approval',tone:'muted',value:row?.verified && row?.reason==='receiver_operator_approval_required'?'Waiting for operator approval':''},
      {key:'Entity',tone:'muted',value:text(entity),copy:true,hang:'end'}];
  }

  function timeOf(entry) {
    const stamp = entry?.completed_at ?? entry?.at ?? entry?.observedAt ?? entry?.emitted_ts ?? entry?.timestamp;
    if (typeof stamp !== 'string' && !Number.isFinite(stamp)) return '';
    const date = new Date(typeof stamp === 'number' && stamp < 1e12 ? stamp*1000 : stamp);
    return Number.isNaN(date.getTime())?'':date.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'America/Vancouver'});
  }

  function completedDecision(state) {
    const judgment = state?.lighting_judgment;
    if (judgment && judgment.status !== 'disabled' && judgment.mode !== 'off') {
      const item = Object.hasOwn(judgment,'last_completed') ? judgment.last_completed :
        ['judged','observed'].includes(judgment.status) ? judgment : null;
      if (text(item?.decision_id) && ['keep','adjust'].includes(item.decision)) return item;
      if (Object.hasOwn(judgment,'last_completed')) return null;
    }
    return state?.decision;
  }

  function currentManual(fixtures) {
    if (!fixtures?.receipt || fixtures.mode !== 'installed') return null;
    if (fixtures.ownerChange) return fixtures.rows.map(row=>({row,entry:fixtures.ownerChange(row.id)}))
      .filter(item=>item.entry).sort((a,b)=>b.entry.at-a.entry.at)[0] || null;
    return fixtures.rows.map(row => ({row,entry:fixtures.receipt(row.id)}))
      .filter(({entry}) => entry?.actual?.status === 'confirmed' && entry.op === 'send' &&
        entry.delivery.getState().phase === 'confirmed').sort((a,b)=>b.entry.at-a.entry.at)[0] || null;
  }

  function ReplaceButton({row,size,ready,busy,revision,onReplace}) {
    const {Popover}=window.BaseUI;
    const [opened,setOpened]=React.useState(null);
    const [width,setWidth]=React.useState(null);
    const cancel=React.useRef(null), anchor=React.useRef(null);
    const open=ready && opened!==null && opened===revision;
    React.useLayoutEffect(()=>{
      if(!open)return;
      const actions=anchor.current.parentElement;
      const measure=()=>{
        const row=actions.getBoundingClientRect(), remaining=row.right-anchor.current.getBoundingClientRect().left;
        // When both sentences cannot fit beside the trigger, use the full actions row.
        setWidth(size==='phone' || remaining<244 ? row.width : remaining);
      };
      measure();const observer=new ResizeObserver(measure);observer.observe(actions);return()=>observer.disconnect();
    },[open,size]);
    return <Popover.Root open={open} onOpenChange={next=>setOpened(next?revision:null)}>
      <DS.Button label="Replace device" layout={size} disabled={!ready} focusableWhenDisabled busy={busy}
        expanded={open} haspopup="dialog" buttonRef={anchor} render={<Popover.Trigger/>}/>
      <Popover.Portal container={anchor.current?.closest('.ds-den-tray') || undefined}>
        <Popover.Positioner className="ds-den-replace-position" anchor={anchor.current?.parentElement} side="bottom" align="end" sideOffset={8} collisionPadding={16}>
          <Popover.Popup className="ds-den-replace-confirm" aria-label="Replace device" data-size={size} style={{width:width ?? undefined}}
            initialFocus={cancel} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setOpened(null);}}}>
            <p>Victoria forgets this bulb.<br/>Socket {row.number} keeps its name and place.</p>
            <div className="ds-den-peer-actions"><DS.Button label="Cancel" layout={size} buttonRef={cancel} onPress={()=>setOpened(null)}/>
              <DS.Button label="Replace" layout={size} onPress={()=>{setOpened(null);onReplace();}}/></div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>;
  }

  function SocketSetup({row,map,perform,size,setWitness,onDismiss,children}) {
    const [ticket,setTicket]=React.useState(null), [declined,setDeclined]=React.useState(null);
    const [choice,setChoice]=React.useState(''),[pending,setPending]=React.useState(null);
    const [fault,setFault]=React.useState(''),[note,setNote]=React.useState('');
    const [verifiedMap,setVerifiedMap]=React.useState(null),[receipt,setReceipt]=React.useState(null);
    const lock=React.useRef(false), mounted=React.useRef(true), heading=React.useRef(null),deviceHeading=React.useRef(null),
      positive=React.useRef(null), identify=React.useRef(null), focusNext=React.useRef(null);
    const id=row?.id, socket=map?.sockets.find(s=>s.id===id);
    const place=(row?.name || {'01':'Front left','02':'Front right','03':'Rear right','04':'Rear left'}[row?.number] || 'socket').toLowerCase();
    const ready=!!socket && map.ready===true && typeof perform==='function';
    const unbound=Object.entries(map?.entities || {}).filter(([entity,label])=>
      text(entity) && text(label) && !map.sockets.some(s=>s.entity===entity));
    const entity=socket?.entity || (unbound.length===1?unbound[0][0]:unbound.find(([e])=>e===choice)?.[0]);
    const waiting=declined?.revision===map?.revision && declined?.entity===entity && !!declined;
    const asking=!!(ready && ticket && ticket.socket===id && ticket.revision===map.revision && ticket.entity===entity);
    const verifying=!!socket?.entity;
    const setup=!!socket && !socket.verified;
    React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
    React.useLayoutEffect(()=>{
      if(!asking || !setWitness)return;
      setWitness(id);return()=>setWitness(previous=>previous===id?null:previous);
    },[asking,id,setWitness]);
    React.useEffect(()=>{
      if(ticket && !asking)setTicket(null);
    },[ticket,asking]);
    React.useLayoutEffect(()=>{
      const ref=focusNext.current;
      if(ref?.current){ref.current.focus({preventScroll:true});focusNext.current=null;}
    });
    React.useEffect(()=>{
      if (!verifiedMap || map?.revision!==verifiedMap.revision || !socket?.verified || !row?.available ||
          !row.verified || !row.readback || !Number.isFinite(row.confirmedAt)) return;
      setVerifiedMap(null);setReceipt(new Date(row.confirmedAt).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}));
    },[verifiedMap,map?.revision,socket?.verified,row?.available,row?.verified,row?.readback,row?.confirmedAt]);
    React.useEffect(()=>{
      if(!receipt && !note)return;
      const duration=DS.readTiming();
      const timer=setTimeout(()=>{setReceipt(null);setNote('');},receipt?duration.receipt:duration.note);
      return ()=>clearTimeout(timer);
    },[receipt,note]);
    function cancel(no=false){
      if(lock.current)return;
      focusNext.current=no?heading:identify;
      if(no)setDeclined({entity,revision:map.revision});
      setTicket(null);setFault('');
    }
    async function act(action) {
      if(lock.current || !ready || (action==='confirm' && !asking) || (action==='identify' && !entity))return;
      const rev=map.revision;
      const packet=action==='identify'?{action,entity}:action==='confirm'?{action,socket:id,token:ticket.token}:
        {action:action==='flash'?'verify':action,socket:id};
      lock.current=true;setPending(action);setFault('');setNote('');setReceipt(null);
      if(action==='confirm'){setTicket(null);focusNext.current=heading;}
      try {
        const result=await perform(packet,rev);
        if(!mounted.current)return;
        if(result?.ok!==true)throw Error();
        if(action==='identify'||action==='verify'){
          if(!text(result.token) || result.revision!==rev || (result.entity!=null && result.entity!==entity))throw Error();
          focusNext.current=positive;setTicket({socket:id,entity,token:result.token,revision:rev});
        } else if(action==='flash')setNote('Flashing '+place);
        else if(action==='confirm' && result.verified===true){
          if(document.activeElement===heading.current)focusNext.current=deviceHeading;
          setVerifiedMap({revision:result.revision});
        }
        else {focusNext.current=action==='remove'?heading:identify;setDeclined(null);}
      } catch {
        if(mounted.current){setTicket(null);setFault(action==='remove'?'Couldn’t replace the bulb':action==='confirm'?'Couldn’t verify '+place:
          action==='flash'?'Couldn’t flash '+place:'Couldn’t reach the bulb');}
      } finally {lock.current=false;if(mounted.current)setPending(null);}
    }
    const checking=pending==='confirm',cancelCheck=checking && !!onDismiss;
    const checkGlyph=DS.useDelayedBusy(checking,{hold:true});
    const found=setup && !waiting && (!!entity || unbound.length>1);
    const showSetup=asking || checking || setup && !!map;
    const title=asking?'Is the '+place+' light blinking?':checking?'Checking '+place:
      found?(verifying?'Verify the '+place+' bulb':'Set up the new bulb'):'Waiting for the '+place+' bulb';
    const knownDevice=!!socket?.entity || (!socket && !!(row?.verified || row?.lastKnown?.verified));
    const reportedRow=row?.lastKnown?{...row,...row.lastKnown}:row;
    const facts=deviceFacts(reportedRow,socket).map(f=>f.key==='Entity' && !socket?.entity && found?{...f,value:entity}:f);
    if(!ready)facts.push({key:'Mapping',tone:'muted',value:'Socket identification unavailable'});
    const changeLabel=(verifying?'Verify':'Identify')+' socket '+row?.number;
    return <>
      {children}
      {showSetup && <section className="ds-den-device-block ds-den-setup" aria-label="Bulb setup" data-cancelable={asking || cancelCheck || undefined}
        onKeyDown={e=>{if((asking || cancelCheck) && e.key==='Escape'){e.preventDefault();e.stopPropagation();if(checking)onDismiss();else cancel();}}}>
        <header><h3 ref={heading} tabIndex="-1">{title}</h3>{(asking || cancelCheck) && <DS.Button label="Cancel" layout={size} kind="ghost" hang="end"
          ariaLabel={checking?'Cancel checking view and return to Controls':undefined} onPress={()=>checking?onDismiss():cancel()}/>}</header>
        {checking?<DS.Status text="Reading it back…" glyph={checkGlyph?'busy':'none'} size={size}/>:
         asking?<div className="ds-den-peer-actions"><DS.Button kind="primary" label="Yes, it's blinking" layout={size} buttonRef={positive} onPress={()=>act('confirm')}/>
           <DS.Button label="No, another light" layout={size} onPress={()=>cancel(true)}/></div>:
         fault?<><DS.Status text={fault} tone="wrong" glyph="alert" size={size}/><DS.Button label="Try again" kind="red" layout={size}
           disabled={!ready || !entity} onPress={()=>act(verifying?'verify':'identify')}/></>:
         found?<><p>{verifying?'Identify it again to verify this socket.':'It blinks so you can confirm where it is.'}</p>
           {!verifying && unbound.length>1 && <label>Bulb <select value={entity || ''} onChange={e=>setChoice(e.target.value)}>
             <option value="">Choose a bulb</option>{unbound.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}
           <DS.Button label={changeLabel} layout={size} kind="primary" buttonRef={identify} disabled={!ready || !entity} busy={pending==='identify'||pending==='verify'}
             onPress={()=>act(verifying?'verify':'identify')}/></>:<p>Fit it and switch it on.</p>}
      </section>}
      {receipt && <section className="ds-den-device-block ds-den-setup ds-den-setup-complete" aria-label="Bulb setup">
        <header><h3>Set up the new bulb</h3></header>
        <div role="status"><DS.Status text={'Set up '+receipt} tone="you" glyph="check" size={size}/></div>
      </section>}
      {(!socket || socket.entity || found && entity) && <section className="ds-den-device-block" aria-label="Device">
        <h3 tabIndex="-1" ref={deviceHeading}>Device</h3><DenFacts items={facts} size={size}/>
        {knownDevice && row.reason!=='receiver_operator_approval_required' && <div className="ds-den-peer-actions"><DS.Button label="Identify" layout={size} disabled={!ready || !socket?.verified || !row?.readback}
          focusableWhenDisabled busy={pending==='flash'} onPress={()=>act('flash')}/>
          <ReplaceButton row={row} size={size} ready={ready && !lock.current} busy={pending==='remove'} revision={map?.revision} onReplace={()=>act('remove')}/></div>}
        {note && <DS.Status text={note} size={size}/>}
        {fault && !showSetup && <DS.Status text={fault} tone="wrong" glyph="alert" size={size}/>}
      </section>}
    </>;
  }

  function CameraFrame({media={},analyzed,analysis,expanded,pictureOnly,size,roomCamera,lastPictureAt,recording,restoring,onRestored,onExpand,onRetry,onHealth}) {
    const {state,picture,videoVisible,videoRef,sharedVideo,mediaError}=media;
    const desc=React.useId(),spoken=React.useRef(''),frameElement=React.useRef(null),lookButton=React.useRef(null),
      [decodedVideo,setDecodedVideo]=React.useState(false);
    const [announcement,say]=React.useState('');
    const [now,setNow]=React.useState(Date.now);
    React.useEffect(()=>{const tick=setInterval(()=>setNow(Date.now()),250);return()=>clearInterval(tick);},[]);
    React.useLayoutEffect(()=>{
      const host=sharedVideo&&videoRef?.current;
      if(!host)return;
      const sync=()=>{
        const video=host.querySelector('video');
        setDecodedVideo(!!video&&video.videoWidth>0&&video.videoHeight>0);
      };
      host.addEventListener('loadeddata',sync,true);
      host.addEventListener('emptied',sync,true);
      sync();
      return ()=>{host.removeEventListener('loadeddata',sync,true);host.removeEventListener('emptied',sync,true);};
    },[sharedVideo,videoRef,videoVisible]);
    const camera=roomCamera || DS.denScanGraph?.readScene(now)?.camera;
    const lastRead=state?.mediaReadAt;
    const age=Number.isFinite(lastRead)?Math.max(0,(now-lastRead)/1000):null;
    const lostFeed=Number.isFinite(lastRead) && (age>=3 || state?.status==='unavailable' && !state.displayBufferedVideo);
    const offline=!!camera?.offline || lostFeed;
    const raw=!analysis && !offline && (picture || videoVisible && decodedVideo);
    const buffering=!!raw && (age>=1.5 || state?.displayBufferedVideo===true);
    const exact=analysis && analyzed?.url && analyzed;
    const hasImage=!!(raw || exact);
    const waitingAccess=state?.status==='verifying',blocked=state?.status==='ineligible';
    const failed=!analysis && !offline && (state?.status==='refused' || state?.status==='unavailable' || !!mediaError);
    const cold=!hasImage && !analysis && !failed && !offline;
    const showBusy=DS.useDelayedBusy(cold,{hold:true});
    React.useEffect(()=>{
      if(!restoring || expanded || (cold && !blocked && !waitingAccess))return;
      const drawerChanges=new MutationObserver(restoreFocus);
      let next,deadline;
      function focus(node,hiddenBy=node?.closest('[hidden],[inert]')) {
        if(!node?.isConnected || hiddenBy || !node.getClientRects().length)return false;
        node.focus({preventScroll:true});return document.activeElement===node;
      }
      function restoreFocus() {
        cancelAnimationFrame(next);
        drawerChanges.disconnect();
        const frame=frameElement.current,source=frame?.parentElement?.querySelector('.ds-segment-option[aria-pressed=true]');
        const target=hasImage?lookButton.current:source,hiddenBy=target?.closest('[hidden],[inert]');
        if(focus(target,hiddenBy)){onRestored();return;}
        // After an interrupted drawer transition, give the room its pose back
        // and place focus on an available navigation control.
        deadline??=performance.now()+2000;
        if(performance.now()>=deadline){
          if(!focus(source) && !focus(frame?.closest('.ds-den-tray')?.querySelector('[role=tab][aria-selected=true]')))
            focus(frame?.closest('.apt-home-shell')?.querySelector('.ds-den-place-button'));
          onRestored();return;
        }
        // Follow the drawer's readiness directly, including when the next 3D frame is late.
        if(hiddenBy)drawerChanges.observe(hiddenBy,{attributes:true,attributeFilter:['hidden','inert']});
        next=requestAnimationFrame(restoreFocus);
      }
      next=requestAnimationFrame(()=>{next=requestAnimationFrame(restoreFocus);});
      return ()=>{cancelAnimationFrame(next);drawerChanges.disconnect();};
    },[restoring,expanded,cold,blocked,waitingAccess,hasImage,onRestored]);
    const previous=Number.isFinite(lastRead)?lastRead:lastPictureAt;
    const time=Number.isFinite(previous)?new Date(previous).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}):'';
    const words=waitingAccess?'Verifying access…':blocked?'Camera unavailable':analysis ? (hasImage?'':'No analysis yet') : offline ?
      (expanded?'Video unavailable':time?'No picture since '+time:'No picture') : failed ?
      (expanded?'Video unavailable':'Couldn’t load the picture') : cold && showBusy ? (expanded?'Connecting to live video…':'Connecting…') : '';
    const held=buffering?(age===null?'Buffering':'Buffering · '+Math.round(age)+' s ago'):'';
    const viewStatus=hasImage && expanded ? held || (recording?'Recording':camera?.tooDark?'Too dark':'Live') : words;
    const lastSpoken=expanded?viewStatus:failed||cold?words:'';
    React.useEffect(()=>{
      const timer=setTimeout(()=>{if(lastSpoken && spoken.current!==lastSpoken){spoken.current=lastSpoken;say(lastSpoken);}else if(!lastSpoken){spoken.current='';say('');}},1000);
      return ()=>clearTimeout(timer);
    },[lastSpoken]);
    React.useEffect(()=>{
      if(analysis)return;
      if(lostFeed)onHealth({offline:true});
      else if(raw && Number.isFinite(lastRead))onHealth({at:lastRead,name:'OAK-D Pro'});
      else onHealth(null);
      return ()=>onHealth(null);
    },[analysis,lostFeed,Boolean(raw),lastRead,onHealth]);
    const name=exact?'Analyzed picture from the OAK-D Pro, '+exact.description:buffering?
      'Last picture from the OAK-D Pro'+(age===null?'':', '+Math.round(age)+' seconds old'):'Live picture from the OAK-D Pro';
    const line=exact ? [exact.description,exact.phase==='replay'?'Recorded frame':exact.timing].filter(Boolean).join(' · ') :
      raw ? held || (videoVisible?'Video · capture timing unavailable':state.preview?.timestamp_semantics==='decode_receipt_only'?
        'JPEG preview · capture timing unavailable':'JPEG preview') : '';
    return <><div ref={frameElement} className="ds-den-camera-frame" data-stale={buffering || exact?.phase==='stale' || undefined} data-empty={!hasImage || undefined}>
      {!analysis && videoRef && (sharedVideo?
        <div ref={videoRef} aria-hidden="true" hidden={offline || !videoVisible} style={{position:'absolute',inset:0}}/>:
        <video ref={videoRef} muted autoPlay playsInline aria-hidden="true" hidden={!raw || !videoVisible}
          onLoadedData={e=>setDecodedVideo(e.currentTarget.videoWidth>0 && e.currentTarget.videoHeight>0)} onEmptied={()=>setDecodedVideo(false)}/>)}
      {hasImage && !videoVisible && <img src={exact?exact.url:picture.url} alt={expanded || pictureOnly?name:''}/>}
      {hasImage && videoVisible && (expanded || pictureOnly) && <span className="ds-visually-hidden" role="img" aria-label={name}/>}
      {exact?.pose?.renderable && exact.width>0 && exact.height>0 && <svg aria-hidden="true" viewBox={'0 0 '+exact.width+' '+exact.height}>{(exact.pose.boxes || []).map((box,i)=>
        <g key={box.instance_id || i}><rect x={box.x} y={box.y} width={box.w} height={box.h} rx="2" className="under"/><rect x={box.x} y={box.y} width={box.w} height={box.h} rx="2"/></g>)}</svg>}
      {hasImage && !expanded && !pictureOnly && <button className="ds-den-camera-look" type="button" tabIndex={-1} aria-label="Look through the camera" aria-describedby={desc} onClick={onExpand}/>}
      {!expanded && !hasImage && <div className="ds-den-camera-empty">{words && <DS.Status text={words} tone={failed?'wrong':cold?'default':'muted'}
        glyph={failed?'alert':cold && !blocked?'busy':'none'} action={failed?'retry':'none'} actionAria="Try again: load the camera picture" onAction={onRetry} size={size}/>}</div>}
    </div><span className="ds-visually-hidden" id={desc}>{hasImage?name:''}</span>
    {expanded?<div className="ds-den-camera-view-status">{viewStatus && <DS.Status text={(size==='phone'?'OAK-D Pro · ':'')+viewStatus}
      glyph={offline||failed?'offline':(cold && !blocked)||buffering?'busy':'none'} surface="picture" size={size}/>}</div>:
      <><div className="ds-den-camera-meta">{line && <DS.Status text={line} glyph={buffering?'busy':'none'} tone={buffering?'default':'muted'} size={size}/>}</div>
        {!pictureOnly && hasImage && <DS.Button layout={size} label="Look through the camera" buttonRef={lookButton} onPress={onExpand}/>}</>}
    <span role="status" className="ds-visually-hidden">{announcement}</span></>;
  }

  DS.DenCameraSurface=function DenCameraSurface({host,expanded,pictureOnly,size,scene,roomCamera,allowed,verifying,lastPictureAt,recording,restoring,onRestored,identity,onExpand,onHealth}) {
    const [target]=React.useState(()=>document.createElement('div'));
    const [source,setSource]=React.useState('live'), [attempt,retry]=React.useReducer(n=>n+1,0);
    const analysis=!expanded && (pictureOnly || source==='analyzed');
    React.useEffect(()=>{
      if(host && verifying)void window.HomeCameraQuery?.validateAuthority?.();
    },[!!host,verifying]);
    React.useLayoutEffect(()=>{
      if(!host)return;
      host.appendChild(target);return ()=>target.remove();
    },[host,target]);
    React.useEffect(()=>{
      if(!host || !allowed || !analysis || !scene?.requestAnalyzedPicture)return;
      const request=scene.requestAnalyzedPicture;request(true);return ()=>request(false);
    },[host,allowed,analysis,scene?.requestAnalyzedPicture]);
    const props={expanded,analysis,pictureOnly,size,analyzed:allowed?scene?.analyzedPicture:null,roomCamera,lastPictureAt,recording,restoring,onRestored,onExpand,onHealth,onRetry:retry};
    const Owner=window.HomeApartmentOwnerCamera;
    return ReactDOM.createPortal(<div className="ds-den-camera-content" data-expanded={expanded || undefined}>
      {!expanded && !pictureOnly && <DS.Segmented options={[{value:'live',label:'Live'},{value:'analyzed',label:'Analyzed'}]}
        ariaLabel="Picture source" value={source} onValueChange={setSource} size={size}/>}
      {!analysis && allowed && host && Owner?<Owner key={attempt} identityKey={identity} renderMedia={media=><CameraFrame {...props} media={media}/>}/>:
        <CameraFrame {...props} media={allowed && analysis?{}:{state:{status:verifying?'verifying':allowed?'unavailable':'ineligible'}}}/>}
    </div>,target);
  };

  function DenDetail({page = {},data = {},fixtures = data.fixtures,onNavigate,onBack,onCorrectActivity,onHueAction,
    renderCamera,renderFixture,renderLesson}) {
    const {kind,fixtureId} = page;
    const row = data.fixture || fixtures?.byId?.(fixtureId);
    const state = data.coordinator;
    const decision = completedDecision(state);
    const history = (Array.isArray(data.history) ? data.history : []).filter(item=>!decision ||
      (evidence(item)?.decision_id && decision.decision_id ? evidence(item).decision_id!==decision.decision_id : evidence(item)!==decision));
    const media = React.useMemo(()=>window.matchMedia('(max-width:759px) and (min-height:500px), (max-width:567px), (max-width:1279px) and (orientation:portrait)'),[]);
    const [phone,setPhone] = React.useState(media.matches);
    React.useEffect(()=>{const update=()=>setPhone(media.matches); media.addEventListener('change',update);
      return ()=>media.removeEventListener('change',update);},[media]);
    const size = data.size || (phone?'phone':'desktop');
    const activityStation = data.stations?.activity;
    const reported = text(activityStation?.text).toLowerCase();
    const current = activityStation ? (reported==='computer'?'working':reported) : fixtures?.activity || activityWord(data.activity);
    const open = (kind,extra={}) => onNavigate?.({kind,...(fixtureId?{fixtureId}:{}),...extra});
    const tech = ['Technical details','technical',{source:kind}];
    const rows = fixtures?.rows || [];
    const status = value => <p className="ds-den-detail-note">{value}</p>;
    const pane = (heading, body) => <section className="ds-den-detail" data-page={kind} aria-label={heading}>{body}</section>;
    const correction = onCorrectActivity || fixtures?.correctActivity;

    const held = currentManual(fixtures);
    const heldTitle = held && (held.entry.channel==='kelvin' ? fixtureLabel(held.row)+' stays at '+held.row.kelvin+' K' :
      held.entry.channel==='brightness' ? fixtureLabel(held.row)+' stays at '+held.row.brightness+'%' :
      fixtureLabel(held.row)+(held.row.on?' is on':' is off'));
    const offer = held && fixtures.offer?.(held.row.id,true);
    if (kind==='light') return pane('Light',<><Heading role="Light" source="Coordinator" title={heldTitle || decisionTitle(decision,rows)}
      line={held?<DS.Status text="Yours" tone="you"/>:state?.home_assistant?.fresh===false?'Last report from Victoria':
        decisionLine(decision)}/>
      {renderLesson?.() || (offer && <div className="ds-den-detail-action"><DS.Button label={'Save for '+offer.task}
        kind="secondary" disabled={!held.row.available || fixtures.busy} onPress={()=>fixtures.save(held.row.id)}/></div>)}
      {links([decision && ['Why','why'],['Lights','lights'],['History','history'],tech],open)}</>);
    if (kind==='why') return pane('Why',<><Heading title="Why"/><DenFacts items={decisionFacts(decision)}/><Observations decision={decision}/>
      {!decision && status('No decision yet.')}
      {decision && <div className="ds-den-decision-feedback">{data.renderFeedback?.(decision) ||
        <DS.Choices kind="chips" question="Decision feedback is unavailable." disabled size={size}
          options={[decision.activity && 'Not '+activityWord(decision.activity).toLowerCase(),'Wrong lamp','Too dim'].filter(Boolean)}/>}</div>}</>);
    if (kind==='lights') return pane('Lights',<><Heading title="Lights"/>{['installed','virtual'].map(mode=>{
      const group=rows.filter(item=>(item.mode==='virtual'?'virtual':'installed')===mode);
      return group.length>0 && <section className="ds-den-list-group" key={mode}>
        <h3>{mode==='virtual'?'Virtual':'Installed'}</h3>{group.map(item=>{
          const name=fixtureLabel(item), reading=lightReadback(item);
          return <DenLinkRow key={item.id} label={<><span className="ds-den-list-number">{item.number}</span>{name}</>} meta={reading}
            metaTone={reading==='Offline'?'wrong':['Off','Unavailable'].includes(reading)?'muted':undefined}
            ariaLabel={[item.number+' '+name,reading].filter(Boolean).join(', ')} onPress={()=>open('fixture',{fixtureId:item.id})}/>;
        })}</section>;
    })}{!rows.length && status('No fixtures reported.')}</>);
    if (kind==='history') return pane('History',<><Heading title="History"/>{history.length
      ? <div className="ds-den-detail-links">{history.map((item,i)=>{
        const entry=evidence(item), title=decisionTitle(entry,rows), time=timeOf(entry);
        return <DenLinkRow key={item.id || entry?.decision_id || i} ariaLabel={[time,title].filter(Boolean).join(', ')}
          label={<>{time && <span className="ds-den-history-time">{time}</span>}{title}</>} onPress={()=>open('decision',{entry:item})}/>;
      })}</div>
      : status('No earlier decisions recorded.')}</>);
    if (kind==='decision') return pane('Earlier decision',<><Heading title={decisionTitle(evidence(page.entry),rows)}/>
      <DenFacts items={[{key:'Time',value:timeOf(evidence(page.entry))},...decisionFacts(evidence(page.entry))]}/><Observations decision={evidence(page.entry)}/></>);
    if (kind==='occupancy' || kind==='perception') {
      const station = data.stations?.[kind];
      const title = kind === 'occupancy' ? 'Occupancy' : 'Perception';
      return pane(title,<><Heading role={title} source={station?.source} title={station && station.text!=='—' ? station.text : 'Waiting for '+kind+' data'}/>
        {links(kind==='occupancy' ? [['Sensors','sensors'],tech] : [['Camera','camera',{},data.stations?.camera?.text],tech],open)}</>);
    }
    if (kind==='sensors') {
      const registered = data.room?.scanScene?.registeredSensors?.() || [];
      return pane('Sensors',<><Heading title="Sensors"/>
        {registered.length ? <DenFacts items={registered.map(item=>({key:item.name,value:item.status || 'Registered position'}))}/> :
          status('Sensor positions unavailable for this scan.')}
        {links([['Technical details','technical',{source:'occupancy'}]],open)}</>);
    }
    if (kind==='technical') {
      const facts=technicalFacts(decision,state,row,page.source || 'light').filter(f=>scalar(f.value));
      return pane('Technical details',<><Heading title="Technical details"/><DenFacts items={facts} size={size}/>
        {facts.length>0 && <div className="ds-den-detail-action"><DS.Button behavior="copy" kind="secondary" label="Copy debug details"
          onPress={()=>writeClipboard(facts.map(f=>f.key+' '+f.value).join('\n'))}/></div>}</>);
    }
    if (kind==='activity') return pane('Activity',<><Heading role="Activity" {...activityHeading(data)}/>
      <div className="ds-den-decision-choices"><DS.Choices question="Activity" required size={size} value={current || ''}
        options={['reading','resting','working'].map(value=>({value,label:value[0].toUpperCase()+value.slice(1)}))}
        disabled={!correction} onValueChange={value=>correction?.(value)}/></div>{renderLesson?.()}
      {links([['Picture','picture'],tech],open)}</>);
    if (kind==='camera' || kind==='picture') return pane(kind==='camera'?'Den camera':'Picture',<>
      {kind==='camera'?<Heading role="Camera" source="OAK-D Pro" title="Den camera" hidden/>:<Heading title="Picture"/>}
      {renderCamera?.()}{kind==='camera' && links([tech],open)}</>);
    if (kind==='fixture') {
      const socket=data.hueMap?.sockets.find(s=>s.id===row?.id);
      const setupOwnsStatus=!!row && (row.reason==='receiver_operator_approval_required' || socket?.verified===false);
      const controls=row && DS.DenFixtureControls && fixtures ?
        <DS.DenFixtureControls fixtures={fixtures} id={row.id} detail setupOwnsStatus={setupOwnsStatus}/> :
        renderFixture ? renderFixture(row) : <Heading title={fixtureLabel(row)} line="Fixture information unavailable."/>;
      return pane(fixtureLabel(row),row && row.mode!=='virtual'?<SocketSetup key={row.id} row={row} map={data.hueMap}
        perform={onHueAction} size={size} setWitness={data.setSetupWitness} onDismiss={onBack}>{controls}</SocketSetup>:
        <>{controls}{row?.mode==='virtual' && links([['Model','device'],['Aim','aim']],open)}</>);
    }
    if (kind==='device' || kind==='setup') return pane(kind==='setup'?'Set up socket':'Device',
      row?.mode==='virtual' ? <><Heading title="Model"/><DenFacts items={deviceFacts(row)}/>{links([['Aim','aim']],open)}</> :
        row?<SocketSetup key={fixtureId} row={row} map={data.hueMap} perform={onHueAction} size={size} setWitness={data.setSetupWitness} onDismiss={onBack}/>:
        status('Socket identification unavailable'));
    if (kind==='aim') return pane('Aim',<><Heading title="Aim" line={row?.mode==='virtual'?'Modeled fixture':''}/>
      {data.room?.scanScene && row?.mode==='virtual' && ['02','03'].includes(row.number) && DS.DenScanModelControls ?
        <DS.DenScanModelControls row={row} scene={data.room.scanScene} size={size}/> : data.renderAim?.(row) || (row?.mode==='virtual' ?
        <><DenFacts items={[{key:'Pan',value:Number.isFinite(row.state?.pan_deg)?row.state.pan_deg+'°':''},
          {key:'Tilt',value:Number.isFinite(row.state?.tilt_deg)?row.state.tilt_deg+'°':''}]}/>
          {links([['Open fixture tools','room-tools']],(next,extra)=>{ fixtures.activate(row.id); open(next,extra); })}</> :
        status('Aim controls are unavailable for this fixture.'))}</>);
    return pane('Details',<Heading title="Details" line="No details reported."/>);
  }
  Object.assign(DS,{DenDetail,DenFacts,DenDisclosure,DenLinkRow,denDecisionTitle:decisionTitle,denDecisionOutcome:decisionOutcome,
    denCompletedDecision:completedDecision,denDecisionTime:timeOf});
})();
