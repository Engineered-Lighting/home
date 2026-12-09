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
  const warmth = [[2200,254,207,144],[2700,255,221,176],[3000,255,227,190],[3500,255,234,207],
    [4000,255,240,220],[5000,255,248,238],[6500,255,255,255]];
  function kelvinColor(value) {
    const k=clamp(Number.isFinite(value)?value:2700,2200,6500);
    const end=warmth.findIndex(row=>row[0]>=k);
    const a=warmth[Math.max(0,end-1)], b=warmth[end], t=a===b?0:(k-a[0])/(b[0]-a[0]);
    return 'rgb('+a.slice(1).map((ch,i)=>Math.round(ch+(b[i+1]-ch)*t)).join(',')+')';
  }
  const samples = Array.from({length:96},(_,i) => [Math.cos(i*Math.PI/48),Math.sin(i*Math.PI/48)]);
  // Four real projections determine the homography of the horizontal plane.
  // Its inverse takes the pointer to the emitter plane, even in a tilted view.
  function plane(project,anchor,z) {
    // The projection API admits only visible points. A socket can be on
    // screen while the old one-metre basis extended past the right or top
    // edge. Sample towards the interior; keep the solved map in metres.
    let pts, sx, sy;
    for(const basis of [[.15,.15],[-.15,.15],[.15,-.15],[-.15,-.15]]) {
      [sx,sy]=basis;
      pts=corners.map(([x,y])=>project([anchor[0]+x*sx,anchor[1]+y*sy,z]));
      if(pts.every(pointOk))break;
    }
    if (!pts.every(pointOk)) return null;
    const [o,p,q,r]=pts;
    const dx=p.x-q.x,dy=p.y-q.y,ex=r.x-q.x,ey=r.y-q.y;
    const wx=o.x-p.x+q.x-r.x,wy=o.y-p.y+q.y-r.y,det=dx*ey-ex*dy;
    if (Math.abs(det)<1e-7) return null;
    const gu=(wx*ey-ex*wy)/det,hv=(dx*wy-wx*dy)/det;
    const g=gu/sx,h=hv/sy;
    const a=(p.x-o.x+gu*p.x)/sx,b=(r.x-o.x+hv*r.x)/sy,d=(p.y-o.y+gu*p.y)/sx,e=(r.y-o.y+hv*r.y)/sy;
    return {
      matrix:[a,d,0,g,b,e,0,h,0,0,1,0,o.x,o.y,0,1],
      screen(x,y) {const w=g*x+h*y+1;return {x:(a*x+b*y+o.x)/w,y:(d*x+e*y+o.y)/w};},
      local(x,y) {
        const k=a-x*g,l=b-x*h,m=d-y*g,n=e-y*h,f=k*n-l*m;
        return Math.abs(f)<1e-7?null:{x:((x-o.x)*n-(y-o.y)*l)/f,y:(k*(y-o.y)-m*(x-o.x))/f};
      }
    };
  }
  function glyphOutline(halfX,halfY) {
    const corner=7.75,points=[{x:0,y:-halfY}];
    for(const [dx,dy,start] of [[1,-1,-90],[1,1,0],[-1,1,90],[-1,-1,180]]) {
      for(let i=0;i<=6;i++) {
        const angle=(start+15*i)*Math.PI/180;
        points.push({x:dx*(halfX-corner)+corner*Math.cos(angle),y:dy*(halfY-corner)+corner*Math.sin(angle)});
      }
    }
    return points;
  }
  function ringShape(metric,r,center,glyphHalf) {
    const pts=samples.map(([x,y])=>metric.screen(x*r,y*r));
    if (!pts.every(pointOk)) return null;
    const top=Math.min(...pts.map(p=>p.y)),bottom=Math.max(...pts.map(p=>p.y));
    const outline=(bottom-top)/2 < glyphHalf+6;
    const halfX=glyphHalf===10?10.75:8.25,halfY=glyphHalf+3.75;
    let points;
    if(outline) points=glyphOutline(halfX,halfY);
    else {
      const first=pts.findIndex(p=>p.y===top);
      const step=pts[(first+1)%pts.length].x>pts[(first+pts.length-1)%pts.length].x?1:-1;
      points=pts.map((_,i)=>{const p=pts[(first+step*i+pts.length)%pts.length];
        return {x:p.x-center.x,y:p.y-center.y};});
    }
    const d=points.map((p,i)=>(i?'L':'M')+p.x.toFixed(2)+' '+p.y.toFixed(2)).join(' ')+' Z';
    return {d,points,top:outline?center.y-halfY:top,bottom:outline?center.y+halfY:bottom,outline};
  }
  function ringsClear(hand,start) {
    if(!hand || !start || hand.outline && start.outline)return false;
    for(const p of hand.points) {
      for(let i=0;i<start.points.length;i++) {
        const a=start.points[i],b=start.points[(i+1)%start.points.length];
        const dx=b.x-a.x,dy=b.y-a.y,len=dx*dx+dy*dy;
        const t=len?clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/len,0,1):0;
        if((p.x-a.x-t*dx)**2+(p.y-a.y-t*dy)**2<64)return false;
      }
    }
    return true;
  }
  function outlineHandle(points,x,y) {
    // Ray in screen space. Perspective can rotate the handle away from the
    // emitter's world-space angle, especially at the front of a small ring.
    for(let i=0;i<points.length;i++) {
      const a=points[i],b=points[(i+1)%points.length],dx=b.x-a.x,dy=b.y-a.y;
      const cross=x*dy-y*dx;
      if(Math.abs(cross)<1e-8)continue;
      const t=(a.x*dy-a.y*dx)/cross,s=(a.x*y-a.y*x)/cross;
      if(t>=0 && s>=0 && s<=1)return {x:t*x,y:t*y};
    }
    return points[0];
  }
  function receiptKelvin(row,entry,phase) {
    if(phase==='confirmed' || phase==='restored') {
      const actual=entry?.actual?.receipts?.find(item=>item.socket===row.id && item.status==='confirmed')?.actual;
      if(Number.isFinite(actual?.kelvin))return actual.kelvin;
    }
    return entry?.value;
  }
  function scanCopy(row,fx,gesture,roomLine) {
    const virtual=row.mode==='virtual',entry=fx.receipt(row.id),s=entry?.delivery.getState();
    const shown=row.on===false?0:row.brightness;
    if (gesture?.armed || gesture?.key) {
      const {start,value,caught,detent}=gesture;
      return {text:detent?levelText(start)+' · unchanged':value===start?levelText(value):
        (start && value?String(start):levelText(start))+' → '+levelText(value),tone:detent || !caught?'muted':'neutral'};
    }
    if (roomLine) {
      const amount=entry?.channel==='power'?(entry.value?'on':'off'):entry?.channel==='kelvin'?receiptKelvin(row,entry,s?.phase)+' K':levelText(entry.value);
      if (s?.phase==='sending') return {text:s.busy?(entry?.channel==='power'?'Turning '+amount+'…':'Sending '+amount+'…'):amount,glyph:s.busy?'busy':null};
      if (s?.phase==='confirmed') return {text:'Confirmed '+amount,tone:'you',glyph:'check',action:'undo'};
      if (s?.phase==='restored') return {text:'Restored '+(entry.channel==='kelvin'?amount:Number.isFinite(shown)?levelText(shown):amount)};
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
  function ScanLabel({row,line,visible,action,hold,select}) {
    const live=useRef(null);
    const pointer=useRef(null),latestHold=useRef(hold);
    latestHold.current=hold;
    function releaseHover() {
      if(!pointer.current)return;
      pointer.current=null;
      latestHold.current(false,'room-hover');
    }
    function trackPointer(event) {
      if(!pointer.current || event.pointerType==='touch')return;
      if(live.current?.closest('.ds-scan-label')?.contains(event.target)) {
        pointer.current={x:event.clientX,y:event.clientY};
      } else releaseHover();
    }
    // Removing the hovered Undo or Try again can suppress pointerleave.
    // Keep the receipt clock tied to the label still under the actual pointer.
    useEffect(()=>{
      if(!visible)return;
      document.addEventListener('pointermove',trackPointer,true);
      return ()=>{document.removeEventListener('pointermove',trackPointer,true);releaseHover();};
    },[visible]);
    useLayoutEffect(()=>{
      if(!pointer.current)return;
      const frame=requestAnimationFrame(()=>{
        const p=pointer.current,tag=live.current?.closest('.ds-scan-label');
        if(p && !tag?.contains(document.elementFromPoint(p.x,p.y)))releaseHover();
      });
      return ()=>cancelAnimationFrame(frame);
    },[visible,line.text,line.action]);
    useLayoutEffect(()=>{if (visible && live.current && !live.current.style.getPropertyValue('--word-start')) {
      live.current.style.setProperty('--word-start',-Math.round(live.current.offsetWidth/2)+'px');
    } else if (!visible) live.current?.style.removeProperty('--word-start');},[visible,line.text]);
    return <div className="ds-scan-label" hidden={!visible} data-tone={line.tone||'neutral'} data-glyph={line.glyph}
      onPointerEnter={e=>{
        if(e.pointerType==='touch')return;
        pointer.current={x:e.clientX,y:e.clientY};hold(true,'room-hover');
      }} onPointerLeave={releaseHover}
      onFocus={()=>hold(true,'room-focus')} onBlur={()=>hold(false,'room-focus')}>
      <div className="ds-scan-label-name"><span>{row.number}</span><b className="ds-scan-name-ink" title={row.name}>{row.name}</b></div>
      <div className="ds-scan-label-sub"><span ref={live} className="ds-scan-label-words" onClick={e=>{if(e.target.closest('button'))return;e.stopPropagation();select?.();}}>
        {line.glyph && line.glyph!=='none' && <span className="ds-scan-label-icon"><DS.StatusGlyph name={line.glyph} keyline/></span>}
        <span className="ds-scan-status-ink">{line.text}</span>{line.action && line.action!=='none' && <button type="button" data-scan-receipt-action={line.action}
          aria-label={(line.action==='undo'?'Undo':'Try again')+' '+row.name} onPointerDownCapture={e=>e.stopPropagation()}
          onPointerUpCapture={e=>e.stopPropagation()}
          onClick={e=>{e.stopPropagation();action(line.action);}}><span>{line.action==='undo'?'Undo':'Try again'}</span></button>}</span></div>
    </div>;
  }
  function setStyle(el,name,value) {if (el.style.getPropertyValue(name)!==value) el.style.setProperty(name,value);}
  function paintPath(group,shape) {
    if (!group) return;
    group.style.display=shape?'':'none';
    if (shape) for (const p of group.children) if (p.getAttribute('d')!==shape.d) p.setAttribute('d',shape.d);
  }
  // The label axis is the name's centre, or the near edge on a shifted side.
  // Text and the action hit both take part in placement, while the drawing behind them stays transparent.
  const labelInputs=new WeakMap(), queuedLabels=new WeakSet();
  const overlaps=(a,b,gap=0)=>a.left<b.right+gap && a.right>b.left-gap && a.top<b.bottom+gap && a.bottom>b.top-gap;
  function union(a,b) {return {left:Math.min(a.left,b.left),right:Math.max(a.right,b.right),top:Math.min(a.top,b.top),bottom:Math.max(a.bottom,b.bottom)};}
  function segmentHits(a,b,r,padding=4) {
    let lo=0,hi=1;
    for(const [start,end,min,max] of [[a.x,b.x,r.left-padding,r.right+padding],[a.y,b.y,r.top-padding,r.bottom+padding]]) {
      const delta=end-start;
      if(!delta){if(start<min || start>max)return false;continue;}
      const p=(min-start)/delta,q=(max-start)/delta;
      lo=Math.max(lo,Math.min(p,q));hi=Math.min(hi,Math.max(p,q));
      if(lo>hi)return false;
    }
    return true;
  }
  function placeScanLabel({anchor,safe,blocks,targets,lines,finger,priority,prior,measure,coarse,statusOnly}) {
    const modes=prior?[...new Set([prior.side,'above','below','right','left'])]:['above','below','right','left'];
    const faultGlyph=['alert','offline'].includes(measure.glyph);
    const forms=statusOnly ? ['status'] : priority<=2 ? (faultGlyph?['pair','status','glyph']:['pair','status']) : ['pair'];
    for(const form of forms) {
      const hasName=form==='pair',glyphOnly=form==='glyph',height=hasName?38:glyphOnly?12:16;
      const slot=glyphOnly?0:16,actionW=glyphOnly?0:measure.action,wordsW=glyphOnly?12:measure.words;
      const nameW=hasName?measure.name:0,idW=hasName?measure.id+8:0;
      const subW=wordsW+(actionW?8+actionW:0),width=Math.max(nameW+idW,subW);
      const hitPad=coarse?8:4,hitWidth=Math.max(coarse?44:0,actionW+hitPad*2);
      function tryAt(side,align,axis,gap,pin,yOverride) {
        const nameLeft=align==='center'?-nameW/2:align==='left'?idW:-nameW;
        const wordLeft=align==='center'?(hasName?measure.wordStart:-wordsW/2):align==='left'?0:-subW;
        const l=axis+Math.min(hasName?nameLeft-idW:Infinity,wordLeft-slot);
        const r=axis+Math.max(hasName?nameLeft+nameW:-Infinity,wordLeft+subW);
        let y=yOverride;
        if(y===undefined) {
          if(side==='above') {
            let top=anchor.top;
            if(finger && finger.x+22+gap>l && finger.x-22-gap<r)top=Math.min(top,finger.y-38);
            y=top-gap-height;
          } else if(side==='below')y=anchor.bottom+gap;
          else y=anchor.y-(hasName?9:height/2);
        }
        const box={left:l,right:r,top:y,bottom:y+height};
        const targetHits=(rect,t,gutter)=>{const dx=t.x-clamp(t.x,rect.left,rect.right),dy=t.y-clamp(t.y,rect.top,rect.bottom);return dx*dx+dy*dy<(t.radius+gutter)**2;};
        if(targets.some(t=>targetHits(box,t,8)))return null;
        let hit=null,word=null;
        if(actionW) {
          const x=axis+wordLeft+wordsW+8,top=y+(hasName?22:0),mid=x+actionW/2;
          word={left:x,right:x+actionW,top,bottom:top+16};
          hit={left:mid-hitWidth/2,right:mid+hitWidth/2,top:side==='below'?top:top+16-(coarse?44:24),bottom:side==='below'?top+(coarse?44:24):top+16};
          for(const t of targets) {
            if(!targetHits(hit,t,0))continue;
            const trims=[];
            if(t.x<word.left)trims.push({...hit,left:Math.max(hit.left,Math.min(word.left,t.x+t.radius))});
            if(t.x>word.right)trims.push({...hit,right:Math.min(hit.right,Math.max(word.right,t.x-t.radius))});
            if(t.y<word.top)trims.push({...hit,top:Math.max(hit.top,Math.min(word.top,t.y+t.radius))});
            if(t.y>word.bottom)trims.push({...hit,bottom:Math.min(hit.bottom,Math.max(word.bottom,t.y-t.radius))});
            hit=trims.find(h=>!targetHits(h,t,0));
            if(!hit)return null;
          }
          // Projected coordinates can subtract to 43.99999999999994 for a
          // full 44px hit. Reject actual trims and normalize the CSS size below.
          if(coarse && (hit.right-hit.left<44-1e-6 || hit.bottom-hit.top<44-1e-6))return null;
        }
        const footprint=hit?union(box,hit):box;
        if(footprint.left<safe.left-.5 || footprint.right>safe.right+.5 || footprint.top<safe.top-.5 || footprint.bottom>safe.bottom+.5 ||
          blocks.some(b=>overlaps(footprint,b,8)) || (finger && overlaps(footprint,{left:finger.x-22,right:finger.x+22,top:finger.y-38,bottom:Infinity},8)))return null;
        if(!pin && lines.some(([a,b])=>segmentHits(a,b,box)))return null;
        return {side,align,x:axis,y,offset:axis-anchor.x,nameLeft,wordLeft,hit,word,box,footprint,form,pinned:pin};
      }
      // Keep a living label's alignment and displacement until it can no longer fit.
      for(const [gap,pin] of priority<=2?[[8,false],[8,true],[16,true]]:[[8,false]]) {
        for(const side of modes) {
          if(side==='below' && finger)continue;
          if(side==='left' || side==='right'){
            const right=side==='right';
            const p=tryAt(side,right?'left':'right',right?anchor.right+gap+slot+(actionW?hitPad:0):anchor.left-gap-(actionW?hitPad:0),gap,pin);
            if(p)return p;
            continue;
          }
          const sh=Math.min(width*.2,Math.max(8,width-8)),pad=actionW?hitPad:0;
          const options=[];
          if(prior?.side===side && prior.form===form)options.push([prior.align,anchor.x+prior.offset]);
          options.push(['center',anchor.x],['left',anchor.x-sh],['right',anchor.x+sh],['left',anchor.x+slot-8],['right',anchor.x+8]);
          const loL=Math.max(safe.left+slot+pad,anchor.x+8-width),hiL=Math.min(safe.right-width-pad,anchor.x-8);
          const loR=Math.max(safe.left+width+pad,anchor.x+8),hiR=Math.min(safe.right-pad,anchor.x+width-8);
          if(loL<=hiL)options.push(['left',clamp(anchor.x-sh,loL,hiL)]);
          if(loR<=hiR)options.push(['right',clamp(anchor.x+sh,loR,hiR)]);
          for(const [align,axis] of options){const p=tryAt(side,align,axis,gap,pin);if(p)return p;}
        }
        if(pin && gap===16 && finger){
          for(const [side,align,x] of [['right','left',finger.x+38+slot],['left','right',finger.x-38]]){
            const p=tryAt(side,align,x,16,true,finger.y-38-height);if(p)return p;
          }
        }
      }
      // In a short room the pinned editor can occupy the upper slot and a
      // sensor can own the lower one. Slide the receipt past their touch halos
      // before dropping an actionable Undo or Retry from the scan.
      if(statusOnly && actionW && !finger){
        const obstacles=[...blocks,...targets.map(t=>({left:t.x-t.radius,right:t.x+t.radius,bottom:t.y+t.radius}))];
        const tops=[anchor.y+8,anchor.bottom+8,...obstacles.map(b=>b.bottom+8)].sort((a,b)=>a-b);
        const rightEdge=wordsW+8+(actionW+hitWidth)/2;
        const leftLimit=safe.left+slot,rightLimit=safe.right-rightEdge;
        const axes=[leftLimit,rightLimit,...obstacles.flatMap(b=>[b.left-rightEdge-8,b.right+slot+8])]
          .filter(x=>x>=leftLimit && x<=rightLimit)
          .sort((a,b)=>Math.abs(a+wordsW/2-anchor.x)-Math.abs(b+wordsW/2-anchor.x));
        for(const top of tops){
          if(top<anchor.y || top>anchor.bottom+(coarse?88:48))continue;
          const slots=[['right','left',anchor.right+8+slot+hitPad],['left','right',anchor.left-8-hitPad]];
          if(top>=anchor.bottom+8)slots.unshift(['below','center',anchor.x],...axes.map(x=>['below','left',x]));
          for(const [side,align,x] of slots){
            const p=tryAt(side,align,x,8,true,top);if(p)return p;
          }
        }
      }
    }
    return null;
  }
  const renderedRings=new WeakMap();
  function ringPolygons(el) {
    const data=renderedRings.get(el);
    return data ? data.drawn.filter(({shape})=>shape).map(({node,shape})=>({node,x:data.x,y:data.y,
      points:shape.points.map(p=>({x:data.x+p.x,y:data.y+p.y}))})) : [];
  }
  function queueLabelLayout(root) {
    if(queuedLabels.has(root))return;
    queuedLabels.add(root);
    queueMicrotask(()=>{queuedLabels.delete(root);if(root.isConnected)layoutScanLabels(root);});
  }
  function layoutScanLabels(root) {
    const scope=root.closest('.apt-home-shell')||root, origin=root.getBoundingClientRect();
    const active=[...root.querySelectorAll('.ds-scan-fixture:not([hidden])')].filter(el=>labelInputs.has(el));
    if(!active.length){for(const ring of root.querySelectorAll('.ds-scan-ring[style]'))if(ring.style.clipPath)ring.style.clipPath='';return;}
    const localRect=el=>{const r=el.getBoundingClientRect();return {left:r.left-origin.left,right:r.right-origin.left,top:r.top-origin.top,bottom:r.bottom-origin.top};};
    const shown=el=>el.getClientRects().length && !el.closest('[hidden],[inert]');
    const blocks=[],targets=[],lines=[];
    for(const el of scope.querySelectorAll('[data-apt-label-avoid],.ds-den-place-button,.ds-den-controls-corner,.den-mode,.ds-scan-view button,.ds-scan-view-popup,.den-scan-mark-name[data-shown],.den-scene-mark:focus-visible .den-scan-mark-name')) {
      const r=localRect(el);if(shown(el)&&r.right>r.left&&r.bottom>r.top)blocks.push(r);
    }
    for(const el of scope.querySelectorAll('.ds-scan-mark,.den-scene-mark')){
      if(!shown(el))continue;const r=localRect(el);
      if(r.right>r.left)targets.push({owner:el.closest('.ds-scan-fixture'),x:(r.left+r.right)/2,y:(r.top+r.bottom)/2,radius:(r.right-r.left)/2});
    }
    const rail=scope.querySelector('.ds-scan-rail:not([hidden])'), tray=scope.querySelector('.ds-den-tray[data-open=true]');
    const railBottom=rail?localRect(rail).bottom+8:-Infinity, trayRect=tray?localRect(tray):null;
    const rings=[];
    for(const el of root.querySelectorAll('.ds-scan-fixture:not([hidden])')) {
      for(const {node,x,y,points} of ringPolygons(el)){
        points.forEach((p,i)=>lines.push([p,points[(i+1)%points.length]]));
        rings.push({node,x,y});
      }
    }
    const pinned=[];
    active.sort((a,b)=>labelInputs.get(a).priority-labelInputs.get(b).priority || labelInputs.get(b).since-labelInputs.get(a).since);
    for(const el of active) {
      const input=labelInputs.get(el), label=el.querySelector('.ds-scan-label'), name=label.querySelector('.ds-scan-label-name'),
        id=name.firstElementChild,words=label.querySelector('.ds-scan-label-words'),button=words.querySelector('button');
      const {center,anchor,priority,coarse,bounds}=input,phone=el.dataset.size==='phone',pad=phone?12:16;
      const safe={left:Math.max(pad,bounds.left),right:Math.min(root.clientWidth-pad,bounds.right),
        top:Math.max(pad,railBottom),bottom:Math.min(root.clientHeight-pad,bounds.bottom)};
      if(trayRect){if(phone)safe.bottom=Math.min(safe.bottom,trayRect.top-8);else safe.right=Math.min(safe.right,trayRect.left-8);}

      const measure={id:id.getBoundingClientRect().width,name:name.getBoundingClientRect().width,words:words.offsetWidth,
        action:button?.firstElementChild.offsetWidth||0,wordStart:parseFloat(words.style.getPropertyValue('--word-start'))||0,glyph:label.dataset.glyph};
      const found=placeScanLabel({anchor,safe,blocks,targets:targets.filter(t=>t.owner!==el),lines,
        finger:input.finger,priority,prior:input.prior,measure,coarse,statusOnly:input.statusOnly});
      const now=performance.now();
      if(!found){input.blocked=true;input.clearAt=0;
        if(label.dataset.placement!=='hidden')label.dataset.placement='hidden';
        if(!label.inert)label.inert=true;continue;}
      if(input.blocked){input.clearAt ||= now;if(now-input.clearAt<120)continue;input.blocked=false;}
      input.prior=found;blocks.push(found.footprint);if(found.pinned)pinned.push(found.box);
      if(label.dataset.placement!==found.form)label.dataset.placement=found.form;
      if(label.inert)label.inert=false;
      if(el.dataset.labelSide!==found.side)el.dataset.labelSide=found.side;
      setStyle(el,'--tag-x',(found.x-Math.round(center.x))+'px');setStyle(el,'--tag-y',(found.y-Math.round(center.y))+'px');
      setStyle(label,'--name-left',found.nameLeft+'px');setStyle(label,'--sub-left',found.wordLeft+'px');
      if(button && found.hit){
        const hit=found.hit,word=found.word;
        setStyle(button,'--hit-x',(hit.left-word.left)+'px');setStyle(button,'--hit-y',(hit.top-word.top)+'px');
        setStyle(button,'--hit-w',Math.max(coarse?44:0,hit.right-hit.left)+'px');
        setStyle(button,'--hit-h',Math.max(coarse?44:0,hit.bottom-hit.top)+'px');
      }
    }
    for(const {node: ring,x:cx,y:cy} of rings) {
      const holes=pinned.map(b=>{const x=b.left-cx-4,y=b.top-cy-4,w=b.right-b.left+8,h=b.bottom-b.top+8;return 'M'+x+' '+y+'h'+w+'v'+h+'h'+(-w)+'Z';});
      const clip=holes.length?'path(evenodd,"M-10000 -10000H10000V10000H-10000Z '+holes.join(' ')+'")':'';
      if(ring.style.clipPath!==clip)ring.style.clipPath=clip;
    }
  }

  function Ring({node,start=false,holding=false,trail=false}) {
    return <g ref={node} className={trail?'ds-scan-trail':'ds-scan-ring'+(start?' ds-scan-start':'')}><path className="under" pathLength={holding?100:undefined}/><path className="over" pathLength={holding?100:undefined}/></g>;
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
    const initial={scale:canvas.style.scale,origin:canvas.style.transformOrigin,transition:canvas.style.transitionProperty};
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    zooms.set(presentation,state);canvas.style.transitionProperty='none';canvas.style.transformOrigin=x+'px '+y+'px';
    function reset() {
      cancelAnimationFrame(state.frame);zooms.delete(presentation);
      canvas.style.scale=initial.scale;canvas.style.transformOrigin=initial.origin;canvas.style.transitionProperty=initial.transition;presentation.frame();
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
  function DenHueScanControls({row,canLevel,canWarmth,level,kelvin,busy,size,onPreview,onCommit,onBegin,onCancel,onDone,announce}) {
    const [field,setField]=useState(null),host=useRef(null),restoreFocus=useRef(null);
    const supportedWarmth=row.channels.includes('kelvin') && Number.isFinite(row.minKelvin) && row.minKelvin>0 && row.maxKelvin>row.minKelvin;
    const enabled=field==='kelvin'?canWarmth:canLevel;
    const active=enabled?field:null;
    function open(next) {
      restoreFocus.current=next?'input[type=range]':'[data-op="'+field+'"]';
      setField(next);
    }
    useLayoutEffect(()=>{
      if(field && !enabled){onCancel();restoreFocus.current='[data-op=brightness]:enabled';setField(null);}
    },[field,enabled]);
    useLayoutEffect(()=>{
      const box=host.current,selector=restoreFocus.current;if(!box || !selector)return;
      let frame=0;
      function transfer(){
        if(document.activeElement!==document.body && !box.contains(document.activeElement)){restoreFocus.current=null;return;}
        const el=box.querySelector(selector);
        if(!el||el.disabled){restoreFocus.current=null;return;}
        el.focus({preventScroll:true});
        if(document.activeElement===el)restoreFocus.current=null;
        else frame=requestAnimationFrame(transfer);
      }
      transfer();return ()=>cancelAnimationFrame(frame);
    },[active]);
    const warmth=field==='kelvin',name=row.number+' '+row.name;
    const choices=[...(row.channels.includes('brightness')?['brightness']:[]),...(supportedWarmth?['kelvin']:[])];
    function keys(e){
      if(e.key==='Escape' || active && e.key==='Enter' && e.target.matches('input[type=range]')){
        e.preventDefault();e.stopPropagation();
        if(active)open(null);else onDone();
      }
    }
    function stop(e){e.stopPropagation();}
    return <div className="ds-vf-panel ds-hue-panel" ref={host} data-hue-panel="" data-apt-input-owner="fixture-controls"
      data-aim-ignore="true" data-apt-label-avoid="" role="dialog" aria-modal="false" aria-label={'Socket '+name+', in-room controls'}
      onPointerDown={stop} onPointerUp={stop} onClick={stop} onDoubleClick={stop} onWheel={stop} onKeyDown={keys}>
      <div className="ds-vf-family-line"><span className="ds-vf-socket">{row.number}</span><span className="ds-hue-name">{row.name}</span>
        {active && <button className="ds-vf-done" type="button" onClick={()=>open(null)}>Done</button>}
      </div>
      <div className="ds-vf-lower">{active ?
        <DS.Slider key={field} fill size={size} kind={warmth?'warmth':'level'} role="neutral" label={warmth?'Warmth':'Brightness'}
          ariaLabel={name+(warmth?' warmth':' brightness')} min={warmth?row.minKelvin:0} max={warmth?row.maxKelvin:100}
          step={warmth?100:1} value={warmth?kelvin:level} disabled={busy}
          interaction={{start:()=>onBegin(field),cancel:onCancel,cancelKeysOnBlur:true,onEscape:()=>open(null)}}
          onValueChange={value=>onPreview(field,value)} onValueCommitted={value=>onCommit(field,value)} onAnnounce={announce}/>
        : <div className="ds-vf-summary" role="group" aria-label="Bulb controls">
          {choices.map(key=>{
            const warm=key==='kelvin',value=warm?(Number.isFinite(kelvin)?kelvin+' K':'Off'):levelText(level);
            return <button key={key} type="button" data-op={key} disabled={busy || !(warm?canWarmth:canLevel)}
              aria-label={'Adjust '+name+(warm?' warmth, ':' brightness, ')+value} aria-expanded="false"
              onClick={()=>open(key)}>{warm?'Warmth':'Brightness'} <strong>{value}</strong></button>;
          })}</div>}
      </div>
    </div>;
  }

  function Fixture({engine,registered,row,scan,presentation,announce}) {
    const fx=scan.fixtures,id=row.id,virtual=row.mode==='virtual',selected=scan.selectedId===id || scan.selectedId===registered.fixture_id;
    const hueSelected=scan.hueEditorId===id;
    const [hover,setHover]=useState(false),[focus,setFocus]=useState(false),[gesture,setGesture]=useState(null);
    const node=useRef(null),target=useRef(null),control=useRef(null),current=useRef(null),geo=useRef(null);
    const activeRing=useRef(null),startRing=useRef(null),handle=useRef(null),pool=useRef(null),fresh=useRef(null);
    const trailRing=useRef(null),visual=useRef({ring:null,light:0,velocity:0,alpha:1});
    const startedByPointer=useRef(false);
    const zoomRestore=useRef(null);
    const lastPlacement=useRef(null);
    const editor=useRef(null),editOwner=useRef(null),editorFrameY=useRef(0);
    const [preview,setPreview]=useState(null);
    const entry=fx.receipt(id),delivery=entry?.delivery.getState();
    const modeledLines=React.useSyncExternalStore(DS.denScanModelFeedback.subscribe,DS.denScanModelFeedback.get);
    const modelLine=virtual && modeledLines.get(id);
    const trayFailure=!scan.open && delivery?.phase==='failed' && !['save','withdraw'].includes(entry.op);
    const line=fx.line(id,'room') || (trayFailure?fx.line(id,'tray'):null);
    const bridgeOffline = !virtual && fx.connection==='offline' && !scan.offline;
    const disconnected = !virtual && (scan.offline || bridgeOffline);
    const copy=bridgeOffline?{text:'Offline',tone:'wrong',glyph:'offline'}:
      disconnected?{text:'Offline',tone:'muted'}:modelLine || scanCopy(row,fx,gesture,line);
    const displayRow=row.lastKnown || row;
    const startLevel=displayRow.on===false?0:displayRow.brightness;
    const title=row.number+' '+row.name;
    const phase=line && !disconnected ? delivery?.phase : null;
    useEffect(()=>{
      if(!phase || !entry) {announce(id,'');return;}
      const power=entry.channel==='power', warmth=entry.channel==='kelvin';
      const amount=power?(entry.value?'on':'off'):warmth?receiptKelvin(row,entry,phase)+' K':levelText(entry.value).toLowerCase();
      const previous=power?(row.on?'on':'off'):warmth?row.kelvin+' K':levelText(startLevel).toLowerCase();
      if(phase==='sending') announce(id,title+', '+(power?'turning '+amount:'sending '+amount));
      else if(phase==='confirmed') announce(id,title+', confirmed '+amount);
      else if(phase==='restored') announce(id,title+' restored to '+amount);
      else if(phase==='failed') announce(id,title+' couldn’t confirm '+amount+'. Last confirmed '+previous+'.');
    },[id,title,phase,entry?.request,entry?.channel,entry?.value,row.on,row.kelvin,startLevel,announce]);
    useEffect(()=>()=>announce(id,''),[id,announce]);
    const asked=delivery?.phase==='sending' ? (entry.channel==='brightness'?entry.value:
      entry.channel==='power'&&!entry.value?0:null) : null;
    const usable=!!(row.available && row.readback && !disconnected),canLevel=usable && !virtual && row.channels.includes('brightness');
    const known=!disconnected && row.readback && (usable || row.reason==='read_only');
    const canWarmth=usable && !virtual && row.on && row.channels.includes('kelvin') && Number.isFinite(row.kelvin) &&
      Number.isFinite(row.minKelvin) && row.minKelvin>0 && row.maxKelvin>row.minKelvin;
    const showEditor=!virtual && hueSelected && !scan.cameraOpen && row.verified && known && (row.channels.includes('brightness') || canWarmth);
    const editLive=showEditor && !fx.busy && preview && fx.gestureCurrent(id,editOwner.current);
    const level=clamp(gesture?.value ?? (editLive && preview.field==='brightness'?preview.value:null) ?? asked ?? startLevel ?? 0,0,100);
    const kelvin=(editLive && preview.field==='kelvin'?preview.value:null) ??
      (delivery?.phase==='sending' && entry.channel==='kelvin'?entry.value:null) ?? row.kelvin ?? row.lastKelvin;
    function cancelExact(){editOwner.current=null;setPreview(null);}
    const editorPlaced=()=>!node.current?.hidden && editor.current?.hasAttribute('data-placed');
    function beginExact(field){
      if(!editorPlaced() || fx.busy || !(field==='kelvin'?canWarmth:canLevel))return false;
      editOwner.current=fx.captureGesture(id);
      if(!fx.gestureCurrent(id,editOwner.current)){editOwner.current=null;return false;}
      fx.preview(id);return true;
    }
    function commitExact(field,value){
      const owner=editOwner.current;
      cancelExact();
      if(!editorPlaced() || !owner || !fx.gestureCurrent(id,owner)){
        announce(id,'Room changed, nothing sent');return;
      }
      if(field==='brightness')send(value,owner);
      else if(canWarmth && !fx.busy && value!==row.kelvin)fx.change(id,'kelvin',value,'room',owner);
    }
    useLayoutEffect(()=>{if(!showEditor)cancelExact();},[showEditor]);
    useLayoutEffect(()=>()=>{
      if(editorFrameY.current){editorFrameY.current=0;engine?.setDenVirtualFrame?.(id,null);}
    },[engine,id,showEditor]);
    const witnessing=!virtual && !disconnected && scan.setupWitnessId===id;
    const visible=witnessing || hover || focus || selected || !!gesture || !!line || !!modelLine;
    const showRing=(visible || (!virtual && scan.echo==='light')) && known && (!virtual || ['02','03'].includes(row.number));
    const view=scan.view||scan.geometry||{}, lighting=view.lighting!==false;
    const index=Number(row.number)-1, anchor=registered.display_anchor_m;
    const held=!!gesture?.armed,detent=!!gesture?.detent,free=!!gesture?.left && !detent;
    // A tap may preview and confirm the same number in one React update.
    // Reconcile the visible light with each new receipt, including Undo.
    useLayoutEffect(()=>{
      if(virtual || !engine?.setDenScanBulb)return;
      const v=visual.current,target=known?level:0;
      const initial=v.ring==null || v.known!==known,changed=v.target!==target;
      const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
      const changingBand=held && (detent!==v.detent || free && !v.free);
      const begin=performance.now(),fromLight=v.light,fromRing=v.ring;
      const spring=!reduced && known && showRing && changed && (!held || changingBand);
      const crossfade=reduced && known && showRing && changed && !held;
      const duration=held?120:showRing?200:400;
      let previous=begin,raf=0;
      Object.assign(v,{target,known,free,detent,trail:crossfade?fromRing:null});
      if(initial){v.light=v.ring=target;v.velocity=0;}
      if(!spring){v.ring=target;v.velocity=0;}
      function frame(now) {
        const progress=initial?1:clamp((now-begin)/duration,0,1);
        let finished=progress===1;
        if(spring) {
          // Catch up after a dropped frame without feeding a long step to the spring.
          let elapsed=Math.min(.5,Math.max(0,(now-previous)/1000));
          while(elapsed>1e-6) {
            const dt=Math.min(elapsed,1/120);
            const accel=(held?986.96:322.27)*(target-v.ring)-(held?53.407:35.904)*v.velocity;
            v.velocity+=accel*dt;v.ring+=v.velocity*dt;elapsed-=dt;
          }
          finished=Math.abs(v.ring-target)<.025 && Math.abs(v.velocity)<.5;
          if(finished){v.ring=target;v.velocity=0;}
          v.light=v.ring;
        }else {
          const t=held?progress:1-(1-progress)**2;
          v.light=finished?target:fromLight+(target-fromLight)*t;
        }
        previous=now;v.alpha=crossfade && !finished?progress:1;
        if(finished)v.trail=null;
        const value=clamp(v.light,0,100);
        engine.setDenScanBulb(index,anchor,known && lighting?value:0,kelvinColor(kelvin));
        const glow=node.current?.querySelector('.ds-scan-glow');
        if(glow){glow.style.setProperty('--level',value/100);glow.style.setProperty('--glow-size',(16+56*value/100)+'px');glow.hidden=value<.01;}
        presentation?.frame?.();
        if(!finished && (spring || crossfade || v.light!==target))raf=requestAnimationFrame(frame);
      }
      frame(begin);
      return ()=>cancelAnimationFrame(raf);
    },[engine,index,anchor,virtual,level,kelvin,known,lighting,showRing,held,detent,free,presentation,phase,entry?.request]);
    useLayoutEffect(()=>()=>{if(!virtual)engine?.setDenScanBulb?.(index,null,0);},[engine,index,virtual]);
    const color=virtual?'var(--ds-color-virtual-9, #b8d8ff)':!known || !level?'var(--ds-color-text-muted,#a1a1a1)':
      kelvinColor(Math.max(kelvin||2700,2700));
    const offline=copy.glyph==='offline' && !scan.offline,newDevice=!disconnected && row.reason==='verified_readbacks_required';
    function update(g) {
      if(g && !current.current)announce(id,'');
      current.current=g;setGesture(g?{...g}:null);
    }
    function stop(cancelled) {
      const g=current.current;if(!g)return;
      startedByPointer.current=false;
      if(g.orbit)scan.geometry?.endOrbit?.(cancelled);
      clearTimeout(g.timer);update(null);
      if(cancelled)announce(id,'Cancelled, nothing sent');
      if(g.zoomed)zoomRestore.current?.(false);
    }
    function send(value,owner=fx.captureGesture(id)) {
      if(!canLevel || fx.busy || value===startLevel)return;
      if(!fx.gestureCurrent(id,owner)){announce(id,'Room changed, nothing sent');return;}
      fx.change(id,value?'brightness':'power',value||false,'room',owner);
    }
    const focusControl=()=>control.current?.focus({preventScroll:true});
    const choose=()=>scan.selectFixture?.(id);
    const toggle=()=>scan.selectFixture?.((virtual?selected:hueSelected)?null:id);
    function begin(e) {
      if (e.button!==0 || !e.isPrimary || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || current.current) return;
      if(virtual)return;
      e.stopPropagation();
      const touch=e.pointerType==='touch',now=performance.now();
      const g={pointer:e.pointerId,touch,x:e.clientX,y:e.clientY,t:now,start:asked??startLevel??0,value:asked??startLevel??0,owner:fx.captureGesture(id),
        fingerX:e.clientX,fingerY:e.clientY,previous:0,held:false,armed:false,caught:false,detent:false,left:false,history:[]};
      if(canLevel)fx.preview(id);
      if(touch && canLevel) g.timer=setTimeout(()=>{
        if(current.current?.pointer!==g.pointer)return;
        g.held=true;choose();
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
      g.fingerX=e.clientX;g.fingerY=e.clientY;
      if(g.orbit){e.stopPropagation();scan.geometry?.moveOrbit?.(e.clientX-g.x,e.clientY-g.y);return;}
      const distance=Math.hypot(e.clientX-g.x,e.clientY-g.y);
      if(!g.armed && distance>(g.touch?(g.held?10:8):5)) {
        if(!canLevel || (g.touch?!g.held:performance.now()-g.t<150)) {
          clearTimeout(g.timer);g.orbit=true;
          if(scan.geometry?.beginOrbit?.())scan.geometry.moveOrbit(e.clientX-g.x,e.clientY-g.y);
          update(g);return;
        }
        g.armed=true;choose();
      }
      if(!g.armed)return;
      e.preventDefault();e.stopPropagation();
      const box=node.current.parentElement.getBoundingClientRect(),x=e.clientX-box.left,y=e.clientY-box.top;
      const p=geometry.metric.local(x,y);if(!p)return;
      const d=Math.hypot(p.x,p.y),r=radius(g.start),angle=Math.atan2(p.y,p.x);
      const start=geometry.metric.screen(Math.cos(angle)*r,Math.sin(angle)*r);
      if(!g.caught && (!g.touch || distance>=12) && ((g.previous-r)*(d-r)<=0 || Math.abs(d-r)<=.02)){
        g.caught=true;if(g.touch)navigator.vibrate?.(8);
      }
      g.previous=d;g.angle=angle;
      if(g.caught) {
        const raw=clamp((d-.14)/1.16*100,0,100),px=Math.hypot(x-start.x,y-start.y),gap=Math.abs(raw-g.start);
        let value=g.start;
        if(g.left && (gap<=4 || px<=6)){if(!g.detent && g.touch)navigator.vibrate?.(8);g.detent=true;}
        if(gap>6 && px>9){g.left=true;g.detent=false;}
        if(g.left && !g.detent) value=d<=.14?0:g.touch?Math.max(5,Math.round(raw/5)*5):Math.max(1,Math.round(raw));
        g.value=value;
        if(g.touch) {
          const now=performance.now();
          // Retain the last sample before the 100ms lift guard plus newer
          // samples, even when a high-frequency digitizer moves slowly.
          while(g.history.length>1 && g.history[1].time<=now-100)g.history.shift();
          g.history.push({time:now,value,free:g.left&&!g.detent});
        }
      }
      update(g);
    }
    function end(e) {
      const g=current.current;if(!g || g.pointer!==e.pointerId)return;
      e.stopPropagation();
      const stable=g.touch?g.history.filter(h=>h.time<=performance.now()-100).at(-1):null;
      const touchLift=g.touch?stable?.value??g.start:g.value;
      if(!g.orbit && !g.armed && !g.held)toggle();
      if(g.caught && (g.touch?stable?.free:g.left && !g.detent)) {choose();send(touchLift,g.owner);}
      if(g.armed && touchLift===g.start)announce(id,title+', unchanged');
      stop(false);startedByPointer.current=false;
    }
    function keys(e) {
      if(e.key==='Enter' && showEditor){
        e.preventDefault();e.stopPropagation();editor.current?.querySelector('[data-op]:enabled')?.focus();return;
      }
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(current.current)stop(true);else{
        scan.selectFixture?.(null);node.current.closest('[data-den-scan-room]')?.focus();}return;}
      if(!e.metaKey && !e.ctrlKey && !e.altKey && (e.key==='Home' || e.key.toLowerCase()==='h')) {
        e.preventDefault();e.stopPropagation();scan.resetView?.();return;
      }
      if(!Object.hasOwn(rangeKeys,e.key)) {
        if(e.key==='End') {e.preventDefault();e.stopPropagation();}
        return;
      }
      e.preventDefault();e.stopPropagation();if(!canLevel || fx.busy)return;
      let g=current.current;
      if(!g) {const initial=asked??startLevel;fx.preview(id);g={key:true,keys:new Set(),start:initial,value:initial,armed:true,caught:true,owner:fx.captureGesture(id)};}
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
      const box=editor.current;
      if(box){
        const root=el.parentElement, pad=8, width=box.offsetWidth, height=box.offsetHeight;
        const origin=root.getBoundingClientRect(),shell=root.closest('.apt-home-shell');
        const tray=scan.open && shell?.querySelector('.ds-den-tray[data-open=true]');
        const trayRect=tray && tray.getBoundingClientRect(), sheet=tray?.dataset?.band==='phone';
        const right=Math.min(root.clientWidth-pad,bounds.right,trayRect && !sheet?trayRect.left-origin.left-pad:Infinity);
        const bottom=Math.min(root.clientHeight-pad,bounds.bottom,trayRect && sheet?trayRect.top-origin.top-pad:Infinity);
        const minX=Math.max(pad,bounds.left),maxX=right-width;
        const minY=Math.max(pad,bounds.top),maxY=bottom-height;
        if(maxX<minX || maxY<minY || x>right+pad || y>bottom+pad){
          if(box.hasAttribute('data-placed')){
            box.removeAttribute('data-placed');
            if(editOwner.current)cancelExact();
          }
          if(editorFrameY.current){editorFrameY.current=0;engine?.setDenVirtualFrame?.(id,null);}
        }else{
          const preferredX=clamp(x-width/2,minX,maxX);
          const chrome=Array.from(shell?.querySelectorAll('.den-place,.ds-den-controls-corner,.ds-scan-rail,.den-mode,.ds-scan-view')||[])
            .map(n=>n.getBoundingClientRect()).filter(r=>r.width&&r.height)
            .map(r=>({left:r.left-origin.left,right:r.right-origin.left,top:r.top-origin.top,bottom:r.bottom-origin.top}));
          const gap=fx.size==='phone'||matchMedia('(pointer:coarse)').matches?28:20;
          const baseY=y-editorFrameY.current,ideal=baseY-gap-height;
          // Prefer a small horizontal offset around the place picker to moving the
          // room. Only translate the registered camera if the panel needs headroom.
          const xs=[preferredX,...chrome.flatMap(r=>[r.right+pad,r.left-pad-width])];
          const ys=[ideal,minY,...chrome.flatMap(r=>[r.bottom+pad,r.top-pad-height])];
          let best=null;
          for(const candidateX of xs)for(const candidateY of ys){
            const left=clamp(candidateX,minX,maxX),top=clamp(candidateY,minY,maxY);
            const dy=Math.max(0,Math.round(top-ideal));
            const rect={left,right:left+width,top,bottom:top+height};
            const collisions=chrome.filter(r=>overlaps(rect,r,4)).length;
            const outside=baseY+dy+gap>bottom+pad || x<left || x>rect.right;
            const score=collisions*1e5+(outside?1e4:0)+Math.abs(top-ideal)+dy*2+Math.abs(left-preferredX);
            if(!best||score<best.score)best={left,top,dy,score};
          }
          if(engine?.setDenVirtualFrame && Math.abs(editorFrameY.current-best.dy)>1){
            editorFrameY.current=best.dy;engine.setDenVirtualFrame(id,best.dy?{scale:1,dx:0,dy:best.dy}:null);return;
          }
          setStyle(box,'left',Math.round(best.left-x)+'px');setStyle(box,'top',Math.round(best.top-y)+'px');
          if(!box.hasAttribute('data-placed'))box.dataset.placed='';
        }
      }
      const v=visual.current;
      const r=virtual ? .30 : radius(clamp(v.ring??level,0,100));
      const ring=showRing?ringShape(metric,r,center,virtual?10:6.5):null;
      const start=gesture?.armed && gesture.value!==gesture.start ? ringShape(metric,radius(gesture.start),center,6.5):null;
      const startVisible=ringsClear(ring,start);
      paintPath(activeRing.current,ring);
      if(activeRing.current)activeRing.current.style.opacity=virtual?'1':String(v.alpha);
      const trail=!virtual && showRing && v.trail!=null?ringShape(metric,radius(v.trail),center,6.5):null;
      paintPath(trailRing.current,trail);
      if(trail)trailRing.current.style.opacity=String(1-v.alpha);
      paintPath(startRing.current,startVisible?start:null);
      if(handle.current) {
        const show=gesture?.armed && !gesture.key && ring;handle.current.style.display=show?'':'none';
        if(show){const angle=gesture.angle??0,p=metric.screen(r*Math.cos(angle),r*Math.sin(angle));
          const v={x:p.x-center.x,y:p.y-center.y},at=ring.outline?outlineHandle(ring.points,v.x,v.y):v;
          handle.current.setAttribute('transform','translate('+at.x+' '+at.y+')');}
      }
      const drawn=[{node:activeRing.current,shape:ring},{node:startRing.current,shape:startVisible?start:null}];
      if(ring || startVisible)renderedRings.set(el,{x,y,drawn});else renderedRings.delete(el);
      if(visible){
        const root=el.parentElement,rect=root.getBoundingClientRect(),touch=gesture?.touch;
        const coarse=fx.size==='phone'||matchMedia('(pointer:coarse)').matches;
        const half=coarse?22:(virtual?10:6.5),extent={x:center.x,y:center.y,left:center.x-half,right:center.x+half,top:center.y-half,bottom:center.y+half};
        for(const {shape} of drawn)if(shape)for(const p of shape.points){
          extent.left=Math.min(extent.left,x+p.x);extent.right=Math.max(extent.right,x+p.x);
          extent.top=Math.min(extent.top,y+p.y);extent.bottom=Math.max(extent.bottom,y+p.y);
        }
        const priority=gesture?.armed?1:copy.tone==='wrong'?2:line||modelLine?3:focus||selected?4:5;
        const data=lastPlacement.current||{};
        if(data.priority!==priority)data.since=performance.now();
        Object.assign(data,{center,anchor:extent,bounds,coarse,priority,statusOnly:showEditor&&!gesture,
          finger:touch?{x:(gesture.fingerX??gesture.x)-rect.left,y:(gesture.fingerY??gesture.y)-rect.top}:null});
        lastPlacement.current=data;labelInputs.set(el,data);queueLabelLayout(root);
      }else if(lastPlacement.current){
        lastPlacement.current=null;labelInputs.delete(el);queueLabelLayout(el.parentElement);
      }
      // The optical centre is the registered socket's plumb point on the z=0 floor.
      // Project the footprint corners through the same camera as the socket and ring.
      if(pool.current && virtual && lighting && known && level>0){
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
      const guard=e=>{
        const g=current.current;
        if(g?.pointer==null || g.orbit || !canLevel)return;
        if(e.type==='wheel' || e.pointerId!==g.pointer) {e.preventDefault();e.stopPropagation();}
      };
      const hide=()=>fx.hold(id,document.hidden,'page-visibility');
      window.addEventListener('wheel',guard,{capture:true,passive:false});
      window.addEventListener('pointerdown',guard,true);
      window.addEventListener('blur',cancel);window.addEventListener('keydown',key);document.addEventListener('visibilitychange',hide);
      return ()=>{window.removeEventListener('wheel',guard,true);window.removeEventListener('pointerdown',guard,true);
        window.removeEventListener('blur',cancel);window.removeEventListener('keydown',key);
        document.removeEventListener('visibilitychange',hide);clearTimeout(current.current?.timer);zoomRestore.current?.(true);};
    },[id,canLevel]);
    const w=virtual?14:9,h=virtual?20:13;
    return <div className="ds-scan-fixture" ref={node} data-scan-id={id} data-fixture-id={id}
      data-mode={row.mode} data-size={fx.size} data-owned={selected||focus||!!gesture} data-can-level={canLevel}
      data-lit={known&&level>0} data-offline={offline} data-new={newDevice} data-detent={gesture?.detent||undefined}
      data-setup-witness={witnessing ? (showRing ? 'ring' : 'glyph') : undefined}
      data-holding={gesture?.touch && !gesture.held && !gesture.orbit || undefined}
      data-gesture={gesture?.key?'key':gesture?.caught?'caught':gesture?.armed || gesture?.held?'armed':gesture?'pressed':undefined}
      style={{'--lamp':color,'--wash':virtual?color:kelvinColor(kelvin),
        '--level':level/100,'--glow-size':(16+56*level/100)+'px'}}>
      {virtual && <span ref={pool} hidden className="ds-scan-pool" aria-hidden="true"/>}
      {lighting && known && (!virtual || level>0) && <span className="ds-scan-glow" aria-hidden="true"/>}
      <svg className="ds-scan-rings" aria-hidden="true"><Ring node={startRing} start/><Ring node={trailRing} trail/><Ring node={activeRing} holding={gesture?.touch && !gesture.held}/></svg>
      <div ref={target} className="ds-scan-mark" data-apt-fixture-label={registered.fixture_id} data-den-scan-projected=""
        data-aim-ignore="true" onPointerEnter={e=>{if(e.pointerType!=='touch')setHover(true);}}
        onPointerDownCapture={begin} onPointerMoveCapture={move} onPointerUpCapture={end} onPointerCancel={()=>stop(true)}
        onLostPointerCapture={()=>{if(current.current)stop(true);}}>
        <svg className="ds-scan-glyph" aria-hidden="true" width={w} height={h} viewBox={'0 0 '+w+' '+h}>
          <rect className="under" x=".75" y=".75" width={w-1.5} height={h-1.5} rx="3.25"/>
          <rect className="body" x=".75" y=".75" width={w-1.5} height={h-1.5} rx="3.25"/>
          {witnessing && !showRing && <g className="ds-witness-outline" fill="none">
            <rect className="under" x="-3.75" y="-3.75" width={w+7.5} height={h+7.5} rx="7.75"/>
            <rect className="over" x="-3.75" y="-3.75" width={w+7.5} height={h+7.5} rx="7.75"/>
          </g>}</svg>
        {virtual?<button type="button" ref={control} data-den-scan-device="" aria-label={title+', modeled'} onClick={toggle}
          onFocus={()=>{setFocus(true);if(!startedByPointer.current)choose();}} onBlur={()=>setFocus(false)}/>:
          <input ref={control} type="range" data-den-scan-device="" min="0" max="100" step="5" value={level}
            aria-label={title} aria-valuenow={level} aria-valuetext={known?levelText(level):newDevice?'New device':
              row.reason==='receiver_operator_approval_required'?'Waiting for operator approval':'Offline'+(Number.isFinite(startLevel)?', last '+levelText(startLevel):'')}
            aria-disabled={!canLevel} onKeyDownCapture={keys} onKeyUpCapture={keyUp}
            onFocus={()=>{setFocus(true);if(!startedByPointer.current)choose();}} onBlur={()=>{setFocus(false);if(current.current?.key)stop(true);}}
            onChange={e=>{if(!current.current && canLevel)send(Number(e.target.value));}}/>}
      </div>
      <svg className="ds-scan-rings" aria-hidden="true"><g ref={handle} className="ds-scan-handle" data-caught={!!gesture?.caught}>
        <circle className="under" r={gesture?.caught?6:4.75}/><circle className="over" r={gesture?.caught?5:3.25}/></g></svg>
      {showEditor && !gesture && <div className="ds-vf-float ds-hue-float" data-hue-anchor="" data-size={fx.size} ref={editor}>
        <DenHueScanControls row={row} level={asked??startLevel??0} kelvin={delivery?.phase==='sending' && entry.channel==='kelvin'?entry.value:row.kelvin??row.lastKelvin}
          canLevel={canLevel} canWarmth={canWarmth} busy={fx.busy} size={fx.size} announce={text=>announce(id,text)}
          onBegin={beginExact} onPreview={(field,value)=>setPreview({field,value})} onCommit={commitExact} onCancel={cancelExact}
          onDone={()=>{focusControl();scan.selectFixture?.(null);}}/>
      </div>}
      <ScanLabel row={row} line={copy} visible={visible && (!showEditor || !!gesture || !!line)} select={choose} hold={(b,reason)=>{
        if(virtual)DS.denScanModelFeedback.hold(id,reason,b);else fx.hold(id,b,reason);
      }} action={act=>{
        focusControl();if(virtual)DS.denScanModelFeedback.history(id,'undo');else if(act==='undo')fx.undo(id);else fx.retry(id,'room');}}/>
    </div>;
  }
  function DenScanFixtures({engine,presentation,fixtures,scan}) {
    const [voice,setVoice]=useState(null);
    const announce=React.useCallback((id,text)=>{
      setVoice(previous=>{
        if(!text)return previous?.id===id?null:previous;
        return previous?.id===id && previous.text===text?previous:{id,text};
      });
    },[]);
    const latest=useRef(scan);latest.current=scan;
    const dismissibleId=scan.mode==='installed' ? scan.hueEditorId : !scan.open && scan.selectedId;
    useEffect(()=>{
      const canvas=engine?.renderer?.domElement, host=canvas?.parentElement;
      if(!host || !scan.active || !dismissibleId)return;
      let press=null;
      function down(e){
        if(press || e.target!==canvas || !e.isPrimary || e.button!==0 ||
            e.shiftKey || e.altKey || e.ctrlKey || e.metaKey){press=null;return;}
        press={id:e.pointerId,x:e.clientX,y:e.clientY,slop:e.pointerType==='touch'?8:5};
      }
      function move(e){
        if(press?.id===e.pointerId && Math.hypot(e.clientX-press.x,e.clientY-press.y)>press.slop)press=null;
      }
      function up(e){
        move(e);
        if(press?.id!==e.pointerId)return;
        press=null;
        // The camera captures the pointer on its host. Hit-test the release
        // against the scan itself so a fixture or panel keeps its own input.
        if(canvas.ownerDocument.elementFromPoint(e.clientX,e.clientY)===canvas)
          latest.current.selectFixture?.(null);
      }
      function cancel(){press=null;}
      const doc=canvas.ownerDocument;
      doc.addEventListener('pointerdown',down,true);
      host.addEventListener('pointermove',move,true);
      host.addEventListener('pointerup',up,true);
      host.addEventListener('pointercancel',cancel,true);
      host.addEventListener('lostpointercapture',cancel,true);
      window.addEventListener('blur',cancel);
      return ()=>{
        doc.removeEventListener('pointerdown',down,true);
        host.removeEventListener('pointermove',move,true);
        host.removeEventListener('pointerup',up,true);
        host.removeEventListener('pointercancel',cancel,true);
        host.removeEventListener('lostpointercapture',cancel,true);
        window.removeEventListener('blur',cancel);
      };
    },[engine,scan.active,dismissibleId]);
    const phone=scan?.fixtures?.size==='phone';
    useLayoutEffect(()=>{
      if (!engine?.setDenScanLayout || !scan?.active) return;
      engine.setDenScanLayout(true,phone);
      return ()=>engine.setDenScanLayout(false);
    },[engine,scan?.active,phone]);
    const installed=scan?.active && scan.mode==='installed';
    const virtual=scan?.active && scan.mode==='virtual';
    const lighting=scan.view?.lighting!==false,spotlights=scan.view?.spotlights!==false;
    useLayoutEffect(()=>{
      if(!scan.active)return;
      engine?.overlay?.setScanLightLayers?.(lighting,spotlights);
      return ()=>engine?.overlay?.setScanLightLayers?.(true,true);
    },[engine,scan.active,lighting,spotlights]);
    useLayoutEffect(()=>{
      if(!scan.active || !phone || lighting || scan.look!=='points')return;
      const canvas=engine?.renderer?.domElement;
      canvas?.setAttribute('data-den-unlit-phone','');
      return ()=>canvas?.removeAttribute('data-den-unlit-phone');
    },[engine,scan.active,scan.look,phone,lighting]);
    useLayoutEffect(()=>{
      if (!virtual || !engine) return;
      engine.setDenScanVirtual?.(true);
      engine.overlay?.setVirtualFixtureLayoutPreview?.(true);
      return ()=>{
        engine.setDenScanVirtual?.(false);
        engine.overlay?.setVirtualFixtureLayoutPreview?.(false);
      };
    },[engine,virtual]);
    // A bridge outage removes each bulb's contribution; the measured scan keeps its lighting-mode exposure.
    const dim=scan.view?.lighting===false || scan.offline ? 0 : scan.fixtures?.size==='phone' ? .45 : .6;
    const bridgeOnline=scan.fixtures?.connection==='online';
    useLayoutEffect(()=>{
      if(!installed || !engine?.setDenScanInstalled)return;
      engine.setDenScanInstalled(true,dim,bridgeOnline);
      return ()=>engine.setDenScanInstalled(false);
    },[engine,installed,dim,bridgeOnline]);
    useEffect(()=>{
      function key(e) {
        if(e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey)return;
        const t=e.target,stage=document.querySelector('[data-den-scan-room]');
        if(!stage || !stage.contains(t) && !t.closest?.('[data-scan-mark]'))return;
        const state=latest.current,k=e.key.toLowerCase();
        if(t.closest?.('[data-hue-panel]'))return;
        if (t.closest?.('[data-virtual-panel],[data-virtual-fixture]') &&
            (k === 'tab' || t.closest('[data-virtual-panel]'))) return;
        if(k==='n' || k==='p' || k==='tab') {
          const within=k==='tab'?'[data-den-scan-device],[data-scan-receipt-action],[data-hue-panel] button:enabled,[data-hue-panel] input:enabled':'[data-den-scan-device]';
          const controls=[...stage.querySelectorAll(within),...stage.parentElement.querySelectorAll('[data-scan-mark]')]
            .filter(el=>!el.closest('[hidden],[inert]') && el.getBoundingClientRect().width>0 && getComputedStyle(el).visibility!=='hidden');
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
        }else if((k==='home'||k==='h') && state.resetView){e.preventDefault();state.resetView();}
        else if(t===stage && k==='escape'){e.preventDefault();state.selectFixture?.(null);}
      }
      document.addEventListener('keydown',key);return ()=>document.removeEventListener('keydown',key);
    },[]);
    const fx=scan?.fixtures;if(!scan?.active || !fx)return null;
    return <><span className="ds-visually-hidden" data-den-scan-announcer="" aria-live="polite" aria-atomic="true">{voice?.text}</span>
      <span className="ds-visually-hidden" id="den-scan-key-help">Arrow keys orbit and tilt. Plus and minus zoom. Question mark opens Gestures and keys. H resets the view. N and P move between devices.</span>{fixtures.map(item=>{
      const id=fixtureKey(item.fixture_id,scan.mode,item.mount_id),row=id && fx.byId(id);
      if(!id || !validAnchor(item.display_anchor_m))return null;
      if (scan.mode === 'virtual' && row && fx.custom?.(id)) {
        return <DS.DenVirtualScanFixture key={id} engine={engine} registered={item} row={row} scan={scan} presentation={presentation}/>;
      }
      const n=/(?:mount-|fixture-)(\d+)/.exec(id)?.[1];
      const fallback={id,number:n,name:item.label||id,mode:scan.mode,on:null,brightness:null,verified:false,
        available:false,readback:false,channels:[],reason:fx.connection==='online'?'verified_readbacks_required':'offline'};
      return <Fixture key={id} engine={engine} registered={item} row={row||fallback} scan={scan} presentation={presentation} announce={announce}/>;
    })}</>;
  }
  Object.assign(DS,{DenScanFixtures,DenScanLabel:ScanLabel,DenHueScanControls,denScanFixtureGeometry:{plane,ringShape,fixtureKey,placeScanLabel,levelZoom,segmentHits,ringPolygons,
    zoomFor:presentation=>zooms.get(presentation)}});
})(window.HomeDS ||= {});
