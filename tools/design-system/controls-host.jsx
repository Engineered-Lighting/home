(() => {
  const { useEffect, useMemo, useRef, useState } = React;
  const titles = {button:'Button',switch:'Switch',slider:'Slider',segmented:'Segmented control',choices:'Choices','text-field':'Text field',status:'Status line'};
  function Demo({ name, outcome, latency, receipts }) {
    const machine = useMemo(() => HomeDS.createDelivery(HomeDS.readTiming(), window, {
      holdBusy: name !== 'switch', trackReadbacks: name === 'switch', freshWindow: name === 'choices', holdNotes: name === 'slider',
      transferBusy: name === 'button',
    }), [name]);
    const [state, setState] = useState(machine.getState);
    const replies = useRef(new Set());
    const section = useRef(null);
    const switchUndo = useRef(null);
    useEffect(() => {
      const unsubscribe = machine.subscribe(next => {
        setState(next);
        (window.HomeDSPreviewTrace ||= []).push({name, at: performance.now(), ...next});
        if (next.phase !== 'confirmed') receipts.delete(name);
        else if (!receipts.has(name)) receipts.set(name, () => {
          const action = section.current?.querySelector('[data-live] [data-action="undo"]');
          if (action) { action.click(); return true; }
          if (name !== 'switch') return false;
          section.current.querySelector('[data-live] [role="switch"]').focus({preventScroll:true});
          switchUndo.current();
          return true;
        });
      });
      const visibility = () => machine.pause('hidden', document.hidden);
      document.addEventListener('visibilitychange', visibility);
      visibility();
      return () => {
        document.removeEventListener('visibilitychange', visibility);
        for (const timer of replies.current) clearTimeout(timer);
        receipts.delete(name); unsubscribe(); machine.dispose();
      };
    }, [machine, name, receipts]);
    function request(value, previous, operation) {
      const id = machine.send(value, previous, operation);
      if (outcome !== 'timeout') {
        const timer = setTimeout(() => {
          replies.current.delete(timer);
          machine.resolve(id, outcome !== 'fail', value);
        }, latency);
        replies.current.add(timer);
      }
      return id;
    }
    const host = {
      state, send: (value, previous) => request(value,previous,'send'),
      undo: () => request(state.previous, state.confirmed, 'undo'),
      withdraw: (value, previous) => request(value, previous, 'withdraw'),
      retry: () => request(state.value, state.previous, 'retry'),
      pause: machine.pause, reset: machine.reset, note: machine.note,
    };
    switchUndo.current = host.undo;
    const Example = window.HomeDSExamples[name];
    return <section ref={section} id={name} className="ds-spec-section" data-phase={state.phase} data-busy={state.busy} data-operation={state.operation}>
      <h2>{titles[name]}</h2>
      {Example ? <Example host={host}/> : <p role="alert">Specimen unavailable.</p>}
    </section>;
  }
  function Specimen() {
    const [outcome, setOutcome] = useState('confirm'), [latency, setLatency] = useState(350);
    const receipts = useMemo(() => new Map(), []);
    useEffect(() => {
      const undoNewest = event => {
        if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey ||
            !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
        const target = event.target;
        if (target.isContentEditable || target.closest?.('textarea,input:not([type="range"]):not([type="checkbox"]):not([type="button"])')) return;
        for (const undo of [...receipts.values()].reverse()) {
          if (undo()) { event.preventDefault(); break; }
        }
      };
      document.addEventListener('keydown', undoNewest);
      return () => document.removeEventListener('keydown', undoNewest);
    }, [receipts]);
    const only = new URLSearchParams(location.search).get('only');
    const active = only ? [only] : Object.keys(titles);
    return <div className="ds-controls-page"><header>
      <a href="/">Foundations</a><h1>Core controls</h1>
      <div className="ds-simulation"><label>Simulated outcome <select value={outcome} onChange={e=>setOutcome(e.target.value)}>
        <option value="confirm">Confirm</option><option value="fail">Fail</option><option value="timeout">Timeout</option>
      </select></label><label>Response time <select value={latency} onChange={e=>setLatency(Number(e.target.value))}>
        <option value={100}>100 ms</option><option value={350}>350 ms</option><option value={1000}>1 s</option><option value={4500}>4.5 s</option>
      </select></label></div>
      {!only && <nav aria-label="Component sections">{active.map(n=><a key={n} href={'#'+n}>{titles[n]}</a>)}</nav>}
    </header>{active.map(n=><Demo key={n} name={n} outcome={outcome} latency={latency} receipts={receipts}/>)}</div>;
  }
  ReactDOM.createRoot(document.getElementById('controls-root')).render(<Specimen/>);
})();
