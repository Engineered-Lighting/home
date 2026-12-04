(function (examples) {
  const {Switch,Status} = HomeDS;
  const cases = [
    ['Off',{}], ['On',{checked:true}], ['Hover',{state:'hover'}], ['Pressed',{state:'pressed',checked:true}],
    ['Keyboard focus',{state:'focus'}], ['Asked on',{checked:true,state:'asked'}],
    ['Sending on',{checked:true,state:'sending'}], ['Sending off',{state:'sending'}],
    ['Disabled off',{disabled:true}], ['Disabled on',{checked:true,disabled:true}],
    ['Modeled off',{tone:'virtual'}], ['Modeled on',{tone:'virtual',checked:true}],
    ['Modeled unavailable',{tone:'virtual',disabled:true}], ['Enabled setting',{label:'Move while lit',checked:true}],
    ['Stretched setting',{label:'Move while lit',checked:true,stretch:true}]
  ];
  for (const tone of ['neutral','virtual']) {
    for (const checked of [false,true]) {
      for (const state of ['rest','hover','pressed','focus','disabled',...(tone === 'neutral' ? ['sending'] : [])]) {
        const exists = cases.some(([,p]) => !p.label && (p.tone || 'neutral') === tone && Boolean(p.checked) === checked &&
          (p.disabled ? 'disabled' : p.state || 'rest') === state);
        if (!exists) cases.push([(tone === 'virtual' ? 'Modeled ' : '') + (checked ? 'On' : 'Off') + ' · ' + state,{tone,checked,state}]);
      }
    }
  }
  examples.switch = function SwitchSpecimen({host}) {
    const [mode,setMode] = React.useState('fixture');
    const [setting,setSetting] = React.useState(false), [modeled,setModeled] = React.useState(false);
    const isSetting = mode === 'setting', virtual = mode === 'virtual', offline = mode === 'offline';
    const s = host.state, pending = s.phase === 'sending';
    const confirmed = virtual ? modeled : s.confirmed ?? (isSetting ? setting : false);
    const request = pending ? s.value : confirmed;
    React.useLayoutEffect(() => {
      if (isSetting && s.phase === 'confirmed') { setSetting(s.confirmed); host.reset(); }
    }, [isSetting,s.phase,s.confirmed]);
    const target = s.value ? 'on' : 'off', suffix = s.value === confirmed ? 'confirm' : 'turn';
    const failure = 'Couldn’t ' + suffix + ' ' + target;
    const text = offline ? 'Offline since 10:12' : isSetting ? (pending && s.busy ? 'Saving…' : s.phase === 'failed' ? 'Couldn’t save' : '') : {sending:'Turning ' + target + '…',confirmed:'Confirmed 10:41',restored:'Restored 10:41',failed:failure}[s.phase] || '';
    const outcome = isSetting ? (s.phase === 'failed' ? 'Couldn’t save move while lit.' : '') : {confirmed:'Rear left ' + target + ', confirmed 10:41.',restored:'Restored, rear left ' + target + '.',failed:'Couldn’t ' + suffix + ' rear left ' + target + '.'}[s.phase] || '';
    const size = HomeCommandDemo.useSize();
    return <><label className="ds-fixture-options">Switch example <select value={mode} onChange={e => { host.reset(); setMode(e.target.value); }}>
      <option value="fixture">Fixture power</option><option value="setting">Saved setting</option>
      <option value="virtual">Modeled power</option><option value="offline">Offline fixture</option>
    </select></label><div data-live data-size={size} className="ds-power-demo" role="group" aria-label="Rear left">
      <div className="ds-power-row" onPointerDown={() => host.pause('switch-focus',false)}
        onKeyDown={() => host.pause('switch-focus',true)}>{!isSetting && <span>Rear left</span>}<Switch ariaLabel="Rear left power"
        label={isSetting ? 'Move while lit' : undefined} stretch={isSetting} tone={virtual ? 'virtual' : 'neutral'} disabled={offline} checked={request} confirmed={confirmed} size={size}
        describedBy={text ? 'rear-left-status' : undefined} state={pending ? (s.busy ? 'sending' : 'asked') : 'rest'}
        onCheckedChange={v => virtual ? setModeled(v) : s.phase === 'failed' && v === s.value ? host.retry() : host.send(v,confirmed)}
        onFocus={e => host.pause('switch-focus',e.currentTarget.matches(':focus-visible'))}
        onBlur={() => host.pause('switch-focus',false)} /></div>
      <PowerRangeStatus lineId="rear-left-status" size={size} text={text}
        tone={offline || s.phase === 'failed' ? 'wrong' : s.phase === 'confirmed' ? 'you' : 'default'}
        glyph={offline ? 'offline' : s.phase === 'failed' ? 'alert' : s.phase === 'confirmed' ? 'check' : 'none'}/>
      <span className="ds-visually-hidden" role="status" aria-atomic="true">{outcome}</span>
    </div><div data-states className="ds-power-gallery">
      {cases.map(([caption,props]) => <div key={caption} data-case={caption}>
        <span>{caption}</span><Switch ariaLabel={caption} size={size} {...props} />
      </div>)}
      <div data-case="Offline"><span>Rear right</span><Switch ariaLabel="Rear right power" disabled size={size}/>
        <Status text="Offline since 10:12" glyph="offline" tone="wrong" size={size}/></div>
    </div></>;
  };
})(window.HomeDSExamples ||= {});
