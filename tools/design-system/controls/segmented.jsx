(() => {
  const { Row, useCommand } = HomeCommandDemo;
  function SegmentedExample({ host }) {
    const { Segmented } = HomeDS;
    const cmd = useCommand(host, { initial: 'Desk', rest: '', silentDirectSend: true, sending: v => 'Aiming at ' + v.toLowerCase() + '…',
      done: v => v + ', confirmed', fail: v => 'Couldn’t aim at ' + v.toLowerCase(), restored: v => v + ', restored', context: v => 'aim 03 at ' + String(v || 'desk').toLowerCase() });
    const common = { size: cmd.size };
    return <><div data-live className="ds-demo-live"><Segmented {...common} options="Desk,Sofa,Table,Wall" value={cmd.value}
      ariaLabel="Aim 03 at" width="fill" onValueChange={cmd.send} sending={cmd.active && host.state.operation === 'send'}/>
      {cmd.feedback}{cmd.announces}</div>
      <div data-states className="ds-demo-states">
        <Row label="Fixtures"><Segmented {...common} value="Installed" ariaLabel="Fixtures"/></Row>
        <Row label="Scan corner"><Segmented {...common} value="Virtual" surface="glass" ariaLabel="Fixture view"/></Row>
        <Row label="Scan look"><Segmented {...common} options="Cloud,Photo,Mesh" value="Cloud" surface="menu" width="fill" ariaLabel="Scan look"/></Row>
        <Row label="Virtual values" column><Segmented {...common} role="virtual" options="Desk,Sofa,Table,Wall" value="Sofa" width="fill" ariaLabel="Virtual aim"/>
          <Segmented {...common} role="virtual" options="1,2,3,4,5,6" value="3" width="fill" ariaLabel="Zone"/></Row>
        <Row label="Camera picture"><Segmented {...common} options="Live,Analyzed" value="Analyzed" ariaLabel="Camera picture"/></Row>
        <Row label="States" column>{['hover','pressed','focus'].map(state => <Segmented key={state} {...common} value="Installed" state={state} ariaLabel={'Fixture ' + state}/>)}
          <Segmented {...common} value="Installed" disabled ariaLabel="Unavailable fixtures"/>
          <Segmented {...common} options={['Desk',{value:'Sofa',label:'Sofa',disabled:true},'Wall']} value="Desk" ariaLabel="Available aim"/>
          <Segmented {...common} ariaLabel="Unassigned fixtures"/>
          <Segmented {...common} value="Desk" options="Sofa,Desk" sending ariaLabel="Sending aim"/>
          <Segmented {...common} value="Sofa" options="Sofa,Desk" sending reducedMotion ariaLabel="Reduced motion while sending"/></Row>
      </div></>;
  }
  window.HomeDSExamples.segmented = SegmentedExample;
})();
