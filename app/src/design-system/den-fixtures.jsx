(function (DS) {
  const {useEffect, useId, useMemo, useRef, useState, useSyncExternalStore} = React;
  const {FixtureStore, installedClient, activityName, display} = DS.denFixtures;
  const channelNames = {brightness: 'Brightness', kelvin: 'Warmth', down: 'Down', spot: 'Spot', ring: 'Ring'};
  const channelName = channel => channelNames[channel] || ('Zone ' + channel.replace('zone-', ''));

  function useDenFixtures({enabled, room, mode = 'installed', activity, correction, siteOffline = false}) {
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
    store.correction = correction;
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
        if (event.defaultPrevented || event.repeat || event.altKey || !(event.metaKey || event.ctrlKey) ||
            event.key.toLowerCase() !== 'z' || event.target.closest?.('textarea,[contenteditable=true],input:not([type=range])')) return;
        if (store.mode === 'virtual') {
          const id = event.target.closest?.('[data-fixture-id]')?.dataset.fixtureId || currentRoom.current?.selection?.id;
          const custom = id && store.custom?.(id);
          if (custom) {
            if (event.shiftKey ? custom.canRedo : custom.canUndo) {
              event.preventDefault(); event.shiftKey ? custom.redo() : custom.undo();
            }
            return;
          }
          if (event.shiftKey) return;
          if (id && store.byId(id)?.available && store.history(id).undo.length) {
            event.preventDefault(); store.stepModel(id,false);
          }
          return;
        }
        if (event.shiftKey) return;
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
      connection: shown ? store.connection : 'unavailable', mode, size, siteOffline, visitId: store.state?.visit_id, activity: activityName(activity),
      bridgeOfflineSince: shown && mode === 'installed' ? store.bridgeOfflineSince : null,
      busy: !!store.busy, refresh: () => store.refresh(), activate: id => store.activate(id),
      editMapping: (id,edit) => store.editMapping(id,edit),
      captureGesture: id => store.captureGesture(id), gestureCurrent:(id,gesture)=>store.gestureCurrent(id,gesture),
      change: (id, channel, value, source,gesture) => store.change(id, channel, value, source, {gesture}),
      line: (id, source) => store.line(id, source), receipt: id => store.entries.get(id),
      hold: (id, active, reason) => store.hold(id, active, reason), preview: id => store.preview(id),
      group: (on,gesture) => store.group(on,false,null,gesture),
      retryGroup: item => store.groupFailures.includes(item) && store.group(item.value,false,item.id),
      groupUndoTargets:(store.groupUndo || []).map(item=>item.id),
      groupFailures: store.groupFailures || [], modelAnnouncement: shown ? store.modelAnnouncement : '', undo: id => store.undo(id),
      retry: (id, source) => store.retry(id, source), redo: id => store.stepModel(id, true),
      history: id => store.history(id), custom: id => shown && mode === 'virtual' ? store.custom?.(id) || null : null,
      ownerChange: id => shown ? store.ownerChange(id) : null,
      savedCorrection: task => shown && store.savedCorrection(task),
      offer: (id, detail) => shown ? store.offer(id,detail) : null,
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
  const timeOfRead = at => new Date(at).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
  function bridgeNotice(fixtures, detail = false) {
    if (fixtures.siteOffline || fixtures.mode !== 'installed' || fixtures.connection !== 'offline') return null;
    const at=fixtures.bridgeOfflineSince;
    const label=detail ? 'Offline' : 'Bridge offline';
    return Number.isFinite(at) ? label+' since '+timeOfRead(at) : label;
  }
  function DenSaveLesson({row, task, size, busy, busyIndicator, disabled, onPress}) {
    return <DS.Button layout={size} label={'Save for '+task} icon="bookmark"
      ariaLabel={'Save for '+task+': keep '+row.number+' '+row.name+' at this level when Qwen sees you '+task}
      busy={busy} busyIndicator={busyIndicator} disabled={disabled} onPress={onPress}/>;
  }
  function DenFixtureControls({fixtures, id, onOpen, scene, detail = false, selected = false, bridgeLineId, setupOwnsStatus = false}) {
    const row = fixtures.byId(id), uid = useId(), host = useRef(null), focusLesson = useRef(false);
    const acquisition=useRef(null);
    const capture=kind=>{acquisition.current={kind,gesture:fixtures.captureGesture(id)};};
    const commit=(channel,value)=>{
      const gesture=acquisition.current?.gesture;acquisition.current=null;
      return fixtures.change(id,channel,value,'tray',gesture);
    };
    const [zone, setZone] = useState('zone-4');
    const lineId = 'den-fixture-line-' + uid;
    const line = fixtures.line(id), receipt = fixtures.receipt(id);
    const offer = fixtures.offer(id, detail);
    const pending = receipt?.delivery.getState();
    const offerOpen = !!offer, delivery = receipt?.delivery;
    useEffect(() => {
      if (offerOpen && delivery) return () => delivery.pause('lesson',false);
    }, [offerOpen,delivery]);
    React.useLayoutEffect(() => {
      if (focusLesson.current && line?.action && receipt?.op === 'save' && pending?.phase !== 'sending') {
        document.getElementById(lineId + '-act')?.focus();
        focusLesson.current = false;
      }
    }, [line?.action, receipt?.op, pending?.phase, lineId]);
    if (!row) return <p className="ds-den-fixture-empty">Fixture readback unavailable</p>;
    const virtual = row.mode === 'virtual';
    const unavailable = !row.available || (!virtual && fixtures.siteOffline);
    const bridge=bridgeNotice(fixtures,detail), displayed=row.lastKnown || row;
    if (virtual && fixtures.custom?.(id) && DS.DenVirtualFixtureDetail) {
      if (detail) return <DS.DenVirtualFixtureDetail fixtures={fixtures} id={id} scene={scene}/>;
      return <section className="ds-den-fixture ds-vf-link-row" data-mode="virtual" data-size={fixtures.size}
        data-selected={selected || undefined} data-fixture-id={id}>
        <button type="button" className="ds-den-fixture-name" aria-label={[row.number,row.name,'fixture controls'].join(' ')}
          onClick={()=>onOpen?.(id)}>
          <span className="ds-den-fixture-number">{row.number}</span>
          <span className="ds-den-fixture-title">{row.name}</span><DS.ControlIcon name="chevron-right" small/>
        </button>
        <span className="ds-vf-link-outputs">Ring · Down · Spot</span>
      </section>;
    }
    const zones = displayed.channels.filter(c => c.startsWith('zone-'));
    const selectedZone = zones.includes(zone) ? zone : zones[0];
    const channels = displayed.channels.filter(c => c !== 'power' && !c.startsWith('zone-'));
    const offTunable = !virtual && displayed.verified && displayed.on === false &&
      Number.isFinite(displayed.minKelvin) && Number.isFinite(displayed.maxKelvin) && displayed.minKelvin > 0 && displayed.minKelvin < displayed.maxKelvin;
    if (offTunable && !channels.includes('kelvin')) channels.push('kelvin');
    if (selectedZone) channels.push(selectedZone);
    const status = bridge ? (detail ? {text:bridge,tone:'wrong',glyph:'offline'} : null) :
      !virtual && fixtures.siteOffline ? null : row.readback && !row.available && !virtual && !line ? {text:offline(row),tone:'muted'} :
      line || (detail && !virtual && row.readback && Number.isFinite(row.confirmedAt) ? {text:'Last confirmed '+timeOfRead(row.confirmedAt),tone:'muted'} : null);
    const describedBy=setupOwnsStatus ? undefined : status ? lineId : bridge ? bridgeLineId : undefined;
    const askingPower = pending?.phase === 'sending' && receipt?.channel === 'power' && !['save','withdraw'].includes(receipt.op);
    const groupReceipt = fixtures.receipt('group');
    const groupPower = groupReceipt?.delivery.getState().phase === 'sending' ? groupReceipt.requestedPower?.get(id) : undefined;
    const aim = !detail && virtual && channels.includes('spot') ? scene?.modelTools?.(id) : null;
    const name = [row.number, row.name].filter(Boolean).join(' ');
    const focusControl = () => {
      const el = host.current;
      const selector = (receipt?.channel === 'power') ? '.ds-switch' :
        '[data-fixture-channel="' + (channelNames[receipt?.channel] ? receipt.channel : (channels[0] || '')) + '"] input';
      (el?.querySelector(selector) || el?.querySelector('button:not([disabled]),input:not([disabled])'))?.focus();
    };
    const perform = action => { focusControl(); if (action === 'undo') fixtures.undo(id); else fixtures.retry(id); };
    const literal = receipt?.reverse;
    const saving = receipt?.op === 'save' && pending?.phase === 'sending';
    const actionName = status?.action === 'undo' ? receipt?.op === 'save' && !saving ?
      'Undo: remove the ' + receipt.task + ' preference for ' + name :
      literal && 'Undo: set ' + name + ' back to ' + display(literal.channel, literal.value) :
      status?.action === 'retry' ? 'Try again: ' + status.text + ' for ' + name : undefined;
    const history = virtual && fixtures.history(id);
    const showChannels = !setupOwnsStatus && (row.readback || !!row.lastKnown || virtual);
    const installedDetail = detail && !virtual;
    const power = !setupOwnsStatus && (row.readback || !!row.lastKnown) && <DS.Switch size={fixtures.size} checked={askingPower ? receipt.value : groupPower ?? !!displayed.on} confirmed={!!displayed.on}
      state={askingPower ? (pending.busy ? 'sending' : 'asked') : groupPower !== undefined ? 'asked' : 'rest'} tone={virtual ? 'virtual' : 'neutral'}
      disabled={unavailable} ariaLabel={name + ' power'} describedBy={describedBy}
      onCheckedChange={v => commit('power',v)}/>;
    const receiptLine = setupOwnsStatus ? null : status ? <DS.Status {...status} size={fixtures.size} lineId={lineId} actionAria={actionName}
      onHold={active => fixtures.hold(id,active)} onAction={perform} onEscape={focusControl}/> :
      !row.readback && !virtual && !bridge && !fixtures.siteOffline ? <DS.Status text={offline(row)} tone="muted"/> : null;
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
      {installedDetail ? <header className="ds-den-detail-head ds-den-installed-head">
        <p className="ds-den-eyebrow">{[row.number,displayed.model].filter(Boolean).join(' · ')}</p>
        <div className="ds-den-installed-title"><h2 tabIndex="-1">{row.name}</h2>{power}</div>
        <div className="ds-den-installed-status">{receiptLine}</div>
      </header> : <div className="ds-den-fixture-head">
        <div className="ds-den-fixture-heading">
          {detail ? <span className="ds-den-fixture-name">{name}</span> :
            <button type="button" className="ds-den-fixture-name" aria-label={name + ', details'} onClick={() => onOpen?.(id)}>
              {row.number && <span className="ds-den-fixture-number">{row.number}</span>}
              <span className="ds-den-fixture-title">{row.name}</span><DS.ControlIcon name="chevron-right" small/>
            </button>}
          {receiptLine}
          {virtual && history && (history.undo.length > 0 || history.redo.length > 0) &&
            <span className="ds-den-model-history">
              {!!history.undo.length && <button type="button" onClick={() => { focusControl(); fixtures.undo(id); }}>Undo</button>}
              {!!history.redo.length && <button type="button" onClick={() => { focusControl(); fixtures.redo(id); }}>Redo</button>}
            </span>}
        </div>
        {power}
      </div>}
      {virtual && !row.available && <DS.Status text="Modeled controls unavailable" tone="muted" size={fixtures.size}/>}
      {showChannels && channels.map(channel => <React.Fragment key={channel}>
        {channel === selectedZone && <div className="ds-den-zone-row"><span aria-hidden="true">Zone</span>
          <DS.Segmented size={fixtures.size} options={zones.map(z => ({value: z, label: z.slice(5)}))}
            ariaLabel="Zone" role="virtual" width="fill" value={selectedZone} onValueChange={setZone}/></div>}
        <div data-fixture-channel={channel}>{channel === 'kelvin' && offTunable && displayed.kelvin == null && displayed.lastKelvin == null ?
          <div className="ds-slider" data-size={fixtures.size} data-kind="warmth" data-inactive="true" style={{width:'100%'}}>
            <span className="ds-slider-label">Warmth</span><span className="ds-slider-control" aria-hidden="true"/>
            <span className="ds-slider-readout">Off</span>
          </div> : <DS.Slider size={fixtures.size} kind={channel === 'kelvin' ? 'warmth' : 'level'} fill
          label={channel === 'ring' && row.mixedRing ? 'Ring (avg.)' : channelName(channel)}
          role={virtual ? 'virtual' : 'neutral'} power={displayed.on ? 'on' : 'off'}
          disabled={unavailable} min={channel === 'kelvin' ? displayed.minKelvin : virtual ? 0 : 1}
          max={channel === 'kelvin' ? displayed.maxKelvin : 100}
          value={virtual ? row.values[channel] ?? 0 : displayed[channel] ?? (channel === 'kelvin' ? displayed.lastKelvin ?? displayed.minKelvin : 0)}
          pending={pending?.phase === 'sending' && receipt.channel === channel ? receipt.value : undefined}
          ariaLabel={channel === 'kelvin' && offTunable && displayed.kelvin == null ? 'Warmth, last confirmed' :
            channel === 'ring' && row.mixedRing ? 'Ring, average of zone levels' : channelName(channel)}
          describedBy={describedBy}
          onValueChange={() => fixtures.preview(id)} onValueCommitted={v => commit(channel,v)}/>}</div>
      </React.Fragment>)}
      {!detail && virtual && channels.includes('spot') && <div className="ds-den-aim-row">
        {aim?.places.length ? <DS.Segmented size={fixtures.size} role="virtual" ariaLabel="Aim at" width="fill"
          value={aim.selectedPlace || ''} options={aim.places.map(name=>({value:name,label:name}))}
          onValueChange={name=>{if(name!==aim.selectedPlace) scene.modelTools(id)?.aim(name);}}/> :
          <DS.Status text="Aim surfaces unavailable" tone="muted" size={fixtures.size}/>}</div>}
      {!virtual && <div className="ds-den-fixture-lesson" data-open={offer ? true : undefined}
        onFocus={() => fixtures.hold(id,true,'lesson')} onBlur={event => {
          fixtures.hold(id,false,'lesson');
          if (event.relatedTarget) focusLesson.current = false;
        }}>
        {offer && <DenSaveLesson size={fixtures.size} row={row} task={offer.task} disabled={unavailable || (fixtures.busy && !saving)}
          busy={saving} busyIndicator={pending?.busy} onPress={() => { focusLesson.current = true; fixtures.save(id); }}/>}
      </div>}
      <span className="ds-visually-hidden" aria-live="polite" aria-atomic="true">{status && !bridge && !setupOwnsStatus ? name + '. ' + status.text : ''}</span>
    </section>;
  }
  function DenGroupControls({fixtures,bridgeLineId}) {
    const virtual = fixtures.mode === 'virtual', group = fixtures.line('group');
    const strip = useRef(null), revealResult=useRef(false), groupGesture=useRef(null), uid = useId();
    const bridge=bridgeNotice(fixtures);
    const available = (virtual || !fixtures.siteOffline) && fixtures.rows.some(row => row.available);
    const receipt = fixtures.receipt('group'), pending = receipt?.delivery.getState();
    const sending = !virtual && pending?.phase === 'sending';
    const firstSend = sending && receipt.op === 'send';
    const groupLine = bridge ? {text:bridge,tone:'wrong',glyph:'offline'} : firstSend || fixtures.siteOffline && !virtual ? null : group;
    const commandName = receipt?.value ? 'All on' : 'All off';
    const setLabel = fixtures.rows.length === 4 ? 'All four' : 'All lights';
    const statusId = bridgeLineId || 'den-group-' + uid;
    const restoreNames = (fixtures.groupUndoTargets || []).map(id=>fixtures.byId(id)?.name).filter(Boolean).join(', ');
    const faults = (bridge || fixtures.siteOffline ? [] : fixtures.groupFailures).map(item => {
      const name=(item.name || 'light').toLowerCase(), retrying=sending && receipt.retryId===item.id;
      const verb=item.restoring?'restore '+name:'turn '+name+(item.value?' on':' off');
      const text=retrying ? (item.restoring?'Restoring '+name:'Sending to '+name)+'…' :
        item.uncertain ? 'Awaiting confirmation from '+name : 'Couldn’t '+verb;
      return {item,lineId:statusId+'-'+item.id,text,actionAria:'Try again: '+verb,
        action:!retrying && item.retryable!==false && fixtures.byId(item.id)?.available?'retry':'none',
        tone:retrying || item.uncertain?'default':'wrong',glyph:retrying?(pending.busy?'busy':'none'):item.uncertain?'none':'alert'};
    });
    const description = [groupLine && statusId,...faults.map(f=>f.lineId)].filter(Boolean).join(' ') || undefined;
    const summary = groupLine?.text.split(' · ');
    const focusCommand = () => strip.current?.querySelector('.ds-den-fixture-group-buttons button[aria-label="'+commandName+'"]')?.focus({preventScroll:true});
    useEffect(() => {
      const node=strip.current, panel=node?.closest('.ds-den-panel');
      if (!panel) return;
      let height=node.clientHeight, touchHeld=false, deferred=false;
      function reveal() {
        const bounds=node.getBoundingClientRect(), viewport=panel.getBoundingClientRect();
        if (bounds.top>=viewport.bottom || bounds.bottom<=viewport.top) return;
        const foot=parseFloat(getComputedStyle(panel.firstElementChild).paddingBottom) || 0;
        const overflow=bounds.bottom+foot-viewport.bottom;
        if (overflow>0) panel.scrollBy({top:overflow,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});
      }
      const resize=new ResizeObserver(()=>{
        if (node.clientHeight>height && (revealResult.current || node.hasAttribute('data-bridge-offline'))) {
          revealResult.current=false;
          if (touchHeld) deferred=true; else reveal();
        }
        height=node.clientHeight;
      });
      const down=event=>{if(event.pointerType==='touch') touchHeld=true;};
      const up=()=>{touchHeld=false;if(deferred){deferred=false;reveal();}};
      const cancel=()=>{touchHeld=false;deferred=false;revealResult.current=false;};
      resize.observe(node);
      panel.addEventListener('pointerdown',down,true);
      window.addEventListener('pointerup',up,true);window.addEventListener('pointercancel',cancel,true);
      return ()=>{resize.disconnect();panel.removeEventListener('pointerdown',down,true);
        window.removeEventListener('pointerup',up,true);window.removeEventListener('pointercancel',cancel,true);};
    },[]);
    const live = virtual ? fixtures.modelAnnouncement : bridge || fixtures.siteOffline ? '' : firstSend ? 'Sending '+commandName+'…' :
      [groupLine?.text,...faults.map(f=>f.text)].filter(Boolean).join('. ');
    return <div ref={strip} className="ds-den-fixture-group ds-den-group-power" data-bridge-offline={bridge ? true : undefined} role="group" aria-label={setLabel}>
        <div className="ds-den-strip-head ds-den-command-head"><span className="ds-den-strip-name">{setLabel}</span>
        <div className="ds-den-fixture-group-buttons" onPointerDownCapture={()=>{groupGesture.current=fixtures.captureGesture('group');}}
          onKeyDownCapture={e=>{if(!e.repeat && [' ','Enter'].includes(e.key))groupGesture.current=fixtures.captureGesture('group');}}>
          {[true,false].map(on => <DS.Button key={String(on)} layout={fixtures.size} role={virtual ? 'virtual' : undefined}
          width={fixtures.size==='phone' ? 'fill' : undefined} busy={sending && receipt.value===on}
          busyIndicator={firstSend && !!pending?.busy} aria-describedby={description}
          label={on ? 'All on' : 'All off'} disabled={!available || (sending && receipt.value!==on)} onPress={() => {
            revealResult.current=true;
            fixtures.group(on,groupGesture.current||undefined);groupGesture.current=null;
          }}/>)}</div></div>
        <div className="ds-den-group-results">
          {groupLine && <DS.Status {...groupLine} size={fixtures.size} lineId={statusId}
            actionAria={'Undo '+commandName+(restoreNames?': restore '+restoreNames:'')} actionDisabled={sending}
            onAction={()=>{focusCommand();revealResult.current=true;fixtures.undo('group');}}
            onHold={active => fixtures.hold('group',active)} onEscape={focusCommand}>
            {summary?.length===2 ? <>{summary[0]}<span className="ds-den-group-dot"> · </span>{summary[1]}</> : undefined}
          </DS.Status>}
          {faults.map(({item,...line})=><DS.Status key={item.id} {...line} size={fixtures.size} actionDisabled={sending}
            onAction={()=>{focusCommand();revealResult.current=true;fixtures.retryGroup(item);}} onEscape={focusCommand}/>)}
        </div>
        <span className="ds-visually-hidden" role="status" aria-atomic="true">{live}</span>
      </div>;
  }
  function DenFixtureList({fixtures, onOpen, selectedId, scene}) {
    const virtual = fixtures.mode === 'virtual', setName = virtual ? 'Virtual' : 'Installed', uid=useId();
    return <div className="ds-den-fixtures" data-mode={fixtures.mode} data-size={fixtures.size} role="group" aria-label={setName}>
      {!!fixtures.rows.length && fixtures.size==='phone' && <div className="ds-den-fixture-set">{setName}</div>}
      {!fixtures.rows.length && fixtures.connection !== 'offline' && <p className="ds-den-fixture-empty">{fixtures.connection === 'loading' ? 'Loading lights…' :
        virtual ? 'Modeled fixtures unavailable' : 'Installed controls unavailable'}</p>}
      {!fixtures.rows.length && bridgeNotice(fixtures) && <DS.Status text={bridgeNotice(fixtures)} tone="wrong" glyph="offline" size={fixtures.size}/>}
      {fixtures.rows.map(row => <DenFixtureControls fixtures={fixtures} id={row.id} key={row.id} scene={scene} bridgeLineId={uid+'-group'}
        selected={row.id === selectedId} onOpen={onOpen}/>)}
      {!!fixtures.rows.length && <DenGroupControls fixtures={fixtures} bridgeLineId={uid+'-group'}/>}
      {virtual && !!fixtures.rows.length && <div className="ds-den-fixture-group" role="group" aria-label="Spotlights">
        <div className="ds-den-strip-head"><span className="ds-den-strip-name">Spotlights <small>modeled</small></span>
          <DS.Button role="virtual" layout={fixtures.size} label="Follow me" pressed={false} disabled aria-describedby={uid+'-follow'}/></div>
        <DS.Status lineId={uid+'-follow'} text="Follow me needs continuous tracking" tone="muted" size={fixtures.size}/>
      </div>}
    </div>;
  }
  Object.assign(DS, {useDenFixtures, DenSaveLesson, DenFixtureControls, DenFixtureList});
})(window.HomeDS);
