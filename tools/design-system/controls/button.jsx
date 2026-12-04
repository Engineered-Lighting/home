(() => {
  const { Row, useCommand } = HomeCommandDemo;
  function ButtonExample({ host }) {
    const { Button, Status } = HomeDS;
    const { Menu } = window.BaseUI;
    const cmd = useCommand(host, { initial: 'Mixed', rest: '', silentDirectSend: true, sending: v => 'Sending ' + v + '…',
      done: value => value + ', confirmed', fail: value => 'Couldn’t send ' + value.toLowerCase(),
      restored: value => String(value || '').startsWith('Already ') ? value : 'Restored', context: value => String(value || 'All on').toLowerCase() });
    const { size } = cmd;
    const [expanded, setExpanded] = React.useState(false);
    const [virtual, setVirtual] = React.useState(false);
    const shared = { layout: size };
    return <><div data-live className="ds-demo-live"><div>{['All on','All off'].map(label =>
      <Button key={label} {...shared} label={label} busy={cmd.active && (host.state.operation === 'undo' ? host.state.previous : host.state.value) === label}
        busyIndicator={host.state.operation === 'send' && host.state.busy}
        onPress={event => {
          if (!cmd.active && cmd.confirmed === label) host.note(label === 'All on' ? 'Already on' : 'Already off');
          else cmd.send(label,event.currentTarget);
        }}/>)}</div>{cmd.feedback}{cmd.announces}</div>
      <div data-states className="ds-demo-states">
        <Row label="Button kinds">{['primary','secondary','red','ghost','link'].map((kind,i) =>
          <Button key={kind} {...shared} kind={kind} label={['Send','All on','Try again','Cancel','Why'][i]}/>)}</Row>
        <Row label="Glass corner"><Button {...shared} surface="glass" icon="sidebar" iconOnly label="Controls"/>
          <Menu.Root open={expanded} onOpenChange={setExpanded}><Button {...shared} surface="glass" label="Victoria" meta="Den" chevron="down" haspopup="menu"
            expanded={expanded} render={<Menu.Trigger/>}/>
            <Menu.Portal><Menu.Positioner className="ds-choice-positioner" sideOffset={8}><Menu.Popup className="ds-choice-menu" data-size={size}>
              {['Victoria','Echo Park'].map(place => <Menu.Item className="ds-choice-item" key={place}>{place}</Menu.Item>)}
            </Menu.Popup></Menu.Positioner></Menu.Portal></Menu.Root></Row>
        <Row label="Button states">{['live','hover','pressed','focus'].map(look =>
          <Button {...shared} key={look} look={look} label="All on"/>)}<Button {...shared} pressed label="Follow"/>
          <Button {...shared} label="Unavailable" disabled/><Button {...shared} kind="primary" label="Send message" iconOnly icon="send" disabled focusableWhenDisabled/></Row>
        <Row label="Virtual model and copy"><Button {...shared} role="virtual" label="Virtual aim" pressed={virtual} onPress={() => setVirtual(!virtual)}/>
          <Button {...shared} kind="ghost" behavior="copy" iconOnly label="Copy entity id" onPress={() => Promise.resolve()}/>
          <Button {...shared} kind="ghost" icon="close" iconOnly hang="end" label="Close controls" shortcut="Escape"/></Row>
        <Row label="Inline actions"><Button {...shared} kind="ghost" size="inline" label="Undo"/><Button {...shared} kind="red" size="inline" label="Try again"/>
          <Button {...shared} kind="link" chevron="left" label="Back" href="#button"/></Row>
        <Row label="Sending"><Button {...shared} label="All on" busy/><Button {...shared} kind="red" label="Try again" busy/></Row>
        <Row label="Group outcomes" column>
          <Status size={size} glyph="check" tone="you" text="3 of 4 on · Confirmed 10:41" action="undo" actionAria="Undo 3 changed lights" onAction={() => cmd.send('All off')}/>
          <Status size={size} glyph="alert" tone="wrong" text="Couldn’t turn rear left on" action="retry" actionAria="Try again: turn rear left on" onAction={() => cmd.send('Rear left on')}/>
          <Status size={size} glyph="offline" tone="wrong" text="Rear left offline since 10:12"/>
          <Status size={size} text="Already on"/>
        </Row>
        <Row label="Link row"><Button {...shared} kind="link" size="row" corners="bottom" label="Den camera" meta="Seated on the sofa · 4 s ago" href="#button"/></Row>
      </div></>;
  }
  window.HomeDSExamples.button = ButtonExample;
})();
