
(() => {
  const {TextField, Status} = HomeDS;
  const {useEffect, useRef, useState} = React;
  const fields = [
    ['Rest',{}], ['Hovered',{state:'hover'}], ['Focused',{state:'focus'}],
    ['Filled',{value:'Dim the den to 40%'}], ['Listening',{micPressed:true}],
    ['Sending',{value:'Dim the den to 40%',busy:true}], ['Failed',{value:'Dim the den to 40%',status:'failed'}],
    ['Offline',{value:'Dim the den to 40%',status:'offline',since:'10:12'}],
    ['Disabled',{state:'disabled'}], ['Multiline',{value:'Turn off the lights\nwhen everyone leaves.'}],
    ['Name',{variant:'field',value:'Rear right'}],['Name hovered',{variant:'field',state:'hover',value:'Rear right'}],
    ['Name focused',{variant:'field',state:'focus',value:'Reading lamp'}],['Saving',{variant:'field',value:'Reading lamp',busy:true}],
    ['Invalid',{variant:'field',value:'Front left',error:'Name in use'}],
    ['Invalid and focused',{variant:'field',state:'focus',value:'Front left',error:'Name in use'}],
    ['Save failed',{variant:'field',value:'Reading lamp',status:'failed'}],
    ['Disabled name',{variant:'field',state:'disabled',value:'Rear right'}]
  ];
  const key = 'home-design-system/den/chat-draft';
  function Example({host}) {
    const {state} = host;
    const [draft,setDraft] = useState(()=>sessionStorage.getItem(key) ?? '');
    const [listening,setListening] = useState(false);
    const [messages,setMessages] = useState([]);
    const [announcement,setAnnouncement] = useState('');
    const [offline,setOffline] = useState(false);
    const [example,setExample] = useState('Composer');
    const [fixtureName,setFixtureName] = useState('Rear right');
    const [error,setError] = useState('');
    const processed = useRef(new Set());
    const root = useRef(null);
    const size = HomeCommandDemo.useSize();
    const packet = state.value, current = packet?.kind;
    const messageBusy = state.phase==='sending' && current==='message';
    function change(value) { setDraft(value); sessionStorage.setItem(key,value); }
    function saveName(value) {
      if (!value.trim() || value.trim().toLowerCase()==='front left') {
        setError(!value.trim()?'Enter a name':'Name in use');
        return;
      }
      const next={kind:'name',text:value};
      if(state.phase==='failed' && current==='name' && state.value.text===value) host.retry();
      else host.send(next);
    }
    function send(text,id) {
      const next={kind:'message',text,id};
      if (state.phase==='failed' && current==='message' && packet.id===id) host.retry();
      else host.send(next);
    }
    useEffect(() => {
      if (state.phase==='confirmed' && current==='message' && !processed.current.has(packet.id)) {
        processed.current.add(packet.id);
        if (draft===packet.text) change('');
        if (packet.text.trim()==='/clear') {
          const previous={kind:'restore-messages',messages};
          host.send({kind:'clear'},previous);
          return;
        }
        setMessages(previous=>[...previous,packet]);
        setAnnouncement(packet.text);
        if (/\bdim\b/i.test(packet.text) && /40\s*%/.test(packet.text)) {
          host.send({kind:'brightness',percent:40},{kind:'brightness',percent:60});
        }
      } else if (state.phase==='confirmed' && current==='clear') {
        setMessages([]); setAnnouncement('Conversation cleared.');
      } else if (state.phase==='restored' && current==='restore-messages') {
        setMessages(packet.messages); setAnnouncement('Conversation restored.');
      }
    }, [state.phase,packet]);
    let receipt={};
    if (current==='brightness') {
      if (state.phase==='sending') receipt={text:'Sending…',glyph:state.busy?'busy':'none'};
      if (state.phase==='failed') receipt={text:"Couldn't confirm",tone:'wrong',glyph:'alert',action:'retry'};
      if (state.phase==='confirmed') receipt={text:'Confirmed 10:41',tone:'you',glyph:'check',action:'undo'};
      if (state.phase==='restored') receipt={text:'Restored 10:41'};
    } else if (current==='clear' && state.phase==='confirmed') receipt={text:'Conversation cleared',action:'undo'};
    useEffect(() => {
      if (current==='brightness') setAnnouncement(state.phase==='sending'?(state.busy?'Sending…':''):
        state.phase==='confirmed'?'Confirmed 40%.':state.phase==='restored'?'Restored 60%.':state.phase==='failed'?"Couldn't confirm 40%.":'');
      if (current==='message' && state.phase==='sending') setAnnouncement(state.busy?'Sending…':'');
    },[state.phase,state.busy,current]);
    function focusInput() { root.current?.querySelector('textarea')?.focus({preventScroll:true}); }
    function action(which) { focusInput(); if (which==='undo') host.undo(); else host.retry(); }
    const failed = current==='message' && state.phase==='failed' && draft===packet.text;
    return <>
      <div data-live="" ref={root} style={{maxWidth:'min(100%,480px)',background:'var(--ds-color-surface-panel)',padding:'var(--ds-space-16)'}}>
        <label>Example <select value={example} onChange={e=>{setExample(e.target.value);host.reset();setAnnouncement('');}}>
          <option>Composer</option><option>Name field</option>
        </select></label>
        {example==='Name field' ? <TextField variant="field" size={size} value={fixtureName} error={error}
          busy={current==='name' && state.phase==='sending'}
          status={current==='name' && state.phase==='failed' && fixtureName===packet.text?'failed':'none'}
          onValueChange={value=>{setFixtureName(value);setError('');}} onCommit={saveName}/> : <>
        <label><input type="checkbox" checked={offline} onChange={e=>setOffline(e.target.checked)}/>Offline</label>
        <div aria-label="Transcript" role="region">
          {messages.map(message=><p key={message.id} data-message-id={message.id}>{message.text}</p>)}
          {current==='brightness' && <p>Setting the den to 40%.</p>}
          <Status {...receipt} size={size} onEscape={focusInput} onAction={action} onHold={on=>host.pause('chat',on)}/>
        </div>
        <span className="ds-visually-hidden" role="status" aria-atomic="true">{announcement}</span>
        <TextField size={size} value={draft} onValueChange={change} busy={messageBusy}
          status={offline?'offline':failed?'failed':'none'} since="10:12" onSend={send}
          micPressed={listening} onMicChange={setListening}/>
        </>}
      </div>
      <div data-states="" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,255px),1fr))',gap:'var(--ds-space-24)',background:'var(--ds-color-surface-panel)',padding:'var(--ds-space-16)'}}>
        {fields.map(([title,props])=><div key={title} data-case={title}><h3>{title}</h3><TextField {...props} size={size}/></div>)}
        <div data-case="Commands" style={{paddingTop:'var(--ds-space-32)'}}><h3>Commands</h3><TextField size={size} value="/"/></div>
      </div>
    </>;
  }
  window.HomeDSExamples['text-field']=Example;
})();
