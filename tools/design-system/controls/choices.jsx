(() => {
  const { Row, useCommand } = HomeCommandDemo;
  const layers = ['Inference graph','Lighting','Body','Labelled surfaces','Show virtual spotlights in 3D'];
  function ChoicesExample({ host }) {
    const { Choices } = HomeDS;
    const cmd = useCommand(host, { initial: '', rest: 'Not right?', sending: () => 'Saving…',
      done: v => v ? 'Noted' : 'Removed', fail: v => v ? 'Couldn’t save' : 'Couldn’t remove',
      restored: v => v ? 'Restored' : 'Removed', context: v => String(v || 'feedback').toLowerCase() });
    const { phase, value, previous, operation, busy } = host.state;
    const line = phase === 'confirmed' ? 'noted' : phase === 'failed' ? 'failed' :
      phase === 'restored' || phase === 'note' ? (cmd.value ? 'restored' : 'removed') : cmd.active ? 'saving' : 'question';
    const shared = { size: cmd.size };
    return <><div data-live>
      <Choices {...shared} value={cmd.value} line={line} busyOn={busy && ['send','withdraw'].includes(operation) ? value || previous : ''}
        undoBusy={cmd.active && operation === 'undo'} retryBusy={cmd.active && operation === 'retry'} lineBusy={busy}
        failWords={value ? "Couldn't save" : "Couldn't remove"} failedValue={value || previous}
        onValueChange={next => next ? cmd.send(next) : host.withdraw('',cmd.confirmed)}
        onUndo={host.undo} onRetry={host.retry} onHoldChange={on => host.pause('receipt',on)}/>
      {cmd.announces}</div>
      <div data-states className="ds-demo-states">
        <Row label="Feedback"><Choices {...shared}/></Row>
        <Row label="Standing dispute"><Choices {...shared} value="Not reading"/></Row>
        <Row label="Activity"><Choices {...shared} question="Activity" value="Reading"/></Row>
        <Row label="Saved"><Choices {...shared} value="Wrong lamp" line="noted"/></Row>
        <Row label="Saving"><Choices {...shared} value="Wrong lamp" line="saving" busyOn="Wrong lamp"/></Row>
        <Row label="Failure"><Choices {...shared} line="failed" failedValue="Wrong lamp"/></Row>
        <Row label="Offline"><Choices {...shared} line="offline" value="Wrong lamp"/></Row>
        <Row label="Chip states" column>{['hover','pressed','focus'].map(state =>
          <Choices key={state} {...shared} value="Wrong lamp" state={state} stateOn="Wrong lamp"/>)}</Row>
        <Row label="Receipt steps" column><Choices {...shared} value="Wrong lamp" line="noted" undoBusy lineBusy/>
          <Choices {...shared} line="failed" retryBusy lineBusy/><Choices {...shared} line="removed"/>
          <Choices {...shared} line="restored" value="Too dim"/></Row>
        <Row label="Layers" column>{layers.map((label,i) => <Choices key={label} {...shared} kind="checkbox" checked={i<2} label={label}/>)}</Row>
        <Row label="Home settings"><Choices {...shared} kind="select" label="Home"/></Row>
        <Row label="Checkbox states" column>{['hover','pressed','focus'].map(state => <Choices key={state} {...shared} kind="checkbox" label={state} state={state}/>)}
          <Choices {...shared} kind="checkbox" indeterminate surface="panel" label="Mixed layers"/>
          <Choices {...shared} kind="checkbox" disabled checked surface="raised" label="Layer unavailable"/></Row>
        <Row label="Select states"><Choices {...shared} kind="select" state="focus" label="Preview home"/>
          <Choices {...shared} kind="select" disabled label="Unavailable home"/></Row>
      </div></>;
  }
  window.HomeDSExamples.choices = ChoicesExample;
})();
