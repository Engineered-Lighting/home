// The fixture row owns the exit of its prior words. Actions and descriptions
// retire immediately; the prior ink has the remaining fade.quick to disappear.
window.PowerRangeStatus = function PowerRangeStatus(props) {
  const previous = React.useRef(null);
  const wrapper = React.useRef(null);
  const [retired,setRetired] = React.useState(null);
  React.useLayoutEffect(() => {
    if (props.text) {
      previous.current = props;
      setRetired(null);
      return;
    }
    if (!previous.current) return;
    setRetired(previous.current);
    previous.current = null;
    const duration = getComputedStyle(wrapper.current).getPropertyValue('--ds-motion-fade-quick-duration').trim();
    const timer = setTimeout(() => setRetired(null),parseFloat(duration)*(duration.endsWith('ms')?1:1000));
    return () => clearTimeout(timer);
  }, [props.text]);
  const content = props.text ? props : retired ? {...retired,action:'none',lineId:undefined,onHold:undefined} : null;
  return <div ref={wrapper} className="ds-power-range-status" data-open={Boolean(props.text)} aria-hidden={props.text ? undefined : 'true'}>
    {content && <HomeDS.Status {...content}/>}
  </div>;
};
