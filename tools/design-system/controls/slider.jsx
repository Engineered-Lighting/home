(function (examples) {
  const {Slider,Status} = HomeDS;
  const cases = [
    ['Rest',{}], ['Warmth',{kind:'warmth',value:2700}], ['Hover',{state:'hover'}], ['Pressed',{state:'pressed',pending:60}],
    ['Keyboard focus',{state:'focus'}], ['Raising',{pending:60}], ['Lowering',{value:75,pending:30}],
    ['Warmth pending',{kind:'warmth',value:2700,pending:4000}], ['Off',{power:'off'}],
    ['Warmth while off',{kind:'warmth',value:2700,power:'off'}], ['Offline',{disabled:true,value:35}],
    ['Channel off',{min:0,value:0,label:'Ring'}], ['Modeled channel',{role:'virtual',value:55,label:'Spot'}],
    ['Modeled off',{role:'virtual',value:0,label:'Ring'}], ['External hand',{value:30,pending:70,tracking:true}],
    ['Reduced motion',{pending:60,reducedMotion:true}], ['Hidden label',{label:'',ariaLabel:'Zone 3'}]
  ];
  const names = {level:'Brightness',warmth:'Warmth'};
  const format = item => item.off ? 'Off' : item.field === 'warmth' ? item.value+' K' : item.value+'%';
  const describe = (phase, item, current) => {
    if (!item) return '';
    if (phase === 'confirmed') return 'Confirmed '+format(item);
    if (phase === 'restored') return item.off ? 'Restored, light off' : 'Restored '+format(item);
    if (phase === 'note') return 'Set at the wall switch, '+format(item);
    if (phase === 'failed' && item.off) return 'Couldn’t turn off. Brightness is '+current+'%';
    if (phase === 'failed') return 'Couldn’t confirm '+format(item)+'. '+names[item.field]+' is '+format({field:item.field,value:current});
    return '';
  };
  function Sample({props,size}) {
    const [value,set] = React.useState(props.value ?? (props.kind === 'warmth' ? 2700 : 40));
    return <Slider size={size} {...props} value={value} onValueChange={props.role === 'virtual' ? set : undefined} onValueCommitted={set} />;
  }
  examples.slider = function SliderSpecimen({host}) {
    const s = host.state, sending = s.phase === 'sending';
    const [known,setKnown] = React.useState({level:40,warmth:2700});
    const [condition,setCondition] = React.useState('on');
    const [queue,setQueue] = React.useState([]);
    const [rememberFailure, setRememberFailure] = React.useState(null);
    const [message,setMessage] = React.useState('');
    const refs = React.useRef({}), announceTimer = React.useRef();
    const size = HomeCommandDemo.useSize();
    const current = field => s.confirmed?.field === field ? s.confirmed.value : known[field];
    const previous = field => condition === 'off' && field === 'level' ? {field,value:0,off:true} : {field,value:current(field)};
    React.useEffect(() => () => clearTimeout(announceTimer.current), []);
    const announce = words => {
      clearTimeout(announceTimer.current); setMessage('');
      if (words) announceTimer.current = setTimeout(() => setMessage(words),0);
    };
    React.useLayoutEffect(() => {
      if (!s.confirmed) return;
      if (!s.confirmed.off) setKnown(k => ({...k,[s.confirmed.field]:s.confirmed.value}));
      setCondition(s.confirmed.off ? 'off' : 'on');
    }, [s.confirmed]);
    React.useLayoutEffect(() => {
      if (sending || !s.value || s.phase === 'idle') return;
      const next = queue[0];
      if (!next || next.field !== s.value.field)
        announce(describe(s.phase,s.value,current(s.value.field)));
      if (next) {
        const failure = s.phase === 'failed' && next.field !== s.value.field;
        setRememberFailure(failure ? s.value : null);
        setQueue(q => q.slice(1));
        host.send(next,previous(next.field));
      } else setRememberFailure(null);
    }, [s.phase,s.value]);
    function release(field,value) {
      const next = {field,value};
      if (!sending) { setRememberFailure(null); host.send(next,previous(field)); return; }
      setQueue(q => {
        const rest = q.filter(i => i.field !== field);
        return field === s.value.field && value === s.value.value ? rest : [...rest,next];
      });
    }
    const failure = s.phase === 'failed' ? s.value : sending && rememberFailure;
    const action = failure ? 'retry' : s.phase === 'confirmed' ? 'undo' : 'none';
    const offline = condition === 'offline';
    const text = offline ? 'Offline since 10:12' : failure ? (failure.off ? 'Couldn’t turn off' : 'Couldn’t confirm '+format(failure)) :
      {sending:s.value?.off ? 'Turning off…' : 'Sending…',confirmed:'Confirmed 10:41',restored:'Restored 10:41',note:'Set at the wall switch'}[s.phase] || '';
    function selectCondition(e) {
      const value = e.target.value;
      host.reset(); setQueue([]); setRememberFailure(null); announce('');
      if (value === 'wall') {
        setCondition('on'); setKnown(k => ({...k,level:75})); host.note({field:'level',value:75});
      } else setCondition(value);
    }
    return <><label className="ds-fixture-options">Fixture state <select value={condition} onChange={selectCondition}>
      <option value="on">Light on</option><option value="off">Light off</option>
      <option value="wall">Wall switch 75%</option><option value="offline">Offline</option>
    </select></label><div data-live className="ds-range-demo" role="group" aria-label="03 Rear right">
      {Object.keys(names).map(field => {
        const pending = queue.find(i => i.field === field) || (sending && s.value.field === field ? s.value : null);
        return <Slider ref={el => {refs.current[field]=el;}} key={field} kind={field} size={size} value={current(field)}
          power={condition === 'off' ? 'off' : 'on'} disabled={offline} pending={pending?.value} onValueChange={() => {
            if (!sending && s.phase !== 'idle') { host.reset(); announce(''); }
          }} onValueCommitted={v => release(field,v)} onAnnounce={announce}
          describedBy={text && s.value?.field === field ? 'rear-right-status' : undefined} />;
      })}
      <div className="ds-range-status"><PowerRangeStatus lineId="rear-right-status" size={size} text={text}
        tone={offline || failure ? 'wrong' : s.phase === 'confirmed' ? 'you' : 'default'}
        glyph={offline ? 'offline' : failure ? 'alert' : s.phase === 'confirmed' ? 'check' : sending && s.busy ? 'busy' : 'none'}
        action={action} actionAria={action === 'retry' ? 'Try again: set 03 Rear right to '+format(failure) :
          action === 'undo' ? 'Undo: set 03 Rear right back to '+format(s.previous) : undefined}
        onEscape={() => refs.current[(failure || s.value)?.field]?.focus()}
        onAction={a => {
          refs.current[(failure || s.value).field]?.focus();
          if (a === 'undo') host.undo();
          else if (rememberFailure && sending) release(failure.field,failure.value);
          else host.retry();
        }} onHold={on => host.pause('status-action',on)}/></div>
      <span className="ds-visually-hidden" role="status" aria-atomic="true">{message}</span>
    </div><div data-states className="ds-range-gallery">{cases.map(([caption,props]) =>
      <div key={caption} data-case={caption}><span>{caption}</span><Sample size={size} props={props}/></div>)}</div></>;
  };
})(window.HomeDSExamples ||= {});
