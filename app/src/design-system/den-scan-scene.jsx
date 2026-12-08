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
        if (state.fixtures?.custom?.(id)) return;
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
    const view=window.HomeDenLabelsView;
    const labels=view?.registeredLabels?.(engine) || [];
    const radars=view?.registeredScanRadars?.(engine) || [];
    return types.flatMap(type=>{
      const label=(type.kind==='lens'?labels:radars).find(row=>row.id===type.id);
      if (!label) return [];
      return [{...type,box:label.box}];
    });
  }
  // The freestanding Pro has a silhouette. The wall plate shows its front face.
  function markPath(mark,project) {
    const {centre_m:c,size_m:s,yaw_deg:yaw}=mark.box;
    const base=project(c);
    if(!base?.visible)return null;
    if(mark.kind==='lens')return {base,path:'M-5 0a5 5 0 1 0 10 0a5 5 0 1 0 -10 0',facing:''};
    const angle=yaw*Math.PI/180, cos=Math.cos(angle),sin=Math.sin(angle);
    const local=(x,y,z)=>{
      const p=project([c[0]+cos*x-sin*y,c[1]+sin*x+cos*y,c[2]+z]);
      return p?.visible?{x:p.x-base.x,y:p.y-base.y}:null;
    };
    const corners=[];
    for(const y of mark.kind==='pro'?[-1,1]:[1])for(const [x,z] of [[-1,-1],[1,-1],[1,1],[-1,1]])
      corners.push(local(x*s[0]/2,y*s[1]/2,z*s[2]/2));
    if(corners.some(p=>!p))return null;
    function hull(points) {
      const half=ordered=>{
        const chain=[];
        for(const p of ordered) {
          while(chain.length>1) {
            const a=chain[chain.length-2],b=chain[chain.length-1];
            if((b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x)>0)break;
            chain.pop();
          }
          chain.push(p);
        }
        return chain.slice(0,-1);
      };
      const sorted=points.slice().sort((a,b)=>a.x-b.x || a.y-b.y);
      const full=[...half(sorted),...half(sorted.reverse())];
      const angular=full.filter((b,i)=>{
        const a=full[(i+full.length-1)%full.length],c=full[(i+1)%full.length];
        const ax=b.x-a.x,ay=b.y-a.y,bx=c.x-b.x,by=c.y-b.y;
        return Math.atan2(Math.abs(ax*by-ay*bx),ax*bx+ay*by)>Math.PI/9;
      });
      return angular.length>=3?angular:full;
    }
    let outline=mark.kind==='pro'?hull(corners):corners;
    const span=axis=>Math.max(...outline.map(p=>p[axis]))-Math.min(...outline.map(p=>p[axis]));
    if(Math.max(span('x'),span('y'))<12)outline=[{x:-6,y:-6},{x:6,y:-6},{x:6,y:6},{x:-6,y:6}];
    const xy=p=>p.x.toFixed(2)+' '+p.y.toFixed(2);
    const path='M'+outline.map(xy).join('L')+'Z';
    // Each corner shares a dash with the arm on its preceding edge. Keeping
    // the same number of segments lets CSS grow every arm towards its neighbour.
    const lengths=outline.map((p,i)=>Math.hypot(outline[(i+1)%outline.length].x-p.x,outline[(i+1)%outline.length].y-p.y));
    const arms=lengths.map(n=>Math.min(n/2,Math.max(3,Math.min(6,n/4))));
    function dashPattern(arms) {
      const result=[arms[0]];
      for(let i=0;i<arms.length;i++)result.push(Math.max(0,lengths[i]-2*arms[i]),arms[i]+(arms[i+1] || 0));
      return [...result,0].map(n=>n.toFixed(2)).join(' ');
    }
    const brackets=dashPattern(arms),solid=dashPattern(lengths.map(n=>n/2));
    const bounds=[...outline];let facing='';
    if(mark.kind==='pro') {
      const face=local(0,s[1]/2,0),head=local(0,s[1]/2+.30,0);
      if(face && head) {
        const dx=head.x-face.x,dy=head.y-face.y,len=Math.hypot(dx,dy);
        if(len>.1) {
          const nx=dx/len,ny=dy/len;
          let edge=0;
          for(let i=0;i<outline.length;i++) {
            const a=outline[i],b=outline[(i+1)%outline.length],ex=b.x-a.x,ey=b.y-a.y;
            const det=nx*ey-ny*ex;
            if(Math.abs(det)<1e-6)continue;
            const u=(a.x*ny-a.y*nx)/det,t=(a.x*ey-a.y*ex)/det;
            if(u>=0 && u<=1)edge=Math.max(edge,t);
          }
          const start={x:(edge+4)*nx,y:(edge+4)*ny};
          const reach=Math.max(edge+16,head.x*nx+head.y*ny);
          const tip={x:reach*nx,y:reach*ny},left={x:tip.x-4*nx-3.5*ny,y:tip.y-4*ny+3.5*nx};
          const right={x:tip.x-4*nx+3.5*ny,y:tip.y-4*ny-3.5*nx};
          bounds.push(left,right,tip);
          facing='M'+xy(start)+'L'+xy(tip)+'M'+xy(left)+'L'+xy(tip)+'L'+xy(right);
        }
      }
    }
    const l=Math.min(-12,...bounds.map(p=>p.x-4)),r=Math.max(12,...bounds.map(p=>p.x+4));
    const t=Math.min(-12,...bounds.map(p=>p.y-4)),b=Math.max(12,...bounds.map(p=>p.y+4));
    return {base,path,facing,brackets,solid,focus:{l,t,w:r-l,h:b-t}};
  }
  function distanceToSegment(p,a,b) {
    const dx=b.x-a.x,dy=b.y-a.y;
    const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy || 1)));
    return Math.hypot(p.x-a.x-dx*t,p.y-a.y-dy*t);
  }
  function ringBlocks(start,end,ring) {
    const side=(a,b,p)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
    return ring.some((a,i)=>{
      const b=ring[(i+1)%ring.length];
      const crossed=side(start,end,a)*side(start,end,b)<0 && side(a,b,start)*side(a,b,end)<0;
      return crossed || distanceToSegment(a,start,end)<12 ||
        distanceToSegment(start,a,b)<12 || distanceToSegment(end,a,b)<12;
    });
  }
  function routeStems(card, heads, obstacles, labels, rings) {
    const {segmentHits}=DS.denScanFixtureGeometry;
    const ends=heads.slice(0,4).map(p=>({x:p.x,y:p.y-(p.gap ?? 12)})).sort((a,b)=>a.x-b.x);
    const left=card.left+12,right=card.right-12,mid=(left+right)/2,lines=[];
    let nextStart=left;
    for(const [i,end] of ends.entries()) {
      if(end.y<=card.bottom)continue;
      const preferred=ends.length===1?end.x:mid,limit=right-(ends.length-1-i)*16;
      let best=null;
      for(let x=Math.ceil(nextStart);x<=limit;x+=2) {
        const start={x,y:card.bottom};
        if(labels.some(rect=>segmentHits(start,end,rect,8)))continue;
        const clearance=Math.min(24,...obstacles.map(p=>distanceToSegment(p,start,end)));
        if(clearance<12)continue;
        const offset=Math.abs(x-preferred);
        if(!best || clearance>best.clearance || clearance===best.clearance && offset<best.offset)
          best={start,clearance,offset};
      }
      if(!best)continue;
      nextStart=best.start.x+16;
      // A new selection ring hides an intersecting stem; it must not send it sliding around the room.
      if(rings.some(poly=>ringBlocks(best.start,end,poly)))continue;
      const dx=best.start.x-end.x,dy=best.start.y-end.y,length=Math.hypot(dx,dy);
      if(length>3.75)lines.push({start:best.start,end,stop:{x:end.x+dx/length*3.75,y:end.y+dy/length*3.75}});
    }
    return lines;
  }
  function drawStems(node,stage,engine,presentation,frame,scan,headRef) {
    if(!node || !stage)return;
    const visible=frame && scan.active && !scan.offline && scan.view.graph && scan.view.body &&
      !scan.geometry?.cameraOpen && !DS.denScanFixtureGeometry.zoomFor(presentation);
    const native=visible && window.HomeDenLiveView?.graphBodies?.(engine);
    const qualified=headRef?.current;
    const points=visible ? native ?? (qualified?.engine===engine?[qualified.point]:[]) : [];
    // Stay aligned with the anatomical crown as the room turns. In an oblique
    // view a shoulder can project above it, so clear the full measured silhouette.
    const crown=native?.length===1 && window.HomeDenLiveView?.graphCrown?.(engine);
    const silhouette=crown && frame.project(crown);
    const heads=points.map(point=>{
      const p=frame.project(point);
      return silhouette?.visible && p?.visible ? {...p,y:silhouette.y} : p;
    }).filter(p=>p?.visible && p.x>=frame.bounds.left &&
      p.x<=frame.bounds.right && p.y>=frame.bounds.top && p.y<=frame.bounds.bottom);
    const floor=visible && !heads.length && window.HomeDenLiveView?.graphFloorPosition?.(engine);
    if(floor){
      let far=null;
      for(let i=0;i<80;i++){
        const a=i*Math.PI/40,p=frame.project([floor[0]+.45*Math.cos(a),floor[1]+.45*Math.sin(a),.01]);
        if(p?.visible && (!far || p.y<far.y))far=p;
      }
      if(far && far.x>=frame.bounds.left && far.x<=frame.bounds.right && far.y>=frame.bounds.top && far.y<=frame.bounds.bottom)
        heads.push({...far,gap:8});
    }
    let paths=[];
    if(heads.length) {
      const scope=stage.closest('.apt-home-shell'), origin=stage.getBoundingClientRect();
      const rect=el=>{const b=el.getBoundingClientRect();return {left:b.left-origin.left,right:b.right-origin.left,
        top:b.top-origin.top,bottom:b.bottom-origin.top,width:b.width,height:b.height};};
      const boxes=selector=>Array.from(scope.querySelectorAll(selector),rect).filter(r=>r.width && r.height);
      const card=scope.querySelector('.ds-scan-rail:not([hidden]) [data-role=perception]');
      if(card) {
        const devices=boxes('.den-scene-mark,.ds-scan-mark,.ds-virtual-hub').map(r=>({x:(r.left+r.right)/2,y:(r.top+r.bottom)/2}));
        const labels=boxes('.ds-den-place-button,.ds-den-controls-corner,.ds-scan-label:not([hidden]) .ds-scan-name-ink,'+
          '.ds-scan-label:not([hidden]) .ds-scan-label-words,.den-scan-mark-name[data-shown],.ds-den-tray[data-open=true]');
        const rings=Array.from(scope.querySelectorAll('.ds-scan-fixture:not([hidden])')).flatMap(el=>
          DS.denScanFixtureGeometry.ringPolygons(el).map(r=>r.points));
        paths=routeStems(rect(card),heads,devices,labels,rings);
      }
    }
    const point=p=>p.x.toFixed(2)+' '+p.y.toFixed(2);
    for(let i=0;i<node.children.length;i++) {
      const group=node.children[i],line=paths[i];group.style.opacity=line?'1':'0';
      if(!line)continue;
      const path='M'+point(line.start)+'L'+point(line.stop);
      for(const child of group.children) {
        if(child.tagName==='path'){if(child.getAttribute('d')!==path)child.setAttribute('d',path);}
        else {child.setAttribute('cx',line.end.x);child.setAttribute('cy',line.end.y);}
      }
    }
  }
  // Reserve the whole caption before the first wave, so its arrival and the
  // returning echo cannot push the name to a different part of the room.
  const bodyBoxes=new WeakMap(),sensorLabels=new WeakMap();
  function sensorBodyBox(engine,project,head) {
    const root=engine.apartmentRoot,body=root.getObjectByName('body-recording');
    const g=body?.geometry,pos=g?.getAttribute('position'),alpha=g?.getAttribute('aAlpha');
    if(!head || !pos || !body.parent.visible ||
        !(body.visible || body.parent.getObjectByName('body-recording-webgpu')?.visible))return null;
    const count=Math.min(pos.count,g.drawRange.count);
    let bounds=bodyBoxes.get(g);
    if(!bounds || bounds.version!==pos.version || bounds.count!==count || bounds.alpha!==alpha?.version) {
      const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
      for(let i=0;i<count;i++){
        if(alpha && alpha.getX(i)<.02)continue;
        const x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i);
        lo[0]=Math.min(lo[0],x);hi[0]=Math.max(hi[0],x);
        lo[1]=Math.min(lo[1],y);hi[1]=Math.max(hi[1],y);
        lo[2]=Math.min(lo[2],z);hi[2]=Math.max(hi[2],z);
      }
      bounds={lo,hi,count,alpha:alpha?.version,version:pos.version};bodyBoxes.set(g,bounds);
    }
    if(!Number.isFinite(bounds.lo[0]))return null;
    const local=root.matrixWorld.clone().invert().multiply(body.matrixWorld),v=root.position.clone(),screen=[];
    for(const x of [bounds.lo[0],bounds.hi[0]])for(const y of [bounds.lo[1],bounds.hi[1]])
      for(const z of [bounds.lo[2],bounds.hi[2]]){
        const p=project(v.set(x,y,z).applyMatrix4(local).toArray());if(p?.visible)screen.push(p);
      }
    if(!screen.length)return null;
    return {left:Math.min(...screen.map(p=>p.x)),right:Math.max(...screen.map(p=>p.x)),
      top:Math.min(...screen.map(p=>p.y)),bottom:Math.max(...screen.map(p=>p.y))};
  }
  function positionSensorLabel(el,mark,glyph,frame,scan,engine,headRef) {
    const label=el.querySelector('.den-scan-mark-name');
    if(!label.hasAttribute('data-shown') && !el.matches(':focus-visible')){
      sensorLabels.delete(el);return;
    }
    const stage=el.parentElement,offset=stage.getBoundingClientRect(),scope=stage.closest('.apt-home-shell');
    const localRect=node=>{
      const r=node.getBoundingClientRect();return {left:r.left-offset.left,right:r.right-offset.left,
        top:r.top-offset.top,bottom:r.bottom-offset.top};
    };
    const coarse=el.offsetWidth>=44, focus=glyph.focus;
    const x=glyph.base.x,y=glyph.base.y;
    const top=coarse?y-38:y+focus.t-4,bottom=coarse?y+26:y+focus.t+focus.h+4;
    const left=coarse?x-26:x+focus.l-4,right=coarse?x+26:x+focus.l+focus.w+4;
    const w=label.offsetWidth,h=38,gap=8;
    const limits=frame.bounds,taken=[],lines=[];
    const head=scan.view?.body===false?null:(window.HomeDenLiveView?.graphBodies?.(engine) ??
      (headRef?.current?.engine===engine?[headRef.current.point]:[]))[0];
    const body=head && sensorBodyBox(engine,frame.project,head);
    if(body)taken.push(body);
    if(head) {
      const sensor=mark.box.centre_m;
      const arc=[glyph.base];
      for(let n=1;n<=8;n++){
        const p=n/8;
        const at=head.map((value,i)=>sensor[i]+(value-sensor[i])*p+(i===2?.22*Math.sin(Math.PI*p):0));
        const pt=frame.project(at);if(pt?.visible)arc.push(pt);
      }
      for(let i=1;i<arc.length;i++)lines.push([arc[i-1],arc[i]]);
    }
    for(const node of scope.querySelectorAll('.ds-scan-mark,.ds-virtual-hub,[data-virtual-panel],[data-hue-panel],.den-scene-mark,.ds-scan-rail,.ds-den-place-button,.ds-den-controls-corner,.den-mode,.ds-scan-view,.ds-den-tray[data-open=true],.ds-scan-label:not([hidden]) .ds-scan-name-ink')){
      if(node===el || node.closest('[hidden]'))continue;
      const r=localRect(node);if(r.right>r.left && r.bottom>r.top)taken.push(r);
    }
    for(const group of stage.querySelectorAll('.den-scene-stem g')) {
      if(group.style.opacity!=='1')continue;
      const coords=group.querySelector('path')?.getAttribute('d')?.match(/-?\d+(?:\.\d+)?/g)?.map(Number);
      if(coords?.length===4)lines.push([{x:coords[0],y:coords[1]},{x:coords[2],y:coords[3]}]);
    }
    const candidates={above:[x,top-gap],rise:[x,top-gap-20],
      right:[right+gap+w/2,y+9],left:[left-gap-w/2,y+9],below:[x,bottom+gap+h]};
    const clear=(rect,obstacles)=>!obstacles.some(o=>rect.left<o.right+gap && rect.right>o.left-gap && rect.top<o.bottom+gap && rect.bottom>o.top-gap);
    const crossesLine=rect=>lines.some(([a,b])=>DS.denScanFixtureGeometry.segmentHits(a,b,rect,gap));
    function place(key,cx,by) {
      sensorLabels.set(el,key);label.dataset.placement=key;
      label.style.setProperty('--label-x',(cx-x).toFixed(2)+'px');
      label.style.setProperty('--label-bottom',(y-by).toFixed(2)+'px');
    }
    const prior=sensorLabels.get(el);
    const order=[...new Set([prior,...Object.keys(candidates)].filter(side=>candidates[side]))];
    for(const key of order){
      if(coarse && el.hasAttribute('data-touching') && key==='below')continue;
      const [cx,by]=candidates[key],rect={left:cx-w/2,right:cx+w/2,top:by-h,bottom:by};
      if(rect.left<limits.left+8 || rect.right>limits.right-8 || rect.top<limits.top+8 || rect.bottom>limits.bottom-8)continue;
      if(clear(rect,taken) && !crossesLine(rect))return place(key,cx,by);
    }
    // On a crowded orbit a centered caption can miss by a few pixels on every side.
    // Slide it to the nearest clear edge, keeping the box and the inspecting finger free.
    const obstacles=[...taken,{left,right,top,bottom}];
    const minX=limits.left+gap+w/2,maxX=limits.right-gap-w/2;
    const minY=limits.top+gap+h,maxY=limits.bottom-gap;
    if(minX<=maxX && minY<=maxY){
      const xs=new Set([Math.max(minX,Math.min(x,maxX)),minX,maxX]);
      const ys=new Set([Math.max(minY,Math.min(top-gap,maxY)),minY,maxY]);
      for(const o of obstacles){
        xs.add(o.left-gap-w/2);xs.add(o.right+gap+w/2);
        ys.add(o.top-gap);ys.add(o.bottom+gap+h);
      }
      let best=null;
      for(const by of ys)for(const cx of xs){
        if(cx<minX || cx>maxX || by<minY || by>maxY)continue;
        const rect={left:cx-w/2,right:cx+w/2,top:by-h,bottom:by};
        if(!clear(rect,obstacles))continue;
        const dx=Math.max(rect.left-x,x-rect.right,0);
        const dy=Math.max(rect.top-y,y-rect.bottom,0);
        const distance=Math.hypot(dx,dy);
        if(best && distance>best.score)continue;
        // An explicitly inspected name has priority over a decorative pulse line.
        const score=distance+(crossesLine(rect)?h:0);
        const centerDistance=Math.hypot(cx-x,by-h/2-y);
        if(!best || score<best.score || (score===best.score && centerDistance<best.centerDistance))
          best={cx,by,score,centerDistance};
      }
      if(best)return place('shifted',best.cx,best.by);
    }
    label.dataset.placement='hidden';
  }

  function useSensorInspection(engine,headRef,say) {
    const bus=DS.DenScanBus;
    const [subject,setSubject]=useState(null),[pulse,setPulse]=useState(null);
    const [touching,setTouching]=useState(null),[unavailable,setUnavailable]=useState(null);
    const dwell=useRef(0),note=useRef(0),pressed=useRef(null),play=useRef(null),ownsEcho=useRef(null);
    const alive=useRef(true),retiring=useRef(new Set());
    function echo(kind) {
      const role=kind==='pro'?'occupancy':kind==='lens'?'camera':null;
      const scan=bus.get();
      if(role)scan.setEcho?.(role);
      else if(ownsEcho.current && scan.echo===ownsEcho.current)scan.setEcho?.(null);
      ownsEcho.current=role;
    }
    function stopRun() {
      const current=play.current;play.current=null;
      if(current?.lease) {
        if(current.lease.stop) {
          retiring.current.add(current.lease);
          current.lease.stop();
        } else current.lease.dispose();
      }
      setPulse(null);
    }
    function clear() {
      clearTimeout(dwell.current);clearTimeout(note.current);stopRun();
      if(pressed.current?.orbit)engine?.rig?.dragCancel();
      pressed.current=null;setTouching(null);setSubject(null);echo(null);
    }
    function contacts() {
      const scan=bus.get();
      if(scan.cameraOpen)return [];
      const native=window.HomeDenLiveView?.graphBodies?.(engine);
      const fallback=headRef?.current;
      return native ?? (fallback?.engine===engine?[fallback.point]:[]);
    }
    function message(mark) {
      let result=mark.name+' pulse, illustrative.';
      if(mark.kind!=='pro')return result;
      const count=contacts().length;
      if(count)return result+' Occupancy: '+count+(count===1?' target.':' targets.');
      const occupancy=DS.denScanGraph?.readScene()?.occupancy;
      if(occupancy?.present===false && Number.isFinite(occupancy.at) && Date.now()-occupancy.at<=3000)
        return result+' Occupancy: clear.';
      return result;
    }
    function start(mark,once,keyboard=false) {
      clearTimeout(dwell.current);stopRun();
      const scan=bus.get();
      if(!engine || scan.cameraOpen || scan.view?.surfaces===false) {
        if(keyboard)say(mark.name+'. Pulse unavailable.');
        return;
      }
      const session={id:mark.id,lease:null};play.current=session;
      const getContact=()=>bus.get().view?.body===false?null:contacts()[0] || null;
      const getSwellContact=()=>{
        const current=bus.get();
        if(!current.active || current.cameraOpen || current.offline || current.view?.body===false)return null;
        return window.HomeDenLiveView?.scanSwellContact?.(engine) || null;
      };
      const onEnd=()=>{
        retiring.current.delete(session.lease);
        if(!alive.current || play.current!==session)return;
        play.current=null;setPulse(null);echo(null);
      };
      Promise.resolve(engine.createScanPulse(mark.box.centre_m,{sensorKind:mark.kind,once,
        reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
        swellDocument:window.HomeDenLabelsView?.scanSwellDocument?.(engine,mark.id),sourceId:mark.id,getSwellContact,
        contact:getContact(),getContact,onEnd})).then(lease=>{
        if(!alive.current || play.current!==session){lease?.dispose();return;}
        if(!lease){play.current=null;setUnavailable(mark.id);if(keyboard)say(mark.name+'. Pulse unavailable.');return;}
        session.lease=lease;setUnavailable(null);setPulse(mark.id);echo(mark.kind);
        if(keyboard)say(message(mark));
      }).catch(()=>{
        if(!alive.current || play.current!==session)return;
        play.current=null;setUnavailable(mark.id);
        if(keyboard)say(mark.name+'. Pulse unavailable.');
      });
    }
    useEffect(()=>{
      alive.current=true;
      function wheel(){if(play.current || pressed.current || dwell.current)clear();}
      function hidden(){if(document.hidden)clear();}
      function keys(e){
        if(e.key==='Escape' && play.current) {
          e.preventDefault();e.stopImmediatePropagation();clear();say('Pulse stopped.');
        }else if(play.current && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','-','=', 'h','H'].includes(e.key))clear();
      }
      function outside(e) {
        if(!e.isPrimary && pressed.current){
          e.stopImmediatePropagation();e.preventDefault();return;
        }
        if(!e.target.closest?.('[data-scan-mark]'))clear();
      }
      window.addEventListener('keydown',keys,true);window.addEventListener('wheel',wheel,true);
      window.addEventListener('pointerdown',outside,true);window.addEventListener('blur',clear);
      document.addEventListener('visibilitychange',hidden);
      return ()=>{
        alive.current=false;clearTimeout(dwell.current);clearTimeout(note.current);
        play.current?.lease?.dispose();play.current=null;
        for(const lease of retiring.current)lease.dispose();retiring.current.clear();
        echo(null);window.removeEventListener('keydown',keys,true);window.removeEventListener('wheel',wheel,true);
        window.removeEventListener('pointerdown',outside,true);window.removeEventListener('blur',clear);
        document.removeEventListener('visibilitychange',hidden);
      };
    },[engine]);
    function enter(e,m) {
      if(e.pointerType==='touch' || pressed.current || e.buttons)return;
      clear();setSubject(m.id);echo(m.kind);
      if(m.kind!=='lens')dwell.current=setTimeout(()=>start(m,false),200);
    }
    function down(e,m) {
      if(!e.isPrimary || e.button!==0 || m.kind==='lens')return;
      e.stopPropagation();e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const p={id:e.pointerId,x:e.clientX,y:e.clientY,touch:e.pointerType==='touch',held:false,orbit:false};
      pressed.current=p;clearTimeout(dwell.current);clearTimeout(note.current);
      setSubject(m.id);echo(m.kind);
      if(!p.touch)return;
      stopRun();setTouching(m.id);
      dwell.current=setTimeout(()=>{if(pressed.current===p){p.held=true;start(m,false);}},420);
    }
    function move(e) {
      const p=pressed.current;if(!p || p.id!==e.pointerId)return;
      const dx=e.clientX-p.x,dy=e.clientY-p.y,dist=Math.hypot(dx,dy);
      if(p.held && dist>22){clear();return;}
      if(!p.held && (p.orbit || dist>(p.touch?8:5))) {
        if(!p.orbit){clearTimeout(dwell.current);setTouching(null);setSubject(null);stopRun();echo(null);p.orbit=true;}
        engine?.rig?.dragPreview(dx,dy,e.currentTarget.closest('.den-scene-marks').clientWidth);
      }
    }
    function up(e,m) {
      const p=pressed.current;if(!p || p.id!==e.pointerId)return;
      pressed.current=null;clearTimeout(dwell.current);setTouching(null);
      if(p.orbit){
        engine?.rig?.dragRelease(e.clientX-p.x,e.clientY-p.y,0);
        e.currentTarget.closest('.apt-home-shell')?.querySelector('[data-den-scan-room]')?.focus({preventScroll:true});
        return;
      }
      if(p.held){clear();return;}
      if(!p.touch && !e.currentTarget.matches(':hover')){clear();return;}
      start(m,p.touch);
      if(p.touch)note.current=setTimeout(()=>{setSubject(null);if(!play.current)echo(null);},4000);
    }
    return {subject,pulse,touching,unavailable,clear,enter,down,move,up,start,
      leave:e=>{if(e.pointerType!=='touch' && !pressed.current)clear();},
      lost:e=>{if(pressed.current?.id===e.pointerId)clear();}};
  }

  function DenScanScene({engine,presentation,headRef,onSensorLabels,onSelectModel,onClearModel,setAimMode,onModelHistory,onModelChannels,onModelAim}) {
    const bus=DS.DenScanBus;
    const scan=React.useSyncExternalStore(bus.subscribe,bus.get);
    const [marks,setMarks]=useState([]),[spoken,say]=useState('');
    const box=useRef(null),stem=useRef(null),buttons=useRef(new Map()),saved=useRef(''),lensPress=useRef(null);
    const inspection=useSensorInspection(engine,headRef,say);
    useModelKeys({engine,presentation,scan,onModelHistory,onModelChannels,onModelAim,say});
    useEffect(()=>{
      const canvas=engine?.renderer?.domElement;
      if(!scan.active || !canvas || !presentation?.subscribeProjection)return;
      const host=engine.picking?.getHost?.() || canvas.parentElement;
      let cursor=null,ownsEcho=false;
      const update=inside=>{
        if(inside===ownsEcho)return;
        ownsEcho=inside;
        const current=bus.get();
        if(inside)current.setEcho?.('perception');
        else if(current.echo==='perception')current.setEcho?.(null);
      };
      const leave=()=>{cursor=null;update(false);};
      const move=e=>{
        if(e.buttons || e.pointerType==='touch' || !host.contains(e.target) ||
            e.target.closest?.('button,[data-apt-input-owner],.ds-den-tray,.ds-scan-rail')){leave();return;}
        cursor={x:e.clientX,y:e.clientY};
      };
      const unsubscribe=presentation.subscribeProjection(frame=>{
        if(!cursor)return;
        const current=bus.get();
        const head=frame && current.view.body && !current.cameraOpen && !current.offline &&
          window.HomeDenLiveView?.graphBodies?.(engine)?.[0];
        const bounds=head && sensorBodyBox(engine,frame.project,head);
        const origin=box.current?.getBoundingClientRect();
        update(!!(bounds && origin && cursor.x>=origin.left+bounds.left && cursor.x<=origin.left+bounds.right &&
          cursor.y>=origin.top+bounds.top && cursor.y<=origin.top+bounds.bottom));
      });
      document.addEventListener('pointermove',move,true);
      document.addEventListener('pointerdown',leave,true);
      host.addEventListener('pointerleave',leave);
      window.addEventListener('blur',leave);
      return ()=>{unsubscribe?.();document.removeEventListener('pointermove',move,true);
        document.removeEventListener('pointerdown',leave,true);host.removeEventListener('pointerleave',leave);
        window.removeEventListener('blur',leave);leave();};
    },[scan.active,engine,presentation]);
    useEffect(()=>{
      if(!scan.active || scan.cameraOpen || scan.view?.surfaces===false)inspection.clear();
    },[scan.active,scan.cameraOpen,scan.view?.surfaces]);
    const virtualMarks=scan.mode==='virtual';
    const showSurfaces=scan.view?.surfaces!==false;
    useEffect(()=>{
      if(!scan.active || !engine || engine.siteId!=='victoria') return;
      let claimedView=null;
      const update=()=>{
        const next=sceneMarks(engine), key=JSON.stringify(next);
        const view=window.HomeDenLabelsView;
        if(virtualMarks || next.some(mark=>mark.kind!=='lens')){
          // Registration and the native scene layer can finish in either order.
          if(view?.setScanMarks && (view!==claimedView || key!==saved.current)){
            claimedView=view.setScanMarks(engine,next.map(mark=>mark.id),{
              virtual:virtualMarks,surfaces:showSurfaces,
            }) ? view : null;
          }
        }else if(claimedView){
          claimedView.setScanMarks(engine,null);claimedView=null;
        }
        if(key!==saved.current){saved.current=key;setMarks(next);onSensorLabels(next.filter(mark=>mark.kind!=='lens'));}
      };
      update();
      const timer=setInterval(update,500);
      return ()=>{clearInterval(timer);claimedView?.setScanMarks(engine,null);saved.current='';setMarks([]);onSensorLabels([]);};
    },[engine,scan.active,virtualMarks,showSurfaces,onSensorLabels]);
    useEffect(()=>{
      return presentation?.subscribeProjection?.(frame=>{
        for (const mark of marks) {
          const el=buttons.current.get(mark.id);
          if(!el) continue;
          const glyph=frame && markPath(mark,frame.project);
          el.hidden=!glyph || glyph.base.x<frame.bounds.left || glyph.base.x>frame.bounds.right ||
            glyph.base.y<frame.bounds.top || glyph.base.y>frame.bounds.bottom;
          if(el.hidden) continue;
          el.style.left=glyph.base.x+'px'; el.style.top=glyph.base.y+'px';
          const part=(name,path)=>el.querySelectorAll('[data-part='+name+']').forEach(p=>p.setAttribute('d',path));
          part('outline',glyph.path);part('facing',glyph.facing);part('brackets',glyph.path);
          if(glyph.brackets){
            el.style.setProperty('--brackets',glyph.brackets);el.style.setProperty('--solid',glyph.solid);
          }
          if(glyph.focus){
            positionSensorLabel(el,mark,glyph,frame,bus.get(),engine,headRef);
            for(const [key,value] of Object.entries(glyph.focus))el.style.setProperty('--mark-'+key,value.toFixed(2)+'px');
          }
        }
        drawStems(stem.current,box.current,engine,presentation,frame,bus.get(),headRef);
      });
    },[presentation,marks]);
    useEffect(()=>{
      const id=inspection.pulse || inspection.subject;
      if(id && !marks.some(mark=>mark.id===id))inspection.clear();
    },[marks,inspection.pulse,inspection.subject]);
    const row=scan.mode==='virtual' && scan.fixtures?.byId(scan.selectedId);
    React.useLayoutEffect(()=>{
      if(!scan.active) return;
      if(!row?.available || scan.fixtures?.custom?.(row.id) || !['02','03'].includes(row.number)) {onClearModel();return;}
      const tool=row.number==='02'?'zones':'spot';
      if(onSelectModel(row.id,{reveal:false})) setAimMode(tool);
    },[row?.id,row?.available,scan.mode,scan.active,onSelectModel,onClearModel,setAimMode]);
    if(!scan.active) return null;
    return <div className="den-scene-marks" data-mode={scan.mode} hidden={scan.cameraOpen || undefined} ref={box} aria-label="Den sensors and camera">
      <svg ref={stem} className="den-scene-stem" data-lit={scan.echo==='perception' || scan.page?.kind==='perception' || undefined} aria-hidden="true">
        {[0,1,2,3].map(i=><g key={i}><path className="under"/><circle className="under" r="3"/>
          <path/><circle r="3"/></g>)}
      </svg>
      {marks.map(mark=>{
        const lens=mark.kind==='lens',show=inspection.subject===mark.id,playing=inspection.pulse===mark.id;
        const available=scan.view?.surfaces!==false && inspection.unavailable!==mark.id;
        return <button type="button" key={mark.id} hidden ref={el=>el?buttons.current.set(mark.id,el):buttons.current.delete(mark.id)}
          className="den-scene-mark" data-scan-mark={mark.kind} data-scan-label-id={mark.id} data-den-scan-device="" data-apt-input-owner=""
          data-related={(mark.kind==='pro' && scan.echo==='occupancy' || lens && scan.echo==='camera') || undefined}
          data-inspected={show || undefined} data-touching={inspection.touching===mark.id || undefined}
          aria-label={mark.name} aria-describedby={'den-scene-desc-'+mark.kind} aria-pressed={lens?undefined:playing}
          onPointerEnter={e=>inspection.enter(e,mark)} onPointerLeave={inspection.leave}
          onPointerDownCapture={e=>{
            if(!lens){inspection.down(e,mark);return;}
            if(e.button!==0 || !e.isPrimary)return;
            e.stopPropagation();lensPress.current={id:e.pointerId,x:e.clientX,y:e.clientY};
            e.currentTarget.focus({preventScroll:true});e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={inspection.move}
          onPointerUpCapture={e=>{
            if(!lens){inspection.up(e,mark);return;}
            if(lensPress.current?.id!==e.pointerId)return;
            const press=lensPress.current;lensPress.current=null;e.stopPropagation();
            if(Math.hypot(e.clientX-press.x,e.clientY-press.y)>8)return;
            if(!scan.geometry?.enterCamera?.())scan.onNavigate?.({kind:'camera-view'});
          }}
          onLostPointerCapture={inspection.lost} onPointerCancel={()=>{lensPress.current=null;inspection.clear();}}
          onClick={e=>{
            if(e.detail!==0)return;
            if(lens){if(!scan.geometry?.enterCamera?.())scan.onNavigate?.({kind:'camera-view'});return;}
            inspection.start(mark,true,true);
          }} onBlur={inspection.clear}>
          <svg width="1" height="1" viewBox="0 0 1 1" aria-hidden="true">
            {(lens?['outline']:['brackets','outline','facing']).map(part=><React.Fragment key={part}><path data-part={part} className="den-mark-under"/><path data-part={part}/></React.Fragment>)}
          </svg>
          <span className="den-scan-mark-name" data-shown={show || playing || undefined}>{mark.name}
            {playing && available && <small>Illustrative pulse</small>}</span>
          <span id={'den-scene-desc-'+mark.kind} className="ds-den-visually-hidden">{lens?'Open the Den camera picture':available?'Plays an illustrative pulse':'Pulse unavailable'}</span>
        </button>;
      })}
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
  Object.assign(DS,{DenScanScene,DenScanModelControls,denScanAimPlaces:scanAimPlaces,denSceneMarks:sceneMarks,denScanMarkPath:markPath,denRouteStems:routeStems});
})();
