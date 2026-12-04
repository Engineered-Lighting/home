(() => {
  const DS = window.HomeDS;
  const { flag, optionsFrom, useChoice, preventRepeat } = DS.controlInputs;
  function nextSelection(values, current) {
    return values.length && values[0] !== current ? values[0] : undefined;
  }
  function Segmented({ options, value = '', onValueChange, ariaLabel, 'aria-label': label,
    role = 'neutral', size = 'desktop', surface = 'track', width = 'hug', disabled,
    sending, state, stateOn, reducedMotion }) {
    const { ToggleGroup, Toggle } = window.BaseUI;
    const items = optionsFrom(options, ['Installed','Virtual'], 6);
    const [chosen, choose] = useChoice(value, onValueChange);
    const focus = DS.controlInputs.useGroupFocus(items,chosen,flag(disabled));
    const selected = items.findIndex(item => item.value === chosen);
    const pending = flag(sending) && role !== 'virtual' && selected >= 0;
    const busy = DS.useDelayedBusy(pending, { hold: true });
    const pill = React.useRef(null);
    const progress = React.useRef();
    const ghost = React.useRef();
    const previous = React.useRef(selected);
    const groupName = ariaLabel || label;
    React.useEffect(() => { if (!groupName) console.warn('Segmented needs an accessible group name.'); }, [groupName]);
    React.useLayoutEffect(() => {
      const before = previous.current;
      previous.current = selected;
      if (!pill.current || before === selected) return;
      const el = pill.current;
      const style = getComputedStyle(el);
      const reduced = flag(reducedMotion) || matchMedia('(prefers-reduced-motion: reduce)').matches;
      const travel = !reduced && selected >= 0 && before >= 0;
      // Add the remaining in-flight travel to the previous resting position on a rapid reversal.
      const offset = progress.current && style.transform !== 'none' ? new DOMMatrix(style.transform).m41 : 0;
      progress.current?.cancel();
      ghost.current?.remove();
      if (reduced && before >= 0 && selected >= 0) {
        const old = el.cloneNode(false);
        old.className = 'ds-segment-previous';
        old.style.setProperty('--selected',before);
        el.before(old); ghost.current = old;
        const fade = old.animate([{opacity:1},{opacity:0}], {
          duration:parseFloat(style.getPropertyValue('--ds-motion-fade-quick-duration')),
          easing:style.getPropertyValue('--ds-motion-fade-quick-easing').trim(), fill:'forwards',
        });
        fade.onfinish = () => old.remove();
      }
      if (selected < 0) return;
      const distance = (before - selected) * (el.offsetWidth + parseFloat(style.getPropertyValue('--ds-space-2'))) + offset;
      const frames = travel ? [{ transform: 'translateX(' + distance + 'px)' }, { transform: 'none' }] : [{ opacity: 0 }, { opacity: 1 }];
      const token = travel ? '--ds-motion-spring-control-' : '--ds-motion-fade-quick-';
      progress.current = el.animate(frames, {
        duration: parseFloat(style.getPropertyValue(token + 'duration')), easing: style.getPropertyValue(token + 'easing').trim(),
      });
    }, [selected, reducedMotion]);
    if (flag(disabled) && surface === 'glass') return null;
    const frame = stateOn || (state === 'focus' && chosen) || items.find(item => item.value !== chosen && !flag(item.disabled))?.value;
    return <ToggleGroup className="ds-segmented" aria-label={groupName} data-size={size}
      data-role={role} data-width={width} data-surface={surface} data-reduced={flag(reducedMotion) || undefined}
      aria-busy={pending || busy || undefined} value={selected >= 0 ? [chosen] : []} disabled={flag(disabled)}
      style={{ '--count': Math.max(1,items.length), '--selected': selected >= 0 ? selected : Math.max(previous.current,0) }}
      {...focus.events} onKeyDownCapture={preventRepeat} onValueChange={values => {
        const next = nextSelection(values, chosen);
        if (next !== undefined) choose(next);
      }}>
      <span ref={pill} aria-hidden="true" className="ds-segment-pill" data-empty={selected < 0 || undefined}
        data-disabled={flag(disabled) || flag(items[selected]?.disabled) || undefined}/>
      {items.map(item => <Toggle key={item.value} value={item.value} className="ds-segment-option"
        data-value={item.value} tabIndex={focus.tabIndex(item.value)} data-state={frame === item.value ? state : undefined}
        disabled={flag(item.disabled)} aria-label={item.ariaLabel} data-busy={busy && item.value === chosen || undefined}>
        <span className="ds-value-content">
          {busy && item.value === chosen && <DS.ControlIcon name="busy" small/>}
          <span className="ds-value-text">{item.label}</span>
        </span>
      </Toggle>)}
    </ToggleGroup>;
  }
  Segmented.nextSelection = nextSelection;
  DS.Segmented = Segmented;
})();
