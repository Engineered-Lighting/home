(() => {
  const DS = window.HomeDS;
  const {useLayoutEffect, useRef} = React;

  // A pick changes the command token only. Keep the owner's whitespace, line breaks and words.
  function withDenCommand(command, draft = '') {
    const original = String(draft);
    const tail = original.replace(/^\/\S*[ \t]?/, '');
    return command + ' ' + tail;
  }

  function requestDenCommands(session, openCommands, focusComposer) {
    if (!session || session.ready === false || session.phase === 'sending') return;
    if (session.draft) openCommands('everyday');
    else {
      session.setDraft('/');
      // Let the menu release its focus scope before focusing the newly visible list.
      requestAnimationFrame(focusComposer);
    }
  }

  function DenChatComposer({session, phone = false, keyboard = false, voice, onMicToggle,
    onCommands, focusRequest, offlineNotice = false, since = '', voiceAvailable = window.homeVoiceEnabled?.() === true}) {
    const host = useRef(null), lastFocus = useRef(focusRequest);
    useLayoutEffect(() => {
      if (focusRequest !== lastFocus.current) host.current?.querySelector('textarea')?.focus({preventScroll:true});
      lastFocus.current = focusRequest;
    }, [focusRequest]);
    if (!session) return null;
    if (session.ready === false) return <div className="ds-den-chat-compose" data-den-chat-waiting=""
      data-phone={phone} data-keyboard={keyboard} role="status">Waiting for Home sign-in verification</div>;
    const draft = session.draft || '';
    const slash = draft.trimStart().startsWith('/');
    const inactiveVoice = !voice?.state || ['inactive','no-mic'].includes(voice.state);
    // A disconnected assistant cannot receive a prompt. Local commands retain their usual availability.
    const status = !session.connected && !slash && !session.canSendOffline?.(draft.trim()) ? (offlineNotice ? 'away' : 'offline')
      : session.phase === 'failed' ? 'failed' : 'none';
    function send(words, clientId) {
      if (words.trim() === '/help' && onCommands) {
        session.setDraft('');
        onCommands('all');
      } else session.submit(words, clientId);
    }
    return <div ref={host} className="ds-den-chat-compose" data-den-chat-composer="" data-phone={phone} data-keyboard={keyboard}>
      <DS.TextField key={session.key} size={phone ? 'phone' : 'desktop'} value={draft}
        status={status} since={since} busy={session.phase === 'sending'} onValueChange={session.setDraft}
        onSend={send} micDisabled={!voiceAvailable || !onMicToggle}
        micPressed={voiceAvailable && !inactiveVoice} onMicChange={onMicToggle}/>
    </div>;
  }

  function DenChatMenu({phone = false, empty = false, onCommands, onCopy, onClear,
    copyDisabled = false, copied = false, commandsDisabled = false}) {
    const {Menu} = window.BaseUI;
    const trigger = useRef(null), handoff = useRef(false);
    const [showCopied,setShowCopied] = React.useState(false);
    React.useEffect(() => {
      setShowCopied(copied);
      if (!copied) return;
      const timer = setTimeout(()=>setShowCopied(false),2500);
      return ()=>clearTimeout(timer);
    }, [copied]);
    function choose(callback, movesFocus = false) {
      trigger.current?.focus({preventScroll:true});
      handoff.current = movesFocus;
      callback();
    }
    return <Menu.Root modal={false} onOpenChange={next=>{if(next) handoff.current = false;}}>
      <DS.Button kind="ghost" iconOnly icon={showCopied ? 'check' : 'menu'} label="Chat menu" haspopup="menu"
        layout={phone ? 'phone' : 'desktop'} buttonRef={trigger} render={<Menu.Trigger/>}/>
      <Menu.Portal><Menu.Positioner side="bottom" align="end" sideOffset={8} className="ds-den-menu-position">
        <Menu.Popup aria-label="Chat menu" className="ds-den-chat-menu" data-phone={phone}
          finalFocus={()=>!handoff.current} onKeyDownCapture={event=>{
            if(event.repeat && (event.key === 'Enter' || event.key === ' ')) {event.preventDefault(); event.stopPropagation();}
          }}>
          <Menu.Item disabled={!onCommands || commandsDisabled} onClick={()=>choose(onCommands,true)}>Commands</Menu.Item>
          <Menu.Item disabled={empty || copyDisabled || !onCopy} onClick={()=>choose(onCopy)}>Copy conversation</Menu.Item>
          <Menu.Separator/>
          <Menu.Item disabled={empty || !onClear} onClick={()=>choose(onClear)}>Clear conversation</Menu.Item>
        </Menu.Popup>
      </Menu.Positioner></Menu.Portal>
    </Menu.Root>;
  }

  function commandGroups(scope, commands) {
    if (scope !== 'all') {
      const everyday = DS.textFieldParts.everydayCommands.map(entry => entry.cmd === '/why'
        ? {...entry, desc:'How the last answer was routed'} : entry);
      return [['In the list', everyday]];
    }
    const groups = new Map();
    for (const entry of commands) {
      const category = entry.category || 'Other';
      const name = category.charAt(0).toUpperCase() + category.slice(1);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(entry);
    }
    return Array.from(groups);
  }

  function DenChatCommands({scope = 'everyday', phone = false, keyboard = false, commands = [], simHelp = '', onPick}) {
    return <section className="ds-den-chat-commands" aria-label="Commands" data-phone={phone} data-keyboard={keyboard}>
      <h2>Commands</h2>
      {scope === 'all' && simHelp && <p className="ds-den-chat-simulation-help">{simHelp}</p>}
      {commandGroups(scope, commands).map(([name, entries])=><div role="group" aria-label={name} key={name}>
        <h3>{name}</h3>
        {entries.map(({cmd, desc})=><button key={cmd} type="button" onClick={()=>onPick(cmd)}>
          <span>{cmd}</span><span>{desc}</span>
        </button>)}
      </div>)}
    </section>;
  }
  Object.assign(DS, {DenChatComposer, DenChatMenu, DenChatCommands, withDenCommand, requestDenCommands});
})();
