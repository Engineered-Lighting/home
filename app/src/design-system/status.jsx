/* Controlled inline feedback. The surface owns focus, announcements, and the lifetime of a receipt. */
(() => {
  const DS = window.HomeDS = window.HomeDS || {};
  const {useEffect, useRef} = React;
  const enabled = value => value === true || value === '' || value === 'true';
  const tones = ['default', 'you', 'wrong', 'muted'];
  const glyphs = ['none', 'busy', 'check', 'alert', 'offline'];

  function statusParts({tone, glyph, action, surface}) {
    const pending = glyph === 'busy';
    return {
      tone: pending || !tones.includes(tone) ? 'default' : tone,
      glyph: glyphs.includes(glyph) ? glyph : 'none',
      action: !pending && ['undo', 'retry'].includes(action) ? action : 'none',
      surface: ['scan', 'picture'].includes(surface) ? surface : 'panel'
    };
  }

  function StatusGlyph({name, draw = true, reducedMotion, keyline = false}) {
    if (!name || name === 'none') return null;
    return <span className="ds-status-glyph" data-glyph={name} data-draw={enabled(draw) || undefined}
      data-reduced={enabled(reducedMotion) || undefined} aria-hidden="true">
      {keyline && <DS.ControlIcon name={name} small className="ds-status-understroke"/>}
      <DS.ControlIcon name={name} small />
    </span>;
  }

  function Status({text = '', children, tone = 'default', glyph = 'none', action = 'none', actionAria, actionDisabled,
    surface = 'panel', size = 'desktop', draw = true, lineId, reducedMotion, onHold, onAction,
    onEscape, className = ''}) {
    const hold = useRef({pointer: false, focus: false});
    const latestHold = useRef(onHold);
    latestHold.current = onHold;
    function setHold(reason, value) {
      const h = hold.current;
      const before = h.pointer || h.focus;
      h[reason] = value;
      if ((h.pointer || h.focus) !== before) latestHold.current?.(!before);
    }
    const parts = statusParts({tone, glyph, action, surface});
    useEffect(() => {
      if (parts.action === 'none' || !text) setHold('focus', false);
      if (!text) setHold('pointer', false);
    }, [parts.action, text]);
    useEffect(() => () => {
      if (hold.current.pointer || hold.current.focus) latestHold.current?.(false);
    }, []);
    if (!text) return null;
    return <span id={lineId} className={'ds-status ' + className} data-tone={parts.tone} data-surface={parts.surface}
      data-size={size} data-reduced={enabled(reducedMotion) || undefined}
      onPointerEnter={event => { if (event.pointerType !== 'touch') setHold('pointer', true); }}
      onPointerLeave={() => setHold('pointer', false)}>
      <span className="ds-status-slot" aria-hidden="true"><StatusGlyph name={parts.glyph} draw={draw} reducedMotion={reducedMotion} keyline={parts.surface !== 'panel'}/></span>
      <span className="ds-status-words" title={text}>{children ?? text}</span>
      {parts.action !== 'none' && <BaseUI.Button type="button" id={lineId ? lineId + '-act' : undefined}
        className="ds-status-action" data-action={parts.action} aria-label={actionAria} aria-disabled={actionDisabled || undefined}
        aria-keyshortcuts={parts.action === 'undo' ? 'Control+Z Meta+Z' : undefined}
        onFocus={() => setHold('focus', true)} onBlur={() => setHold('focus', false)}
        onKeyDown={event => {
          if (event.repeat && [' ', 'Enter'].includes(event.key)) event.preventDefault();
          if (event.key === 'Escape' && onEscape) { event.stopPropagation(); onEscape(); }
        }} onClick={() => { if (!actionDisabled) onAction?.(parts.action); }}>
        {parts.action === 'undo' ? 'Undo' : 'Try again'}
      </BaseUI.Button>}
    </span>;
  }
  DS.Status = Status;
  DS.StatusGlyph = StatusGlyph;
  DS.statusParts = statusParts;
})();
