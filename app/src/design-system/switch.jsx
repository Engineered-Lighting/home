(function (DS) {
  const { Root, Thumb } = window.BaseUI.Switch;
  const { useId, useState, useEffect } = React;
  DS.Switch = React.forwardRef(function PowerSwitch({
    checked = false, confirmed, state = 'rest', size = 'desktop', tone = 'neutral',
    label, stretch, ariaLabel, describedBy, onCheckedChange, disabled, id,
    'aria-label': ariaName, 'aria-describedby': description, 'described-by': boardDescription,
    'on-checked-change': boardChange, ...rest
  }, ref) {
    const autoId = useId();
    const buttonId = id || autoId;
    const change = onCheckedChange || boardChange;
    label = typeof label === 'string' ? label.trim() : label;
    const [local, setLocal] = useState(checked);
    useEffect(() => { setLocal(checked); }, [checked]);
    const { knob, track, busy } = DS.powerRangeModel.switchView(change ? checked : local, confirmed, state, tone);
    const offLimits = DS.powerRangeModel.booleanProp(disabled) || state === 'disabled';
    const control = <Root ref={ref} id={buttonId} render={<button type="button" />} nativeButton
      checked={knob} disabled={offLimits} onCheckedChange={value => change ? change(value) : setLocal(value)}
      className="ds-switch" data-size={size} data-tone={tone} data-state={state} data-on={knob} data-filled={track}
      aria-label={label ? undefined : ariaLabel || ariaName || 'Power'}
      aria-describedby={describedBy || description || boardDescription || undefined}
      onFocus={rest.onFocus} onBlur={rest.onBlur} onKeyDown={rest.onKeyDown}>
      <span className="ds-switch-track">
        <Thumb className="ds-switch-knob">
          <svg className="ds-switch-busy" data-busy={busy} aria-hidden="true" viewBox="0 0 16 16">
            <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.5" />
            <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </Thumb>
      </span>
    </Root>;
    return label ? <label className="ds-switch-label" htmlFor={buttonId} data-size={size}
      data-stretch={DS.powerRangeModel.booleanProp(stretch)} data-disabled={offLimits}><span>{label}</span>{control}</label> : control;
  });
})(window.HomeDS ||= {});
