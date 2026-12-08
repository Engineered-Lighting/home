(function (DS) {
  const {useEffect,useId,useLayoutEffect,useRef,useState} = React;
  const zones = ['Front right','Front','Front left','Rear left','Rear','Rear right'];
  const families = [
    {value:'ring', label:'Ring', description:'six radial diffuse zones'},
    {value:'down', label:'Down', description:'fixed downward diffuse zone'},
    {value:'spot', label:'Spot', description:'aimable spotlight'}
  ];
  const targets = ['Sofa','Table','Desk','Floor'];
  const directions = ['Left','Right','Up','Down'];
  const isRadial = id => /^r[1-6]$/.test(id);
  const outputName = id => isRadial(id) ? 'Zone '+id.slice(1) : id==='down' ? 'Downlight' : 'Spotlight';
  const clamp = (value,min,max) => Math.min(Math.max(min,max),Math.max(min,value));
  const focus = node => node?.focus({preventScroll:true});

  // Arrow keys explore a group. Enter or Space chooses the focused button.
  function ChoiceGroup({label,items,value,onChoose,columns=1,className='',children}) {
    const group=useRef(null);
    const [cursor,setCursor]=useState(value);
    useEffect(()=>{setCursor(value);},[value]);
    function explore(event) {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const buttons=[...group.current.querySelectorAll('button:not(:disabled)')];
      const index=buttons.indexOf(event.target),count=buttons.length;
      if(index<0)return;
      const jump={ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns}[event.key];
      const next=event.key==='Home'?0:event.key==='End'?count-1:jump==null?null:(index+count+jump)%count;
      if(next==null)return;
      event.preventDefault();event.stopPropagation();setCursor(buttons[next].dataset.value);focus(buttons[next]);
    }
    const tabStop=items.find(v=>!v.disabled&&v.value===cursor)?.value??items.find(v=>!v.disabled)?.value;
    return <div className={className} ref={group} role="group" aria-label={label} onKeyDown={explore}
      onBlur={event=>{if(!group.current.contains(event.relatedTarget))setCursor(value);}}>
      {items.map(item=><button type="button" key={item.value} data-value={item.value} aria-label={item.description}
        disabled={item.disabled} aria-pressed={item.value===value} tabIndex={item.value===tabStop?0:-1}
        onClick={()=>{setCursor(item.value);onChoose(item.value);}}>{children?children(item):item.label}</button>)}
    </div>;
  }

  function FamilyChooser({model,onChange}) {
    return <ChoiceGroup label="Output family" value={isRadial(model.selected)?'ring':model.selected}
      className="ds-vf-families" items={families.map(f=>({...f,description:f.label+', '+f.description}))}
      onChoose={v=>{model.select(v==='ring'?model.lastRadial:v);onChange?.();}}/>;
  }

  function ValueSlider({model,field,size,compact=false,onEscape,onReceipt}) {
    const selected=model.selected,out=model.outputs[selected],live=useRef(model),edit=useRef(null);
    live.current=model;
    const restore = () => {
      if(!edit.current)return;
      const {token,controller}=edit.current;
      edit.current=null;controller.cancel(token);
    };
    useLayoutEffect(()=>()=>{if(edit.current){const {token,controller}=edit.current;edit.current=null;controller.cancel(token);}},[]);
    function begin() {
      if(!edit.current){
        const controller=live.current,token=controller.begin(selected,field,compact?'scan':'tray');
        if(token==null)return false;
        edit.current={controller,token,id:selected,from:out[field]};
      }
      return true;
    }
    function update(value) {
      if(!begin())return;
      const {controller,token,id}=edit.current;
      controller.preview(token,id,{[field]:value});
    }
    function commit(value) {
      if(!edit.current && !begin())return;
      const {controller,token,id}=edit.current;
      edit.current=null;controller.preview(token,id,{[field]:value});
      if(controller.commit(token))onReceipt?.(outputName(id)+(field==='kelvin'?' warmth '+value+' kelvin.':' brightness '+value+' percent.'));
    }
    const warmth=field==='kelvin';
    return <DS.Slider fill size={size} kind={warmth?'warmth':'level'} role={warmth?'neutral':'virtual'}
      label={warmth?'Warmth':'Brightness'} ariaLabel={outputName(selected)+(warmth?' warmth':' brightness')}
      min={warmth?out.minKelvin:0} max={warmth?out.maxKelvin:100} step={warmth?100:1}
      value={edit.current?.from??out[field]} interaction={{start:begin,cancel:restore,cancelKeysOnBlur:compact,onEscape}}
      onValueChange={update} onValueCommitted={commit}/>;
  }

  function registeredPlaces(scene,id,rememberedFloor) {
    const names=(scene?.aimPlaces?.(id,rememberedFloor)||[]).map(place=>place.name.toLowerCase());
    return targets.filter(target=>names.includes(target.toLowerCase()));
  }
  function currentAimName(scene,model,id) {
    const name=scene?.aimName?.(model.aimedTarget,id)||'';
    return targets.find(target=>target.toLowerCase()===name.toLowerCase())||'';
  }
  function TargetButtons({model,scene,id,onLand}) {
    const places=registeredPlaces(scene,id,model.lastFloorTarget);
    return <ChoiceGroup label="Spotlight target" className="ds-vf-targets" value={currentAimName(scene,model,id)}
      items={targets.map(label=>({label,value:label,description:'Aim at '+label,disabled:!places.includes(label)}))}
      onChoose={label=>{
        const aim=scene?.namedAim?.(label,id,model.lastFloorTarget);if(aim && model.landAim(aim,'tray'))onLand?.(label);
      }}/>;
  }
  function FloorControls({model,scene,id,onLand}) {
    const nudge=direction=>scene?.nudgeAim?.(direction.toLowerCase(),id,model.aimedTarget,model.lastFloorTarget);
    return <div className="ds-vf-nudges" role="group" aria-label="Move floor aim in 25 centimetre steps">
      {directions.map(direction=><button type="button" key={direction} data-direction={direction}
        disabled={!nudge(direction)}
        aria-label={'Move floor aim '+direction.toLowerCase()+' by 25 centimetres'}
        onClick={()=>{const next=nudge(direction);if(next&&model.landAim(next,'tray',direction))onLand();}}>
        {direction}</button>)}</div>;
  }

  function HistoryActions({model,id,onFocus,onReceipt}) {
    function step(redo,event) {
      const initiatingButton=event.currentTarget;
      let restoring=false;
      const landed=model[redo?'redo':'undo'](origin=>{
        const restore=DS.DenScanBus?.get().restoreFixtureEdit;
        if(restore){restoring=true;restore(id,origin);}
      });
      if(!landed)return;
      onReceipt?.(redo?'Edit restored.':'Edit undone.');
      if(!restoring)requestAnimationFrame(()=>{if(initiatingButton.disabled || !initiatingButton.isConnected)onFocus?.();});
    }
    return <><button type="button" disabled={!model.canUndo} onClick={e=>step(false,e)}>Undo</button>
      <button type="button" disabled={!model.canRedo} onClick={e=>step(true,e)}>Redo</button></>;
  }

  // The drawer and the world editor mount separately. Resolve the source
  // control after the receiving view has laid out its native inputs.
  function useHistoryFocus(request,host,selector,room=false) {
    useLayoutEffect(()=>{
      if(!request || !selector)return;
      let frame=0,attempts=0;
      function transfer(){
        const root=room?host.current?.closest('.apt-home-shell'):host.current;
        const node=root?.querySelector(selector);
        if(node?.getClientRects().length && getComputedStyle(node).visibility==='visible'){
          node.focus({preventScroll:true});
          if(document.activeElement===node){request.finish();return;}
        }
        if(++attempts<60)frame=requestAnimationFrame(transfer);
        else request.finish();
      }
      frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(transfer);});
      return ()=>cancelAnimationFrame(frame);
    },[request,host,selector,room]);
  }
  function DenVirtualFixtureDetail({fixtures,id,scene,headerInTray=false,historyFocus,active=true}) {
    const row=fixtures.byId(id),model=fixtures.custom?.(id),host=useRef(null);
    const [compact,setCompact]=useState(false),[expanded,setExpanded]=useState(false),[info,setInfo]=useState(false);
    const zoneSummary=useRef(null),infoButton=useRef(null),dismiss=useRef(null),infoId=useId();
    const [receipt,setReceipt]=useState(null);
    const notify=text=>setReceipt({text});
    const requested=active && historyFocus?.id===id && historyFocus.surface==='tray'?historyFocus:null;
    const field=requested?.field;
    const resetAtHome=field==='reset'&&!model?.canResetAim;
    const restoreTarget=field==='brightness'||field==='kelvin'?
      '.ds-slider[data-kind="'+(field==='kelvin'?'warmth':'level')+'"] input':
      field==='target'?'.ds-vf-targets [aria-pressed=true]':field==='reset'?
        (resetAtHome?'[data-virtual-fixture="'+CSS.escape(id)+'"] [data-den-scan-device]':'[data-virtual-reset]'):
      directions.includes(field)?'.ds-vf-nudges [data-direction="'+field+'"]':null;
    useHistoryFocus(requested,host,restoreTarget,resetAtHome);
    useLayoutEffect(()=>{
      setReceipt(null);setInfo(false);setExpanded(false);
      const body=host.current?.querySelector('[data-virtual-scroll]');
      if(body)body.scrollTop=0;
    },[active,id]);
    useEffect(()=>{
      if(!receipt || info)return;
      const timer=setTimeout(()=>setReceipt(null),8000);
      return ()=>clearTimeout(timer);
    },[receipt,info]);
    useLayoutEffect(()=>{
      const body=headerInTray?host.current?.querySelector('[data-virtual-scroll]'):host.current?.closest('.ds-den-panel');
      if(!body)return;
      const update=()=>setCompact(body.clientHeight<324);
      const observer=new ResizeObserver(update);observer.observe(body);update();return ()=>observer.disconnect();
    },[id,headerInTray]);
    useLayoutEffect(()=>{if(info)focus(dismiss.current);},[info]);
    if(!model || !row)return null;
    const selected=model.selected,index=isRadial(selected)?Number(selected.slice(1))-1:-1;
    const focusFamily=()=>focus(host.current?.querySelector('.ds-vf-families button[aria-pressed=true]'));
    const closeInfo=()=>{setInfo(false);focus(infoButton.current);};
    const closeZones=()=>{setExpanded(false);requestAnimationFrame(()=>focus(zoneSummary.current));};
    const selectedAim=currentAimName(scene,model,id);
    return <section className="ds-vf-detail" ref={host} key={id} data-virtual-detail="" data-header-in-tray={headerInTray||undefined} data-fixture-id={id}
      data-size={fixtures.size} role="group" aria-label={row.number+' '+row.name+' fixture controls'}
      onKeyDown={e=>{if(e.key==='Escape'&&(info||expanded)){e.stopPropagation();e.preventDefault();if(info)closeInfo();else closeZones();}}}>
      {!headerInTray && <header className="ds-vf-heading"><span>{row.number}</span><h2>{row.name}</h2></header>}
      <div className="ds-vf-scroll" data-virtual-scroll="">
      <section className="ds-vf-picker" aria-label="Fixture outputs">
        <FamilyChooser model={model} onChange={()=>{setExpanded(false);setReceipt(null);}}/>
        {index>=0 && compact && <button type="button" ref={zoneSummary} className="ds-vf-zone-summary" aria-expanded={expanded}
          onClick={()=>{setExpanded(!expanded);if(!expanded)requestAnimationFrame(()=>focus(host.current?.querySelector('.ds-vf-zones [aria-pressed=true]')));}}>
          <small>{String(index+1).padStart(2,'0')}</small>{zones[index]}<span>{expanded?'Cancel':'Change zone'}</span></button>}
        {index>=0 && (!compact||expanded) && <ChoiceGroup label="Radial zone" className="ds-vf-zones" value={selected}
          items={zones.map((position,i)=>({value:'r'+(i+1),label:position,description:'Zone '+(i+1)+', '+position+', '+model.outputs['r'+(i+1)].brightness+'% brightness'}))}
          columns={2} onChoose={value=>{model.select(value);setReceipt(null);if(compact)closeZones();}}>
          {item=><><small>{item.value.slice(1).padStart(2,'0')}</small><span>{item.label}</span></>}
        </ChoiceGroup>}
        {selected==='down' && <p className="ds-vf-description">Diffuse light beneath the fixture.</p>}
      </section>
      <section className="ds-vf-settings" aria-label={outputName(selected)}>
        {['brightness','kelvin'].map(field=><ValueSlider key={id+selected+field} model={model} field={field} size={fixtures.size} onReceipt={notify}/>)}
      </section>
      {index>=0 && <div className="ds-vf-method"><span>In the scan</span>
        <ChoiceGroup label="Radial editing gesture" className="ds-vf-methods" value={model.technique}
          items={[{value:'single',label:'Single zone'},{value:'sweep',label:'Sweep'}]} onChoose={model.setTechnique}/>
      </div>}
      <div className="ds-vf-appearance"><button type="button" aria-pressed={model.white} onClick={()=>model.setWhite(!model.white)}>White preview</button>
        <button type="button" role="switch" aria-checked={model.solo} aria-label="Solo this output" onClick={()=>model.setSolo(!model.solo)}>{model.solo?'Solo on':'Solo output'}</button></div>
      {selected==='spot' && <section className="ds-vf-aim" aria-label="Spotlight aim">
        <div className="ds-vf-aim-heading"><h3>Aim at</h3><button type="button" data-virtual-reset="" disabled={!model.canResetAim} onClick={()=>{if(model.resetAim('tray'))notify('Aim reset.');}}>Reset aim</button></div>
        <TargetButtons model={model} scene={scene} id={id} onLand={name=>notify('Spot aimed at the '+name.toLowerCase()+'.')}/>
        {selectedAim.toLowerCase()==='floor' && <div className="ds-vf-move"><span>Move 25 cm</span><FloorControls {...{model,scene,id}} onLand={()=>notify('Spot aimed at the floor.')}/></div>}
      </section>}
      </div>
      <footer className="ds-vf-foot"><button ref={infoButton} type="button" aria-label="Simulation details" aria-expanded={info} aria-controls={infoId}
        data-receipt={receipt?true:undefined} onClick={()=>setInfo(!info)}>{receipt?.text||'Simulation details'}</button>
        <HistoryActions model={model} id={id} onFocus={focusFamily} onReceipt={notify}/></footer>
      <span className="ds-visually-hidden" role="status">{receipt?.text}</span>
      {info && <div id={infoId} className="ds-vf-notes" role="region" aria-label="Simulation details">
        <h3>Simulation details</h3>
        <p>The ring has six room-facing zones. Down lights the area beneath the socket. Spot lands on a registered target.</p>
        <p>Model uses ice. White preview shows the simulated tint at each output’s warmth setting. Output and beam spread are illustrative.</p>
        <button type="button" ref={dismiss} onClick={closeInfo}>Close details</button>
      </div>}
    </section>;
  }

  function panelPosition(anchor,width,height) {
    // The camera reserves the projected full-reach envelope even when the six
    // rays are off. Selecting a value, family or target never moves the editor.
    return {
      x:Math.round(clamp(anchor.x-width/2,8,anchor.width-width-8)),
      y:Math.round(anchor.y-(anchor.gap??23)-height)
    };
  }

  function placeHistory(node,anchor,pos,panel) {
    const receipt=node.querySelector('[data-virtual-history]');
    if(!receipt)return;
    const pad=7,w=receipt.offsetWidth,h=receipt.offsetHeight,gap=4;
    const origin=node.offsetParent.getBoundingClientRect();
    const blocked=[{left:pos.x,top:pos.y,right:pos.x+panel.offsetWidth,bottom:pos.y+panel.offsetHeight}];
    // The history buttons can receive pointer events. Keep them out of every
    // ray's path, even before an Off ray is pulled to its full length.
    const hitRadius=parseFloat(getComputedStyle(node).getPropertyValue('--vf-hit'))/2;
    for(const tip of anchor.safeTips||[]){
      blocked.push({left:Math.min(tip.x,anchor.x)-hitRadius,right:Math.max(tip.x,anchor.x)+hitRadius,
        top:Math.min(tip.y,anchor.y)-hitRadius,bottom:Math.max(tip.y,anchor.y)+hitRadius});
    }
    const fixture=node.closest('[data-virtual-fixture]');
    const surfaces=[...(fixture?.querySelectorAll('.ds-virtual-hit,.ds-virtual-hub,.ds-virtual-target')||[]),
      ...(node.closest('.apt-home-shell')?.querySelectorAll('.den-place,.ds-den-controls-corner,.ds-scan-rail,.den-mode,.ds-scan-view')||[])];
    for(const part of surfaces){
      if(!part.getClientRects().length)continue;
      const rect=part.getBoundingClientRect();
      blocked.push({left:rect.left-origin.left-gap,right:rect.right-origin.left+gap,top:rect.top-origin.top-gap,bottom:rect.bottom-origin.top+gap});
    }
    const xs=[pos.x,pos.x+panel.offsetWidth-w,pos.x+panel.offsetWidth+gap,pos.x-w-gap,pad,anchor.width-w-pad];
    const ys=[pos.y+panel.offsetHeight+gap,pos.y-h-gap,pos.y,pad,anchor.height-h-pad];
    if(!receipt.hasAttribute('data-virtual-receipt')){
      xs.unshift(anchor.width-w-pad);ys.unshift(anchor.height-h-pad);
    }
    for(const edge of blocked){
      xs.push(edge.right,edge.left-w);
      ys.push(edge.bottom,edge.top-h);
    }
    for(const y0 of ys)for(const x0 of xs){
      const x=clamp(x0,pad,anchor.width-pad-w),y=clamp(y0,pad,anchor.height-pad-h);
      if(blocked.some(r=>x<r.right&&x+w>r.left&&y<r.bottom&&y+h>r.top))continue;
      receipt.style.left=Math.round(x-pos.x)+'px';receipt.style.top=Math.round(y-pos.y)+'px';return;
    }
  }

  function ScanChoiceStrip({id,label,items,selected,onChoose,onDismiss}) {
    const list=useRef(null),search=useRef({text:'',time:0});
    const [available,setAvailable]=useState({prev:false,next:false});
    function measure() {
      const el=list.current;
      const prev=el.scrollLeft>1, next=el.scrollLeft+el.clientWidth<el.scrollWidth-1;
      setAvailable(old=>old.prev===prev&&old.next===next?old:{prev,next});
    }
    function reveal(button) {
      if(!button)return;
      const el=list.current,clip=el.getBoundingClientRect(),rect=button.getBoundingClientRect();
      if(rect.left<clip.left)el.scrollLeft+=rect.left-clip.left;
      else if(rect.right>clip.right)el.scrollLeft+=rect.right-clip.right;
    }
    useLayoutEffect(()=>{
      const el=list.current;
      const button=el.querySelector('[aria-selected=true]:enabled')||el.querySelector('button:enabled');
      focus(button);reveal(button);
      const observer=new ResizeObserver(measure);observer.observe(el);measure();
      return ()=>observer.disconnect();
    },[]);
    function keys(event) {
      if(event.altKey||event.metaKey||event.ctrlKey)return;
      if(event.key==='Tab')return;
      const options=[...list.current.querySelectorAll('button:enabled')];
      const index=options.indexOf(event.target);
      const delta={ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1}[event.key];
      let next=delta!=null?options[clamp(index+delta,0,options.length-1)]:
        event.key==='Home'?options[0]:event.key==='End'?options.at(-1):null;
      if(!next&&event.key.length===1&&event.key!==' '){
        const now=performance.now(),char=event.key.toLowerCase(),previous=search.current;
        let text=now-previous.time>650?char:previous.text+char;
        search.current={text,time:now};
        if([...text].every(letter=>letter===char))text=char;
        const start=Math.max(0,index+(text.length===1?1:0));
        const ordered=[...options.slice(start),...options.slice(0,start)];
        next=ordered.find(option=>option.dataset.search.startsWith(text)||option.innerText.toLowerCase().startsWith(text));
      }
      if(next){event.preventDefault();event.stopPropagation();focus(next);reveal(next);}
    }
    function page(step) {
      const el=list.current;
      el.scrollLeft+=step*el.clientWidth;
      measure();
    }
    return <div className="ds-vf-choices" onBlur={event=>{
      if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget)&&
        !event.relatedTarget.matches('[data-op=tool]'))onDismiss();
    }}>
      <button type="button" tabIndex={-1} aria-label="Previous choices" aria-disabled={!available.prev}
        onPointerDown={e=>e.preventDefault()} onClick={()=>page(-1)}>Prev</button>
      <div ref={list} id={id} role="listbox" aria-label={label} aria-orientation="horizontal" onKeyDown={keys}
        onScroll={measure} onFocus={e=>reveal(e.target)}>
        {items.map(item=><button type="button" role="option" tabIndex={-1} key={item.value} data-option={item.value}
          aria-selected={selected===item.value} disabled={item.disabled} data-search={item.label.toLowerCase()}
          onClick={()=>onChoose(item.value)}>{item.number&&<>{item.number} </>}{item.label}</button>)}
      </div>
      <button type="button" tabIndex={-1} aria-label="Next choices" aria-disabled={!available.next}
        onPointerDown={e=>e.preventDefault()} onClick={()=>page(1)}>Next</button>
    </div>;
  }

  function DenVirtualScanControls({fixtures,id,anchor,onDone,scene,historyFocus}) {
    const model=fixtures.custom?.(id),row=fixtures.byId(id);
    const root=useRef(null),returnTo=useRef(null),pendingFocus=useRef(null),choicesId=useId();
    const [open,setOpen]=useState(''),[notice,setNotice]=useState(false),[pause,setPause]=useState(false);
    const receiptVisible=notice&&(model?.canUndo||model?.canRedo);
    const hasHistory=model?.canUndo||model?.canRedo;
    const requested=historyFocus?.id===id && historyFocus.surface==='scan'?historyFocus:null;
    const restoredField=['brightness','kelvin'].includes(requested?.field)?requested.field:'';
    useLayoutEffect(()=>{
      if(!requested)return;
      pendingFocus.current=null;returnTo.current=restoredField;setOpen(restoredField);
    },[requested,restoredField]);
    const fixtureRoot=useRef(null);
    useLayoutEffect(()=>{fixtureRoot.current=root.current?.closest('[data-virtual-fixture]');});
    useHistoryFocus(requested,fixtureRoot,open===restoredField ?
      (restoredField?'[data-virtual-panel] input[type=range]':requested?.field==='beam'?'.ds-virtual-target':'[data-den-scan-device]'):null);
    const history=fixtures.history(id),lastEdit=history.undo.at(-1),lastRedo=history.redo.at(-1);
    const priorHistory=useRef({lastEdit,lastRedo});
    const [noticeKey,bumpNotice]=useState(0);
    useLayoutEffect(()=>{
      const selector=pendingFocus.current,host=root.current;
      if(!selector||!host)return;
      // The native range exists before Base UI finishes positioning its
      // thumb. It only accepts focus once the measuring phase is complete.
      let frame=0;
      function transfer() {
        const next=host.querySelector(selector);
        if(document.activeElement!==document.body&&!host.contains(document.activeElement)){
          pendingFocus.current=null;return;
        }
        focus(next);
        if(next&&document.activeElement===next)pendingFocus.current=null;
        else frame=requestAnimationFrame(transfer);
      }
      transfer();
      return ()=>cancelAnimationFrame(frame);
    },[open,id]);
    useEffect(()=>{
      if(priorHistory.current.lastEdit===lastEdit && priorHistory.current.lastRedo===lastRedo)return;
      priorHistory.current={lastEdit,lastRedo};setNotice(true);bumpNotice(n=>n+1);
    },[lastEdit,lastRedo]);
    const noticeFocus=useRef(false),noticeHover=useRef(false);
    useEffect(()=>{
      if(!notice||pause)return;
      const timer=setTimeout(()=>setNotice(false),5000);return ()=>clearTimeout(timer);
    },[notice,noticeKey,pause]);
    useLayoutEffect(()=>{
      const node=root.current;
      if(!node || !anchor || !(anchor.width>0) || !(anchor.height>0))return;
      const box=node.querySelector('[data-virtual-panel]');
      function place(){
        if(!box.offsetWidth||!box.offsetHeight||getComputedStyle(node).position!=='absolute')return;
        const pos=panelPosition(anchor,box.offsetWidth,box.offsetHeight);
        node.style.transform='translate('+pos.x+'px,'+pos.y+'px)';
        node.dataset.placed='';
        placeHistory(node,anchor,pos,box);
      }
      place();
      // The room projects its six handles in its animation frame after a commit.
      const receipt=node.querySelector('[data-virtual-history]');
      const projected=receipt?requestAnimationFrame(place):null;
      const resize=new ResizeObserver(place);resize.observe(box);if(receipt)resize.observe(receipt);
      return ()=>{resize.disconnect();if(projected!==null)cancelAnimationFrame(projected);};
    },[anchor,id,receiptVisible,noticeKey,hasHistory]);
    if(!model || !row || !anchor)return null;
    const selected=model.selected,radial=isRadial(selected),out=model.outputs[selected];
    const scalar=open==='brightness'||open==='kelvin';
    const aim=currentAimName(scene,model,id);
    const place=radial?zones[Number(selected.slice(1))-1]:aim||'Aim';
    const availablePlaces=radial?[]:registeredPlaces(scene,id,model.lastFloorTarget);
    const choices=radial?[...zones.map((label,index)=>({label,value:'r'+(index+1),number:index+1})),
      {label:model.technique==='sweep'?'Single zone':'Sweep zones',value:'technique'}]:
      targets.map(label=>({label,value:label,disabled:!availablePlaces.includes(label)}));
    function collapse() {
      const trigger=returnTo.current;
      pendingFocus.current='[data-op="'+trigger+'"]';setOpen('');
    }
    function expand(key,trigger=key) {
      returnTo.current=trigger;
      pendingFocus.current=key==='choices'?null:'input[type=range]';
      setOpen(key);
    }
    function choose(value) {
      if(value==='technique')model.setTechnique(model.technique==='sweep'?'single':'sweep');
      else if(radial)model.select(value);
      else {
        const landing=scene?.namedAim?.(value,id,model.lastFloorTarget);
        if(landing)model.landAim(landing,'scan');
      }
      collapse();
    }
    function keys(event) {
      if(event.key==='Escape'){
        event.preventDefault();event.stopPropagation();
        if(open)collapse();else onDone?.();
      }else if(scalar && event.key==='Enter' && event.target.matches('input[type=range]')){
        event.preventDefault();event.stopPropagation();collapse();
      }
    }
    const stopEvent=e=>e.stopPropagation();
    return <div className="ds-vf-float" ref={root} style={{visibility:'var(--vf-placement,hidden)'}}
      data-fixture-id={id} data-size={fixtures.size} data-aim-ignore="true"
      onPointerDown={stopEvent} onPointerUp={stopEvent} onClick={stopEvent} onDoubleClick={stopEvent} onWheel={stopEvent}
      onKeyDown={keys}>
      <div className="ds-vf-panel" data-virtual-panel="" data-aim-ignore="true" data-apt-input-owner="fixture-controls"
        role="dialog" aria-modal="false" aria-label={'Socket '+row.number+' '+row.name+', in-room controls'}>
        <div className="ds-vf-family-line">
          <span className="ds-vf-socket" aria-label={'Socket '+row.number}>{row.number}</span>
          <FamilyChooser model={model} onChange={()=>{pendingFocus.current=null;setOpen('');}}/>
          {scalar?<button type="button" className="ds-vf-done" onClick={collapse}>Done</button>:
            selected!=='down' && <button type="button" data-op="tool" role="combobox" aria-haspopup="listbox"
              aria-controls={open==='choices'?choicesId:undefined} aria-expanded={open==='choices'}
              aria-label={(radial?'Change zone, '+outputName(selected):'Change spot target')+', '+place}
              onKeyDown={e=>{if(['ArrowDown','ArrowUp'].includes(e.key)){e.stopPropagation();e.preventDefault();expand('choices','tool');}}}
              onClick={()=>open==='choices'?collapse():expand('choices','tool')}>{place}</button>}
        </div>
        <div className="ds-vf-lower">
          {open==='choices' && selected!=='down'?<ScanChoiceStrip id={choicesId} label={radial?'Perimeter zones':'Spot landing surfaces'}
            selected={radial?selected:aim} items={choices} onChoose={choose}
            onDismiss={()=>setOpen(current=>current==='choices'?'':current)}/>:
            scalar?<div className="ds-vf-rail"><ValueSlider key={id+selected+open} model={model} field={open} size={fixtures.size}
              compact onEscape={collapse}/>{open==='kelvin' && <button type="button" className="ds-vf-white"
                aria-pressed={model.white} onClick={()=>model.setWhite(!model.white)}>White preview</button>}</div>:
            <div className="ds-vf-summary" role="group" aria-label="Selected output controls">
              {['brightness','kelvin'].map(field=>{
                const isWarm=field==='kelvin',value=isWarm?out.kelvin+'\u00a0K':out.brightness?out.brightness+'%':'Off';
                return <button key={field} type="button" data-op={field} aria-expanded="false"
                  data-off={!isWarm&&!out.brightness||undefined}
                  aria-label={'Adjust '+outputName(selected)+(isWarm?' warmth, '+out.kelvin+' K':' brightness, '+value)}
                  onClick={()=>expand(field)}>{isWarm?'Warmth':'Brightness'} <strong>{value}</strong></button>;
              })}
            </div>}
        </div>
      </div>
      {hasHistory && <div className="ds-vf-receipt" data-virtual-history="" data-virtual-receipt={receiptVisible?'':undefined} data-apt-input-owner="fixture-controls" aria-label="Local fixture history"
        onPointerEnter={()=>{noticeHover.current=true;setPause(true);}} onPointerLeave={()=>{noticeHover.current=false;setPause(noticeFocus.current);}}
        onFocus={()=>{noticeFocus.current=true;setPause(true);}} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget)){noticeFocus.current=false;setPause(noticeHover.current);}}}>
        <HistoryActions model={model} id={id} onFocus={()=>focus(root.current?.querySelector('input[type=range],.ds-vf-families [aria-pressed=true]'))}/>
      </div>}
    </div>;
  }
  Object.assign(DS,{DenVirtualScanControls,DenVirtualFixtureDetail});
})(window.HomeDS);
