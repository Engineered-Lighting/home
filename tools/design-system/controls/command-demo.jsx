(() => {
  function useSize() {
    const query = React.useMemo(() => matchMedia('(max-width: 600px)'), []);
    const [phone, setPhone] = React.useState(query.matches);
    React.useEffect(() => {
      const changed = () => setPhone(query.matches);
      query.addEventListener('change', changed); return () => query.removeEventListener('change', changed);
    }, [query]);
    return phone ? 'phone' : 'desktop';
  }
  function Row({ label, children, column }) {
    return <div className="ds-demo-row" data-column={column || undefined}><h3>{label}</h3><div>{children}</div></div>;
  }
  function useCommand(host, config) {
    const size = useSize();
    const sender = React.useRef();
    const state = host.state;
    const active = state.phase === 'sending';
    const confirmed = state.confirmed ?? config.initial;
    const value = active ? state.value : confirmed;
    const operation = state.operation;
    const text = state.phase === 'failed' ? config.fail(state.value) :
      state.phase === 'confirmed' ? config.done(state.value) :
      state.phase === 'restored' || state.phase === 'note' ? config.restored(state.phase === 'note' ? state.value : value) :
      active ? operation === 'undo' ? 'Undoing…' : config.sending(state.value) : config.rest;
    function send(next, element) {
      sender.current = element || document.activeElement;
      host.send(next, confirmed);
    }
    function act(action) {
      sender.current?.focus({ preventScroll: true });
      if (action === 'undo') host.undo(); else host.retry();
    }
    const errors = state.phase === 'failed';
    const announces = <>
      <span className="ds-visually-hidden" role="status" aria-live="polite" aria-atomic="true">{!errors && state.phase !== 'idle' ? text : ''}</span>
      <span className="ds-visually-hidden" role="alert" aria-atomic="true">{errors ? text : ''}</span>
    </>;
    const display = active && operation === 'send' && config.silentDirectSend ? '' : text;
    const feedback = <div className="ds-demo-feedback"><HomeDS.Status text={display} size={size}
      tone={errors ? 'wrong' : state.phase === 'confirmed' ? 'you' : state.phase === 'idle' ? 'muted' : 'default'}
      glyph={errors ? 'alert' : state.phase === 'confirmed' ? 'check' : active && operation !== 'send' && state.busy ? 'busy' : 'none'}
      action={errors ? 'retry' : state.phase === 'confirmed' ? 'undo' : 'none'}
      actionAria={(errors ? 'Try again: ' : 'Undo: ') + config.context(state.value)}
      onAction={act} onHold={on => host.pause('receipt',on)}/></div>;
    return { size, active, confirmed, value, send, act, feedback, announces };
  }
  window.HomeCommandDemo = { Row, useSize, useCommand };
})();
