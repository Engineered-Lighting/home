/* Coordinates live in the admitted apartment layer's z-up, metric space. */
(function (DS) {
  const {useEffect,useLayoutEffect,useRef,useState} = React;
  const clamp = (v,a,b) => Math.max(a,Math.min(b,v));
  const levelText = value => value ? value + '%' : 'Off';
  const radius = value => .14 + 1.16 * value / 100;
  const rangeKeys = {ArrowUp:5,ArrowRight:5,ArrowDown:-5,ArrowLeft:-5,PageUp:10,PageDown:-10};
  const pointOk = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const validAnchor = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
  const zooms = new WeakMap();
  const corners = [[0,0],[1,0],[1,1],[0,1]];
  const samples = Array.from({length:49},(_,i) => [Math.cos(i*Math.PI/24),Math.sin(i*Math.PI/24)]);
  // Four real projections determine the homography of the horizontal plane.
  // Its inverse takes the pointer to the emitter plane, even in a tilted view.
  function plane(project,anchor,z) {
    const pts=corners.map(([x,y])=>project([anchor[0]+x,anchor[1]+y,z]));
    if (!pts.every(pointOk)) return null;
    const [o,p,q,r]=pts;
    const dx=p.x-q.x,dy=p.y-q.y,ex=r.x-q.x,ey=r.y-q.y;
    const sx=o.x-p.x+q.x-r.x,sy=o.y-p.y+q.y-r.y,det=dx*ey-ex*dy;
    if (Math.abs(det)<1e-7) return null;
    const g=(sx*ey-ex*sy)/det,h=(dx*sy-sx*dy)/det;
    const a=p.x-o.x+g*p.x,b=r.x-o.x+h*r.x,d=p.y-o.y+g*p.y,e=r.y-o.y+h*r.y;
    return {
      matrix:[a,d,0,g,b,e,0,h,0,0,1,0,o.x,o.y,0,1],
      screen(x,y) {const w=g*x+h*y+1;return {x:(a*x+b*y+o.x)/w,y:(d*x+e*y+o.y)/w};},
      local(x,y) {
        const k=a-x*g,l=b-x*h,m=d-y*g,n=e-y*h,f=k*n-l*m;
        return Math.abs(f)<1e-7?null:{x:((x-o.x)*n-(y-o.y)*l)/f,y:(k*(y-o.y)-m*(x-o.x))/f};
      }
    };
  }
  function ringShape(metric,r,center,glyphHalf) {
    const pts=samples.map(([x,y])=>metric.screen(x*r,y*r));
    if (!pts.every(pointOk)) return null;
    const top=Math.min(...pts.map(p=>p.y)),bottom=Math.max(...pts.map(p=>p.y));
    const outline=(bottom-top)/2 < glyphHalf+6;
    const halfX=glyphHalf===10?11:8.25,halfY=glyphHalf===10?14:10.25,corner=6;
    const d=outline ? 'M '+(-halfX+corner)+' '+(-halfY)+' h '+(2*(halfX-corner))+' q '+corner+' 0 '+corner+' '+corner+
      ' v '+(2*(halfY-corner))+' q 0 '+corner+' '+(-corner)+' '+corner+' h '+(-2*(halfX-corner))+
      ' q '+(-corner)+' 0 '+(-corner)+' '+(-corner)+' v '+(-2*(halfY-corner))+' q 0 '+(-corner)+' '+corner+' '+(-corner)+' Z' :
      pts.map((p,i)=>(i?'L':'M')+(p.x-center.x).toFixed(2)+' '+(p.y-center.y).toFixed(2)).join(' ')+' Z';
    return {d,top:outline?center.y-halfY:top,bottom:outline?center.y+halfY:bottom,outline,halfX,halfY};
  }
  function scanCopy(row,fx,gesture,roomLine) {
    const virtual=row.mode==='virtual',entry=fx.receipt(row.id),s=entry?.delivery.getState();
    const shown=row.on===false?0:row.brightness;
    if (gesture?.armed || gesture?.key) {
      const {start,value,caught,detent}=gesture;
      return {text:detent?levelText(start)+' · Unchanged':value===start?levelText(value):
        (start && value?String(start):levelText(start))+' → '+levelText(value),tone:detent || !caught?'muted':'neutral'};
    }
    if (roomLine) {
      const amount=entry?.channel==='power'?(entry.value?'on':'off'):entry?.channel==='kelvin'?entry.value+' K':levelText(entry.value);
      if (s?.phase==='sending') return {text:s.busy?'Sending '+amount+'…':amount,glyph:s.busy?'busy':null};
      if (s?.phase==='confirmed') return {text:'Confirmed '+amount,tone:'you',glyph:'check',action:'undo'};
      if (s?.phase==='restored') return {text:'Restored '+(Number.isFinite(shown)?levelText(shown):amount)};
      return roomLine;
    }
    if (!row.readback || !row.available) {
      if (virtual) return {text:'Modeled controls unavailable',tone:'muted'};
      if (row.reason==='receiver_operator_approval_required') return {text:'Waiting for operator approval',tone:'muted'};
      if (row.reason==='verified_readbacks_required' && !row.verified && fx.connection==='online') return {text:'New device',tone:'muted'};
      if (row.reason!=='read_only') return {text:'Offline',tone:'wrong',glyph:'offline'};
    }
    if (virtual) {
      const v=row.values||{},parts=['Down '+levelText(v.down||0)];
      if ('spot' in v) parts.push('spot '+levelText(v.spot));
      else if ('ring' in v) parts.push('ring '+levelText(v.ring));
      else if (row.channels.some(c=>c.startsWith('zone-'))) parts.push('six zones');
      return {text:parts.join(' · ')+' · modeled',tone:'virtual'};
    }
    return {text:row.on?levelText(shown)+(row.kelvin?' · '+row.kelvin+' K':''):'Off',tone:row.on?'neutral':'muted'};
  }
  function ScanLabel({row,line,visible,action,hold}) {
    const live=useRef(null);
    useLayoutEffect(()=>{if (visible && live.current && !live.current.style.getPropertyValue('--word-start')) {
      live.current.style.setProperty('--word-start',-Math.round(live.current.offsetWidth/2)+'px');
    } else if (!visible) live.current?.style.removeProperty('--word-start');},[visible,line.text]);
    return <div className="ds-scan-label" hidden={!visible} data-tone={line.tone||'neutral'}
      onPointerEnter={()=>hold(true,'room-hover')} onPointerLeave={()=>hold(false,'room-hover')}
      onFocus={()=>hold(true,'room-focus')} onBlur={()=>hold(false,'room-focus')}>
      <div className="ds-scan-label-name"><span>{row.number}</span>{row.name}</div>
      <div className="ds-scan-label-sub"><span ref={live} className="ds-scan-label-words">
        {line.glyph && line.glyph!=='none' && <span className="ds-scan-label-icon"><DS.ControlIcon name={line.glyph} small/></span>}
        {line.text}{line.action && line.action!=='none' && <button type="button" data-scan-receipt-action={line.action}
          aria-label={(line.action==='undo'?'Undo':'Try again')+' '+row.name} onPointerDownCapture={e=>e.stopPropagation()}
          onPointerUpCapture={e=>e.stopPropagation()}
          onClick={e=>{e.stopPropagation();action(line.action);}}>{line.action==='undo'?'Undo':'Try again'}</button>}</span></div>
    </div>;
  }
  function setStyle(el,name,value) {if (el.style.getPropertyValue(name)!==value) el.style.setProperty(name,value);}
  function paintPath(group,shape) {
    if (!group) return;
    group.style.display=shape?'':'none';
    if (shape) for (const p of group.children) if (p.getAttribute('d')!==shape.d) p.setAttribute('d',shape.d);
  }
  function positionLabel(el,bounds,center,glyphTop,glyphBottom,prior) {
    const root=el.parentElement,origin=root.getBoundingClientRect();
    const name=el.querySelector('.ds-scan-label-name'),id=name.firstElementChild,words=el.querySelector('.ds-scan-label-words');
    const button=words.querySelector('button');
    const left=Math.min(-name.offsetWidth/2-id.offsetWidth-8,words.offsetLeft-16);
    const right=Math.max(name.offsetWidth/2,words.offsetLeft+words.offsetWidth+(button?8+button.offsetWidth:0));
    const scope=root.closest('.apt-home-shell')||root;
    const obstacles=[];
    for(const mark of scope.querySelectorAll('.ds-scan-mark,.den-scene-mark,.ds-scan-card,[data-apt-label-avoid],.ds-den-place-button,.ds-den-controls-corner')){
      if(el.contains(mark) || mark.closest('[hidden]'))continue;
      const r=mark.getBoundingClientRect();
      if(r.width && r.height)obstacles.push({left:r.left-origin.left,right:r.right-origin.left,top:r.top-origin.top,bottom:r.bottom-origin.top});
    }
    for(const other of root.querySelectorAll('.ds-scan-label:not([hidden])')) {
      if(el.contains(other))continue;
      for(const node of other.querySelectorAll('.ds-scan-label-name,.ds-scan-label-words')) {
        const r=node.getBoundingClientRect();
        if(r.width && r.height)obstacles.push({left:r.left-origin.left,right:r.right-origin.left,top:r.top-origin.top,bottom:r.bottom-origin.top});
      }
    }
    const pad=el.dataset.size==='phone'?12:16;
    const minX=bounds.left+pad-left,maxX=Math.max(minX,bounds.right-pad-right);
    const candidates={above:[center.x,glyphTop-46],right:[center.x+22-left,center.y-9],
      left:[center.x-22-right,center.y-9],below:[center.x,glyphBottom+8]};
    let best=null;
    for(const side of new Set([prior,'above','right','left','below'])){
      if(!candidates[side])continue;
      const [cx,y]=candidates[side],x=clamp(cx,minX,maxX);
      if(y<bounds.top+pad || y+38>bounds.bottom-pad)continue;
      const l=x+left,r=x+right;
      const cost=obstacles.reduce((a,o)=>a+Math.max(0,Math.min(r,o.right)-Math.max(l,o.left))*
        Math.max(0,Math.min(y+38,o.bottom)-Math.max(y,o.top)),0);
      if(!best || cost<best.cost)best={x,y,side,cost};
      if(cost===0)break;
    }
    return best || {x:clamp(center.x,minX,maxX),y:clamp(glyphTop-46,bounds.top+pad,bounds.bottom-pad-38),side:'above'};
  }
  function Ring({node,start=false,holding=false}) {
    return <g ref={node} className={'ds-scan-ring'+(start?' ds-scan-start':'')}><path className="under"/><path className="over" pathLength={holding?100:undefined}/></g>;
  }
  function fixtureKey(id,mode,mount) {
    if (typeof id!=='string' || !id.startsWith('victoria-den-')) return null;
    if (mode==='virtual') return id;
    if (typeof mount==='string' && /^victoria-den-mount-\d+$/.test(mount)) return mount;
    return /^victoria-den-mount-\d+-virtual-fixture$/.test(id)?id.slice(0,-'-virtual-fixture'.length):null;
  }
  function levelZoom(presentation,container,metric,clientX,clientY) {
    const host=container.parentElement,canvas=host?.querySelector('canvas');
    if (!canvas || !metric || zooms.has(presentation)) return null;
    const rect=container.getBoundingClientRect(),x=clientX-rect.left,y=clientY-rect.top;
    const xs=samples.map(([u,v])=>metric.screen(u*1.30,v*1.30).x);
    const fullWidth=Math.max(...xs)-Math.min(...xs);
    if (!(fullWidth>0)) return null;
    const state={x,y,k:1,target:clamp(340/fullWidth,1.5,2.6),velocity:0,t:performance.now(),frame:0};
    const initial={scale:canvas.style.scale,origin:canvas.style.transformOrigin};
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    zooms.set(presentation,state);canvas.style.transformOrigin=x+'px '+y+'px';
    function reset() {
      cancelAnimationFrame(state.frame);zooms.delete(presentation);
      canvas.style.scale=initial.scale;canvas.style.transformOrigin=initial.origin;presentation.frame();
    }
    function spring(t) {
      const dt=clamp((t-state.t)/1000,.001,.032);state.t=t;
      state.velocity+=(322.27*(state.target-state.k)-35.904*state.velocity)*dt;
      state.k=reduced?state.target:state.k+state.velocity*dt;
      const done=reduced || Math.abs(state.k-state.target)<.002 && Math.abs(state.velocity)<.02;
      if(done)state.k=state.target;
      if(done && state.target===1){reset();return;}
      canvas.style.scale=String(state.k);presentation.frame();
      if(!done)state.frame=requestAnimationFrame(spring);
    }
    spring(performance.now());
    return immediate=>{
      if(zooms.get(presentation)!==state)return;
      if(immediate){reset();return;}
      cancelAnimationFrame(state.frame);state.t=performance.now();state.target=1;spring(state.t);
    };
  }
  function Fixture({registered,row,scan,presentation}) {
    const fx=scan.fixtures,id=row.id,virtual=row.mode==='virtual',selected=scan.selectedId===id || scan.selectedId===registered.fixture_id;
    const [hover,setHover]=useState(false),[focus,setFocus]=useState(false),[gesture,setGesture]=useState(null),[note,setNote]=useState('');
    const node=useRef(null),target=useRef(null),control=useRef(null),current=useRef(null),geo=useRef(null);
    const activeRing=useRef(null),startRing=useRef(null),handle=useRef(null),pool=useRef(null),fresh=useRef(null);
    const startedByPointer=useRef(false);
    const zoomRestore=useRef(null);
    const lastPlacement=useRef(null);
    const entry=fx.receipt(id),delivery=entry?.delivery.getState();
    const modeledLines=React.useSyncExternalStore(DS.denScanModelFeedback.subscribe,DS.denScanModelFeedback.get);
    const modelLine=virtual && modeledLines.get(id);
    const trayFailure=!scan.open && delivery?.phase==='failed' && !['save','withdraw'].includes(entry.op);
    const line=fx.line(id,'room') || (trayFailure?fx.line(id,'tray'):null);
    const copy=modelLine || scanCopy(row,fx,gesture,line),startLevel=row.on===false?0:row.brightness;
    const asked=delivery?.phase==='sending' ? (entry.channel==='brightness'?entry.value:
      entry.channel==='power'&&!entry.value?0:null) : null;
    const level=clamp(gesture?.value ?? asked ?? startLevel ?? 0,0,100);
    const usable=!!(row.available && row.readback),canLevel=usable && !virtual && row.channels.includes('brightness');
    const known=row.readback && (usable || row.reason==='read_only');
    const visible=hover || focus || selected || !!gesture || !!line || !!modelLine;
    const showRing=(visible || (!virtual && scan.echo==='light')) && known && (!virtual || ['02','03'].includes(row.number));
    const view=scan.view||scan.geometry||{}, lighting=view.lighting!==false;
    const color=virtual?'var(--ds-color-virtual-9, #b8d8ff)':!known || !level?'var(--ds-color-text-muted,#a1a1a1)':
      'var(--ds-color-kelvin-'+[2700,3000,3500,4000,5000,6500].reduce((a,b)=>Math.abs(b-(row.kelvin||2700))<Math.abs(a-(row.kelvin||2700))?b:a)+')';
    const offline=copy.glyph==='offline',newDevice=row.reason==='verified_readbacks_required';
    function update(g) {current.current=g;setGesture(g?{...g}:null);}
    function stop(cancelled) {
      const g=current.current;if(!g)return;
      if(g.orbit)scan.geometry?.endOrbit?.(cancelled);
      clearTimeout(g.timer);update(null);
      if(cancelled)setNote('Cancelled, nothing sent');
      if(g.zoomed)zoomRestore.current?.(false);
    }
    function send(value,owner=fx.captureGesture(id)) {
      if(!canLevel || fx.busy || value===startLevel)return;
      if(!fx.gestureCurrent(id,owner)){setNote('Room changed, nothing sent');return;}
      setNote(row.number+' '+row.name+', '+(value?'sending '+value+'%':'turning off'));
      fx.change(id,value?'brightness':'power',value||false,'room',owner);
    }
    const focusControl=()=>control.current?.focus({preventScroll:true});
    const choose=()=>scan.selectFixture?.(id);
    const toggle=()=>scan.selectFixture?.(selected?null:id);
    function begin(e) {
      if (e.button!==0 || !e.isPrimary || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || current.current) return;
      if(virtual)return;
      e.stopPropagation();
      const touch=e.pointerType==='touch',now=performance.now();
      const g={pointer:e.pointerId,touch,x:e.clientX,y:e.clientY,t:now,start:asked??startLevel??0,value:asked??startLevel??0,owner:fx.captureGesture(id),
        previous:0,armed:false,caught:false,detent:false,left:false,history:[]};
      if(canLevel)fx.preview(id);
      if(touch && canLevel) g.timer=setTimeout(()=>{
        if(current.current?.pointer!==g.pointer)return;
        g.armed=true;
        if(fx.size==='phone' && !scan.open && geo.current){
          zoomRestore.current=levelZoom(presentation,node.current.parentElement,geo.current.metric,g.x,g.y);
          g.zoomed=!!zoomRestore.current;
        }
        update(g);
      },420);
      startedByPointer.current=true;
      try{target.current.setPointerCapture(e.pointerId);}catch{}
      update(g);
    }
    function move(e) {
      const g=current.current,geometry=geo.current;
      if(!g || g.pointer!==e.pointerId || !geometry)return;
      if(g.orbit){e.stopPropagation();scan.geometry?.moveOrbit?.(e.clientX-g.x,e.clientY-g.y);return;}
      const distance=Math.hypot(e.clientX-g.x,e.clientY-g.y);
      if(!g.armed && distance>(g.touch?8:5)) {
        if(!canLevel || (g.touch || performance.now()-g.t<150)) {
          clearTimeout(g.timer);g.orbit=true;
          if(scan.geometry?.beginOrbit?.())scan.geometry.moveOrbit(e.clientX-g.x,e.clientY-g.y);
          update(g);return;
        }
        g.armed=true;
      }
      if(!g.armed || distance<(g.touch?12:5))return;
      e.preventDefault();e.stopPropagation();
      const box=node.current.parentElement.getBoundingClientRect(),x=e.clientX-box.left,y=e.clientY-box.top;
      const p=geometry.metric.local(x,y);if(!p)return;
      const d=Math.hypot(p.x,p.y),r=radius(g.start),angle=Math.atan2(p.y,p.x);
      const start=geometry.metric.screen(Math.cos(angle)*r,Math.sin(angle)*r);
      if(!g.caught && ((g.previous-r)*(d-r)<=0 || Math.abs(d-r)<=.02)){g.caught=true;if(g.touch)navigator.vibrate?.(8);}
      g.previous=d;g.angle=angle;
      if(g.caught) {
        const raw=clamp((d-.14)/1.16*100,0,100),px=Math.hypot(x-start.x,y-start.y),gap=Math.abs(raw-g.start);
        let value=g.start;
        if(g.left && (gap<=4 || px<=6)){if(!g.detent && g.touch)navigator.vibrate?.(8);g.detent=true;}
        if(gap>6 && px>9){g.left=true;g.detent=false;}
        if(g.left && !g.detent) value=g.touch?Math.round(raw/5)*5:Math.round(raw);
        g.value=value;g.history.push([performance.now(),value]);
      }
      update(g);
    }
    function end(e) {
      const g=current.current;if(!g || g.pointer!==e.pointerId)return;
      e.stopPropagation();
      const touchLift=g.touch?g.history.filter(h=>h[0]<=performance.now()-100).at(-1)?.[1]??g.start:g.value;
      if(!g.orbit && !g.armed)toggle();
      if(g.caught && g.left && !g.detent) {choose();send(touchLift,g.owner);}
      if(g.armed && touchLift===g.start)setNote(row.name+', unchanged');
      stop(false);startedByPointer.current=false;
    }
    function keys(e) {
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(current.current)stop(true);else{
        scan.selectFixture?.(null);node.current.closest('[data-den-scan-room]')?.focus();}return;}
      if(!Object.hasOwn(rangeKeys,e.key)) {
        if(e.key==='End') {e.preventDefault();e.stopPropagation();}
        return;
      }
      e.preventDefault();e.stopPropagation();if(!canLevel || fx.busy)return;
      let g=current.current;
      if(!g) {fx.preview(id);g={key:true,keys:new Set(),start:startLevel,value:startLevel,armed:true,caught:true,owner:fx.captureGesture(id)};}
      if(!g.key)return;
      g.keys.add(e.key);g.value=clamp(g.value+rangeKeys[e.key],0,100);update(g);
    }
    function keyUp(e) {
      const g=current.current;if(!g?.key || !g.keys.delete(e.key))return;
      e.preventDefault();e.stopPropagation();if(g.keys.size)return;send(g.value,g.owner);stop(false);
    }
    const draw=(frame)=>{
      const el=node.current;if(!el)return;
      const anchor=registered.display_anchor_m,z=anchor[2]-.12,zoom=zooms.get(presentation);
      const project=point=>{
        const p=frame?.project(point);
        return zoom && p?{x:zoom.x+(p.x-zoom.x)*zoom.k,y:zoom.y+(p.y-zoom.y)*zoom.k}:p;
      };
      const metric=frame && plane(project,anchor,z);
      const center=metric?.screen(0,0),bounds=frame?.bounds;
      if(!center || !bounds || !pointOk(center) || center.x<bounds.left || center.x>bounds.right ||
        center.y<bounds.top || center.y>bounds.bottom) {el.hidden=true;geo.current=null;return;}
      el.hidden=false;geo.current={metric,center};
      const x=Math.round(center.x),y=Math.round(center.y);
      setStyle(el,'--x',x+'px');setStyle(el,'--y',y+'px');
      const r=virtual ? .30 : radius(level);
      const ring=showRing?ringShape(metric,r,center,virtual?10:6.5):null;
      const start=gesture?.armed && gesture.value!==gesture.start ? ringShape(metric,radius(gesture.start),center,6.5):null;
      paintPath(activeRing.current,ring);
      paintPath(startRing.current,start && ring && Math.abs(start.top-ring.top)>=8?start:null);
      if(handle.current) {
        const show=gesture?.armed && !gesture.key && ring;handle.current.style.display=show?'':'none';
        if(show){const angle=gesture.angle??0,p=metric.screen(r*Math.cos(angle),r*Math.sin(angle));
          handle.current.setAttribute('cx',ring.outline?ring.halfX*Math.cos(angle):p.x-center.x);
          handle.current.setAttribute('cy',ring.outline?ring.halfY*Math.sin(angle):p.y-center.y);}
      }
      if(visible){
        const touch=gesture?.touch,hit=touch||fx.size==='phone'?22:6.5;
        let top=Math.min(ring?.top??center.y-(virtual?10:6.5),start?.top??Infinity,center.y-hit);
        if(touch)top=Math.min(top,gesture.y-el.parentElement.getBoundingClientRect().top-38);
        const bottom=Math.max(ring?.bottom??center.y+hit,start?.bottom??0,center.y+hit);
        const tag=positionLabel(el,bounds,center,top,bottom,lastPlacement.current);
        lastPlacement.current=tag.side;el.dataset.labelSide=tag.side;
        setStyle(el,'--tag-x',Math.round(tag.x-center.x)+'px');setStyle(el,'--tag-y',Math.round(tag.y-center.y)+'px');
      }else lastPlacement.current=null;
      // The optical centre is the registered socket's plumb point on the z=0 floor.
      // Project the footprint corners through the same camera as the socket and ring.
      if(pool.current && lighting && known && level>0){
        const ground=plane(project,anchor,0);
        if(ground) {
          // Same qualitative 60-degree Down footprint as apartment-light-pools.
          const footprint=Math.min(1.6,Math.abs(z)*Math.tan(Math.PI/6));
          const transform='translate('+(-center.x)+'px,'+(-center.y)+'px) matrix3d('+ground.matrix.map(n=>n.toFixed(5)).join(',')+
            ') scale('+footprint/50+') translate(-50px,-50px)';
          if(pool.current.style.transform!==transform)pool.current.style.transform=transform;
          pool.current.hidden=false;
        }else pool.current.hidden=true;
      }else if(pool.current)pool.current.hidden=true;
    };
    fresh.current=draw;
    useLayoutEffect(()=>{
      const unsub=presentation?.subscribeProjection?.(frame=>fresh.current(frame));
      presentation?.frame?.();return unsub;
    },[presentation]);
    useLayoutEffect(()=>{presentation?.frame?.();});
    useEffect(()=>{
      if(!hover)return;
      function leave(e) {
        if(current.current || e.pointerType==='touch')return;
        const next=e.target.closest?.('.ds-scan-mark,.ds-scan-label'),own=node.current;
        if(next && own?.contains(next))return;
        if(next) {setHover(false);return;}
        const metrics=geo.current,box=own?.parentElement.getBoundingClientRect();if(!metrics || !box)return;
        const x=e.clientX-box.left,y=e.clientY-box.top,at=metrics.metric.local(x,y);
        if(!at)return;
        const angle=Math.atan2(at.y,at.x),r=virtual ? .30 : radius(level);
        const edge=metrics.metric.screen(r*Math.cos(angle),r*Math.sin(angle));
        if((!showRing || Math.hypot(at.x,at.y)>r) && Math.hypot(x-edge.x,y-edge.y)>12 &&
            Math.hypot(x-metrics.center.x,y-metrics.center.y)>24)setHover(false);
      }
      document.addEventListener('pointermove',leave,true);return ()=>document.removeEventListener('pointermove',leave,true);
    },[hover,virtual,level,showRing]);
    useEffect(()=>{
      const cancel=()=>stop(true),key=e=>{if(e.key==='Escape' && current.current){e.preventDefault();stop(true);}};
      const hide=()=>fx.hold(id,document.hidden,'page-visibility');
      window.addEventListener('blur',cancel);window.addEventListener('keydown',key);document.addEventListener('visibilitychange',hide);
      return ()=>{window.removeEventListener('blur',cancel);window.removeEventListener('keydown',key);
        document.removeEventListener('visibilitychange',hide);clearTimeout(current.current?.timer);zoomRestore.current?.(true);};
    },[id]);
    const title=[row.number,row.name].join(' '),w=virtual?14:9,h=virtual?20:13;
    return <div className="ds-scan-fixture" ref={node} data-scan-id={id} data-fixture-id={id}
      data-mode={row.mode} data-size={fx.size} data-owned={selected||focus||!!gesture} data-can-level={canLevel}
      data-lit={known&&level>0} data-offline={offline} data-new={newDevice} data-detent={gesture?.detent||undefined}
      data-holding={gesture?.touch && !gesture.armed && !gesture.orbit || undefined}
      data-gesture={gesture?.key?'key':gesture?.caught?'caught':gesture?.armed?'armed':gesture?'pressed':undefined}
      style={{'--lamp':color,'--wash':!virtual && row.kelvin<2450?'var(--ds-color-kelvin-2200)':color,
        '--level':level/100,'--glow-size':(16+56*level/100)+'px'}}>
      <span ref={pool} hidden className="ds-scan-pool" aria-hidden="true"/>
      {lighting && known && level>0 && <span className="ds-scan-glow" aria-hidden="true"/>}
      <svg className="ds-scan-rings" aria-hidden="true"><Ring node={startRing} start/><Ring node={activeRing} holding={gesture?.touch && !gesture.armed}/>
        <circle ref={handle} r={gesture?.caught?5:4} className="ds-scan-handle" data-caught={!!gesture?.caught}/></svg>
      <div ref={target} className="ds-scan-mark" data-apt-fixture-label={registered.fixture_id} data-den-scan-projected=""
        data-aim-ignore="true" onPointerEnter={e=>{if(e.pointerType!=='touch')setHover(true);}}
        onPointerDownCapture={begin} onPointerMoveCapture={move} onPointerUpCapture={end} onPointerCancel={()=>stop(true)}
        onLostPointerCapture={()=>{if(current.current)stop(true);}}>
        <svg className="ds-scan-glyph" aria-hidden="true" width={w} height={h} viewBox={'0 0 '+w+' '+h}>
          <rect className="under" x=".75" y=".75" width={w-1.5} height={h-1.5} rx="3.25"/>
          <rect className="body" x=".75" y=".75" width={w-1.5} height={h-1.5} rx="3.25"/></svg>
        {virtual?<button type="button" ref={control} data-den-scan-device="" aria-label={title+', modeled'} onClick={toggle}
          onFocus={()=>{setFocus(true);if(!startedByPointer.current)choose();}} onBlur={()=>setFocus(false)}/>:
          <input ref={control} type="range" data-den-scan-device="" min="0" max="100" step="5" value={level}
            aria-label={title} aria-valuenow={level} aria-valuetext={known?levelText(level):newDevice?'New device':
              row.reason==='receiver_operator_approval_required'?'Waiting for operator approval':'Offline'+(Number.isFinite(startLevel)?', last '+levelText(startLevel):'')}
            aria-disabled={!canLevel} onKeyDownCapture={keys} onKeyUpCapture={keyUp}
            onFocus={()=>{setFocus(true);if(!startedByPointer.current)choose();}} onBlur={()=>{setFocus(false);if(current.current?.key)stop(true);}}
            onChange={e=>{if(!current.current && canLevel)send(Number(e.target.value));}}/>}
      </div>
      <ScanLabel row={row} line={copy} visible={visible} hold={(b,reason)=>{
        if(virtual)DS.denScanModelFeedback.hold(id,reason,b);else fx.hold(id,b,reason);
      }} action={act=>{
        focusControl();if(virtual)DS.denScanModelFeedback.history(id,'undo');else if(act==='undo')fx.undo(id);else fx.retry(id,'room');}}/>
      <span className="ds-visually-hidden" aria-live="polite">{line?title+', '+copy.text:note}</span>
    </div>;
  }
  function DenScanFixtures({presentation,fixtures,scan}) {
    const latest=useRef(scan);latest.current=scan;
    useEffect(()=>{
      function key(e) {
        if(e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey)return;
        const t=e.target,stage=document.querySelector('[data-den-scan-room]');
        if(!stage || !stage.contains(t) && !t.closest?.('[data-scan-mark]'))return;
        const state=latest.current,k=e.key.toLowerCase();
        if(k==='n' || k==='p' || k==='tab') {
          const within=k==='tab'?'[data-den-scan-device],[data-scan-receipt-action]':'[data-den-scan-device]';
          const controls=[...stage.querySelectorAll(within),...stage.parentElement.querySelectorAll('[data-scan-mark]')]
            .filter(el=>el.getBoundingClientRect().width>0);
          if(!controls.length)return;
          const i=controls.indexOf(t);
          if(k==='tab'){
            const next=e.shiftKey ? (i>0?controls[i-1]:i===0?stage:null) : controls[i+1];
            if(next){e.preventDefault();next.focus();return;}
            // The sensor and fixture layers have separate portal mounts. Leave
            // the entire scan on its last Tab instead of entering a sibling again.
            const all=[...document.querySelectorAll('button,input,a[href],textarea,select,[tabindex]')].filter(el=>
              el.tabIndex>=0 && !el.disabled && !el.closest('[hidden],[inert]') && el.getBoundingClientRect().width>0);
            const inside=all.map((el,n)=>el===stage || controls.includes(el)?n:-1).filter(n=>n>=0);
            const outside=all[e.shiftKey?Math.min(...inside)-1:Math.max(...inside)+1];
            if(outside){e.preventDefault();outside.focus();}
          }else{
            e.preventDefault();
            controls[i===-1?(k==='n'?0:controls.length-1):(i+(k==='n'?1:-1)+controls.length)%controls.length].focus();
          }
        }else if(k==='home' && state.resetView){e.preventDefault();state.resetView();}
        else if(t===stage && k==='escape'){e.preventDefault();state.selectFixture?.(null);}
        else if(t===stage && k.startsWith('arrow')){
          const dx=k==='arrowleft'?-30:k==='arrowright'?30:0,dy=k==='arrowup'?-24:k==='arrowdown'?24:0;
          if(state.geometry?.beginOrbit?.()){e.preventDefault();state.geometry.moveOrbit(dx,dy);state.geometry.endOrbit();}
        }
      }
      document.addEventListener('keydown',key);return ()=>document.removeEventListener('keydown',key);
    },[]);
    const fx=scan?.fixtures;if(!scan?.active || !fx)return null;
    return <><span className="ds-visually-hidden" id="den-scan-key-help">Arrow keys orbit and tilt. H resets the view. N and P move between devices.</span>{fixtures.map(item=>{
      const id=fixtureKey(item.fixture_id,scan.mode,item.mount_id),row=id && fx.byId(id);
      if(!id || !validAnchor(item.display_anchor_m))return null;
      const n=/(?:mount-|fixture-)(\d+)/.exec(id)?.[1];
      const fallback={id,number:n,name:item.label||id,mode:scan.mode,on:null,brightness:null,verified:false,
        available:false,readback:false,channels:[],reason:fx.connection==='online'?'verified_readbacks_required':'offline'};
      return <Fixture key={id} registered={item} row={row||fallback} scan={scan} presentation={presentation}/>;
    })}</>;
  }
  Object.assign(DS,{DenScanFixtures,DenScanLabel:ScanLabel,denScanFixtureGeometry:{plane,ringShape,fixtureKey}});
})(window.HomeDS ||= {});
