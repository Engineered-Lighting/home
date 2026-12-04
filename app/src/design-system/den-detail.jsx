(() => {
  const DS = window.HomeDS;
  const text = value => typeof value === 'string' ? value.trim() : '';
  const scalar = value => typeof value === 'number' && Number.isFinite(value) ? String(value) : text(value);
  const words = value => text(value).replaceAll('_', ' ');
  const fixtureLabel = row => row?.name || 'Fixture';
  const writeClipboard = value => navigator.clipboard.writeText(value);

  function DenLinkRow({label, meta, onPress, href, id}) {
    return <div className="ds-den-link-row" id={id}><DS.Button kind="link" size="row"
      label={label} meta={meta} onPress={onPress} href={href}/></div>;
  }

  function DenFacts({items = [],size='desktop'}) {
    const facts = items.filter(row => row && scalar(row.value));
    if (!facts.length) return null;
    const hasCopy = facts.some(row => row.copy || row.onCopy);
    return <dl className="ds-den-facts" data-copy={hasCopy || undefined}>
      {facts.map(row => <div key={row.key} data-copy-row={(row.copy || row.onCopy) ? true : undefined}><dt>{row.key}</dt><dd><span>{row.value}</span>
        {(row.copy || row.onCopy) && <DS.Button kind="ghost" iconOnly behavior="copy" icon="copy" layout={size}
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

  const evidence = entry => entry?.decision || entry;
  function decisionTitle(decision) {
    if (!decision) return 'No decision yet';
    if (decision.actuation === 'shadow' || decision.mode === 'shadow') return 'Previewed a lighting decision';
    if (text(decision.summary)) return decision.summary;
    if (text(decision.why)) return decision.why;
    if (decision.decision === 'keep') return 'Kept the lighting scene';
    if (decision.decision === 'adjust') return 'Proposed a lighting change';
    return 'Latest lighting decision';
  }

  function activityWord(value) {
    const word = typeof value === 'string' ? value : value?.word || value?.activity;
    return word === 'computer_work' ? 'working' : words(word);
  }

  function decisionFacts(decision, state, activity) {
    const situation = state?.situation;
    return [
      {key:'Activity',value:activityWord(activity) || words(typeof situation === 'string' ? situation : situation?.key)},
      {key:'Where',value:words(situation?.zone)},
      {key:'People',value:scalar(situation?.people)},
      {key:'Reason',value:text(decision?.why) || words(decision?.reason)},
    ];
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
    const supported=channels.map(x => x === 'kelvin' ? (Number.isFinite(low)&&Number.isFinite(high)?
      'Warmth '+low+'–'+high+' K':'Warmth') : x === 'brightness' ? 'Brightness' : x==='power'?'Power':words(x)).join(' · ');
    return [{key:'Model',value:text(row?.model) || 'Not reported'},
      {key:'Verified',value:proved === true?'Socket verified':proved === false?'Awaiting verification':''},
      {key:'Supports',value:supported},
      {key:'Entity',value:text(entity),copy:true}];
  }

  function timeOf(entry) {
    const stamp = entry?.completed_at ?? entry?.at ?? entry?.observedAt ?? entry?.emitted_ts ?? entry?.timestamp;
    if (typeof stamp !== 'string' && !Number.isFinite(stamp)) return '';
    const date = new Date(typeof stamp === 'number' && stamp < 1e12 ? stamp*1000 : stamp);
    return Number.isNaN(date.getTime())?'':date.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',timeZone:'America/Vancouver'});
  }

  function completedDecision(state) {
    const judgment = state?.lighting_judgment;
    if (judgment && judgment.status !== 'disabled' && judgment.mode !== 'off') {
      const item = Object.hasOwn(judgment,'last_completed') ? judgment.last_completed :
        ['judged','observed'].includes(judgment.status) ? judgment : null;
      if (text(item?.decision_id) && ['keep','adjust'].includes(item.decision)) return item;
    }
    return state?.decision;
  }

  function currentManual(fixtures) {
    if (!fixtures?.receipt || fixtures.mode !== 'installed') return null;
    return fixtures.rows.map(row => ({row,entry:fixtures.receipt(row.id)}))
      .filter(({entry}) => entry?.actual?.status === 'confirmed' && entry.op === 'send' &&
        entry.delivery.getState().phase === 'confirmed').sort((a,b)=>b.entry.at-a.entry.at)[0] || null;
  }

  function SocketSetup({row,map,perform,size,device=false,onSetup}) {
    const [ticket,setTicket] = React.useState(null);
    const [replace,setReplace] = React.useState(false);
    const [busy,setBusy] = React.useState(false);
    const [message,setMessage] = React.useState('');
    const [signalling,setSignalling] = React.useState(false);
    const timer = React.useRef(null);
    const lock = React.useRef(false);
    const current = React.useRef(true);
    React.useEffect(() => { current.current=true; return () => {current.current=false;clearTimeout(timer.current);}; }, []);
    const socket = map?.sockets?.find(item => item.id === row?.id);
    const ready = !!socket && map.ready === true && typeof perform === 'function';
    const validTicket = ticket && ticket.revision===map?.revision ? ticket : null;
    async function act(action, fields) {
      if (lock.current || !ready) return;
      lock.current=true; setBusy(true); setMessage('');
      try {
        const result = await perform({action,...fields});
        if (!current.current) return;
        if (!result?.ok) throw Error(result?.error || 'Victoria did not confirm the request.');
        if (action === 'verify' || action === 'identify') {
          if (!text(result.token) || result.revision !== map.revision) throw Error('The socket map changed. Identify again.');
          setTicket({action,token:result.token,revision:result.revision});
          setSignalling(true); clearTimeout(timer.current);
          timer.current=setTimeout(()=>setSignalling(false),4000);
          setMessage('Watch the bulb for its brief signal.');
        } else {
          setTicket(null); setReplace(false);
          if (action==='confirm' && result.verified===true) {
            setMessage('Socket verified.');
          } else if (action==='confirm') setMessage('Assignment saved. Identify the socket once more to verify it.');
          else setMessage('Old socket assignment removed.');
        }
      } catch (error) {
        if (current.current) {setTicket(null);setMessage(words(error.message) || 'Victoria did not confirm the request.');}
      } finally { lock.current=false; if (current.current) setBusy(false); }
    }
    const button = (label,fn,kind='secondary',unavailable=false) => <DS.Button key={label} kind={kind} layout={size}
      label={label} disabled={busy || unavailable} onPress={fn}/>;
    return <section className="ds-den-device-block" aria-label={device?'Device':'Bulb setup'}>
      <h3>{replace?'Replace this bulb?':validTicket?'Is this bulb blinking?':device?'Device':'Set up this socket'}</h3>
      {device && !replace && !validTicket && <DenFacts items={deviceFacts(row,socket)} size={size}/>}
      {!ready ? <p>{map && !map.ready?'Waiting for Victoria to report the bulbs.':'Socket identification is unavailable.'}</p> :
       validTicket ? <div className="ds-den-peer-actions">{button("Yes, it's blinking",()=>act('confirm',{socket:socket.id,token:validTicket.token}),'primary')}
         {button('No, another light',()=>{setTicket(null);setMessage('Choose the bulb again.');})}</div> :
       replace ? <><p>The socket keeps its number, name and place.</p><div className="ds-den-peer-actions">
         {button('Cancel',()=>setReplace(false))}{button('Remove old assignment',()=>act('remove',{socket:socket.id}))}</div></> :
       socket.entity ? <div className="ds-den-peer-actions">{button('Identify socket '+row.number,()=>act('verify',{socket:socket.id}),'secondary',signalling)}
         {button('Replace device',()=>setReplace(true))}</div> :
       <><p>Choose the bulb Victoria should identify.</p><div className="ds-den-peer-actions">
         {Object.entries(map.entities || {}).filter(([entity,label])=>text(entity)&&text(label)).map(([entity,label]) =>
           button('Identify '+label,()=>act('identify',{entity}),'secondary',signalling))}</div></>}
      <p role="status">{message}</p>
      {device && (!socket?.verified || row?.reason==='receiver_operator_approval_required') &&
        <DenLinkRow label="Set up socket" onPress={onSetup}/>}
      {row?.reason==='receiver_operator_approval_required' && (row.verified || socket?.verified) &&
        <p>Waiting for operator approval. The receiver must approve this bulb before its controls become available.</p>}
    </section>;
  }

  function DenDetail({page = {},data = {},fixtures = data.fixtures,onNavigate,onCorrectActivity,onHueAction,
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
    const active = activityWord(data.activity);
    const current = fixtures?.activity || active;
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
    if (kind==='light') return pane('Light',<><Heading role="Light" source="Coordinator" title={heldTitle || decisionTitle(decision)}
      line={held?<DS.Status text="Yours" tone="you"/>:state?.home_assistant?.fresh===false?'Last report from Victoria':
        timeOf(decision)?'Decided at '+timeOf(decision):decision && active?'Activity · '+active:undefined}/>
      {renderLesson?.() || (offer && <div className="ds-den-detail-action"><DS.Button label={'Save for '+offer.task}
        kind="secondary" disabled={!held.row.available || fixtures.busy} onPress={()=>fixtures.save(held.row.id)}/></div>)}
      {links([decision && ['Why','why'],['Lights','lights'],['History','history'],tech],open)}</>);
    if (kind==='why') return pane('Why',<><Heading title="Why"/><DenFacts items={decisionFacts(decision,state,data.activity)}/><Observations decision={decision}/>
      {!decision && status('No decision yet.')}
      {data.renderFeedback?.(decision) || (decision && status('Decision feedback is unavailable.'))}</>);
    if (kind==='lights') return pane('Lights',<><Heading title="Lights"/>{['installed','virtual'].map(mode=>{
      const group=rows.filter(item=>(item.mode==='virtual'?'virtual':'installed')===mode);
      return group.length>0 && <section className="ds-den-device-block ds-den-list-group" key={mode}>
        <h3>{mode==='virtual'?'Virtual':'Installed'}</h3>{group.map(item=><DenLinkRow key={item.id}
          label={item.number+' '+fixtureLabel(item)} meta={item.on===false?'Off':Number.isFinite(item.brightness)?item.brightness+'%':''}
          onPress={()=>open('fixture',{fixtureId:item.id})}/>)}</section>;
    })}{!rows.length && status('No fixtures reported.')}</>);
    if (kind==='history') return pane('History',<><Heading title="History"/>{history.length
      ? <div className="ds-den-detail-links">{history.map((item,i)=><DenLinkRow key={item.id || evidence(item)?.decision_id || i}
        label={decisionTitle(evidence(item))} meta={timeOf(item)} onPress={()=>open('decision',{entry:item})}/>)}</div>
      : status('No earlier decisions recorded.')}</>);
    if (kind==='decision') return pane('Earlier decision',<><Heading title={decisionTitle(evidence(page.entry))}/>
      <DenFacts items={[{key:'Time',value:timeOf(page.entry)},...decisionFacts(evidence(page.entry),page.entry)]}/><Observations decision={evidence(page.entry)}/></>);
    if (kind==='occupancy' || kind==='perception') {
      const station = data.stations?.[kind];
      const title = kind === 'occupancy' ? 'Occupancy' : 'Perception';
      return pane(title,<><Heading role={title} source={station?.source} title={station && station.text!=='—' ? station.text : 'Waiting for '+kind+' data'}/>
        {links(kind==='occupancy' ? [['Sensors','sensors'],tech] : [['Camera','camera'],tech],open)}</>);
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
    if (kind==='activity') return pane('Activity',<><Heading role="Activity" source="Qwen"
      title={text(data.activity?.words) || (active?'Reported '+active:'Waiting for an activity report')}/>
      <div className="ds-den-detail-action"><DS.Choices question="Activity" required size={size} value={current || ''}
        options={['reading','resting','working'].map(value=>({value,label:value[0].toUpperCase()+value.slice(1)}))}
        disabled={!correction} onValueChange={value=>correction?.(value)}/></div>{renderLesson?.()}
      {links([['Picture','camera'],tech],open)}</>);
    if (kind==='camera') return pane('Den camera',<><Heading role="Camera" source="OAK-D Pro" title="Den camera" hidden/>
      {data.room?.scanScene && !data.room.scanScene.cameraAvailable && status('Camera viewpoint unavailable. The picture is available in this panel when a frame is reported.')}
      {renderCamera?.()}{links([tech],open)}</>);
    if (kind==='fixture') return pane(fixtureLabel(row),<>
      {row && DS.DenFixtureControls && fixtures ? <DS.DenFixtureControls fixtures={fixtures} id={row.id} detail/> :
       renderFixture ? renderFixture(row) : <Heading title={fixtureLabel(row)} line="Fixture information unavailable."/>}
      {links([row?.mode==='virtual'?['Model','device']:['Device','device'],row?.mode==='virtual' && ['Aim','aim']],open)}</>);
    if (kind==='device' || kind==='setup') return pane(kind==='setup'?'Set up socket':'Device',
      row?.mode==='virtual' ? <><Heading title="Model"/><DenFacts items={deviceFacts(row)}/>{links([['Aim','aim']],open)}</> :
        <SocketSetup key={fixtureId} row={row} map={data.hueMap} perform={onHueAction} size={size}
          device={kind==='device'} onSetup={()=>open('setup')}/>);
    if (kind==='aim') return pane('Aim',<><Heading title="Aim" line={row?.mode==='virtual'?'Modeled fixture':''}/>
      {data.room?.scanScene && row?.mode==='virtual' && ['02','03'].includes(row.number) && DS.DenScanModelControls ?
        <DS.DenScanModelControls row={row} scene={data.room.scanScene} size={size}/> : data.renderAim?.(row) || (row?.mode==='virtual' ?
        <><DenFacts items={[{key:'Pan',value:Number.isFinite(row.state?.pan_deg)?row.state.pan_deg+'°':''},
          {key:'Tilt',value:Number.isFinite(row.state?.tilt_deg)?row.state.tilt_deg+'°':''}]}/>
          {links([['Open fixture tools','room-tools']],(next,extra)=>{ fixtures.activate(row.id); open(next,extra); })}</> :
        status('Aim controls are unavailable for this fixture.'))}</>);
    return pane('Details',<Heading title="Details" line="No details reported."/>);
  }
  Object.assign(DS,{DenDetail,DenFacts,DenDisclosure,DenLinkRow,denDecisionTitle:decisionTitle,denCompletedDecision:completedDecision});
})();
