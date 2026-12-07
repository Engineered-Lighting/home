(function (DS) {
  const Base = window.BaseUI.Slider;
  const {useRef, useState, useLayoutEffect} = React;
  const model = DS.powerRangeModel;

  function Readout({text, moving, reduced}) {
    const current = useRef(text);
    const last = useRef(text);
    if (current.current !== text) {
      last.current = current.current;
      current.current = text;
    }
    const before = last.current;
    const direction = Number.parseInt(text, 10) >= Number.parseInt(before, 10) ? 'up' : 'down';
    const previous = before.padStart(text.length);
    return <span className="ds-slider-readout" aria-hidden="true">{[...text].map((c, index) => {
      const old = previous[previous.length - text.length + index];
      if (moving || reduced || old === c || !/\d/.test(c)) return <span key={index}>{c}</span>;
      return <span className="ds-slider-digit" key={index + '-' + text} data-direction={direction}>
        <span className="ds-slider-old">{old}</span><span className="ds-slider-new">{c}</span>
      </span>;
    })}</span>;
  }

  function RangeControl({kind = 'level', role = 'neutral', size = 'desktop', power = 'on',
    disabled: disabledProp, state = 'none', reducedMotion: motionProp, label, ariaLabel, min, max, step,
    value, pending, tracking: trackingProp, width, fill: fillProp, onValueChange, onValueCommitted,
    onFocus, onBlur, onAnnounce, describedBy, interaction, 'aria-label': accessibleName, 'aria-describedby': description,
    'on-value-change': boardChange, 'on-value-committed': boardCommit}, forwardedRef) {
    const isVirtual = role === 'virtual';
    const disabled = model.booleanProp(disabledProp), reducedMotion = model.booleanProp(motionProp);
    const tracking = model.booleanProp(trackingProp), fill = model.booleanProp(fillProp);
    const range = model.sliderRange(kind, role, min, max, step);
    const name = label ?? (range.warmth ? 'Warmth' : 'Brightness');
    const unavailable = disabled || (range.warmth && power === 'off');
    const off = !range.warmth && power === 'off';
    const control = useRef(null);
    const gesture = useRef(null);
    const [draft, setDraft] = useState(null);
    const [keyFocus, setKeyFocus] = useState(false);
    const [announcement, setAnnouncement] = useState('');
    const [uncontrolled, setUncontrolled] = useState(value ?? (range.warmth ? 2700 : 40));
    const change = onValueChange || boardChange;
    const commit = onValueCommitted || boardCommit;
    const confirmed = off ? 0 : Number(value ?? uncontrolled);
    const incoming = !unavailable && !isVirtual && pending != null ? Number(pending) : confirmed;
    const shown = draft?.value ?? incoming;
    const f = draft?.fraction ?? model.fraction(shown, range);
    const c = model.fraction(confirmed, range);
    const own = !unavailable && !isVirtual && (draft != null || pending != null) && (shown !== confirmed || off);
    const trackingHand = Boolean(draft || tracking);
    const readOff = !range.warmth && (shown === 0 || (off && !own));
    const text = model.format(shown, range, readOff);
    const input = () => control.current?.querySelector('input[type="range"]');
    React.useImperativeHandle(forwardedRef, input);
    useLayoutEffect(() => { if (unavailable) { gesture.current = null; setDraft(null); } }, [unavailable]);
    function preview(next, continuous, g) {
      const changed = next !== g.value;
      g.moved = true;
      g.value = next;
      setDraft({ value: next, fraction: continuous, held: g.kind === 'pointer' });
      if (changed) change?.(next);
    }
    function begin(e) {
      if (unavailable || e.button !== 0 || !e.isPrimary) return;
      if (interaction && gesture.current?.kind === 'key') finish();
      if (gesture.current || interaction?.start() === false) return;
      setKeyFocus(false);
      setAnnouncement('');
      gesture.current = { kind: 'pointer', id: e.pointerId, touch: e.pointerType === 'touch',
        x: e.clientX, y: e.clientY, start: incoming, value: incoming, moved: false };
      if (!gesture.current.touch || interaction) {
        e.preventDefault();
        input()?.focus({preventScroll:true});
        control.current.setPointerCapture(e.pointerId);
        if (!gesture.current.touch) move(e,true);
      }
    }
    function move(e, tap = false) {
      const g = gesture.current;
      if (!g || g.kind !== 'pointer' || e.pointerId !== g.id) return;
      if (g.touch && !g.moved && !tap) {
        const dx = Math.abs(e.clientX - g.x), dy = Math.abs(e.clientY - g.y);
        if (dy >= 8 && dy >= dx) { g.scroll = true; return; }
        if (dx < 8 || dx <= dy) return;
      }
      if (g.scroll) return;
      const box = control.current.getBoundingClientRect();
      const styles = getComputedStyle(control.current);
      const inset = parseFloat(styles.borderLeftWidth) + parseFloat(styles.paddingLeft) +
        parseFloat(styles.getPropertyValue('--sl-cap')) / 2;
      const fraction = Math.min(1, Math.max(0, (e.clientX - box.left - inset) / Math.max(1, box.width - 2 * inset)));
      preview(model.snap(model.fromFraction(fraction, range), range, g.touch), fraction, g);
    }
    function finish(cancel = false) {
      const g = gesture.current;
      if (!g) return;
      gesture.current = null;
      setDraft(null);
      if (cancel) {
        if (interaction) interaction.cancel();
        else if (isVirtual && g.moved) change?.(g.start);
        if (g.moved) (onAnnounce || setAnnouncement)('Cancelled, nothing sent');
      } else if (!g.scroll && g.moved && (g.value !== g.start || (off && g.value !== 0))) {
        if (value == null) setUncontrolled(g.value);
        commit?.(g.value);
      } else interaction?.cancel();
    }
    const leave = () => finish(gesture.current?.kind === 'pointer' || !!interaction?.cancelKeysOnBlur);
    const leaveRef = useRef(leave);
    leaveRef.current = leave;
    React.useEffect(() => {
      if (!interaction) return;
      const blur = () => leaveRef.current();
      const visibility = () => { if (document.hidden) blur(); };
      window.addEventListener('blur',blur);
      document.addEventListener('visibilitychange',visibility);
      return () => {
        window.removeEventListener('blur',blur);
        document.removeEventListener('visibilitychange',visibility);
      };
    },[!!interaction]);
    function key(e) {
      if (unavailable) return;
      if (e.key === 'Escape' && gesture.current) {
        e.preventDefault(); e.stopPropagation(); finish(true); interaction?.onEscape?.(); return;
      }
      const next = model.keyValue(e.key, e.shiftKey, gesture.current?.value ?? incoming, range, off);
      if (next == null) return;
      e.preventDefault(); e.stopPropagation();
      if (gesture.current?.kind === 'pointer') return;
      setKeyFocus(true);
      setAnnouncement('');
      if (interaction && ((gesture.current && gesture.current.key !== e.key) || (!gesture.current && interaction.start() === false))) return;
      gesture.current ||= { kind: 'key', key:e.key, start: incoming, value: incoming, moved: false };
      preview(next, model.fraction(next, range), gesture.current);
    }
    const style = {
      '--sl-y': f.toFixed(4), '--sl-c': c.toFixed(4),
      '--sl-low': Math.min(f, c), '--sl-high': Math.max(f, c),
      width: fill ? '100%' : width == null ? undefined : Number(width)
    };
    if (range.warmth) {
      const kelvins = [2200,2700,3000,3500,4000,5000,6500];
      const token = k => 'var(--ds-color-kelvin-' + k + ')';
      const stop = k => {
        const low = kelvins.findLast(v => v <= k) ?? kelvins[0];
        const high = kelvins.find(v => v >= k) ?? kelvins.at(-1);
        const color = low === high ? token(low) : 'color-mix(in srgb,' + token(high) + ' ' +
          model.fraction(k,{min:low,max:high,warmth:true})*100 + '%,' + token(low) + ')';
        const alpha = 'calc(var(--ds-color-ladder-step-8-alpha) * 100%)';
        return 'color-mix(in srgb,' + color + ' ' + alpha + ',transparent) calc(var(--ds-space-2) + (100% - var(--ds-space-4)) * ' + model.fraction(k,range).toFixed(4) + ')';
      };
      style['--sl-spectrum'] = 'linear-gradient(to right in oklab,' +
        [range.min,...kelvins.filter(k => k > range.min && k < range.max),range.max].map(stop).join(',') + ')';
    }
    return <Base.Root className="ds-slider" style={style} data-size={size} data-kind={kind} data-role={role}
      data-fill={Boolean(fill)} data-state={state} data-empty={!name} data-own={own} data-down={f < c}
      data-held={draft?.held || state === 'pressed' || false} data-follow={trackingHand} data-zero={confirmed === 0 && !range.warmth}
      data-read-off={readOff} data-inactive={unavailable} data-reduced={reducedMotion} data-key-focus={keyFocus}
      min={off ? 0 : range.min} max={range.max} step={range.warmth && (shown-range.min)%range.step!==0 ? 1 : range.step} largeStep={range.step * 10}
      // Fixture gestures already project onto the padded track, including the
      // reciprocal warmth scale. Avoid a second edge measurement in a hidden drawer.
      value={shown} disabled={unavailable} thumbAlignment={interaction?'center':'edge'}
      onValueChange={(raw, details) => {
        // Base UI owns the native AT input, pointer capture and focus. The hand
        // preview uses the projected rail position because Kelvin is non-linear.
        if (details.reason !== 'input-change' || gesture.current) return;
        const next = model.snap(raw, range);
        if (next !== incoming && (!interaction || interaction.start() !== false)) change?.(next);
      }}
      onValueCommitted={(raw, details) => {
        if (details.reason !== 'input-change' || gesture.current) return;
        const next = model.snap(raw, range);
        if (interaction || next !== incoming) { if (value == null) setUncontrolled(next); commit?.(next); }
      }}>
      {name && <Base.Label className="ds-slider-label">{name}</Base.Label>}
      <Base.Control className="ds-slider-control" ref={control}
        onPointerDownCapture={begin} onPointerMoveCapture={e => move(e)}
        onPointerUpCapture={e => {
          const g = gesture.current;
          if (g?.kind === 'pointer' && g.id === e.pointerId) { move(e, true); finish(); }
        }}
        onPointerCancelCapture={() => finish(true)} onLostPointerCapture={() => { if (gesture.current?.kind === 'pointer') finish(true); }}
        onKeyDownCapture={key} onKeyUpCapture={e => {
          if (gesture.current?.kind === 'key' && (!interaction || gesture.current.key === e.key) && model.keyValue(e.key, false, incoming, range, off) != null) { e.stopPropagation(); finish(); }
        }}
        onFocus={onFocus} onBlur={e => { leave(); setKeyFocus(false); onBlur?.(e); }}>
        <Base.Track className="ds-slider-track">
          {range.warmth ? <span className="ds-slider-rail" /> :
            <><span className="ds-slider-ghost" /><Base.Indicator className="ds-slider-fill" /></>}
          <span className="ds-slider-change" />
          <Base.Thumb className="ds-slider-thumb" aria-label={ariaLabel || accessibleName || (name ? undefined : range.warmth ? 'Warmth' : 'Brightness')}
            aria-describedby={describedBy || description} aria-valuetext={disabled ? 'Offline, last ' + text : range.warmth && power === 'off' ? text + ', light off' : text}>
            <span className="ds-slider-grip" />
          </Base.Thumb>
        </Base.Track>
      </Base.Control>
      <Readout text={text} moving={trackingHand} reduced={reducedMotion}/>
      {!onAnnounce && <span className="ds-slider-sr" role="status">{announcement}</span>}
    </Base.Root>;
  }
  const WithRef = React.forwardRef(RangeControl);
  DS.Slider = React.forwardRef(function Slider(props, ref) {
    if (props.role === 'virtual' && props.kind === 'warmth') return null;
    return <WithRef ref={ref} {...props} />;
  });
})(window.HomeDS ||= {});
