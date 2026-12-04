
(() => {
  const {Status, Button} = HomeDS;
  const {useState, useEffect, useRef} = React;
  const examples = [
    ['Switch', [['Turning on…'],['Turning off…'],['Confirmed 10:41','you','check'],['Restored 10:41'],["Couldn't turn on",'wrong','alert'],["Couldn't confirm off",'wrong','alert']]],
    ['Fixture', [['Offline since 10:12','wrong','offline'],['Bridge offline since 10:12','wrong','offline'],['Updated 12 min ago','muted'],['Set at the wall switch'],['Flashing…'],['New device found','muted'],['Saving…'],["Couldn't save",'wrong','alert']]],
    ['Brightness and Warmth', [['Sending…','default','busy'],['Confirmed 10:41','you','check','undo'],['Restored 10:41'],["Couldn't confirm 60%",'wrong','alert','retry'],['Turning off…','default','busy']]],
    ['Installed aim', [['Confirmed 10:41','you','check','undo'],["Couldn't aim at the sofa",'wrong','alert','retry']]],
    ['Group', [['3 of 4 on · Confirmed 10:41','you','check','undo'],["Couldn't turn rear left on",'wrong','alert','retry'],['Sending All on…','default','busy'],['Turning rear left on…','default','busy'],['Undoing All on…','default','busy'],["Couldn't restore",'wrong','alert','retry'],["Couldn't confirm All on",'wrong','alert','retry'],['Already on']]],
    ['Lesson', [['Saved for reading','you','check','undo'],['Saving…','default','busy'],["Couldn't save for reading",'wrong','alert','retry'],['Removing…','default','busy'],['Removed'],["Couldn't remove",'wrong','alert','retry']]],
    ['Scan', [['Confirmed 10:41','you','check','undo']]],
    ['Picture', [["Couldn't confirm 60%",'wrong','alert','retry']]]
  ];
  function StatusExample({host}) {
    const state = host.state;
    const [announcement,setAnnouncement] = useState('');
    const origin = useRef(null);
    const size = HomeCommandDemo.useSize();
    const [sample, setSample] = useState('Brightness and Warmth');
    const [groupCase,setGroupCase] = useState('all');
    const isGroup = sample === 'Group', lesson = sample === 'Lesson';
    const focusHome = () => origin.current?.focus({preventScroll:true});
    function act(action) {
      focusHome();
      if (action === 'undo') host.undo(); else host.retry();
    }
    function start() {
      if (state.phase === 'sending') return;
      if (isGroup) {
        if (groupCase === 'already') { host.note('Already on'); return; }
        const lights = groupCase === 'all' ? ['front left','front right','rear left','rear right'] : ['front left','front right','rear right'];
        host.send({power:'on',lights},{power:'off',lights});
      } else host.send(lesson ? 'reading' : 60, lesson ? null : 40);
    }
    const partial = isGroup && state.value?.power === 'on' && state.value.lights.length===3;
    function retryOne() {
      focusHome();
      const lights=[...state.value.lights,'rear left'];
      host.send({power:'on',lights,requested:['rear left'],retry:'rear left'},{power:'off',lights});
    }
    let words = '', tone = 'default', glyph = 'none', action = 'none';
    if (state.phase === 'sending') {
      words = lesson ? (state.operation === 'undo' ? 'Removing…' : 'Saving…')
        : isGroup ? (state.operation === 'undo' ? 'Undoing All on…' : state.value?.retry ? 'Turning rear left on…' : 'Sending All on…') : 'Sending…';
      glyph = state.busy ? 'busy' : 'none';
    } else if (state.phase === 'confirmed') {
      words = lesson ? 'Saved for reading' : isGroup ? (partial ? '3 of 4 on · Confirmed 10:41' : 'All on · Confirmed 10:41') : 'Confirmed 10:41';
      tone='you'; glyph='check'; action='undo';
    } else if (state.phase === 'failed') {
      words = lesson ? (state.value === null ? "Couldn't remove" : "Couldn't save for reading")
        : isGroup ? (state.value?.power === 'off' ? "Couldn't restore" : state.value?.retry ? "Couldn't turn rear left on" : "Couldn't confirm All on") : "Couldn't confirm " + state.value + '%';
      tone='wrong'; glyph='alert'; action='retry';
    } else if (state.phase === 'restored') {
      words = lesson ? 'Removed' : 'Restored 10:41';
    } else if (state.phase === 'note') words = String(state.value);
    useEffect(() => {
      setAnnouncement(state.phase === 'sending' ? (state.busy ? words : '') : !words ? '' :
        partial && state.phase==='confirmed' ? words + (groupCase==='partial' ? ". Couldn't turn rear left on." : '. Rear left offline.') :
        lesson || isGroup ? words : state.phase === 'confirmed' ? 'Confirmed 60%.' :
          state.phase === 'restored' ? 'Restored 40%.' : state.phase === 'failed' ? "Rear right couldn't confirm " + state.value + '%.' : words);
    },[state.phase,state.busy,sample,words,partial,groupCase]);
    return <>
      <div data-live="" style={{display:'grid',gap:'var(--ds-space-12)',justifyItems:'start'}}>
        <label>Example <select value={sample} onChange={event => { setSample(event.target.value); host.reset(); }}>
          {['Brightness and Warmth','Group','Lesson'].map(x => <option key={x}>{x}</option>)}</select></label>
        {isGroup && <label>Group readback <select value={groupCase} onChange={event=>{setGroupCase(event.target.value);host.reset();}}>
          <option value="all">All four available</option><option value="partial">Rear left fails</option>
          <option value="offline">Rear left offline</option><option value="already">All already on</option>
        </select></label>}
        <Button buttonRef={origin} label={lesson ? 'Save for reading' : isGroup ? 'All on' : 'Set brightness to 60%'}
          aria-describedby={words ? 'live-fixture-status' : undefined} layout={size} onPress={start}/>
        <Status size={size} text={words} tone={tone} glyph={glyph} action={action} lineId="live-fixture-status"
          actionAria={action==='undo' ? (lesson?'Undo: remove the reading preference':isGroup?'Undo: restore the lights that changed':'Undo: set 03 Rear right back to 40%')
            : action==='retry' ? (lesson?'Try again: save the reading preference':isGroup?'Try again: restore the group':'Try again: set 03 Rear right to '+state.value+'%') : undefined}
          onHold={on=>host.pause('status-line',on)} onEscape={focusHome} onAction={act}/>
        {partial && ['confirmed','idle'].includes(state.phase) && groupCase==='partial' &&
          <Status size={size} text="Couldn't turn rear left on" tone="wrong" glyph="alert" action="retry" onAction={retryOne}
            onEscape={focusHome} onHold={on=>host.pause('partial-fault',on)}/>}
        {isGroup && groupCase==='offline' && <div aria-label="Rear left"><span>Rear left</span><Status size={size} text="Offline since 10:12" tone="wrong" glyph="offline"/></div>}
        <span role="status" aria-atomic="true" className="ds-visually-hidden">{announcement}</span>
      </div>
      <div data-states="" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,250px),1fr))',gap:'var(--ds-space-24)',background:'var(--ds-color-surface-panel)',padding:'var(--ds-space-16)'}}>
        {examples.map(([title,lines])=><section key={title} aria-label={title}>
          <h3>{title}</h3>
          {lines.map(([text,tone,glyph,action])=><div key={text} inert="" style={{minHeight:'var(--ds-size-control-default-'+size+')'}}>
            <Status {...{text,tone,glyph,action,size}} draw={false} surface={title==='Picture'?'picture':title==='Scan'?'scan':'panel'}/>
          </div>)}
        </section>)}
        <section aria-label="Virtual"><h3>Virtual</h3><span style={{color:'var(--ds-color-role-virtual)'}}>Virtual fixture</span></section>
      </div>
    </>;
  }
  window.HomeDSExamples.status = StatusExample;
})();
