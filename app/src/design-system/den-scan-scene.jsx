(() => {
  const DS=window.HomeDS, {useEffect,useRef,useState}=React;
  // A single local feedback line per modeled fixture shares the fixture label's
  // measured placement. History itself belongs to the fenced renderer owner.
  function modelFeedback() {
    let lines=new Map(),owner=null,cancelPreview=null;
    const listeners=new Set(),clocks=new Map();
    const emit=()=>{for(const f of listeners)f();};
    const clear=id=>{
      clearTimeout(clocks.get(id)?.timer);clocks.delete(id);
      if(lines.has(id)){lines=new Map(lines);lines.delete(id);emit();}
    };
    const schedule=(id,c)=>{
      clearTimeout(c.timer);
      if(c.reasons.size || document.hidden)return;
      c.start=performance.now();c.timer=setTimeout(()=>clear(id),Math.max(0,c.left));
    };
    const hold=(id,reason,active)=>{
      const c=clocks.get(id);if(!c)return;
      const was=c.reasons.size>0;
      if(active)c.reasons.add(reason);else c.reasons.delete(reason);
      if(!was && c.reasons.size){clearTimeout(c.timer);c.left-=performance.now()-c.start;}
      if(was && !c.reasons.size)schedule(id,c);
    };
    const write=(id,text,ms=0,action)=>{
      clearTimeout(clocks.get(id)?.timer);clocks.delete(id);
      lines=new Map(lines).set(id,{text,tone:'virtual',action});emit();
      if(ms){const c={left:ms,start:performance.now(),reasons:new Set(document.hidden?['hidden']:[])};
        clocks.set(id,c);schedule(id,c);}
    };
    return {get:()=>lines,subscribe:fn=>{listeners.add(fn);return ()=>listeners.delete(fn);},
      preview:(id,text)=>write(id,text),receipt:(id,text)=>write(id,text,8000,'undo'),
      restored:(id,text)=>write(id,text,4000),clear,hold,
      history:(id,direction)=>owner?.(direction,id),
      onCancel:fn=>{cancelPreview=fn;return ()=>{if(cancelPreview===fn)cancelPreview=null;};},
      cancel:()=>cancelPreview?.() || false,
      attach(fn){owner=fn;const visibility=()=>{for(const id of clocks.keys())hold(id,'hidden',document.hidden);};
        document.addEventListener('visibilitychange',visibility);
        return ()=>{document.removeEventListener('visibilitychange',visibility);owner=null;for(const id of [...lines.keys()])clear(id);};}
    };
  }
  const feedback=DS.denScanModelFeedback=modelFeedback();
  // Resolve every place against the same collision proxy used by a pointer;
  // saved names alone cannot create a target on a missing surface.
  function scanAimPlaces(engine,descriptor,presentation) {
    const bounds=engine.scanBounds?.();if(!bounds)return [];
    const [min,max]=[bounds.min,bounds.max],last=descriptor.target;
    const floor=last?.point && last.normal[2]>.75 && Math.abs(last.point[2]-min[2])<.12?last.point:
      [(min[0]+max[0])/2,(min[1]+max[1])/2,min[2]];
    const records=window.HomeDenLabelsView?.registeredLabels(engine)||[];
    const defs=[['Sofa',/\bsofa\b/i,'seat'],['Table',/\btable\b/i,'table'],['Desk',/\bdesk\b/i,'table']];
    const places=defs.flatMap(([name,re,kind])=>{
      const l=records.find(n=>n.kind===kind && re.test(n.name));if(!l)return [];
      const c=l.box.centre_m,s=l.box.size_m;return [{name,at:[c[0],c[1],c[2]+s[2]/2],tolerance:Math.max(.16,s[2]/2)}];
    });
    places.push({name:'Floor',at:floor,tolerance:.16});
    const limits=engine.overlay.virtualFixturesReadback().fixtures.find(f=>f.fixture_id===descriptor.fixture_id)?.limits;
    return places.flatMap(({name,at,tolerance})=>{
      const h=engine.beamPath([at[0],at[1],at[2]+tolerance],[at[0],at[1],at[2]-tolerance])?.hit;
      if(!h || h.normal_m[2]<.65)return [];
      const hit={point:h.point_m,normal:h.normal_m,kind:'registered_mesh',surfaceName:name};
      const model=presentation?.describeDirectAim(descriptor,limits,hit);
      return model?.valid?[{name,hit,model}]:[];
    });
  }
  function useModelKeys({engine,presentation,scan,onModelHistory,onModelChannels,onModelAim,say}) {
    const handlers=useRef(null),zone=useRef(4);
    handlers.current={onModelHistory,onModelChannels,onModelAim};
    useEffect(()=>feedback.attach((...args)=>handlers.current.onModelHistory(...args)),[engine]);
    useEffect(()=>{
      if(!scan.active || scan.mode!=='virtual' || !presentation)return;
      let pending=null;
      const consume=e=>{e.preventDefault();e.stopImmediatePropagation();};
      const cancel=()=>{
        if(!pending)return false;const {id}=pending;pending=null;presentation.clearDirectAim();
        feedback.clear(id);say('Cancelled. The modeled setting stays unchanged.');
        return true;
      };
      const keys=e=>{
        const parent=e.target.closest?.('.ds-scan-fixture[data-mode=virtual]');
        if(!parent || !e.target.matches('[data-den-scan-device]'))return;
        const id=parent.dataset.scanId,state=DS.DenScanBus.get(),row=state.fixtures?.byId(id);
        if(!row?.available || state.selectedId!==id || !['02','03'].includes(row.number))return;
        if(e.key==='Escape' && pending){consume(e);cancel();return;}
        if((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='z'){
          consume(e);cancel();feedback.history(id,e.shiftKey?'redo':'undo');return;
        }
        if(e.metaKey||e.ctrlKey||e.altKey || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;
        consume(e);const d=engine.overlay.virtualFixtureInteractionDescriptor(id);
        if(!d || d.physical_commands!==false)return;
        const horizontal=e.key==='ArrowLeft'||e.key==='ArrowRight',sign=e.key==='ArrowUp'||e.key==='ArrowRight'?1:-1;
        if(e.repeat && horizontal && !e.shiftKey)return;
        if(row.number==='02' && horizontal){
          cancel();zone.current=(zone.current-1+sign+6)%6+1;
          const z=d.state.radials.find(n=>n.number===zone.current),value=Math.round(100*(z.on?z.brightness:0));
          feedback.restored(id,'Zone '+z.number+' · '+value+'%');say('Zone '+z.number+' of 6, '+value+' percent.');return;
        }
        if(pending && pending.key!==(e.shiftKey?'Shift':e.key))return;
        if(row.number==='03' && (horizontal || e.shiftKey)) {
          const choices=scanAimPlaces(engine,d,presentation);
          let picked;
          if(e.shiftKey) {
            const from=pending?.hit?.point || d.target?.point || choices.find(p=>p.name==='Floor')?.hit.point;
            if(from){
              const v=engine.camera.position.clone(),root=engine.apartmentRoot,pick=engine.picking;
              const world=p=>root.localToWorld(v.clone().fromArray(p));
              const p=pick.projectToScreen(world(from)),px=pick.projectToScreen(world([from[0]+.01,from[1],from[2]])),py=pick.projectToScreen(world([from[0],from[1]+.01,from[2]]));
              const a=px.x-p.x,b=py.x-p.x,c=px.y-p.y,f=py.y-p.y,det=a*f-b*c;
              const u=horizontal?sign:0,w=horizontal?0:-sign;
              const dx=(f*u-b*w)/det,dy=(a*w-c*u)/det,k=.25/Math.hypot(dx,dy);
              if(Number.isFinite(k)){
                const bounds=engine.scanBounds(),x=from[0]+dx*k,y=from[1]+dy*k;
                const h=engine.beamPath([x,y,bounds.min[2]+.16],[x,y,bounds.min[2]-.16])?.hit;
                if(h?.normal_m[2]>.65){const hit={point:h.point_m,normal:h.normal_m,kind:'registered_mesh',surfaceName:'Floor'};
                  const limits=engine.overlay.virtualFixturesReadback().fixtures.find(f=>f.fixture_id===id)?.limits;
                  const model=presentation.describeDirectAim(d,limits,hit);
                  if(model?.valid)picked={name:'Floor',hit,model};}
              }
            }
          } else if(choices.length){
            const i=choices.findIndex(p=>d.target && Math.hypot(...p.hit.point.map((v,k)=>v-d.target.point[k]))<.04);
            picked=choices[(i<0?(sign>0?0:choices.length-1):(i+sign+choices.length)%choices.length)];
          }
          if(!picked){cancel();feedback.restored(id,'Aim surface unavailable');say('Aim surface unavailable.');return;}
          const world=engine.apartmentRoot.localToWorld(engine.camera.position.clone().fromArray(picked.hit.point));
          const p=engine.picking.projectToScreen(world),r=engine.renderer.domElement.getBoundingClientRect();
          presentation.previewDirectAim(d,picked.model,r.left+p.x,r.top+p.y);
          pending={id,key:e.shiftKey?'Shift':e.key,d,hit:picked.hit,name:picked.name};
          feedback.preview(id,picked.name+' · '+picked.model.metrics);return;
        }
        const radial=row.number==='02',channel=radial?d.state.radials.find(z=>z.number===zone.current):d.state.spotlight;
        if(!channel)return;
        const old=Math.round((channel.on?channel.brightness:0)*100),value=Math.min(100,Math.max(0,(pending?.value??old)+5*sign));
        const word=radial?'Zone '+zone.current:'Spot';
        pending={id,key:e.key,value,patch:radial?{radials:[{number:zone.current,on:value>0,brightness:value/100}]}:
          {spotlight:{on:value>0,brightness:value/100}}};
        feedback.preview(id,word+' '+old+' → '+value+'%');
      };
      const keyUp=e=>{
        if(!pending || e.key!==pending.key)return;
        if(document.activeElement!==e.target || !e.target.closest?.('[data-scan-id]') ||
            DS.DenScanBus.get().selectedId!==pending.id){cancel();return;}
        consume(e);const g=pending;pending=null;presentation.clearDirectAim();feedback.clear(g.id);
        if(g.hit)handlers.current.onModelAim({fixture_id:g.id,before:g.d,target:g.hit});
        else handlers.current.onModelChannels(g.id,g.patch);
      };
      const hidden=()=>{if(document.hidden)cancel();};
      const events=[['keydown',keys],['keyup',keyUp],['pointerdown',cancel],['blur',cancel],['focusout',cancel]];
      const unbind=feedback.onCancel(cancel);
      for(const [name,fn] of events)window.addEventListener(name,fn,true);
      document.addEventListener('visibilitychange',hidden);
      return ()=>{unbind();cancel();for(const [name,fn] of events)window.removeEventListener(name,fn,true);document.removeEventListener('visibilitychange',hidden);};
    },[engine,presentation,scan.active,scan.mode,scan.selectedId,scan.open,scan.page?.kind]);
  }
  const types=[
    {id:'l-den-inovelli-vzm32-sn-door-plate',kind:'switch',name:'Inovelli switch'},
    {id:'l-den-everything-presence-pro',kind:'pro',name:'Presence Pro'},
    {id:'l-oak-d-pro-optical-origin',kind:'lens',name:'OAK-D Pro'},
  ];
  function sceneMarks(engine) {
    const labels=window.HomeDenLabelsView?.registeredLabels?.(engine) || [];
    return types.flatMap(type=>{
      const label=labels.find(row=>row.id===type.id);
      if (!label || type.kind==='pro' && (label.made_by!=='owner' || label.kind!=='other')) return [];
      return [{...type,box:label.box}];
    });
  }
  function markPath(mark,project) {
    const {centre_m:c,size_m:s,yaw_deg:yaw}=mark.box;
    const base=project(c);
    if (!base?.visible) return null;
    if (mark.kind==='lens') return {base,path:'M-5 0a5 5 0 1 0 10 0a5 5 0 1 0 -10 0',facing:''};
    const rad=yaw*Math.PI/180, cos=Math.cos(rad),sin=Math.sin(rad);
    const local=(x,y,z)=>project([c[0]+cos*x-sin*y,c[1]+sin*x+cos*y,c[2]+z]);
    const corners=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,z])=>local(x*s[0]/2,s[1]/2,z*s[2]/2));
    if(corners.some(p=>!p?.visible)) return null;
    const xy=p=>(p.x-base.x).toFixed(2)+' '+(p.y-base.y).toFixed(2);
    const path='M'+corners.map(xy).join('L')+'Z';
    let facing='';
    if(mark.kind==='pro') {
      const tip=local(0,s[1]/2+.3,0),edge=local(0,s[1]/2,0);
      if(tip?.visible && edge?.visible) {
        const dx=tip.x-edge.x,dy=tip.y-edge.y,length=Math.hypot(dx,dy);
        if(length>0.1) {
          const x=dx/length,y=dy/length;
          const point={x:edge.x+x*Math.max(16,length),y:edge.y+y*Math.max(16,length)};
          facing='M'+xy({x:edge.x+x*4,y:edge.y+y*4})+'L'+xy(point)+'M'+
            xy({x:point.x-x*4-y*3.5,y:point.y-y*4+x*3.5})+'L'+xy(point)+'L'+
            xy({x:point.x-x*4+y*3.5,y:point.y-y*4-x*3.5});
        }
      }
    }
    return {base,path,facing};
  }
  function DenScanScene({engine,presentation,headRef,onSensorLabels,onSelectModel,onClearModel,setAimMode,onModelHistory,onModelChannels,onModelAim}) {
    const bus=DS.DenScanBus;
    const scan=React.useSyncExternalStore(bus.subscribe,bus.get);
    const [marks,setMarks]=useState([]), [hover,setHover]=useState(null),[pulse,setPulse]=useState(null);
    const [line,setLine]=useState(''),[spoken,say]=useState('');
    useModelKeys({engine,presentation,scan,onModelHistory,onModelChannels,onModelAim,say});
    const box=useRef(null),stem=useRef(null),buttons=useRef(new Map()),saved=useRef('');
    const hold=useRef(null),touch=useRef(null),once=useRef(false),end=useRef(null),lensPress=useRef(null);
    const [sequence,restart]=useState(0);
    function stopPulse() {
      clearTimeout(hold.current);clearTimeout(end.current);setPulse(null);
    }
    function run(mark,single) {
      clearTimeout(hold.current);clearTimeout(end.current);once.current=single;
      setPulse(mark.id);restart(v=>v+1);
      if (single) end.current=setTimeout(()=>{setPulse(null);setHover(null);},4750);
    }
    useEffect(()=>{
      if(!scan.active || !engine || engine.siteId!=='victoria') return;
      const update=()=>{
        const next=sceneMarks(engine), key=JSON.stringify(next);
        if(key!==saved.current){saved.current=key;setMarks(next);onSensorLabels(next.filter(mark=>mark.kind!=='lens'));}
      };
      update();
      const timer=setInterval(update,500);
      return ()=>{clearInterval(timer);saved.current='';setMarks([]);onSensorLabels([]);};
    },[engine,scan.active,onSensorLabels]);
    useEffect(()=>{
      return presentation?.subscribeProjection?.(frame=>{
        const measured=headRef?.current;
        if(stem.current) {
          const current=bus.get(), head=frame && measured?.engine===engine && current.view.graph && current.view.body &&
            frame.project(measured.point);
          const card=head?.visible && document.querySelector('.ds-scan-card[data-role=perception]')?.getBoundingClientRect();
          let d='';
          if(card?.width && card.height && box.current) {
            const stage=box.current.getBoundingClientRect(),hx=head.x+stage.left,hy=head.y+stage.top;
            const top=document.elementFromPoint(hx,hy);
            if(top===engine.renderer.domElement || top?.closest('.den-scene-marks'))
              d='M'+head.x+' '+head.y+'L'+(card.left+card.width/2-stage.left)+' '+(card.bottom-stage.top);
          }
          stem.current.setAttribute('d',d);
        }
        for (const mark of marks) {
          const el=buttons.current.get(mark.id);
          if(!el) continue;
          const glyph=frame && markPath(mark,frame.project);
          el.hidden=!glyph || glyph.base.x<frame.bounds.left || glyph.base.x>frame.bounds.right ||
            glyph.base.y<frame.bounds.top || glyph.base.y>frame.bounds.bottom;
          if(el.hidden) continue;
          el.style.left=glyph.base.x+'px'; el.style.top=glyph.base.y+'px';
          const part=(name,path)=>el.querySelectorAll('[data-part='+name+']').forEach(p=>p.setAttribute('d',path));
          part('outline',glyph.path);part('facing',glyph.facing);
        }
      });
    },[presentation,marks]);
    useEffect(()=>{
      let disposed=false, lease=null;
      if(!pulse) {setLine('');return;}
      const sensor=marks.find(m=>m.id===pulse);
      if(!sensor) {setPulse(null);return;}
      (async()=>{
        if(disposed) return;
        lease=await engine.createScanPulse(sensor.box.centre_m,{once:once.current,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches});
        if(disposed){lease?.dispose();return;}
        setLine(lease?'Illustrative pulse':'Pulse unavailable');
      })().catch(()=>{if(!disposed)setLine('Pulse unavailable');});
      return ()=>{disposed=true;lease?.dispose();};
    },[pulse,sequence,marks,engine]);
    useEffect(()=>()=>{clearTimeout(hold.current);clearTimeout(end.current);},[]);
    const row=scan.mode==='virtual' && scan.fixtures?.byId(scan.selectedId);
    React.useLayoutEffect(()=>{
      if(!scan.active) return;
      if(!row?.available || !['02','03'].includes(row.number)) {onClearModel();return;}
      const tool=row.number==='02'?'zones':'spot';
      if(onSelectModel(row.id,{reveal:false})) setAimMode(tool);
    },[row?.id,row?.available,scan.mode,scan.active,onSelectModel,onClearModel,setAimMode]);
    useEffect(()=>{
      if(!pulse) return;
      const key=event=>{if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();setPulse(null);setHover(null);say('Pulse stopped.');}};
      window.addEventListener('keydown',key,true);return ()=>window.removeEventListener('keydown',key,true);
    },[pulse]);
    if(!scan.active) return null;
    return <div className="den-scene-marks" ref={box} aria-label="Den sensors and camera">
      <svg className="den-scene-stem" aria-hidden="true"><path ref={stem}/></svg>
      {marks.map(mark=><button type="button" key={mark.id} hidden ref={el=>el?buttons.current.set(mark.id,el):buttons.current.delete(mark.id)}
        className="den-scene-mark" data-scan-mark={mark.kind} data-related={(mark.kind==='pro' && scan.echo==='occupancy' || mark.kind==='lens' && scan.echo==='camera') || undefined}
        data-den-scan-device=""
        aria-label={mark.name} aria-describedby={'den-scene-desc-'+mark.kind} aria-pressed={mark.kind==='lens'?undefined:pulse===mark.id}
        onPointerEnter={e=>{if(e.pointerType!=='touch'){setHover(mark.id);if(mark.kind!=='lens')hold.current=setTimeout(()=>run(mark,false),200);
          if(mark.kind==='pro' || mark.kind==='lens')scan.setEcho?.(mark.kind==='pro'?'occupancy':'camera');}}}
        onPointerLeave={e=>{if(e.pointerType!=='touch'){setHover(null);stopPulse();scan.setEcho?.(null);}}}
        onPointerDownCapture={e=>{
          if(mark.kind!=='lens' || e.button!==0 || !e.isPrimary) return;
          e.stopPropagation();lensPress.current={id:e.pointerId,x:e.clientX,y:e.clientY};
          e.currentTarget.focus({preventScroll:true});
          try{e.currentTarget.setPointerCapture(e.pointerId);}catch{}
        }}
        onPointerUpCapture={e=>{
          if(mark.kind!=='lens' || lensPress.current?.id!==e.pointerId) return;
          const press=lensPress.current;lensPress.current=null;e.stopPropagation();
          if(Math.hypot(e.clientX-press.x,e.clientY-press.y)>8)return;
          if(!scan.geometry?.enterCamera?.())scan.onNavigate?.({kind:'camera'});
        }}
        onPointerDown={e=>{if(e.pointerType==='touch' && e.isPrimary && mark.kind!=='lens'){
          setHover(mark.id);touch.current={x:e.clientX,y:e.clientY,held:false};
          clearTimeout(hold.current);hold.current=setTimeout(()=>{if(touch.current){touch.current.held=true;run(mark,false);}},420);}}}
        onPointerMove={e=>{const t=touch.current;if(t && Math.hypot(e.clientX-t.x,e.clientY-t.y)>(t.held?22:8)){
          touch.current=null;setHover(null);stopPulse();}}}
        onPointerUp={e=>{const t=touch.current;touch.current=null;clearTimeout(hold.current);
          if(e.pointerType==='touch' && t){if(t.held){stopPulse();setHover(null);}else run(mark,true);}}}
        onPointerCancel={()=>{lensPress.current=null;touch.current=null;setHover(null);stopPulse();}}
        onClick={e=>{
          if(mark.kind==='lens'){if(e.detail===0 && !scan.geometry?.enterCamera?.()) scan.onNavigate?.({kind:'camera'});return;}
          setHover(mark.id);
          if(e.detail===0){run(mark,true);say(mark.name+' pulse, illustrative.');}
          else if(e.nativeEvent.pointerType==='mouse')run(mark,false);
        }} onBlur={()=>{setHover(null);stopPulse();}}>
        <svg width="1" height="1" viewBox="0 0 1 1" aria-hidden="true">
          {['outline','facing'].map(part=><React.Fragment key={part}><path data-part={part} className="den-mark-under"/><path data-part={part}/></React.Fragment>)}
        </svg>
        <span className="den-scan-mark-name" data-shown={hover===mark.id || pulse===mark.id || undefined}>{mark.name}
          {pulse===mark.id && line && <small>{line}</small>}</span>
        <span id={'den-scene-desc-'+mark.kind} className="ds-den-visually-hidden">{mark.kind==='lens'?'Open the Den camera picture':'Plays an illustrative pulse'}</span>
      </button>)}
      <span role="status" className="ds-den-visually-hidden">{spoken}</span>
    </div>;
  }
  function DenScanModelControls({row,scene,size}) {
    const [zone,setZone]=useState('4');
    React.useSyncExternalStore(feedback.subscribe,feedback.get);
    const tools=scene.modelTools?.(row.id);
    if(!tools)return <DS.Status text="Modeled controls unavailable" size={size} tone="muted"/>;
    const radial=row.number==='02',channel=radial?tools.state.radials.find(z=>z.number===Number(zone)):tools.state.spotlight;
    const value=Math.round(100*(channel?.on?channel.brightness:0)),label=radial?'Zone '+zone:'Spot';
    return <div className="ds-den-detail-action">
      {radial?<DS.Segmented role="virtual" size={size} ariaLabel="Zone" value={zone} onValueChange={setZone}
        options={tools.state.radials.map(z=>({value:String(z.number),label:String(z.number)}))}/>:
        tools.places.length?<DS.Segmented role="virtual" size={size} ariaLabel="Aim at" value={tools.selectedPlace||''}
          options={tools.places.map(name=>({value:name,label:name}))} onValueChange={name=>{
            if(name!==tools.selectedPlace)tools.aim(name);
          }}/>:<DS.Status text="Aim surfaces unavailable" size={size} tone="muted"/>}
      {channel && <DS.Slider role="virtual" size={size} kind="level" label={label} ariaLabel={label} min={0} max={100}
        value={value} fill onValueCommitted={v=>{const state={brightness:v/100,on:v>0};
          tools.levels(radial?{radials:[{number:Number(zone),...state}]}:{spotlight:state});}}/>}
      <div className="den-model-history">{['undo','redo'].map(action=><DS.Button key={action} label={action==='undo'?'Undo':'Redo'} kind="link"
        layout={size} disabled={!tools[action]} onPress={()=>tools.history(action)}/>)}</div>
    </div>;
  }
  Object.assign(DS,{DenScanScene,DenScanModelControls,denScanAimPlaces:scanAimPlaces,denSceneMarks:sceneMarks,denScanMarkPath:markPath});
})();
