(function (DS) {
  const {useEffect, useId, useMemo, useRef, useState, useSyncExternalStore} = React;
  const {FixtureStore, installedClient, activityName, display} = DS.denFixtures;
  const channelNames = {brightness: 'Brightness', kelvin: 'Warmth', down: 'Down', spot: 'Spot', ring: 'Ring'};
  const channelName = channel => channelNames[channel] || ('Zone ' + channel.replace('zone-', ''));

  function useDenFixtures({enabled, room, mode = 'installed', activity}) {
    const sizeOf = () => (DS.DenTray?.layout ? DS.DenTray.layout(window.innerWidth,window.innerHeight).sheet :
      window.innerWidth < 760) ? 'phone' : 'desktop';
    const [size,setSize] = useState(sizeOf);
    useEffect(() => {
      const resize = () => setSize(sizeOf());
      window.addEventListener('resize',resize); return () => window.removeEventListener('resize',resize);
    },[]);
    const currentRoom = useRef(room);
    currentRoom.current = room;
    const store = useMemo(() => new FixtureStore({
      client: installedClient(window.HomeDenLive, (...args) => window.fetch(...args)), room: () => currentRoom.current,
      timing: enabled ? DS.readTiming() : null, delivery: DS.createDelivery
    }), [enabled, room?.siteId]);
    store.activity = activity;
    useSyncExternalStore(store.subscribe, store.versionOf);
    useEffect(() => {
      if (!enabled) return;
      store.setMode(mode);
      const poll = mode === 'installed' && store.client ? window.setInterval(() => {
        if (!document.hidden && !store.busy) store.refresh();
      }, 3500) : null;
      return () => { clearInterval(poll); store.stop(); };
    }, [store, enabled, mode, room?.key]);
    useEffect(() => {
      if (enabled && mode === 'virtual' && store.active) store.syncModel();
    }, [room, mode, enabled, store]);
    useEffect(() => {
      if (!enabled) return;
      function keydown(event) {
        if (event.defaultPrevented || event.repeat || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey) ||
            event.key.toLowerCase() !== 'z' || event.target.closest?.('textarea,[contenteditable=true],input:not([type=range])')) return;
        if (store.mode === 'virtual') {
          const id = event.target.closest?.('[data-fixture-id]')?.dataset.fixtureId || currentRoom.current?.selection?.id;
          if (id && store.byId(id)?.available && store.history(id).undo.length) {
            event.preventDefault(); store.stepModel(id,false);
          }
          return;
        }
        const latest = [...store.entries].filter(([id,e]) => e.delivery.getState().phase === 'confirmed' &&
          (id === 'group' ? store.groupUndo?.length : e.op === 'save' || e.reverse?.value != null))
          .sort((a,b) => b[1].at-a[1].at)[0];
        if (latest && !store.busy) { event.preventDefault(); store.undo(latest[0]); }
      }
      document.addEventListener('keydown',keydown);
      return () => document.removeEventListener('keydown',keydown);
    },[enabled,store]);
    const shown = enabled && store.active && store.mode === mode;
    return {
      rows: shown ? store.rows : [], byId: id => shown ? store.byId(id) : null,
      connection: shown ? store.connection : 'unavailable', mode, size, visitId: store.state?.visit_id, activity: activityName(activity),
      busy: !!store.busy, refresh: () => store.refresh(), activate: id => store.activate(id),
      captureGesture: id => store.captureGesture(id), gestureCurrent:(id,gesture)=>store.gestureCurrent(id,gesture),
      change: (id, channel, value, source,gesture) => store.change(id, channel, value, source, {gesture}),
      line: (id, source) => store.line(id, source), receipt: id => store.entries.get(id),
      hold: (id, active, reason) => store.hold(id, active, reason), preview: id => store.preview(id),
      group: (on,gesture) => store.group(on,false,null,gesture), retryGroup: item => store.group(item.value, false, item.id),
      groupFailures: store.groupFailures || [], undo: id => store.undo(id),
      retry: (id, source) => store.retry(id, source), redo: id => store.stepModel(id, true),
      history: id => store.history(id),
      offer: (id, detail) => {
        const offer = store.lessons.get(id), task = activityName(activity) || offer?.task;
        return offer && task && (detail || offer.inRow) ? {...offer, task} : null;
      },
      save: id => store.lesson(id)
    };
  }
  function offline(row) {
    if (row.reason === 'read_only' || row.reason === 'owner_control_unconfigured') return 'Owner controls unavailable';
    if (row.reason === 'bulb_in_motion') return 'Light is changing';
    if (row.reason === 'receiver_operator_approval_required') return 'Waiting for operator approval';
    if (row.reason === 'receiver_binding_unavailable') return 'Setup required';
    if (row.reason === 'verified_readbacks_required') return 'Awaiting verified readback';
    return 'Offline';
  }
  function DenFixtureControls({fixtures, id, onOpen, detail = false, selected = false}) {
    const row = fixtures.byId(id), uid = useId(), host = useRef(null), focusLesson = useRef(false);
    const acquisition=useRef(null);
    const capture=kind=>{acquisition.current={kind,gesture:fixtures.captureGesture(id)};};
    const commit=(channel,value)=>{
      const gesture=acquisition.current?.gesture;acquisition.current=null;
      return fixtures.change(id,channel,value,'tray',gesture);
    };
    const [zone, setZone] = useState(null);
    const lineId = 'den-fixture-line-' + uid;
    const line = fixtures.line(id), receipt = fixtures.receipt(id);
    const offer = fixtures.offer(id, detail);
    useEffect(() => {
      if (focusLesson.current && line?.action && receipt?.op === 'save') {
        document.getElementById(lineId + '-act')?.focus();
        focusLesson.current = false;
      }
    }, [line?.action, receipt?.op, lineId]);
    if (!row) return <p className="ds-den-fixture-empty">Fixture readback unavailable</p>;
    const virtual = row.mode === 'virtual';
    const zones = row.channels.filter(c => c.startsWith('zone-'));
    const selectedZone = zones.includes(zone) ? zone : zones[0];
    const channels = row.channels.filter(c => c !== 'power' && !c.startsWith('zone-'));
    if (selectedZone) channels.push(selectedZone);
    const status = row.readback && !row.available && !virtual && !line ? {text: offline(row), tone: 'muted'} : line;
    const pending = receipt?.delivery.getState();
    const askingPower = pending?.phase === 'sending' && receipt?.channel === 'power' && !['save','withdraw'].includes(receipt.op);
    const name = [row.number, row.name].filter(Boolean).join(' ');
    const focusControl = () => {
      const el = host.current;
      const selector = (receipt?.channel === 'power') ? '.ds-switch' :
        '[data-fixture-channel="' + (channelNames[receipt?.channel] ? receipt.channel : (channels[0] || '')) + '"] input';
      (el?.querySelector(selector) || el?.querySelector('button:not([disabled]),input:not([disabled])'))?.focus();
    };
    const perform = action => { focusControl(); if (action === 'undo') fixtures.undo(id); else fixtures.retry(id); };
    const literal = receipt?.reverse;
    const actionName = status?.action === 'undo' ? receipt?.op === 'save' ?
      'Undo: remove the ' + receipt.task + ' preference for ' + name :
      literal && 'Undo: set ' + name + ' back to ' + display(literal.channel, literal.value) :
      status?.action === 'retry' ? 'Try again: ' + status.text + ' for ' + name : undefined;
    const history = virtual && fixtures.history(id);
    const showChannels = row.readback || virtual;
    return <section ref={host} className="ds-den-fixture" data-mode={row.mode} data-size={fixtures.size} data-selected={selected || undefined}
      onPointerDownCapture={e=>{if(e.target.closest('.ds-switch,.ds-slider'))capture('pointer');else acquisition.current=null;}}
      onPointerCancel={()=>{acquisition.current=null;}}
      onKeyDownCapture={e=>{if(!e.repeat && acquisition.current?.kind!=='key' && e.target.closest('.ds-switch,.ds-slider') &&
        (e.key.startsWith('Arrow') || ['Home','End','PageUp','PageDown',' ','Enter'].includes(e.key)))capture('key');}}
      onKeyUpCapture={()=>{
        const captured=acquisition.current;
        // Space activates a native switch after key-up's default action.
        setTimeout(()=>{if(acquisition.current===captured)acquisition.current=null;},0);
      }}
      data-detail={detail || undefined} data-fixture-id={id} role="group" aria-label={name + (virtual ? ', modeled fixture' : '')}>
      <div className="ds-den-fixture-head">
        <div className="ds-den-fixture-heading">
          {detail ? <span className="ds-den-fixture-name">{name}</span> :
            <button type="button" className="ds-den-fixture-name" aria-label={name + ', details'} onClick={() => onOpen?.(id)}>
              {row.number && <span className="ds-den-fixture-number">{row.number}</span>}
              <span className="ds-den-fixture-title">{row.name}</span><DS.ControlIcon name="chevron-right" small/>
            </button>}
          {status && <DS.Status {...status} size={fixtures.size} lineId={lineId} actionAria={actionName}
            onHold={active => fixtures.hold(id,active)} onAction={perform} onEscape={focusControl}/>}
          {!row.readback && !virtual && !status && <DS.Status text={offline(row)} tone="muted"/>}
          {virtual && history && (history.undo.length > 0 || history.redo.length > 0) &&
            <span className="ds-den-model-history">
              {!!history.undo.length && <button type="button" onClick={() => { focusControl(); fixtures.undo(id); }}>Undo</button>}
              {!!history.redo.length && <button type="button" onClick={() => { focusControl(); fixtures.redo(id); }}>Redo</button>}
            </span>}
        </div>
        {row.readback && <DS.Switch size={fixtures.size} checked={askingPower ? receipt.value : !!row.on} confirmed={!!row.on}
          state={askingPower ? (pending.busy ? 'sending' : 'asked') : 'rest'} tone={virtual ? 'virtual' : 'neutral'}
          disabled={!row.available} ariaLabel={name + ' power'} describedBy={status ? lineId : undefined}
          onCheckedChange={v => commit('power',v)}/>}
      </div>
      {virtual && !row.available && <DS.Status text="Modeled controls unavailable" tone="muted" size={fixtures.size}/>}
      {showChannels && channels.map(channel => <React.Fragment key={channel}>
        {channel === selectedZone && <DS.Segmented size={fixtures.size} options={zones.map(z => ({value: z, label: z.slice(5)}))}
          ariaLabel="Zone" role="virtual" value={selectedZone} onValueChange={setZone}/>}
        <div data-fixture-channel={channel}><DS.Slider size={fixtures.size} kind={channel === 'kelvin' ? 'warmth' : 'level'} fill
          label={channel === 'ring' && row.mixedRing ? 'Ring (avg.)' : channelName(channel)}
          role={virtual ? 'virtual' : 'neutral'} power={row.on ? 'on' : 'off'}
          disabled={!row.available} min={channel === 'kelvin' ? row.minKelvin : virtual ? 0 : 1}
          max={channel === 'kelvin' ? row.maxKelvin : 100}
          value={virtual ? row.values[channel] ?? 0 : row[channel] ?? (channel === 'kelvin' ? row.minKelvin : 0)}
          pending={pending?.phase === 'sending' && receipt.channel === channel ? receipt.value : undefined}
          ariaLabel={channel === 'ring' && row.mixedRing ? 'Ring, average of zone levels' : channelName(channel)}
          describedBy={status ? lineId : undefined}
          onValueChange={() => fixtures.preview(id)} onValueCommitted={v => commit(channel,v)}/></div>
      </React.Fragment>)}
      {offer && <div className="ds-den-fixture-lesson" onFocus={() => fixtures.hold(id,true)} onBlur={() => fixtures.hold(id,false)}>
        <DS.Button layout={fixtures.size} label={'Save for ' + offer.task} disabled={!row.available} busy={receipt?.op === 'save' && pending?.phase === 'sending'}
          onPress={() => { focusLesson.current = true; fixtures.save(id); }}/></div>}
      <span className="ds-visually-hidden" aria-live="polite" aria-atomic="true">{status ? name + '. ' + status.text : ''}</span>
    </section>;
  }
  function DenFixtureList({fixtures, onOpen, selectedId}) {
    const virtual = fixtures.mode === 'virtual', group = fixtures.line('group');
    const groupLast = useRef(null), groupGesture=useRef(null), uid = useId();
    const available = fixtures.rows.some(row => row.available);
    function groupAction(action) { groupLast.current?.focus(); if (action === 'undo') fixtures.undo('group'); }
    return <div className="ds-den-fixtures" data-mode={fixtures.mode}>
      {!virtual && fixtures.rows.length > 0 && <div className="ds-den-fixture-group" role="group" aria-label="All lights">
        <div className="ds-den-fixture-group-buttons" onPointerDownCapture={()=>{groupGesture.current=fixtures.captureGesture('group');}}
          onKeyDownCapture={e=>{if(!e.repeat && [' ','Enter'].includes(e.key))groupGesture.current=fixtures.captureGesture('group');}}>
          {[true,false].map(on => <DS.Button key={String(on)} layout={fixtures.size}
          label={on ? 'All on' : 'All off'} disabled={!available} onPress={event => {
            groupLast.current = event?.currentTarget || document.activeElement;
            fixtures.group(on,groupGesture.current||undefined);groupGesture.current=null;
          }}/>)}</div>
        {group && <DS.Status {...group} size={fixtures.size} lineId={'den-group-' + uid} onAction={groupAction}
          onHold={active => fixtures.hold('group',active)} onEscape={() => groupLast.current?.focus()}/>}
        {fixtures.groupFailures.map(item => <DS.Status key={item.id} text={'Couldn’t turn ' + (item.name || 'light').toLowerCase() + (item.value ? ' on' : ' off')}
          tone="wrong" glyph="alert" action={fixtures.byId(item.id)?.available ? 'retry' : 'none'}
          onAction={() => { groupLast.current?.focus(); fixtures.retryGroup(item); }}/>)}
        <span className="ds-visually-hidden" role="status">{group?.text || ''}</span>
      </div>}
      {!fixtures.rows.length && <p className="ds-den-fixture-empty">{fixtures.connection === 'loading' ? 'Loading lights…' :
        virtual ? 'Modeled fixtures unavailable' : fixtures.connection === 'offline' ? 'Can’t reach Victoria' : 'Installed controls unavailable'}</p>}
      {fixtures.rows.map(row => <DenFixtureControls fixtures={fixtures} id={row.id} key={row.id}
        selected={row.id === selectedId} onOpen={onOpen}/>)}
    </div>;
  }
  Object.assign(DS, {useDenFixtures, DenFixtureControls, DenFixtureList});
})(window.HomeDS);
