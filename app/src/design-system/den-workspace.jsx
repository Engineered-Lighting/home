(() => {
  const DS = window.HomeDS;
  const {useCallback, useEffect, useRef, useState} = React;
  const endpoint = '/api/den-live/v1/homes/den/coordinator';

  // Load component styles only after the owner chooses this layout.
  for (const name of ['controls','button','switch','slider','segmented','choices','text-field','status','den-tray','den-fixtures','den-detail','den-workspace']) {
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = 'design-system/' + name + '.css';
    document.head.appendChild(link);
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
          const id = decision && JSON.stringify(decision);
          if (id && id !== lastDecision) {
            lastDecision = id;
            setHistory(old => [decision, ...old.filter(item => JSON.stringify(item) !== id)].slice(0, 30));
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
  function useHueMap(config, requested) {
    const allowed = config?.householdFeedback === true && config.coordinator === endpoint;
    const [map, setMap] = useState(null);
    const active = useRef(null);
    const sending = useRef(false);
    const read = useCallback(async signal => {
      const res = await fetch(endpoint + '/hue-sockets', {credentials:'same-origin',cache:'no-store',signal});
      if (!res.ok) throw Error('Socket mapping unavailable');
      const value = await res.json();
      if (!Array.isArray(value.sockets) || !Number.isInteger(value.revision) && typeof value.revision !== 'string') throw Error('Invalid socket map');
      if (!signal.aborted) setMap(value);
    }, []);
    useEffect(() => {
      if (!allowed || !requested) return;
      const controller = new AbortController();
      active.current = controller;
      read(controller.signal).catch(() => { if (!controller.signal.aborted) setMap(null); });
      return () => { controller.abort(); active.current = null; };
    }, [allowed, requested, read]);
    async function action(fields) {
      const controller = active.current;
      if (!allowed || !map || !controller || sending.current || !['identify','verify','confirm','remove'].includes(fields?.action)) throw Error('Socket mapping unavailable');
      sending.current = true;
      try {
        const response = await fetch(endpoint + '/hue-sockets', {method:'POST',credentials:'same-origin',signal:controller.signal,
          headers:{'Content-Type':'application/json','x-home-den-live-csrf':'1'},
          body:JSON.stringify({...fields,request_id:crypto.randomUUID(),revision:map.revision})});
        const result = await response.json();
        if (!response.ok || result.ok !== true) throw Error('Victoria could not verify the socket');
        await read(controller.signal);
        return result;
      } finally { sending.current = false; }
    }
    return {map,action:allowed ? action : null};
  }

  function observedActivity(state) {
    const value = state?.situation?.key ?? state?.situation ?? state?.fixture_situation;
    if (typeof value !== 'string') return null;
    const activity = value.toLowerCase().split('/')[0];
    return ({reading:'reading',resting:'resting',napping:'resting',working:'working',computer_work:'working'})[activity] || null;
  }

  DS.DenWorkspace = function DenWorkspace({room, tab, onTabChange, open, onOpenChange, legacyHostRef, cameraHostRef, chatHostRef,
      unread, onFeature, theme, recordingBanner, simulation, videoLabelerAvailable, chatMenuItems}) {
    const [stack, setStack] = useState([]);
    const [mode, setMode] = useState('installed');
    const [correction, setCorrection] = useState(null);
    const [checking, setChecking] = useState(false);
    const [offlineSince, setOfflineSince] = useState('');
    const page = stack.at(-1);
    const coordinator = useCoordinator(window.HomeDenLive);
    const activity = correction || observedActivity(coordinator.state);
    const fixtures = DS.useDenFixtures({enabled:true,room:room.chatRoom,mode,activity});
    useEffect(() => setCorrection(null), [fixtures.visitId, room.chatRoom?.key]);
    const hue = useHueMap(window.HomeDenLive, !!page && ['setup','device','fixture'].includes(page.kind));
    const priorFocus = useRef([]);
    const workspaceRef = useRef(null);
    function positionRoom(layout) {
      const shell = workspaceRef.current?.closest('.apt-home-shell');
      shell?.style.setProperty('--den-stage-bottom', (layout.open && layout.sheet ? layout.height - layout.top : 0) + 'px');
      if (shell) shell.dataset.denBand = layout.band;
    }
    function navigate(value) {
      const next = typeof value === 'string' ? {kind:value} : value;
      if (!next?.kind) return;
      priorFocus.current.push(document.activeElement);
      setStack(s => [...s,next]); onTabChange('controls'); onOpenChange(true);
    }
    function back() {
      const prev = priorFocus.current.pop();
      setStack(s => s.slice(0,-1));
      requestAnimationFrame(() => { if (prev?.isConnected && prev.getClientRects().length) prev.focus({preventScroll:true}); });
    }
    function switchMode(next) { setMode(next); setStack([]); priorFocus.current = []; }
    function selectTab(next) {
      setStack([]); priorFocus.current = [];
      onTabChange(next);
    }
    const previous = stack.at(-2);
    const titles = {'room-tools':'Room tools',fixture:'Fixture',activity:'Activity',light:'Light',why:'Why',history:'History',technical:'Technical details',device:'Device',setup:'Setup',camera:'Den camera',aim:'Aim'};
    const pages = [
      ['room-tools','Room tools'],['activity','Activity'],['setup','Setup'],['perceptionLab','Perception Lab'],['metrics','Metrics'],['people','People'],
      ['intel','Intelligence'],...(videoLabelerAvailable ? [['labeler','Video labeler']] : []),['lights','Lights / Travel Mode'],
      ['preferences','Preferences / connection'],...(simulation ? [['simulation','Simulation']] : []),
      ['theme',theme === 'dark' ? 'Light theme' : 'Dark theme'],['den-setting','Den layout'],['classic','Previous Home'],
    ].map(([id,label]) => ({id,label,disabled:id === 'setup' && room.canSetup === false}));
    function onPage(id) {
      if (id === 'room-tools' || id === 'activity') navigate(id);
      else if (id === 'den-setting') window.location.assign('den-layout.html');
      else onFeature(id);
    }
    const f = page?.fixtureId ? fixtures.byId(page.fixtureId) : null;
    const data = {room,fixture:f,fixtures,activity,coordinator:coordinator.state,history:coordinator.history,hueMap:hue.map};
    const offline = fixtures.connection === 'offline' || coordinator.offline;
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
      if (latest.offer) return <div className="ds-den-detail-action"><DS.Button label={'Save for ' + latest.offer.task}
        disabled={!latest.row.available || fixtures.busy} onPress={() => fixtures.save(id)}/></div>;
      const receipt = fixtures.line(id);
      return receipt && <div className="ds-den-detail-action" role="status"><DS.Status {...receipt}
        onHold={held => fixtures.hold(id,held)} onAction={action => action === 'undo' ? fixtures.undo(id) : fixtures.retry(id)}/></div>;
    }
    return <>
      <div className="den-place" ref={workspaceRef}><DS.DenPlacePicker home="victoria" room="den"
        homes={(room.sites || []).map(site => ({id:site.id,label:site.shortName}))} rooms={[{id:'den',label:'Den'}]}
        pages={pages} onPlace={place => { if (place.home !== 'victoria') room.selectHome?.(place.home); }} onPage={onPage} offline={offline}/>{recordingBanner}</div>
      <div className="den-mode"><DS.Segmented options={[{value:'installed',label:'Installed'},{value:'virtual',label:'Virtual'}]}
        value={mode} onValueChange={switchMode} ariaLabel="Fixture view" surface="glass"/></div>
      <DS.DenTray tab={tab === 'camera' ? 'controls' : tab} onTabChange={selectTab} open={open} onOpenChange={onOpenChange}
        page={tab === 'camera' ? {kind:'camera'} : page} backLabel={titles[previous?.kind] || 'Controls'} onBack={tab === 'camera' ? () => onTabChange('controls') : back}
        unread={unread} chatMenuItems={chatMenuItems} portalContainer={document.querySelector('.apt-home-shell')} legacyHostRef={legacyHostRef} cameraHostRef={cameraHostRef} chatHostRef={chatHostRef}
        offline={offline} offlineSince={offlineSince} retrying={checking || coordinator.retrying} onLayout={positionRoom} onRetry={reconnect} showTrigger>
        {tab === 'camera' ? <h2 className="den-room-tools-title">Den camera</h2> : page ? (page.kind === 'room-tools' ? <h2 className="den-room-tools-title">Room tools</h2> : <DS.DenDetail key={[page.kind,page.fixtureId].join('/')}
          page={page} data={data} fixtures={fixtures} onNavigate={next => navigate(typeof next === 'string' ? {kind:next,fixtureId:page.fixtureId} : {...page,...next})}
          onBack={back} onCorrectActivity={setCorrection} onHueAction={hue.action}
          renderLesson={lesson}
          renderFixture={() => f && <DS.DenFixtureControls fixtures={fixtures} id={f.id} detail/>}
          renderCamera={() => !room.hasPerception && <p className="ds-den-detail-note">Camera observation unavailable</p>}/>) :
          <><DS.DenFixtureList fixtures={fixtures} onOpen={id => navigate({kind:'fixture',fixtureId:id})}/>
            <DS.DenLinkRow label="Light" meta={coordinator.state?.decision ? 'Latest decision' : 'No decision yet'} onPress={() => navigate('light')}/>
            <DS.DenLinkRow label="Den camera" meta={room.hasPerception ? 'Observation' : 'Unavailable'} onPress={() => navigate('camera')}/></>}
      </DS.DenTray>
    </>;
  };
})();
