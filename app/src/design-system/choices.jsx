(() => {
  const DS = window.HomeDS;
  const { flag, optionsFrom, useChoice, preventRepeat } = DS.controlInputs;
  const feedback = ['Not reading', 'Wrong lamp', 'Too dim'];
  const activities = ['Reading', 'Resting', 'Working'];
  const homes = [{ value: 'Auto', label: 'Auto', qual: 'Victoria' }, 'Victoria', 'Echo Park'];

  function chipLine({ line = 'question', question = 'Not right?', undoBusy, retryBusy, lineBusy,
    failWords = "Couldn't save", reason = 'Offline since 10:12' }) {
    if (flag(undoBusy) || flag(retryBusy)) return { text: flag(undoBusy) ? 'Undoing…' : 'Saving…', glyph: flag(lineBusy) ? 'busy' : 'none' };
    if (line === 'offline') return { text: reason, tone: 'wrong', glyph: 'offline' };
    if (line === 'failed') return { text: failWords, tone: 'wrong', glyph: 'alert', action: 'retry' };
    if (line === 'noted') return { text: 'Noted', tone: 'you', glyph: 'check', action: 'undo' };
    if (line === 'removed' || line === 'restored') return { text: line === 'removed' ? 'Removed' : 'Restored' };
    return { text: question, tone: 'muted' };
  }
  function Chips(props) {
    const { ToggleGroup, Toggle } = window.BaseUI;
    const { value, options, onValueChange, question = 'Not right?', line = 'question', busyOn, failedValue,
      disabled, size = 'desktop', onUndo, onRetry, onHoldChange, state, stateOn } = props;
    const required = question === 'Activity' || flag(props.required);
    const items = optionsFrom(options, required ? activities : feedback, 6);
    const [chosen, choose] = useChoice(value ?? (required ? items[0]?.value : ''), onValueChange);
    const focus = DS.controlInputs.useGroupFocus(items,chosen);
    const [localLine, setLocalLine] = React.useState(line);
    React.useEffect(() => setLocalLine(line), [line, value]);
    const status = chipLine({ ...props, question, line: onValueChange ? line : localLine });
    const id = React.useId();
    const group = React.useRef(null);
    const prior = React.useRef(chosen);
    const pressed = React.useRef('');
    const offline = line === 'offline' || flag(disabled);
    const focusedAction = React.useRef(false);
    function focusSender() {
      const chips = Array.from(group.current?.querySelectorAll('button') || []);
      const sender = chips.find(el => el.dataset.value === pressed.current) ||
        chips.find(el => el.dataset.value === chosen) || chips[0];
      sender?.focus({ preventScroll: true });
      focusedAction.current = false;
    }
    React.useLayoutEffect(() => {
      if (!status.action && focusedAction.current) focusSender();
    }, [status.action]);
    function activate(action) {
      focusSender();
      if (action === 'undo') {
        if (onUndo) onUndo();
        else { choose(prior.current); setLocalLine(prior.current ? 'restored' : 'removed'); }
      } else onRetry?.();
    }
    function change(values) {
      const next = values[0] || '';
      if (offline || (required && !next) || chosen === next) return;
      prior.current = chosen;
      pressed.current = next || chosen;
      choose(next);
      if (!onValueChange) setLocalLine(next ? 'noted' : 'removed');
    }
    const target = items.find(item => item.value === (failedValue || pressed.current || chosen));
    return <div className="ds-choice-strip" data-size={size} data-reduced={flag(props.reducedMotion) || undefined}
      onKeyDown={e => {
        if (!onValueChange && status.action === 'undo' && !e.repeat && !e.shiftKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault(); activate('undo');
        }
      }}>
      <div className="ds-choice-line" onFocusCapture={() => { focusedAction.current = true; }}
        onBlurCapture={e => { if (e.relatedTarget) focusedAction.current = false; }}>
        <DS.Status {...status} lineId={id} size={size} reducedMotion={props.reducedMotion}
          actionAria={status.action ? (status.action === 'undo' ? 'Undo' : 'Try again') + (target ? ': ' + target.label.toLowerCase() : '') : undefined}
          onHold={onHoldChange} onAction={activate}/>
      </div>
      <ToggleGroup className="ds-choice-chips" ref={group} aria-label={question} aria-describedby={line === 'offline' ? id : undefined}
        aria-busy={!!busyOn || line === 'saving' || flag(props.undoBusy) || flag(props.retryBusy) || undefined}
        {...focus.events} onKeyDownCapture={preventRepeat} value={chosen ? [chosen] : []} onValueChange={change}>
        {items.map(item => <Toggle className="ds-choice-chip" value={item.value} key={item.value}
          disabled={flag(item.disabled)} aria-disabled={offline || undefined} aria-label={item.ariaLabel}
          data-value={item.value} tabIndex={focus.tabIndex(item.value)} data-busy={busyOn === item.value || undefined}
          data-state={(stateOn || chosen || items[0]?.value) === item.value ? state : undefined}>
          <span className="ds-value-content">{busyOn === item.value && <DS.ControlIcon name="busy" small/>}{item.label}</span>
        </Toggle>)}
      </ToggleGroup>
    </div>;
  }
  function Checkbox({ label = 'Body', checked, indeterminate, disabled, surface = 'glass',
    onCheckedChange, size = 'desktop', state }) {
    const { Checkbox: Base } = window.BaseUI;
    const [selected, setChecked] = useChoice(flag(checked), onCheckedChange);
    const [mixed, setMixed] = React.useState(flag(indeterminate));
    React.useEffect(() => setMixed(flag(indeterminate)), [indeterminate, checked]);
    const isMixed = onCheckedChange ? flag(indeterminate) : mixed;
    if (surface === 'glass' && flag(disabled)) return null;
    return <Base.Root nativeButton render={<button type="button"/>} className="ds-choice-check" data-size={size}
      data-surface={surface} data-state={state} aria-label={label} disabled={flag(disabled)}
      onKeyDownCapture={preventRepeat} checked={selected} indeterminate={isMixed} onCheckedChange={next => {
        if (!onCheckedChange) setMixed(false);
        setChecked(isMixed || next);
      }}>
      <span className="ds-choice-check-label">{label}</span><span className="ds-choice-box">
        <Base.Indicator><DS.ControlIcon small name={isMixed ? 'minus' : 'check'}/></Base.Indicator>
      </span>
    </Base.Root>;
  }
  function OptionLabel({ option }) {
    return <span className="ds-choice-option-label">{option?.label}{option?.qual &&
      <span className="ds-choice-qual">· {option.qual}</span>}</span>;
  }
  function Select({ options, value, onValueChange, disabled, open, label = 'Home', ariaLabel, size = 'desktop', state, reducedMotion }) {
    const { Select: Base } = window.BaseUI;
    const items = optionsFrom(options, homes);
    const [chosen, choose] = useChoice(value ?? items[0]?.value, onValueChange);
    const selected = items.find(item => item.value === chosen);
    const id = React.useId();
    const [show, setShow] = React.useState(flag(open));
    React.useEffect(() => setShow(flag(open)), [open]);
    return <div className="ds-choice-select" data-size={size}>
      <Base.Root value={chosen} onValueChange={choose} items={items} disabled={flag(disabled)}
        open={show} onOpenChange={setShow} modal={false}>
        {label && <Base.Label><span id={id}>{label}</span></Base.Label>}
        <Base.Trigger className="ds-choice-trigger" data-state={state} aria-labelledby={label ? id : undefined}
          aria-label={label ? undefined : ariaLabel || 'Home'}>
          <Base.Value><OptionLabel option={selected}/></Base.Value>
          <Base.Icon className="ds-choice-caret"><DS.ControlIcon small name="chevron-down"/></Base.Icon>
        </Base.Trigger>
        <Base.Portal><Base.Positioner className="ds-choice-positioner" align="start" sideOffset={8}
          alignItemWithTrigger={size !== 'phone'}><Base.Popup className="ds-choice-menu" data-size={size}
            data-reduced={flag(reducedMotion) || undefined}>
            <Base.List>{items.map(item => <Base.Item key={item.value} value={item.value} label={item.label} disabled={flag(item.disabled)}
              className="ds-choice-item"><Base.ItemText><OptionLabel option={item}/></Base.ItemText>
              <Base.ItemIndicator><DS.ControlIcon name="check" small/></Base.ItemIndicator>
            </Base.Item>)}</Base.List>
          </Base.Popup></Base.Positioner></Base.Portal>
      </Base.Root>
    </div>;
  }
  function Choices(props) {
    if (props.kind === 'checkbox') return <Checkbox {...props}/>;
    if (props.kind === 'select') return <Select {...props}/>;
    return <Chips {...props}/>;
  }
  Choices.chipLine = chipLine;
  DS.Choices = Choices;
})();
