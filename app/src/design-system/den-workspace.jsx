(() => {
  const DS = window.HomeDS;
  const {useCallback, useEffect, useRef, useState} = React;
  const endpoint = '/api/den-live/v1/homes/den/coordinator';
  const noSubscription=()=>()=>{};
  const readDenRecording=()=>DS.denScanGraph.denRecording(window.HomePerceptionLabController?.getSnapshot());
  const layerPreference='home.den.scanLayers.v1';
  const defaultLayers={graph:true,lighting:true,body:true,surfaces:true,spotlights:true};
  function readLayers() {
    let saved;
    try {saved=JSON.parse(localStorage.getItem(layerPreference));} catch {}
    return Object.fromEntries(Object.entries(defaultLayers).map(([key,initial])=>
      [key,typeof saved?.[key]==='boolean'?saved[key]:initial]));
  }

  // Load component styles when Home selects the scan-first layout.
  for (const name of ['controls','button','switch','slider','segmented','choices','text-field','status','den-tray','den-fixtures','den-detail','den-workspace','den-scan-fixtures','den-scan-scene','den-virtual-controls','den-virtual-scan','den-scan-graph','den-chat-composer','den-chat-transcript']) {
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = 'design-system/' + name + '.css';
    document.head.appendChild(link);
  }

  function CameraObservationRow({room,open,onPress,health}) {
    const [now,setNow] = useState(Date.now);
    useEffect(() => {
      if (!open) return;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()),1000);
      return () => clearInterval(timer);
    },[open]);
    const scene = room.scanReadings || DS.denScanGraph?.readScene(now);
    const frame = scene?.perception;
    let meta = room.hasPerception ? 'Waiting for observation' : 'Unavailable';
    const at=health?.at ?? scene?.camera?.at;
    if (scene?.camera?.offline || health?.offline || Number.isFinite(at) && now-at>3000) meta = 'Offline';
    else if (scene?.camera?.tooDark) meta = 'Too dark';
    else if (Number.isInteger(frame?.count) && frame.count >= 0 && Number.isFinite(frame.at)) {
      const age = Math.max(0,Math.floor((now-frame.at)/1000));
      const when = age >= 60 ? '—' : age >= 30 ? '30 s ago' : age >= 10 ? '10 s ago' : age ? age+' s ago' : 'Just now';
      const label = frame.count === 0 ? 'Empty' : frame.count === 1 ? '1 person' : frame.count+' people';
      meta = label+' · '+when;
    }
    return <DS.DenLinkRow label="Den camera" meta={meta} metaTone={meta==='Offline'?'wrong':undefined} onPress={onPress}/>;
  }

  function useCoordinator(config) {
    const [state, setState] = useState(null);
    const [history, setHistory] = useState([]);
    const [offline, setOffline] = useState(false);
    const [retry, setRetry] = useState(0);
    const [retrying, setRetrying] = useState(false);
    useEffect(() => {
      if (config?.coordinator !== endpoint) return;
      const controller = new AbortController();
      let timer, lastDecision = '';
      async function poll() {
        try {
          const response = await fetch(endpoint, {credentials:'same-origin', cache:'no-store', signal:controller.signal});
          if (!response.ok) throw Error('Coordinator unavailable');
          const value = await response.json();
          if (controller.signal.aborted || !value || typeof value !== 'object') return;
          setState(value); setOffline(false);
          const decision = DS.denCompletedDecision(value);
          const signature = decision && JSON.stringify(decision);
          if (signature && signature !== lastDecision) {
            lastDecision = signature;
            // A receiver confirmation updates the same decision after the initial proposal.
            setHistory(old => [decision, ...old.filter(item => decision.decision_id
              ? item.decision_id !== decision.decision_id : JSON.stringify(item) !== signature)].slice(0,30));
          }
        } catch {
          if (!controller.signal.aborted) setOffline(true);
        } finally {
          if (!controller.signal.aborted) { setRetrying(false); timer = setTimeout(poll, 4000); }
        }
      }
      poll();
      return () => { controller.abort(); clearTimeout(timer); };
    }, [config, retry]);
    return {state, history, offline, retrying, retry:() => {
      if (config?.coordinator === endpoint) { setRetrying(true); setRetry(x => x + 1); }
    }};
  }

  // The legacy mapper requires two independently witnessed flashes and binds
  // each confirm to its server-issued ticket and map revision.
  function useHueMap(config, socketId, fixtures) {
    const allowed = config?.householdFeedback === true && config.coordinator === endpoint;
    const [reported, setReported] = useState(null);
    const active = useRef(null);
    const sending=useRef(false);
    const read = useCallback(async scope => {
      const sequence=++scope.read;
      try {
        const res = await fetch(endpoint + '/hue-sockets', {credentials:'same-origin',cache:'no-store',signal:scope.controller.signal});
        if (!res.ok) throw Error('Socket mapping unavailable');
        const value = await res.json();
        if (!Array.isArray(value.sockets) || !Number.isInteger(value.revision) && typeof value.revision !== 'string') throw Error('Invalid socket map');
        if (active.current===scope && sequence===scope.read) {scope.map=value;setReported({socketId:scope.id,map:value});}
      } catch(error) {
        if (active.current===scope && sequence===scope.read) {scope.map=null;setReported(null);}
        throw error;
      }
    }, []);
    useEffect(() => {
      setReported(null);
      if (!allowed || !socketId) return;
      const scope={id:socketId,controller:new AbortController(),map:null,read:0,sending:false};
      active.current=scope;
      let timer;
      async function poll(){
        if(!document.hidden && !scope.sending)await read(scope).catch(()=>{});
        if(active.current===scope)timer=setTimeout(poll,3500);
      }
      poll();
      return ()=>{clearTimeout(timer);scope.controller.abort();active.current=null;};
    }, [allowed,socketId,read]);
    async function action(fields, expectedRevision) {
      const scope=active.current;
      if (!allowed || config.installedWrites!==true || !scope || scope.id!==socketId || sending.current || scope.map?.ready!==true ||
          expectedRevision!==scope.map.revision || (fields.socket && fields.socket!==socketId) ||
          !['identify','verify','confirm','remove'].includes(fields.action)) throw Error('Socket mapping unavailable');
      scope.sending=true;sending.current=true;
      const changesMap=['confirm','remove'].includes(fields.action);
      const send=async()=>{
        // Closing the view dismisses a submitted confirmation. Its authoritative result is still read back.
        const signal=changesMap?AbortSignal.timeout(DS.readTiming().fail):scope.controller.signal;
        const response = await fetch(endpoint + '/hue-sockets', {method:'POST',credentials:'same-origin',signal,
          headers:{'Content-Type':'application/json','x-home-den-live-csrf':'1'},
          body:JSON.stringify({...fields,request_id:crypto.randomUUID(),revision:expectedRevision})});
        const result = await response.json();
        if (!response.ok || result.ok !== true) throw Error('Socket mapping changed or the request could not be confirmed');
        return result;
      };
      try {
        return changesMap ? await fixtures.editMapping(socketId,send) : await send();
      } finally { const current=active.current;if(current)await read(current).catch(()=>{});scope.sending=false;sending.current=false; }
    }
    return {map:socketId && reported?.socketId===socketId ? reported.map : null,action:allowed && config.installedWrites===true ? action : null};
  }

  function observedActivity(state) {
    const value = state?.situation?.key ?? state?.situation ?? state?.fixture_situation;
    if (typeof value !== 'string') return null;
    const activity = value.toLowerCase().split('/')[0];
    return ({reading:'reading',resting:'resting',napping:'resting',working:'working',computer_work:'working'})[activity] || null;
  }

  DS.DenWorkspace = function DenWorkspace({room, navigationSession, tab, onTabChange, open, onOpenChange, legacyHostRef, cameraHostRef, chatHostRef,
      unread, onFeature, theme, recordingBanner, simulation, videoLabelerAvailable, benchAvailable, chat, liveWorkspace, renderLiveEvidence}) {
    const [stack, setStack] = useState([]);
    const [mode, setMode] = useState('installed');
    const [selectedId,setSelectedId] = useState(null);
    const [fixtureFocus,setFixtureFocus] = useState(null);
    const [cameraExpanded,setCameraExpanded]=useState(false), [cameraHealth,setCameraHealth]=useState(null);
    const [cameraPanel,setCameraPanel]=useState(null),[cameraViewHost,setCameraViewHost]=useState(null);
    const [returningToPicture,setReturningToPicture]=useState(false);
    const returnCameraButton=useRef(null),cameraOrigin=useRef(null),cameraGesture=useRef(null),pendingRoomPose=useRef(null);
    const lastPicture=useRef(null);
    const [keyboardOpen,setKeyboardOpen] = useState(false);
    useEffect(()=>{
      const ios=/iPhone|iPad|iPod/.test(navigator.userAgent) ||
        (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
      const viewport=document.querySelector('meta[name="viewport"]');
      if (!ios || !viewport) return;
      const previous=viewport.content;
      const next=previous.replace(/(?:^|,)\s*maximum-scale\s*=\s*[^,]+/ig,'')+', maximum-scale=1';
      viewport.content=next;
      return ()=>{if(viewport.content===next)viewport.content=previous;};
    },[]);
    const [echo,setEcho] = useState(null);
    const [view,setView] = useState(()=>({...readLayers(),aimMode:'spot'}));
    function changeView(next) {
      setView(next);
      const layers=Object.fromEntries(Object.keys(defaultLayers).map(key=>[key,next[key]]));
      try {localStorage.setItem(layerPreference,JSON.stringify(layers));} catch {}
    }
    useEffect(()=>{
      const sync=event=>{
        if(event.key===layerPreference || event.key===null) setView(old=>({...old,...readLayers()}));
      };
      window.addEventListener('storage',sync);
      return ()=>window.removeEventListener('storage',sync);
    },[]);
    const [correction, setCorrection] = useState(null);
    const [checking, setChecking] = useState(false);
    const [offlineSince, setOfflineSince] = useState('');
    const page = stack.at(-1);
    const coordinator = useCoordinator(window.HomeDenLive);
    const labRecording=React.useSyncExternalStore(window.HomePerceptionLabController?.subscribe || noSubscription,readDenRecording);
    const recording=room.siteId==='victoria' && labRecording;
    const cameraOpen=cameraExpanded || !!room.scanScene?.cameraOpen;
    const activity = correction || observedActivity(coordinator.state);
    const fixtures = DS.useDenFixtures({enabled:true,room:room.chatRoom,mode,activity,correction,siteOffline:coordinator.offline});
    const bridgeUnavailable = mode === 'installed' && fixtures.connection === 'offline';
    const bridgeConfirmed = mode === 'installed' && fixtures.connection === 'online' && fixtures.rows.some(row=>Number.isFinite(row.confirmedAt));
    const previousBridgeOutage = useRef(null);
    const [bridgeAnnouncement,setBridgeAnnouncement] = useState('');
    useEffect(() => {
      if (coordinator.offline) { previousBridgeOutage.current=null;setBridgeAnnouncement('');return; }
      if (mode !== 'installed') return;
      if (bridgeUnavailable && Number.isFinite(fixtures.bridgeOfflineSince)) {
        if (previousBridgeOutage.current !== fixtures.bridgeOfflineSince) {
          previousBridgeOutage.current=fixtures.bridgeOfflineSince;setBridgeAnnouncement('Lighting bridge offline');
        }
      } else if (bridgeConfirmed && previousBridgeOutage.current !== null) {
        previousBridgeOutage.current=null;setBridgeAnnouncement('Lighting bridge connected');
      }
    },[coordinator.offline,mode,bridgeUnavailable,bridgeConfirmed,fixtures.bridgeOfflineSince]);
    useEffect(() => setCorrection(null), [fixtures.visitId, room.chatRoom?.key]);
    const setupId=open && mode==='installed' && ['setup','device','fixture'].includes(page?.kind) ? page.fixtureId : null;
    const hue = useHueMap(window.HomeDenLive,setupId,fixtures);
    const [setupWitness,setSetupWitness]=useState(null);
    const priorFocus = useRef([]), backFocus = useRef(null);
    const modeHistory = useRef({});
    const restoredWhileClosed = useRef(false);
    const roomKey = room.chatRoom?.key;
    // The fixture document can change in place. Private media belongs to the actual
    // home, content revision, authenticated session object and visit instead.
    const cameraScope=React.useMemo(()=>({site:room.siteId,content:room.cameraContentRevision,
      session:navigationSession,visit:fixtures.visitId}),[room.siteId,room.cameraContentRevision,navigationSession,fixtures.visitId]);
    const retainCameraHealth=useCallback(health=>{
      if(health && Number.isFinite(health.at))lastPicture.current={scope:cameraScope,at:health.at};
      setCameraHealth(health);
    },[cameraScope]);
    const previousCameraScope=useRef(cameraScope);
    React.useLayoutEffect(()=>{
      if(previousCameraScope.current===cameraScope)return;
      const previous=previousCameraScope.current;
      previousCameraScope.current=cameraScope;lastPicture.current=null;
      if(window.HG_WEB_MODE && !previous.session && cameraScope.session && previous.site===cameraScope.site &&
        previous.content===cameraScope.content && previous.visit===cameraScope.visit)return;
      cameraOrigin.current?.release?.();cameraOrigin.current=null;pendingRoomPose.current?.();pendingRoomPose.current=null;
      setCameraExpanded(false);setReturningToPicture(false);setCameraHealth(null);
    },[cameraScope]);
    const scope = useRef({session:navigationSession, roomKey, visitId:null});
    React.useLayoutEffect(() => {
      const old = scope.current;
      const roomChanged = old.roomKey !== roomKey || old.session !== navigationSession;
      const visitChanged = fixtures.visitId && old.visitId && fixtures.visitId !== old.visitId;
      if (roomChanged || visitChanged) {
        modeHistory.current = {};
        restoredWhileClosed.current = false;
        priorFocus.current = [];
        backFocus.current = null;
        const cameraHere=cameraExpanded || ['camera','picture'].includes(page?.kind);
        const initialWebSession=window.HG_WEB_MODE && !old.session && !!navigationSession;
        const signedInChange=old.session!==navigationSession && !initialWebSession;
        // A delayed first web-session read can land while a local fixture is
        // being edited. Its model is scoped to the same room, visit and socket.
        const retainVirtual=initialWebSession && old.roomKey===roomKey && old.visitId===fixtures.visitId &&
          mode==='virtual' && !!selectedId && !!fixtures.custom?.(selectedId);
        const localDetail=retainVirtual && page?.kind==='fixture' && page.fixtureId===selectedId;
        if(signedInChange || visitChanged || (!cameraHere && !localDetail))setStack([]);
        if(!retainVirtual)setSelectedId(null);
        setEcho(null);
      }
      scope.current = {session:navigationSession, roomKey, visitId:fixtures.visitId || (roomChanged ? null : old.visitId)};
    }, [roomKey,navigationSession,fixtures.visitId]);
    React.useLayoutEffect(() => {
      // Restore focus with the Back navigation, before a later keystroke can
      // enter another control while the room is waiting to paint a frame.
      const node = backFocus.current;
      backFocus.current = null;
      if (node?.isConnected && node !== document.activeElement &&
          !node.closest('[inert],[hidden]') && node.getClientRects().length) {
        node.focus({preventScroll:true});
      }
    }, [stack]);
    const workspaceRef = useRef(null);
    function positionRoom(layout) {
      setKeyboardOpen(layout.keyboard>0);
      const shell = workspaceRef.current?.closest('.apt-home-shell');
      shell?.style.setProperty('--den-stage-bottom', (layout.open && layout.sheet ? layout.height - layout.top : 0) + 'px');
      if (shell) shell.dataset.denBand = layout.band;
    }
    function navigate(value) {
      const next = typeof value === 'string' ? {kind:value} : value;
      if (!next?.kind) return;
      if(next.kind==='camera-view'){lookThrough(false);return;}
      if (next.kind === 'fixture' && fixtures.custom?.(next.fixtureId)) setSelectedId(next.fixtureId);
      priorFocus.current.push(document.activeElement);
      setStack(s => [...s,next]);
      if (!(tab==='chat' && (next.from==='chat' || next.from==='station' || (open && page)))) onTabChange('controls');
      onOpenChange(true);
    }
    function back() {
      backFocus.current = priorFocus.current.pop();
      setStack(s => s.slice(0,-1));
      if (page?.from === 'station' && page.fromClosed) onOpenChange(false);
    }
    const liveNodeAction=useRef(null);
    liveNodeAction.current=(id,fromGraph=false)=>{
      if (id==='coordinator' || liveWorkspace?.nodeDetails?.(id))
        navigate({kind:'live-evidence',id,...(fromGraph?{from:'station',fromClosed:!open}:{})});
    };
    useEffect(()=>{
      if (!liveWorkspace)return;
      const receive=event=>liveNodeAction.current(event.detail?.id,true);
      window.addEventListener('home-den-open-node',receive);
      return ()=>window.removeEventListener('home-den-open-node',receive);
    },[liveWorkspace]);
    useEffect(()=>{
      if (!liveWorkspace || !open || page?.kind!=='live-evidence' ||
          (page.id!=='coordinator' && !liveWorkspace.nodeDetails?.(page.id)))return;
      liveWorkspace.select(page.id);
      return ()=>liveWorkspace.select(null);
    },[liveWorkspace,open,page?.kind,page?.id]);
    function switchMode(next, fromChat = false) {
      if (next === mode || !['installed','virtual'].includes(next)) return;
      modeHistory.current[mode] = {stack,selectedId};
      const saved = modeHistory.current[next];
      setMode(next); setStack(fromChat ? stack : saved?.stack || []); setSelectedId(saved?.selectedId || null);
      restoredWhileClosed.current = !open && !!saved?.stack.length;
      priorFocus.current = [];
      setEcho(null);
    }
    function selectTab(next) {
      // The phone hides the mode switch behind the sheet. Reopening Controls
      // after a mode change reveals the detail that belongs to that mode.
      if (open || next !== tab || !restoredWhileClosed.current) {
        setStack([]); priorFocus.current = [];
      }
      restoredWhileClosed.current = false;
      onTabChange(next);
    }
    function openTray(next) {
      if (next && !open && mode === 'virtual' && selectedId && fixtures.custom?.(selectedId)) {
        setStack([{kind:'fixture',fixtureId:selectedId,from:'scan'}]);
      }
      onOpenChange(next);
    }
    function restoreFixtureEdit(id,origin) {
      if(mode!=='virtual' || !fixtures.custom?.(id))return;
      setSelectedId(id);
      const request={...origin,id,finish:()=>setFixtureFocus(current=>current===request?null:current)};
      setFixtureFocus(request);
      if(origin.surface==='tray' && (!open || page?.fixtureId!==id)){
        setStack([{kind:'fixture',fixtureId:id,from:'scan'}]);onTabChange('controls');
      }
      onOpenChange(origin.surface==='tray');
    }
    function lookThrough(fromDetail) {
      if(cameraExpanded)return;
      pendingRoomPose.current?.(true);pendingRoomPose.current=null;
      const shell=workspaceRef.current?.closest('.apt-home-shell'),stage=shell?.querySelector('.apt-home-stage');
      if(stage) {
        const bounds=stage.getBoundingClientRect();
        shell.style.setProperty('--den-camera-stage-width',bounds.width+'px');
        shell.style.setProperty('--den-camera-stage-height',bounds.height+'px');
      }
      setReturningToPicture(false);
      cameraOrigin.current={node:document.activeElement,detail:fromDetail,release:room.scanScene?.holdPicturePose?.()};
      onOpenChange(false);setCameraExpanded(true);
    }
    function returnFromCamera() {
      if(!cameraExpanded)return;
      const origin=cameraOrigin.current;cameraOrigin.current=null;
      setCameraExpanded(false);
      if(origin?.detail){pendingRoomPose.current=origin.release;setReturningToPicture(true);onOpenChange(true);}
      requestAnimationFrame(()=>{
        if(!origin?.detail) {
          const node=origin?.node;
          (node?.isConnected && node.getClientRects().length?node:document.querySelector('[data-scan-mark=lens]'))?.focus({preventScroll:true});
        }
        if(!origin?.detail)requestAnimationFrame(()=>origin?.release?.(true));
      });
    }
    const finishCameraReturn=useCallback(()=>{
      const release=pendingRoomPose.current;pendingRoomPose.current=null;
      release?.(true);setReturningToPicture(false);
    },[]);
    const returnCameraAction=useRef(returnFromCamera);returnCameraAction.current=returnFromCamera;
    useEffect(()=>{
      if(!cameraExpanded || !cameraViewHost)return;
      const host=cameraViewHost;
      const down=e=>{
        if(e.pointerType==='mouse' || !e.isPrimary || cameraGesture.current)return;
        cameraGesture.current={id:e.pointerId,x:e.clientX,y:e.clientY,axis:null,samples:[[e.timeStamp,e.clientY]]};
        host.setPointerCapture(e.pointerId);
      };
      const move=e=>{
        const grip=cameraGesture.current;if(grip?.id!==e.pointerId)return;
        const dx=e.clientX-grip.x,dy=e.clientY-grip.y;
        if(!grip.axis && Math.hypot(dx,dy)>=8)grip.axis=Math.abs(dy)>Math.abs(dx)?'vertical':'horizontal';
        if(grip.axis!=='vertical')return;
        grip.samples.push([e.timeStamp,e.clientY]);grip.samples=grip.samples.filter(([at])=>at>=e.timeStamp-100);
        if(!matchMedia('(prefers-reduced-motion:reduce)').matches){
          const offset=dy>=0?dy:-32*(1-1/(1-.55*dy/32));
          host.style.setProperty('--camera-drag-y',offset+'px');
          host.style.setProperty('--camera-drag-scale',String(1-.08*Math.min(1,Math.max(0,dy)/240)));
        }
      };
      const end=e=>{
        const grip=cameraGesture.current;if(grip?.id!==e.pointerId)return;
        cameraGesture.current=null;host.style.removeProperty('--camera-drag-y');host.style.removeProperty('--camera-drag-scale');
        const sample=grip.samples.find(([at])=>at>=e.timeStamp-100),dy=e.clientY-grip.y;
        const velocity=sample?(e.clientY-sample[1])/Math.max(1,e.timeStamp-sample[0]):0;
        if(e.type==='pointerup' && grip.axis==='vertical' && (dy>60 || dy>=24 && velocity>.5))returnCameraAction.current();
      };
      // The decoded picture is in a React portal; the DOM host owns both the frame and the black surround.
      host.addEventListener('pointerdown',down);host.addEventListener('pointermove',move);
      for(const type of ['pointerup','pointercancel','lostpointercapture'])host.addEventListener(type,end);
      return ()=>{
        host.removeEventListener('pointerdown',down);host.removeEventListener('pointermove',move);
        for(const type of ['pointerup','pointercancel','lostpointercapture'])host.removeEventListener(type,end);
        cameraGesture.current=null;
      };
    },[cameraExpanded,cameraViewHost]);
    React.useLayoutEffect(()=>{
      if(!cameraExpanded)return;
      const stage=workspaceRef.current?.closest('.apt-home-shell')?.querySelector('.apt-home-stage'),wasInert=stage?.inert;
      if(stage)stage.inert=true;
      const handle=requestAnimationFrame(()=>returnCameraButton.current?.focus({preventScroll:true}));
      return ()=>{cancelAnimationFrame(handle);if(stage)stage.inert=wasInert;};
    },[cameraExpanded]);
    window.HomeOverlay?.useOverlayLayer({key:'den-camera-picture',active:cameraExpanded && !open,initialFocus:'none',onEscape:returnFromCamera});
    React.useEffect(()=>()=>{cameraOrigin.current?.release?.();pendingRoomPose.current?.();},[]);
    useEffect(()=>{
      if(!returningToPicture)return;
      const cancel=finishCameraReturn;
      if(!open || (page?.kind!=='camera' && tab!=='camera')){cancel();return;}
      window.addEventListener('pointerdown',cancel,true);window.addEventListener('keydown',cancel,true);
      return ()=>{window.removeEventListener('pointerdown',cancel,true);window.removeEventListener('keydown',cancel,true);};
    },[returningToPicture,open,page?.kind,tab,finishCameraReturn]);
    const previous = stack.at(-2);
    const chatVisible = open && tab==='chat' && !page;
    const syncVisibility=chat?.onTranscriptVisibility;
    React.useLayoutEffect(()=>{
      syncVisibility?.(chatVisible);
      return ()=>syncVisibility?.(false);
    },[chatVisible,syncVisibility]);
    const isPhone = fixtures.size==='phone';
    const focusComposer = () => requestAnimationFrame(() => {
      workspaceRef.current?.closest('.apt-home-shell')?.querySelector('[data-den-chat-composer] textarea')?.focus({preventScroll:true});
    });
    const openCommands = (scope='everyday') => navigate({kind:'commands',scope,from:'chat'});
    const openChatPage = value => {
      const next=typeof value==='string'?{kind:value}:value;
      // A transcript link's Back goes to its source, even if the other mode has an open detail.
      if(next.mode==='virtual' || next.mode==='installed') switchMode(next.mode,true);
      navigate({...next,from:'chat'});
    };
    const titles = {'room-tools':'Room tools','live-evidence':'Room evidence',fixture:'Fixture',activity:'Activity',occupancy:'Occupancy',perception:'Perception',sensors:'Sensors',light:'Light',why:'Why',history:'History',technical:'Technical details',device:'Device',setup:'Setup',camera:'Den camera',aim:'Aim'};
    const pages = [
      ['room-tools','Room tools'],['activity','Activity'],['setup','Setup'],['perceptionLab','Perception Lab'],['metrics','Metrics'],['people','People'],
      ['intel','Intelligence'],...(videoLabelerAvailable ? [['labeler','Video labeler']] : []),...(benchAvailable?[['bench','Bench']]:[]),['lights','Lights / Travel Mode'],
      ['preferences','Preferences / connection'],...(simulation ? [['simulation','Simulation']] : []),
      ['theme',theme === 'dark' ? 'Light theme' : 'Dark theme'],['den-setting','Den layout'],['classic','Previous Home'],
    ].map(([id,label]) => ({id,label,disabled:id === 'setup' && room.canSetup === false}));
    function onPage(id) {
      if (id === 'room-tools' || id === 'activity') navigate(id);
      else if (id === 'den-setting') window.location.assign('den-layout.html');
      else onFeature(id);
    }
    const f = page?.fixtureId ? fixtures.byId(page.fixtureId) : null;
    const fixtureHeader = page?.kind === 'fixture' && mode === 'virtual' && fixtures.custom?.(page.fixtureId) ? f : null;
    const decision = DS.denCompletedDecision(coordinator.state);
    const decisionMeta = DS.denDecisionTime(decision) || (decision ? '' : 'No decision yet');
    const data = {room,fixture:f,fixtures,activity,coordinator:coordinator.state,history:coordinator.history,hueMap:hue.map,
      setSetupWitness,recording};
    const offline = coordinator.offline;
    if (DS.denScanGraph) {
      const readings = DS.denScanGraph.readScene?.() || {};
      data.observedActivity = readings.activity;
      data.stations = DS.denScanGraph.values({scene:readings,brain:room.scanActions?.brain,
        coordinator:coordinator.state,fixtures,correction,recording,cameraOpen,cameraHealth,offline});
    }
    React.useLayoutEffect(() => {
      const trayFixture = open ? page?.fixtureId : null;
      const scanFixture = mode === 'installed' ? selectedId || trayFixture : trayFixture || selectedId;
      DS.DenScanBus.publish({active:true,mode,look:room.scanActions?.look,offline,fixtures,view,selectedId:scanFixture,
        hueEditorId:mode === 'installed' ? selectedId : null,selectFixture:setSelectedId,restoreFixtureEdit,fixtureFocus,
        setupWitnessId:setupId && setupId===setupWitness && !offline && !bridgeUnavailable ? setupId : null,
        onNavigate:navigate,echo,setEcho,cameraOpen,coordinator:coordinator.state,geometry:room.scanScene,resetView:room.scanActions?.reset,activity,open,page});
    });
    React.useLayoutEffect(() => () => DS.DenScanBus.clear(),[]);
    function station(kind) {
      if (open && page?.from === 'station' && page.kind === kind) { back(); return; }
      const base = open ? stack.findIndex(entry => entry.from === 'station') : -1;
      const keep = base >= 0 ? base : open ? stack.length : 0;
      const fromClosed = base >= 0 ? stack[base].fromClosed : !open;
      // All five cards navigate within one rung above the previous surface.
      priorFocus.current.splice(keep,priorFocus.current.length,document.activeElement);
      setStack([...stack.slice(0,keep),{kind,from:'station',fromClosed}]);
      if (tab !== 'chat' && tab !== 'controls') onTabChange('controls');
      onOpenChange(true);
    }
    useEffect(() => {
      setOfflineSince(offline ? new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : '');
    }, [offline]);
    async function reconnect() {
      setChecking(true); coordinator.retry();
      try { await fixtures.refresh(); } finally { setChecking(false); }
    }
    function lesson() {
      const latest = fixtures.rows.map(row => ({row,entry:fixtures.receipt(row.id),offer:fixtures.offer(row.id,true)}))
        .filter(item => item.offer || ['save','withdraw'].includes(item.entry?.op))
        .sort((a,b) => b.entry.at - a.entry.at)[0];
      if (!latest) return null;
      const id = latest.row.id;
      if (latest.offer) {
        const state = latest.entry.delivery.getState();
        const saving = latest.entry.op === 'save' && state.phase === 'sending';
        return <div className="ds-den-detail-action"><DS.DenSaveLesson row={latest.row} size={fixtures.size}
          task={latest.offer.task} busy={saving} busyIndicator={state.busy} disabled={!latest.row.available || (fixtures.busy && !saving)}
          onPress={() => fixtures.save(id)}/></div>;
      }
      const receipt = fixtures.line(id);
      return receipt && <div className="ds-den-detail-action" role="status"><DS.Status {...receipt}
        onHold={held => fixtures.hold(id,held)} onAction={action => action === 'undo' ? fixtures.undo(id) : fixtures.retry(id)}/></div>;
    }
    return <>
      <span className="ds-visually-hidden" role="status" aria-atomic="true" data-den-bridge-announcement="">{bridgeAnnouncement}</span>
      {DS.DenScanChrome && <DS.DenScanChrome room={room} fixtures={fixtures} mode={mode} coordinator={coordinator.state} activity={activity} correction={correction}
        open={open} page={page} view={view} offline={offline} onViewChange={changeView} onModeChange={switchMode} onNavigate={navigate} onHideGraphDetail={back}
        onStationToggle={station} onEcho={setEcho} echo={echo} look={room.scanActions?.look} scanActions={room.scanActions}
        cameraOpen={cameraOpen} cameraHealth={cameraHealth} pictureStatusVisible={cameraExpanded} recording={recording}/>}
      <div className="den-place" ref={workspaceRef}><DS.DenPlacePicker home="victoria" room="den"
        homes={(room.sites || []).map(site => ({id:site.id,label:site.shortName}))} rooms={[{id:'den',label:'Den'}]}
        pages={pages} onPlace={place => { if (place.home !== 'victoria') room.selectHome?.(place.home); }} onPage={onPage} offline={offline}/>
        {(!recording || (!cameraOpen && (!view.graph || offline || data.stations?.camera?.text==='—'))) && recordingBanner}</div>
      {cameraExpanded && <div className="ds-den-camera-view" aria-label="OAK-D Pro camera view" role="region" ref={setCameraViewHost}/>}
      {(cameraExpanded || open && (['camera','picture'].includes(page?.kind) || tab==='camera')) && <DS.DenCameraSurface
        host={cameraExpanded?cameraViewHost:cameraPanel} expanded={cameraExpanded}
        pictureOnly={page?.kind==='picture'} size={fixtures.size} scene={room.scanScene} roomCamera={room.scanReadings?.camera}
        verifying={!!window.HG_WEB_MODE && !navigationSession}
        allowed={room.siteId==='victoria' && room.cameraViewAllowed===true && (!window.HG_WEB_MODE || !!navigationSession)}
        recording={data.recording} identity={cameraScope} restoring={returningToPicture && open && !cameraExpanded}
        onRestored={finishCameraReturn} lastPictureAt={lastPicture.current?.scope===cameraScope?lastPicture.current.at:null}
        onExpand={()=>lookThrough(true)} onHealth={retainCameraHealth}/>}
      <div className="den-mode">{cameraExpanded ? <DS.Button label="Return to room" layout={fixtures.size} surface="glass" shortcut="Escape" icon="chevron-left" buttonRef={returnCameraButton} onPress={returnFromCamera}/> : room.scanScene?.cameraOpen ?
        <DS.Button label="Return to room" layout={fixtures.size} surface="glass" onPress={()=>room.scanScene.returnCamera()}/> :
        <DS.Segmented options={[{value:'installed',label:'Installed'},{value:'virtual',label:'Virtual'}]}
          value={mode} onValueChange={switchMode} size={fixtures.size} ariaLabel="Fixture view" surface="glass"/>}</div>
      <DS.DenTray tab={tab === 'camera' ? 'controls' : tab} onTabChange={selectTab} open={open} onOpenChange={openTray} cameraView={cameraExpanded} onReturnCamera={returnFromCamera}
        page={tab === 'camera' ? {kind:'camera'} : page} backLabel={titles[previous?.kind] || (tab==='chat'?'Chat':'Controls')} onBack={tab === 'camera' ? () => onTabChange('controls') : back}
        unread={unread} portalContainer={document.querySelector('.apt-home-shell')} legacyHostRef={legacyHostRef} cameraHostRef={cameraHostRef} chatHostRef={chatHostRef}
        reading={chatVisible && chat?.session.working} chatMenu={chat && (chat.session.ready === false ? <></> : <DS.DenChatMenu phone={isPhone} empty={chat.groups.length===0}
          commandsDisabled={chat.session.phase==='sending'}
          onCommands={()=>DS.requestDenCommands(chat.session,openCommands,focusComposer)} onCopy={chat.copy}
          copyDisabled={!!chat.copyDisabledReason} copied={chat.copied} onClear={chat.requestClear}/>)}
        chat={chat && <div className="den-chat" data-home-chat-surface="1">
          {chat.session.ready !== false && <><span role="status" className="ds-den-sr">{chatVisible ? chat.copyStatus : ''}</span>
          <DS.DenChatTranscript groups={chat.groups} active={chatVisible} busy={chat.session.working} activeTurnKey={chat.session.activeTurnKey}
            failure={chat.session.failure} replyPhase={chat.session.phase} onStop={chat.session.stop} onRetry={chat.session.retry}
            onNavigate={openChatPage} onWhy={chat.onWhy} renderRich={chat.renderRich} getLinks={chat.getLinks}
            size={fixtures.size} sessionKey={chat.session.key} anchor={chat.session.anchor} setAnchor={chat.session.setAnchor}
            historyControl={chat.historyControl}/>
          {chat.context}</>}
          <DS.DenChatComposer session={chat.session} phone={isPhone} keyboard={keyboardOpen} offlineNotice={offline} voice={chat.voice}
            onMicToggle={chat.toggleMic} onCommands={openCommands} commands={chat.commands}/>
        </div>}
        openedFrom={page?.from} fixtureHeader={fixtureHeader}
        stationDepth={stack.some(entry=>entry.from==='station') ? stack.length+(stack[0].fromClosed?0:1) : undefined}
        offline={offline} connected={!!coordinator.state && !offline}
        offlineSince={offlineSince} retrying={checking || coordinator.retrying} onLayout={positionRoom} onRetry={reconnect} showTrigger>
        {tab === 'camera' ? <DS.DenDetail page={{kind:'camera'}} data={data} onNavigate={navigate} renderCamera={()=> <div ref={setCameraPanel}/>}/> : page ? (page.kind==='commands' && chat && chat.session.ready === false ?
          <div role="status" data-den-chat-waiting>Waiting for Home sign-in verification</div> : page.kind==='commands' && chat ?
          <DS.DenChatCommands phone={isPhone} keyboard={keyboardOpen} scope={page.scope} commands={chat.commands} simHelp={chat.simHelp} onPick={cmd=>{
            chat.session.setDraft(DS.withDenCommand(cmd,chat.session.draft)); back(); focusComposer();
          }}/> : fixtureHeader ?
          <DS.DenVirtualFixtureDetail fixtures={fixtures} id={page.fixtureId} scene={room.scanScene} active={open} historyFocus={fixtureFocus} headerInTray/> :
          page.kind === 'live-evidence' ? renderLiveEvidence?.(page.id,back,liveNodeAction.current) :
          page.kind === 'room-tools' ? <><h2 className="den-room-tools-title">Room tools</h2>
          {liveWorkspace?.hasGraph() && <DS.DenLinkRow label="Pipeline" onPress={()=>liveWorkspace.setGraph(!liveWorkspace.graphOn())}/>}
          {liveWorkspace?.decisionElement && <DS.DenLinkRow label="Lighting evidence" onPress={()=>liveNodeAction.current('coordinator')}/>}
          {liveWorkspace?.controlsElement && <DS.DenLinkRow label="Lighting coordinator" onPress={()=>navigate({kind:'live-evidence',id:'lighting-coordinator'})}/>}
          {!simulation && liveWorkspace?.sofaElement && <DS.DenLinkRow label="Sofa lighting" onPress={()=>navigate({kind:'live-evidence',id:'sofa-lighting'})}/>}
          {document.querySelector('.home-den-labels-toggle') && <DS.DenLinkRow label="Label objects in the den" onPress={() => {
            onOpenChange(false); document.querySelector('.home-den-labels-toggle')?.click();
          }}/>}</> : <DS.DenDetail key={[page.kind,page.fixtureId].join('/')}
          page={page} data={data} fixtures={fixtures} onNavigate={navigate}
          onBack={back} onCorrectActivity={setCorrection} onHueAction={offline || bridgeUnavailable ? null : hue.action}
          renderLesson={lesson}
          renderFixture={() => f && <DS.DenFixtureControls fixtures={fixtures} id={f.id} detail/>}
          renderCamera={() => <div ref={setCameraPanel}/>}/>) :
          <><DS.DenFixtureList fixtures={fixtures} selectedId={selectedId} scene={room.scanScene} onOpen={id => navigate({kind:'fixture',fixtureId:id})}/>
            {!view.graph && <DS.DenLinkRow label="Latest decision" meta={decisionMeta}
              ariaLabel={['Latest decision',decisionMeta].filter(Boolean).join(' ') + ', open Light'} onPress={() => navigate('light')}/>}
            <CameraObservationRow room={room} open={open} health={cameraHealth} onPress={() => navigate('camera')}/></>}
      </DS.DenTray>
    </>;
  };
})();
