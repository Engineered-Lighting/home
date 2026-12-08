(() => {
  const DS = window.HomeDS = window.HomeDS || {};
  const icons = {
    'chevron-right': <><path d="M6 3.5 10.5 8 6 12.5"/></>,
    'chevron-left': <><path d="M10 3.5 5.5 8 10 12.5"/></>,
    'chevron-down': <><path d="M3.5 6 8 10.5 12.5 6"/></>,
    'check': <><path d="M3 8.5 6.5 12 13 4.5"/></>,
    'close': <><path d="M4 4 12 12M12 4 4 12"/></>,
    'plus': <><path d="M8 3v10M3 8h10"/></>,
    'minus': <><path d="M3 8h10"/></>,
    'key-left': <path d="M13.5 8H2.5M7 3.5 2.5 8 7 12.5"/>,
    'key-right': <path d="M2.5 8h11M9 3.5 13.5 8 9 12.5"/>,
    'key-up': <path d="M8 13.5V2.5M3.5 7 8 2.5 12.5 7"/>,
    'key-down': <path d="M8 2.5v11M3.5 9 8 13.5 12.5 9"/>,
    'key-shift': <path d="M8 2.5 13.5 8h-3v5.5h-5V8h-3z"/>,
    'key-command': <path d="M6 12V4a2 2 0 1 0-2 2h8a2 2 0 1 0-2-2v8a2 2 0 1 0 2-2H4a2 2 0 1 0 2 2"/>,
    'fullscreen': <><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></>,
    'help': <><path d="M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0"/><path d="M6.25 6.4a1.8 1.8 0 0 1 3.5.5c0 1.15-1.75 1.4-1.75 2.6M8 11.6v.01"/></>,
    'layers': <><path d="M8 3.5 13.5 6.5 8 9.5 2.5 6.5z"/><path d="M2.5 9.5 8 12.5 13.5 9.5"/></>,
    'sidebar': <><path d="M4 2.75h8a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6.5a2 2 0 0 1 2-2z"/><path d="M10 2.75v10.5"/></>,
    'menu': <><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/></>,
    'mic': <><path d="M6 4a2 2 0 0 1 4 0v3.5a2 2 0 0 1-4 0z"/><path d="M3.75 7.75a4.25 4.25 0 0 0 8.5 0M8 12v2"/></>,
    'copy': <><path d="M7 5.5h5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 12V7A1.5 1.5 0 0 1 7 5.5z"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></>,
    'bookmark': <><path d="M4.5 3.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v10L8 10.75 4.5 13.5z"/></>,
    'alert': <><path d="M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0"/><path d="M8 4.75v3.75M8 11.25v.01"/></>,
    'offline': <><path d="M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0"/><path d="M3.75 3.75l8.5 8.5"/></>,
    'busy': <><path d="M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0" strokeOpacity="0.30"/><path d="M8 2a6 6 0 0 1 6 6"/></>,
    'send': <><path d="M8 13V3.5M4 7.5 8 3.5l4 4"/></>,
  };
  function ControlIcon({ name, small = false, className = '' }) {
    if (!icons[name]) return null;
    return <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" data-icon={name}
      className={'ds-control-icon ' + className} data-small={small || undefined}>{icons[name]}</svg>;
  }

  const flag = value => value === true || value === 'true' || value === '';
  const ariaBool = value => value === true || value === 'true' ? true :
    value === false || value === 'false' ? false : undefined;
  function optionsFrom(input, fallback, max = Infinity) {
    const entries = typeof input === 'string' ? input.split(',').map(s => s.trim()) : input;
    return (Array.isArray(entries) ? entries : fallback).filter(Boolean).slice(0, max)
      .map(option => typeof option === 'string' ? { value: option, label: option } : option);
  }
  function useChoice(value, notify) {
    const [local, setLocal] = React.useState(value);
    React.useEffect(() => { setLocal(value); }, [value]);
    return [notify ? value : local, notify || setLocal];
  }
  function useGroupFocus(items, selected, blocked = false) {
    const [focused, setFocused] = React.useState(null);
    const available = items.filter(item => !flag(item.disabled));
    const tabValue = [focused, selected].find(value => available.some(item => item.value === value)) ?? available[0]?.value;
    return {
      tabIndex: value => !blocked && value === tabValue ? 0 : -1,
      events: {
        onFocusCapture: e => setFocused(e.target.dataset.value),
        onBlurCapture: e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(null); },
      },
    };
  }
  function preventRepeat(event) {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  DS.controlInputs = { flag, ariaBool, optionsFrom, useChoice, useGroupFocus, preventRepeat };
  DS.ControlIcon = ControlIcon;

  function buttonMode({ kind = 'secondary', role, surface, size, busy, disabled }) {
    const link = kind === 'link';
    const inline = (size === 'inline' && ['ghost', 'red'].includes(kind)) || (link && size !== 'row');
    const virtual = kind === 'secondary' && role === 'virtual';
    return { link, inline, virtual, glass: kind === 'secondary' && surface === 'glass',
      disabled: !inline && !link && flag(disabled), busy: !virtual && !link && flag(busy) };
  }
  function Button(props) {
    const { kind = 'secondary', size, layout = 'desktop', label = 'All on', meta = '', icon = 'none',
      iconOnly, ariaLabel, href, pressed, expanded, haspopup, focusableWhenDisabled,
      behavior, width, inGroup, hang, corners = 'none', look, shortcut, onPress, buttonRef } = props;
    const mode = buttonMode(props);
    // A peer group or inline retry may own the shared glyph clock and its placement.
    const externalGlyph = props.busyIndicator !== undefined;
    const delayed = DS.useDelayedBusy(mode.busy && !externalGlyph, { hold: true });
    const glyph = externalGlyph ? mode.busy && flag(props.busyIndicator) : delayed;
    const locked = mode.busy || glyph;
    const [copied, setCopied] = React.useState(false);
    const revision = React.useRef(0);
    const timer = React.useRef();
    React.useEffect(() => () => { ++revision.current; clearTimeout(timer.current); }, []);
    const tooltipDelay = React.useMemo(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ds-motion-delay-tooltip')), []);
    if (mode.glass && mode.disabled) return null;
    const image = behavior === 'copy' ? copied ? 'check' : 'copy' : icon;
    const row = mode.link && size === 'row';
    const direction = mode.link ? props.chevron === 'left' ? 'left' : 'right'
      : props.chevron === 'down' ? 'down' : '';
    const square = flag(iconOnly);
    const name = ariaLabel || props['aria-label'] || (row && meta ? label + ', ' + meta.replaceAll(' · ', ', ')
      : meta ? label + ' ' + meta : label);
    function click(event) {
      if (locked || mode.disabled) { event.preventDefault(); return; }
      const result = onPress?.(event);
      if (behavior !== 'copy' || !result || typeof result.then !== 'function') return;
      const current = ++revision.current;
      clearTimeout(timer.current);
      setCopied(false);
      Promise.resolve(result).then(() => {
        if (current !== revision.current) return;
        setCopied(true);
        timer.current = setTimeout(() => setCopied(false), 2500);
      }, () => {});
    }
    const togglable = kind === 'secondary' || kind === 'ghost';
    const shared = {
      ref: buttonRef, id: props.id, 'aria-describedby': props['aria-describedby'], 'aria-controls': props['aria-controls'], className: 'ds-button', 'data-kind': kind, 'data-size': row ? 'row' : mode.inline ? 'inline' : 'box',
      'data-layout': layout, 'data-virtual': mode.virtual || undefined, 'data-glass': mode.glass || undefined,
      'data-square': square || undefined, 'data-width': width, 'data-icon-name': image, 'data-chevron': direction,
      'data-hang': hang, 'data-in-group': flag(inGroup) || undefined, 'data-corners': corners, 'data-look': look,
      'data-copied': copied || undefined, 'aria-label': name, 'aria-keyshortcuts': shortcut || undefined,
      'aria-pressed': togglable ? ariaBool(pressed) : undefined, 'aria-expanded': togglable ? ariaBool(expanded) : undefined,
      'aria-haspopup': ['menu','dialog'].includes(haspopup) ? haspopup : undefined,
      'aria-busy': locked || undefined,
      onClick: click, onKeyDownCapture: preventRepeat,
    };
    const chevron = <ControlIcon name={'chevron-' + direction} small className="ds-button-chevron"/>;
    const content = <>
      <span className="ds-button-label" style={glyph ? { opacity: 0 } : undefined}>
        {direction === 'left' && chevron}
        <ControlIcon name={image}/>
        {!square && <span className="ds-button-words" data-meta={!!meta || undefined}><span>{label}</span>
          {meta && <span className="ds-button-meta">{row && <span aria-hidden="true">· </span>}{meta}</span>}</span>}
        {direction && direction !== 'left' && chevron}
      </span>
      {glyph && <ControlIcon name="busy" small={mode.inline} className="ds-button-busy"/>}
    </>;
    if (mode.link && href) return <a {...shared} href={href}>{content}</a>;
    const BaseButton = window.BaseUI.Button;
    const button = <BaseButton {...shared} type="button" render={props.render} disabled={mode.disabled}
      focusableWhenDisabled={flag(focusableWhenDisabled)}>{content}</BaseButton>;
    if (!square || mode.disabled || !matchMedia('(hover: hover) and (pointer: fine)').matches) return button;
    const { Tooltip } = window.BaseUI;
    return <Tooltip.Root><Tooltip.Trigger render={button} delay={tooltipDelay}/>
      <Tooltip.Portal><Tooltip.Positioner className="ds-button-tip-anchor" sideOffset={8}>
        <Tooltip.Popup className="ds-button-tip">{copied ? 'Copied' : name}</Tooltip.Popup>
      </Tooltip.Positioner></Tooltip.Portal>
    </Tooltip.Root>;
  }
  Button.mode = buttonMode;
  DS.Button = Button;
})();
