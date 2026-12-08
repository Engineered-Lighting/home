/* An editable draft belongs to its host. The composer never transmits or stores it itself. */
(() => {
  const DS = window.HomeDS = window.HomeDS || {};
  const {useEffect, useId, useLayoutEffect, useRef, useState} = React;
  // Text field §4.7 debounces option speech while the active descendant moves immediately.
  const optionSpeechDelay = 150;
  const commandsDefault = [
    {cmd: '/recap', desc: 'What happened lately'}, {cmd: '/why', desc: 'How the last reply was routed'},
    {cmd: '/cameras', desc: 'A snapshot from each camera'}, {cmd: '/mute', desc: 'Quiet for a while'},
    {cmd: '/clear', desc: 'Clear the conversation'}, {cmd: '/help', desc: 'Every command'}
  ];
  const flag = value => value === true || value === '' || value === 'true';
  const matchCommands = (words, list) => /^\/\S*$/.test(words)
    ? list.filter(item => item.cmd.toLowerCase().startsWith(words.toLowerCase())) : [];
  function fieldFeedback({variant, status, error, since, busy, spinner}) {
    if (busy || spinner) return variant === 'field' && spinner ? {text: 'Saving…', glyph: 'busy'} : {};
    if (variant === 'field' && error) return {text: error, glyph: 'alert', tone: 'wrong'};
    if (status === 'offline') return {text: 'Offline' + (since ? ' since ' + since : ''), glyph: 'offline', tone: 'wrong'};
    if (status === 'failed') return {text: variant === 'field' ? "Couldn't save" : "Couldn't send", glyph: 'alert', tone: 'wrong'};
    return {};
  }
  function TextField({variant = 'composer', size = 'desktop', value = '', placeholder, label,
    state = 'live', busy = false, status = 'none', since = '', error = '', maxLines, mic = true,
    micPressed = false, micDisabled = false, commands = commandsDefault, idBase, describedBy = '', fieldName = 'light-name',
    onValueChange, onSend, onCommit, onMicChange}) {
    const composer = variant !== 'field';
    const phone = size === 'phone', offline = status === 'offline' || status === 'away', disabled = state === 'disabled';
    busy = flag(busy);
    const listening = flag(micPressed);
    const generated = useId();
    const id = idBase || ('ds-field-' + generated);
    const input = useRef(null), box = useRef(null), previousWords = useRef(value);
    const [listElement,setListElement] = useState(null);
    const pointerFocus = useRef(false), lastCommit = useRef(value), sent = useRef(null);
    const [draft, setDraft] = useState(value);
    const words = typeof onValueChange === 'function' ? String(value ?? '') : draft;
    const [focused, setFocused] = useState(false), [keyboard, setKeyboard] = useState(false);
    const [closedAt, setClosedAt] = useState(null), [index, setIndex] = useState(0);
    const [announcement, setAnnouncement] = useState(''), [departing, setDeparting] = useState(null);
    const [fades, setFades] = useState(''), [menuFades, setMenuFades] = useState('');
    const [landed, setLanded] = useState('');
    const spinner = DS.useDelayedBusy(busy && !offline, {hold: true});
    const feedback = fieldFeedback({variant, status, since, error, busy, spinner});
    const name = label ?? (composer ? 'Message' : 'Name');
    const hint = placeholder ?? (composer ? 'Ask your home' : '');
    const listOpen = composer && !busy && !disabled && focused && closedAt !== words && /^\/\S*$/.test(words);
    const matches = matchCommands(words, commands);
    const selected = Math.min(index, Math.max(0, matches.length - 1));
    const currentList = listOpen ? matches : departing;
    const feedbackId = feedback.text ? id + '-status' : null;
    const described = [describedBy, feedbackId, composer && !words ? id + '-hint' : null].filter(Boolean).join(' ') || undefined;
    const ring = state === 'focus' || (focused && keyboard);
    // Menu and Commands picks can return focus from outside the field, including through a portal.
    useEffect(() => {
      const doc = input.current?.ownerDocument;
      if (!doc) return;
      const pointer = () => { pointerFocus.current = true; };
      const key = () => { pointerFocus.current = false; };
      doc.addEventListener('pointerdown', pointer, true);
      doc.addEventListener('keydown', key, true);
      return () => {
        doc.removeEventListener('pointerdown', pointer, true);
        doc.removeEventListener('keydown', key, true);
      };
    }, []);
    const previousStatus = useRef(status);
    const previousError = useRef(error);
    useEffect(() => {
      if (!composer && !busy && error && error !== previousError.current) setAnnouncement(error);
      previousError.current = error;
    }, [composer,busy,error]);
    useEffect(() => {
      if (status === previousStatus.current) return;
      if (status === 'failed' && !error) setAnnouncement(composer ? "Couldn't send. Message kept." : "Couldn't save");
      else if (status === 'offline') setAnnouncement('Offline' + (since ? ' since ' + since : ''));
      else if (previousStatus.current === 'offline') setAnnouncement('Back online');
      previousStatus.current = status;
      if (status === 'failed' && composer && input.current === document.activeElement)
        input.current.setSelectionRange(words.length, words.length);
    }, [status, composer, since, words.length, error]);
    useEffect(() => {
      if (!listOpen) return;
      const item = matches[selected];
      const message = !item ? 'No matching command' : matches.length + (matches.length === 1 ? ' command. ' : ' commands. ') + item.cmd + ', ' + item.desc + ', ' + (selected + 1) + ' of ' + matches.length;
      const timer = setTimeout(() => setAnnouncement(message), optionSpeechDelay);
      if (item) listElement?.children[selected]?.scrollIntoView({block: 'nearest'});
      return () => clearTimeout(timer);
    }, [listOpen, words, selected, matches.length,listElement]);
    useLayoutEffect(() => {
      if (!listOpen || !listElement) return;
      const measure = () => updateFade(listElement, setMenuFades);
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(listElement);
      return () => observer.disconnect();
    }, [listOpen,listElement,words,phone]);
    useLayoutEffect(() => {
      const el = input.current;
      if (!composer || !el) return;
      function measure() {
        const style = getComputedStyle(el);
        const max = Math.max(1, Math.min(12, Number(maxLines) || Number(style.getPropertyValue('--ds-field-max'))));
        const line = parseFloat(style.lineHeight);
        const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        // Measure a separate copy, so reading scrollHeight never collapses the field the user is typing in.
        const mirror = el.cloneNode(false);
        mirror.removeAttribute('id');
        mirror.setAttribute('aria-hidden', 'true');
        mirror.tabIndex = -1;
        Object.assign(mirror.style, {position: 'absolute', visibility: 'hidden', pointerEvents: 'none', height: '0', minHeight: '0', width: el.clientWidth + 'px', transition: 'none'});
        mirror.value = el.value;
        el.parentElement.appendChild(mirror);
        const required = mirror.scrollHeight;
        mirror.remove();
        el.style.height = Math.min(Math.max(required, padding + line), padding + line * max) + 'px';
        updateFade(el, setFades);
      }
      measure();
      // Watch width changes only. The controls remain pinned to the last line.
      let width = el.clientWidth;
      const widthObserver = new ResizeObserver(() => {
        if (el.clientWidth !== width) { width = el.clientWidth; measure(); }
      });
      widthObserver.observe(el);
      const last = previousWords.current;
      if (last && !words && sent.current?.words === last) { setLanded(last); sent.current = null; }
      if (words) setLanded('');
      previousWords.current = words;
      return () => widthObserver.disconnect();
    }, [composer, words, maxLines, size]);
    function updateFade(el, setFade) {
      const overflow = el.scrollHeight - el.clientHeight;
      setFade([el.scrollTop > 1 ? 'top' : '', el.scrollTop < overflow - 1 ? 'bottom' : ''].filter(Boolean).join(' '));
    }
    function rememberList() { if (listOpen) setDeparting(matches); }
    function edit(next) {
      if (next === '' || !/^\/\S*$/.test(next)) rememberList();
      if (sent.current && next !== sent.current.words) sent.current = null;
      setDraft(next);
      onValueChange?.(next);
      setIndex(0);
      setClosedAt(null);
    }
    function voice(next) {
      if (micDisabled) return;
      onMicChange?.(next);
      setAnnouncement(next ? 'Listening' : 'Stopped listening');
    }
    function send() {
      if (!words.trim() || busy || disabled || offline || !onSend) return;
      if (listOpen) { rememberList(); setClosedAt(words); }
      if (listening) voice(false);
      if (!sent.current || sent.current.words !== words)
        sent.current = {words, id: globalThis.crypto.randomUUID()};
      onSend(words, sent.current.id);
    }
    function commit(force) {
      if (disabled || offline || busy || (!force && lastCommit.current === words)) return;
      lastCommit.current = words;
      onCommit?.(words);
    }
    function complete(item) {
      if (!item) return;
      edit(item.cmd + ' ');
      input.current?.focus({preventScroll: true});
    }
    function keyDown(event) {
      if (event.isComposing || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Tab') setKeyboard(true);
      if (event.key === 'Escape') {
        if (listOpen) { rememberList(); setClosedAt(words); }
        else if (listening) voice(false);
        else return;
        event.preventDefault(); event.stopPropagation(); return;
      }
      if (!composer) {
        if (event.key === 'Enter') { event.preventDefault(); if (!event.repeat) commit(status === 'failed'); }
        return;
      }
      if (listOpen && ['ArrowDown','ArrowUp'].includes(event.key)) {
        event.preventDefault();
        setIndex(Math.max(0, Math.min(matches.length - 1, selected + (event.key === 'ArrowDown' ? 1 : -1))));
        return;
      }
      const modified = event.ctrlKey || event.metaKey;
      if (listOpen && matches.length && !modified && !event.shiftKey && (event.key === 'Tab' || (!phone && event.key === 'Enter'))) {
        event.preventDefault(); if (!event.repeat) complete(matches[selected]); return;
      }
      if (event.key === 'Enter' && (modified || (!phone && !event.shiftKey))) {
        event.preventDefault(); if (!event.repeat) send();
      }
    }
    function focusText() {
      input.current?.focus({preventScroll: true});
    }
    const Control = BaseUI.Field.Control;
    const common = {
      id: id + '-input', ref: input, value: words, disabled, placeholder: hint, 'aria-describedby': described,
      'aria-invalid': !composer && !!error && !busy || undefined,
      autoComplete: 'off', autoCapitalize: 'sentences',
      onFocus: () => { setFocused(true); setKeyboard(!pointerFocus.current); },
      onBlur: () => { rememberList(); setFocused(false); if (!composer) commit(false); },
      onKeyDown: keyDown, onValueChange: next => { if (listening) voice(false); edit(next); }
    };
    const line = feedback.text && <span id={feedbackId} className="ds-field-message"><DS.Status {...feedback} size={size}/></span>;
    return <BaseUI.Field.Root className="ds-field" data-variant={variant} data-size={size} data-view={state}
      onPointerDownCapture={() => setKeyboard(false)}
      data-ring={ring || undefined} name={composer ? 'message' : fieldName} disabled={disabled} invalid={!composer && !!error && !busy}>
      <BaseUI.Field.Label className={composer ? 'ds-field-sr' : 'ds-field-label'} htmlFor={id + '-input'}>{name}</BaseUI.Field.Label>
      {composer ? <>
        <span id={id + '-hint'} className="ds-field-sr">Type / for commands</span>
        {line}
        <div className="ds-field-box" ref={box} onPointerDown={event => {
          if (event.target === event.currentTarget && !disabled) { event.preventDefault(); focusText(); }
        }}>
          <div className="ds-field-writing">
            <Control {...common} className="ds-field-area" render={<textarea />} rows={1} data-fade={fades}
              onScroll={event => updateFade(event.currentTarget, setFades)} readOnly={busy}
              enterKeyHint="enter" autoCorrect="on" spellCheck="true"
              aria-busy={busy || undefined} aria-autocomplete={listOpen ? 'list' : undefined}
              aria-controls={listOpen && matches.length ? id + '-list' : undefined}
              aria-activedescendant={listOpen && matches.length ? id + '-option-' + selected : undefined}/>
            {!words && <span className="ds-field-key" aria-hidden="true"><span>{hint}</span><kbd>/</kbd></span>}
            {landed && <span className="ds-field-landed" aria-hidden="true" onAnimationEnd={() => setLanded('')}>{landed}</span>}
          </div>
          {flag(mic) && <BaseUI.Button type="button" className="ds-field-tool" aria-label={micDisabled ? 'Voice disabled — type a message' : 'Voice input'} aria-pressed={listening}
            disabled={disabled || micDisabled} onMouseDown={event => event.preventDefault()} onClick={() => { voice(!listening); focusText(); }}>
            <DS.ControlIcon name="mic"/>
          </BaseUI.Button>}
          <BaseUI.Button type="button" className="ds-field-tool ds-field-send" aria-label="Send message" aria-busy={busy || undefined}
            disabled={disabled || offline || !words.trim()} focusableWhenDisabled={!disabled}
            onMouseDown={event => event.preventDefault()} onClick={() => { focusText(); send(); }}>
            {spinner ? <DS.StatusGlyph name="busy"/> : <DS.ControlIcon name="send"/>}
          </BaseUI.Button>
          {currentList && <BaseUI.Popover.Root open modal={false}>
            <BaseUI.Popover.Portal container={box}>
              <BaseUI.Popover.Positioner anchor={box} side="top" align="start" sideOffset={ring ? 12 : 8}
                collisionAvoidance={{side:'none',align:'none'}} className="ds-field-positioner">
                <div className="ds-field-popup" data-leaving={!listOpen || undefined} aria-hidden={!listOpen || undefined}
                  onAnimationEnd={event => { if (!listOpen && event.target === event.currentTarget) setDeparting(null); }}>
                  {currentList.length ? <div ref={setListElement} id={id + '-list'} role="listbox" aria-label="Commands" className="ds-field-list"
                    data-fade={menuFades} onScroll={event => updateFade(event.currentTarget, setMenuFades)}>
                    {currentList.map((item,i) => <div key={item.cmd} id={id + '-option-' + i} role="option" aria-selected={i === selected}
                      onMouseDown={event => event.preventDefault()} onClick={() => complete(item)}>
                      <span>{item.cmd}</span><span>{item.desc}</span>
                    </div>)}
                  </div> : <div className="ds-field-empty">No matching command</div>}
                </div>
              </BaseUI.Popover.Positioner>
            </BaseUI.Popover.Portal>
          </BaseUI.Popover.Root>}
        </div>
      </> : <>
        <span className="ds-field-input-wrap" onPointerDown={event => {
          if (event.target === event.currentTarget && !disabled) { event.preventDefault(); focusText(); }
        }}><Control {...common} className="ds-field-input" enterKeyHint="done"/></span>
        {line}
      </>}
      <span className="ds-field-sr" aria-live="polite" aria-atomic="true">{announcement}</span>
    </BaseUI.Field.Root>;
  }
  DS.TextField = TextField;
  DS.textFieldParts = {matchCommands, fieldFeedback, everydayCommands: commandsDefault};
})();
