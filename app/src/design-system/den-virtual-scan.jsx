/* Local, room-registered overlay for Victoria's simulated multi-output sockets. */
(function (DS) {
  const {useRef,useState,useEffect,useLayoutEffect}=React;
  const {ids,clamp,unit,reach,bearings,optics,contour,targetPoint}=DS.denVirtualOptics;
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const ringIds=ids.slice(0,6),floorDirections={ArrowLeft:'left',ArrowRight:'right',ArrowUp:'up',ArrowDown:'down'};
  const stroke=points=>points.length?'M'+points.map(p=>p.x.toFixed(2)+' '+p.y.toFixed(2)).join('L')+'Z':'';
  const allFinite=p=>p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const at=(metric,r,angle)=>metric.screen(Math.cos(angle)*r,Math.sin(angle)*r);
  const visibleBox=(p,box)=>allFinite(p)&&p.x>=box.left&&p.x<=box.right&&p.y>=box.top&&p.y<=box.bottom;
  function onRim(q,points){
    return points.some((a,i)=>{
      const b=points[(i+1)%points.length],dx=b.x-a.x,dy=b.y-a.y;
      const t=clamp(((q.x-a.x)*dx+(q.y-a.y)*dy)/(dx*dx+dy*dy||1),0,1);
      return Math.hypot(q.x-a.x-t*dx,q.y-a.y-t*dy)<6;
    });
  }
  const pastSlop=(delta,slop)=>Math.sign(delta)*Math.max(0,Math.abs(delta)-slop);
  const along=(origin,axis,length)=>({x:origin.x+axis.x*length,y:origin.y+axis.y*length});

  // The registered bearing supplies the direction. The socket footprint and
  // minimum grab length stay in CSS pixels, even when the zone is off.
  function radialGeometry(directions,center,angles,levels,width,height,elevation) {
    const rise=1.55+(7-1.55)*Math.pow(Math.abs(elevation),1.35);
    const shaft=7-rise;
    // A short landscape scan needs space for the two fixed editor rows,
    // the touch halo and both opposing rays. The Off segment stays 17 px.
    const minimumTravel=clamp(48+(height-400)*.25,24,48);
    return angles.map((bearing,i)=>{
      const direction=directions[i];
      const length=distance(direction,center);
      const u=length>.001?{x:(direction.x-center.x)/length,y:(direction.y-center.y)/length}:{x:0,y:Math.sin(bearing)>=0?1:-1};
      // Find the point on the elliptical upper/lower cap or the vertical side.
      const side=Math.abs(u.x)>1e-6?10.5/Math.abs(u.x):Infinity;
      let edge=side;
      if(Math.abs(side*u.y)>shaft||!Number.isFinite(side)){
        const a=(u.x/10.5)**2+(u.y/rise)**2,b=-2*shaft*Math.abs(u.y)/(rise*rise),c=(shaft/rise)**2-1;
        edge=(-b+Math.sqrt(Math.max(0,b*b-4*a*c)))/(2*a);
      }
      const port=along(center,u,edge),start=along(port,u,2);
      const travel=clamp(length*(width<600?1.55:1.22),minimumTravel,130);
      return {port,start,u,travel,end:along(start,u,17+levels[i]*travel/100),limit:along(start,u,17+travel)};
    });
  }
  function radialHit(q,center,rays,slop) {
    // All candidates compete geometrically. DOM paint order cannot steal a
    // neighboring tip or a grab at one of the six faces of the housing.
    let best=null,score=Infinity;
    if(distance(q,center)<3.5)return null;
    rays.forEach((ray,i)=>{
      const tip=distance(q,ray.end);
      if(tip<=4 && tip<score){score=tip;best=i;}
    });
    if(best!==null)return best;
    rays.forEach((ray,i)=>{
      const port=distance(q,ray.port);
      if(port<=3 && port<score){score=port;best=i;}
    });
    if(best!==null)return best;
    rays.forEach((ray,i)=>{
      const dx=q.x-ray.start.x,dy=q.y-ray.start.y;
      const axial=dx*ray.u.x+dy*ray.u.y,side=Math.abs(dy*ray.u.x-dx*ray.u.y);
      const tipDistance=distance(q,ray.end),d=distance(q,along(ray.start,ray.u,clamp(axial,0,distance(ray.start,ray.end))));
      if(d>slop||axial< -5)return;
      const cost=d+.12*side+.012*tipDistance;
      if(cost<score){score=cost;best=i;}
    });
    return best;
  }
  function editorGap(center,limits,width,panelWidth,clearance){
    const left=clamp(center.x-panelWidth/2,8,Math.max(8,width-panelWidth-8));
    let gap=23;
    for(const tip of limits){
      const dx=tip.x-center.x;
      const inside=dx>0?(left+panelWidth+8-center.x)/dx:dx<0?(left-8-center.x)/dx:1;
      gap=Math.max(gap,(center.y-tip.y)*clamp(inside,0,1)+clearance);
    }
    return gap;
  }
  function chromeBoxes(host){
    const stage=host.getBoundingClientRect(),shell=host.closest('.apt-home-shell');
    return Array.from(shell?.querySelectorAll('.den-place,.ds-den-controls-corner,.ds-scan-rail,.den-mode,.ds-scan-view')||[])
      .map(el=>el.getBoundingClientRect()).filter(r=>r.width&&r.height)
      .map(r=>({left:r.left-stage.left,right:r.right-stage.left,top:r.top-stage.top,bottom:r.bottom-stage.top}));
  }
  function fitEditor(metric,center,angles,width,height,elevation,bounds,chrome,panelWidth,panelHeight,margin,clearance,prior){
    const base={x:width/2,y:height/2};
    const unfit=(p,axis)=>(p[axis]-base[axis]-(axis==='x'?prior.dx:prior.dy))/prior.scale;
    const raw=angles.map(bearing=>at(metric,.95,bearing));
    const rim=Array.from({length:36},(_,i)=>at(metric,reach(100),i*Math.PI/18));
    const zero=angles.map(()=>0);
    // A fixed-size Off segment and the housing cannot be scaled with the
    // room. Solve at each proposed camera scale with their actual CSS sizes.
    let fallback={scale:1,dx:0,dy:0},leastOverlap=Infinity;
    for(let n=0;n<=10;n++){
      const scale=1-n*.05;
      const place=p=>({x:base.x+unfit(p,'x')*scale,y:base.y+unfit(p,'y')*scale});
      const origin=place(center),samples=raw.map(place),outer=rim.map(place);
      const rays=radialGeometry(samples,origin,angles,zero,width,height,elevation);
      const tips=[...outer,...rays.map(r=>r.limit)];
      const x0=bounds.left+margin-Math.min(...tips.map(p=>p.x)),x1=bounds.right-margin-Math.max(...tips.map(p=>p.x));
      if(x0>x1)continue;
      const shifts=[0,width/2-origin.x];
      for(const rect of chrome)shifts.push(rect.left-8-panelWidth/2-origin.x,rect.right+8+panelWidth/2-origin.x);
      let best=null,bestScore=Infinity;
      for(const shift of shifts){
        const dx=clamp(shift,x0,x1),cx=origin.x+dx;
        const gap=editorGap({x:cx,y:origin.y},tips.map(p=>({x:p.x+dx,y:p.y})),width,panelWidth,clearance);
        const left=clamp(cx-panelWidth/2,8,width-panelWidth-8);
        const hitTop=Math.min(...tips.map(p=>p.y)),hitBottom=Math.max(...tips.map(p=>p.y));
        let ymin=Math.max(bounds.top+8+panelHeight+gap-origin.y,bounds.top+margin-hitTop);
        let ymax=bounds.bottom-margin-hitBottom;
        for(const rect of chrome){
          if(rect.top<height/2){
            if(left+panelWidth+6>rect.left&&left-6<rect.right)ymin=Math.max(ymin,rect.bottom+6+panelHeight+gap-origin.y);
          }else{
            for(const point of tips)if(point.x+dx+margin>rect.left&&point.x+dx-margin<rect.right)ymax=Math.min(ymax,rect.top-6-point.y);
          }
        }
        const dy=clamp(0,ymin,Math.max(ymin,ymax));
        const score=Math.hypot(dx,dy)+Math.max(0,ymin-ymax)*100;
        if(score<bestScore){bestScore=score;best={scale,dx,dy,fit:ymin<=ymax};}
      }
      if(best){
        if(best.fit)return best;
        if(bestScore<leastOverlap){leastOverlap=bestScore;fallback=best;}
      }
    }
    return fallback;
  }
  function socket(canvas,light,measure,elevation,ports,grip,held) {
    const ctx=canvas.getContext('2d');if(!ctx)return;
    const dpr=clamp(window.devicePixelRatio||1,1,2),side=76;
    if(canvas.width!==side*dpr||canvas.height!==side*dpr){canvas.width=side*dpr;canvas.height=side*dpr;}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,side,side);ctx.translate(side/2,side/2);
    const rise=1.55+(7-1.55)*Math.pow(Math.abs(elevation),1.35),shaft=7-rise;
    const outline=new Path2D();
    outline.ellipse(0,-shaft,10.5,rise,0,Math.PI,2*Math.PI);
    outline.ellipse(0,shaft,10.5,rise,0,0,Math.PI);outline.closePath();
    let x=0,y=0,total=0;
    light.apertures.forEach((channel,i)=>{
      const offset=i<6?ports[i]:measure(channel.offset);if(!allFinite(offset))return;
      x+=offset.x*channel.power;y+=offset.y*channel.power;total+=channel.power;
    });
    if(total){x*=.63/total;y*=.63/total;}
    function wash(r,strength){
      const rgb=light.color.join(','),gradient=ctx.createRadialGradient(x,y,0,x,y,r);
      gradient.addColorStop(0,'rgba('+rgb+','+strength+')');gradient.addColorStop(.44,'rgba('+rgb+','+strength*.42+')');gradient.addColorStop(1,'rgba('+rgb+',0)');
      ctx.fillStyle=gradient;ctx.fillRect(x-r,y-r,2*r,2*r);
    }
    if(total)wash(18.9,.23*light.intensity);
    ctx.lineJoin='round';ctx.lineCap='round';ctx.strokeStyle='rgba(0,0,0,.6)';ctx.lineWidth=2;ctx.stroke(outline);
    ctx.fillStyle='#20272e';ctx.fill(outline);ctx.save();ctx.clip(outline);
    if(total)wash(15.96,.53*light.intensity);
    if(Math.abs(elevation)>.19&&Math.abs(elevation)<.82){
      const sign=elevation>0?-1:1;
      ctx.beginPath();
      for(let n=0;n<=12;n++){
        const t=-.75+1.5*n/12,py=sign*shaft-sign*rise*Math.sqrt(1-t*t);
        if(n)ctx.lineTo(10.5*t,py);else ctx.moveTo(10.5*t,py);
      }
      ctx.strokeStyle='rgba(172,194,214,.26)';ctx.lineWidth=.65;ctx.stroke();
    }
    ctx.lineWidth=3;ctx.strokeStyle='#b8d8ff';ctx.stroke(outline);
    if(grip>=0){
      const p=ports[grip],y=p.y-Math.sign(p.y)*Math.min(Math.abs(p.y),shaft);
      const nx=p.x/(10.5**2),ny=y/(rise**2),len=Math.hypot(nx,ny)||1,span=held?1.8:1.45;
      const tx=-ny/len*span,ty=nx/len*span;
      ctx.beginPath();ctx.moveTo(p.x-tx,p.y-ty);ctx.lineTo(p.x+tx,p.y+ty);
      ctx.strokeStyle=held?'#fff':'#d0e8ff';ctx.lineWidth=held?3.5:2.9;ctx.stroke();
    }
    ctx.restore();
  }
  function DenVirtualScanFixture({engine,registered,row,scan,presentation}) {
    const id=row.id,model=scan.fixtures.custom(id);
    const inDrawer=scan.open && scan.page?.kind==='fixture' && scan.page.fixtureId===id;
    const active=scan.selectedId===id && (!scan.open || inDrawer),compact=active&&!scan.open;
    const selected=model.selected,ring=selected.startsWith('r'),spot=selected==='spot',touch=scan.fixtures.size==='phone';
    const root=useRef(null),glyph=useRef(null),hub=useRef(null),path=useRef(null),prior=useRef(null),handles=useRef(null),target=useRef(null),pool=useRef(null),ray=useRef(null),readout=useRef(null);
    const running=useRef(null),projection=useRef(null),draw=useRef(null),candidate=useRef(null),lastPaint=useRef(''),anchorKey=useRef(''),lastReadout=useRef(null);
    const frameFit=useRef(null),poolMemo=useRef(null),sourceName=useRef(null),poolName=useRef(null);
    const rayUnder=useRef(null),footprintUnder=useRef(null);
    const [anchor,setAnchor]=useState(null),[inspect,setInspect]=useState(null),[announcement,setAnnouncement]=useState('');
    const [invalid,setInvalid]=useState(false);
    const custom=useRef(model);custom.current=model;
    const single=ring&&model.technique!=='sweep';
    const [peek,setPeek]=useState(false),peekTimer=useRef(0);
    const showRing=active||(peek&&single&&!scan.open&&!scan.selectedId);
    useEffect(()=>()=>clearTimeout(peekTimer.current),[]);
    const descriptor=engine.overlay?.virtualFixtureLayoutDescriptor?.(id)||engine.overlay?.virtualFixtureInteractionDescriptor?.(id);
    const [painting,setPainting]=useState(false);
    const snap=scan.geometry||{};
    const source=descriptor?.display_origin_m||registered.display_anchor_m;
    const angles=bearings(descriptor),committed=descriptor?targetPoint({...descriptor,target:model.aimedTarget||descriptor.target},engine):source.map((n,i)=>i===2?0:n);
    const lighting=scan.view?.lighting!==false,spotlights=scan.view?.spotlights!==false;
    const signature=JSON.stringify([model.outputs,model.white,model.solo,model.solo?selected:null,angles,source,committed,lighting,spotlights]);
    const powers=(v)=>optics(model.outputs,angles,source,unit(committed.map((n,i)=>n-source[i])),v,model.white,model.solo?selected:null,lighting);
    useLayoutEffect(()=>{
      if(!descriptor)return;
      const apertures=powers([0,0,1]).apertures.map(output=>
        output.id==='spot' && !spotlights?{...output,level:0}:output);
      engine.setDenVirtualSource?.(id,{source,lighting,apertures});
    },[engine,id,signature,descriptor?.generation]);
    useLayoutEffect(()=>()=>engine.setDenVirtualSource?.(id,null),[engine,id]);
    function close(){cancel();scan.selectFixture?.(null);}
    function say(value){setAnnouncement(value);}
    function pickTarget(q,isTouch) {
      const g=projection.current;if(!g)return null;
      let snapHit=null,best=isTouch?32:24;
      for(const entry of g.places){const pos=g.project(entry.hit.point);if(!pos)continue;const d=distance(pos,q);if(d<best){best=d;snapHit=entry.hit;}}
      if(snapHit)return snapHit;
      const rootBox=root.current.getBoundingClientRect(),h=engine.displaySurfaceHit?.(rootBox.left+q.x,rootBox.top+q.y);
      const furnished=g.tools?.onFurniture(h);if(furnished)return furnished;
      return g.tools?.floorAt(h);
    }
    function showAim(value){candidate.current=value;setInvalid(false);presentation.frame();}
    function resetAim(){candidate.current=null;setInvalid(false);presentation.frame();}
    const scene={...snap,previewAim:(value,key)=>{if(key===id)showAim(value);},clearAim:key=>{if(key===id)resetAim();}};
    const aimInfo=React.useMemo(()=>{
      if(!active||!spot||!descriptor)return {places:[],tools:null};
      const tools=DS.denVirtualAimTools(engine,id,presentation,model.lastFloorTarget);
      return {places:tools?.places||[],tools};
    },[active,spot,engine,id,presentation,descriptor?.generation,JSON.stringify(model.aimedTarget),JSON.stringify(model.lastFloorTarget)]);
    draw.current=frame=>{
      const el=root.current,icon=glyph.current;if(!el||!icon)return;
      const raw=frame?.project,b=frame?.bounds;
      if(!raw||!b){el.hidden=true;projection.current=null;return;}
      const stageSize=el.clientWidth+'x'+el.clientHeight;
      if(frameFit.current && frameFit.current.size!==stageSize){
        frameFit.current=null;engine.setDenVirtualFrame?.(id,null);return;
      }
      const zoom=DS.denScanFixtureGeometry.zoomFor?.(presentation);
      const project=point=>{const p=raw(point);return p&&zoom?{x:zoom.x+(p.x-zoom.x)*zoom.k,y:zoom.y+(p.y-zoom.y)*zoom.k}:p;};
      // A resize may put yesterday's projection outside today's window.
      // Keep the selected socket projectable until the new camera frame fits.
      const projectSource=compact?point=>project(point)||engine.picking.projectToScreen(
        engine.apartmentRoot.localToWorld(engine.camera.position.clone().fromArray(point))):project;
      const metric=DS.denScanFixtureGeometry.plane(projectSource,source,source[2]);
      const center=metric?.screen(0,0);
      if(!allFinite(center)||(!compact&&!visibleBox(center,b))){el.hidden=true;projection.current=null;return;}
      el.hidden=false;
      const pos=(element,p)=>{if(element){element.style.setProperty('--cx',p.x+'px');element.style.setProperty('--cy',p.y+'px');}};
      pos(icon,center);pos(hub.current,center);
      const height=el.clientHeight,width=el.clientWidth;
      const localView=engine.apartmentRoot.worldToLocal(engine.camera.getWorldPosition(engine.camera.position.clone())).toArray().map((n,i)=>n-source[i]);
      const elevation=unit(localView)[2],levels=ringIds.map(ch=>model.outputs[ch].brightness);
      const projected=angles.map(angle=>at(metric,.95,angle));
      const spokes=radialGeometry(projected,center,angles,levels,width,height,elevation);
      const ports=spokes.map(({port})=>({x:port.x-center.x,y:port.y-center.y}));
      const light=powers(localView),measure=offset=>{const p=project(source.map((n,i)=>n+offset[i]));return p?{x:p.x-center.x,y:p.y-center.y}:null;};
      const stamp=JSON.stringify([signature,inspect,painting,localView.map(x=>Math.round(x*1000)),measure([.066,0,0])]);
      if(lastPaint.current!==stamp){lastPaint.current=stamp;socket(icon,light,measure,elevation,ports,single?ringIds.indexOf(inspect):-1,painting);icon.dataset.intensity=light.intensity.toFixed(5);}
      const geom={center,metric,project,bounds:b,spokes,places:aimInfo.places,tools:aimInfo.tools};projection.current=geom;
      if(!showRing)return;
      const sweepLimits=angles.map(angle=>at(metric,reach(100),angle));
      const limits=[...sweepLimits,...spokes.map(s=>s.limit)];
      const panelWidth=Math.min(width-16,matchMedia('(max-width:480px)').matches?256:278);
      const coarse=touch||matchMedia('(pointer:coarse)').matches;
      const clearance=coarse?26:8;
      const gap=editorGap(center,limits,width,panelWidth,clearance);
      if(compact && engine.setDenVirtualFrame && !running.current?.token && !zoom){
        const prior=frameFit.current||{scale:1,dx:0,dy:0},chrome=chromeBoxes(el);
        // Insets, mobile chrome and the renderer may finish resizing on
        // different frames, without moving the actual camera pose.
        const basePoint=p=>[(p.x-width/2-prior.dx)/prior.scale,(p.y-height/2-prior.dy)/prior.scale];
        const layout=[width,height,...basePoint(center),...projected.flatMap(basePoint),...Object.values(b),...chrome.flatMap(Object.values)].map(v=>Math.round(v*10)).join();
        if(prior.layout!==layout){
          const fitted=fitEditor(metric,center,angles,width,height,elevation,{left:0,top:0,right:width,bottom:height},chrome,panelWidth,coarse?91:67,coarse?22:16,clearance,prior);
          const changed=Math.abs(fitted.scale-prior.scale)>.0001||Math.abs(fitted.dx-prior.dx)>.1||Math.abs(fitted.dy-prior.dy)>.1;
          frameFit.current={...(changed?fitted:prior),size:stageSize,layout};
          if(changed){engine.setDenVirtualFrame(id,fitted);return;}
        }
      }
      const tips=single?spokes.map(s=>s.end):angles.map((angle,i)=>at(metric,reach(levels[i]),angle));
      geom.tips=tips;
      if(!single&&ring){
        const pts=contour(levels,angles).map(([x,y])=>metric.screen(x,y));geom.contour=pts;
        if(path.current)path.current.setAttribute('d',stroke(pts));
        if(prior.current){
          const before=model.beforeRing;
          prior.current.setAttribute('d',before?stroke(contour(before,angles).map(([x,y])=>metric.screen(x,y))):'');
        }
      }
      if(handles.current)Array.from(handles.current.children).forEach((g,i)=>{
        const end=tips[i];
        g.setAttribute('transform','translate('+end.x+' '+end.y+')');
        if(single){
          const start=spokes[i].start;
          for(const line of g.querySelectorAll('line')){
            line.setAttribute('x1',start.x-end.x);line.setAttribute('y1',start.y-end.y);
            line.setAttribute('x2',0);line.setAttribute('y2',0);
          }
        }
      });
      const anchorSignature=[...[center.x,center.y,width,height,gap].map(v=>Math.round(v*100)),
        ...limits.flatMap(p=>[Math.round(p.x*2),Math.round(p.y*2)])].join();
      if(compact&&anchorKey.current!==anchorSignature){anchorKey.current=anchorSignature;setAnchor({x:center.x,y:center.y,width,height,gap,safeTips:limits});}
      if(inspect && readout.current && ring){
        const index=ringIds.indexOf(inspect),tip=tips[index],label=readout.current;
        if(tip){
          const panel=el.querySelector('[data-virtual-panel]')?.getBoundingClientRect(),host=el.getBoundingClientRect();
          const w=label.offsetWidth,h=label.offsetHeight,offset=touch?26:17;
          const placements=[[tip.x+offset,tip.y-h/2],[tip.x-w-offset,tip.y-h/2],[tip.x-w/2,tip.y-h-offset],[tip.x-w/2,tip.y+offset]];
          const fits=([x,y])=>x>=4&&x+w<=width-4&&y>=4&&y+h<=height-4&&(!panel||x+w+host.left+4<panel.left||x+host.left-4>panel.right||y+h+host.top+4<panel.top||y+host.top-4>panel.bottom);
          const c=placements.find(fits)||placements[0];pos(label,{x:clamp(c[0],4,Math.max(4,width-w-4)),y:clamp(c[1],4,Math.max(4,height-h-4))});
          lastReadout.current={id:inspect,x:tip.x,y:tip.y,level:levels[index]};
        }
      }
      if(sourceName.current){
        const label=sourceName.current,gesture=running.current;
        if(ring && gesture?.labelPosition)pos(label,gesture.labelPosition);
        else {
          const w=label.offsetWidth,h=label.offsetHeight,name=label.lastElementChild;
          const axis=name.offsetLeft+name.offsetWidth/2;
          const points=[{x:center.x-10.5,y:center.y-7},{x:center.x+10.5,y:center.y+7}];
          if(ring)points.push(...tips);
          if(gesture?.ray)points.push(gesture.ray.limit);
          const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
          const above=Math.min(...ys)-8-h,below=Math.max(...ys)+8;
          const left=Math.min(...xs)-8-w,right=Math.max(...xs)+8;
          const moves=[[center.x-axis,above],[center.x-axis,below],[right,center.y-h/2],[left,center.y-h/2],
            [left,above],[right,above],[left,below],[right,below]];
          const host=el.getBoundingClientRect();
          const blocks=[...el.querySelectorAll('[data-virtual-panel],[data-virtual-history]')].map(node=>{
            const r=node.getBoundingClientRect();
            return {left:r.left-host.left,top:r.top-host.top,right:r.right-host.left,bottom:r.bottom-host.top};
          });
          const aimEnd=spot?(gesture?.invalid?gesture.last:project(candidate.current?.point||committed)):null;
          const lines=ring?(gesture?.ray?[gesture.ray.limit]:tips):aimEnd?[aimEnd]:[];
          let best,cost=Infinity;
          for(const [i,[px,py]] of moves.entries()){
            const x=clamp(px,b.left+8,Math.max(b.left+8,b.right-w-8));
            const y=clamp(py,b.top+8,Math.max(b.top+8,b.bottom-h-8));
            const rect={left:x,right:x+w,top:y,bottom:y+h};
            const overlap=blocks.some(r=>rect.left<r.right+6&&rect.right>r.left-6&&rect.top<r.bottom+6&&rect.bottom>r.top-6);
            const onHousing=x<center.x+16&&x+w>center.x-16&&y<center.y+12&&y+h>center.y-12;
            const crosses=lines.some(p=>DS.denScanFixtureGeometry.segmentHits(center,p,rect,3));
            const score=i*2+Math.hypot(px-x,py-y)+(crosses?1000:0)+(overlap?10000:0)+(onHousing?100000:0);
            if(score<cost){cost=score;best={x:Math.round(x),y:Math.round(y)};}
          }
          pos(label,best);
          if(ring&&gesture&&gesture.tool!=='orbit')gesture.labelPosition=best;
        }
      }
      if(ring)return;
      const drag=running.current,miss=spot&&drag?.tool==='aim'&&drag.invalid;
      const landing=candidate.current?.point||committed;
      const poolKey=JSON.stringify([source,spot,spot?landing:null,descriptor?.generation]);
      if(poolMemo.current?.key!==poolKey){
        const floorZ=engine.scanBounds?.()?.min?.[2]??0;
        const center=spot?landing:engine.beamPath?.(source,[source[0],source[1],floorZ-.15])?.hit?.point_m;
        const radius=!center?0:spot?clamp(Math.hypot(...center.map((n,i)=>n-source[i]))*Math.tan(10*Math.PI/180),.05,1.6):clamp(Math.abs(source[2]-center[2])*Math.tan(Math.PI/6),.15,1.6);
        poolMemo.current={key:poolKey,center,rim:DS.denVirtualOptics.supportedRim(engine,center,radius)};
      }
      const point=poolMemo.current.center;
      const cp=miss?drag.last:point&&project(point);
      const showGuide=lighting&&(!spot||spotlights);
      const level=model.outputs[spot?'spot':'down'].brightness;
      const lit=showGuide&&level>0;
      geom.target=cp;geom.targetWorld=point;
      if(target.current){
        target.current.hidden=!allFinite(cp) || !showGuide;
        target.current.dataset.lit=String(lit||!!miss);
        if(cp)pos(target.current,cp);
      }
      if(ray.current){
        let guide='';
        if(cp && (lit||miss)){
          const dx=cp.x-center.x,dy=cp.y-center.y,length=Math.hypot(dx,dy);
          if(length){
            const ux=dx/length,uy=dy/length,trim=4+Math.min(7/Math.abs(ux),10/Math.abs(uy));
            if(length>trim+6)guide='M'+(center.x+ux*trim)+' '+(center.y+uy*trim)+'L'+(cp.x-ux*6)+' '+(cp.y-uy*6);
          }
        }
        ray.current.setAttribute('d',guide);
        rayUnder.current?.setAttribute('d',guide);
      }
      const rim=poolMemo.current.rim.map(project).filter(allFinite);
      const xs=rim.map(p=>p.x),ys=rim.map(p=>p.y);
      if(poolName.current){
        const label=poolName.current;label.hidden=!allFinite(cp) || !showGuide;
        if(cp){
          const aim=candidate.current||model.aimedTarget;
          const name=spot&&(aim?.surfaceName||aimInfo.tools?.name(aim)||'Spot');
          const moved=spot&&drag?.tool==='aim'&&(miss||candidate.current);
          const text=miss?'Outside the den':spot?(moved?name+' · modeled':level?name+' · Modeled':'Spot off · modeled'):level?'Down · fixed':'Down · off';
          if(label.textContent!==text)label.textContent=text;
          const box=label.getBoundingClientRect(),top=miss?cp.y:Math.min(cp.y,...ys),bottom=miss?cp.y:Math.max(cp.y,...ys);
          const aboveFinger=moved&&drag.isTouch;
          const y=aboveFinger||bottom+6+box.height>b.bottom-4?top-box.height-(aboveFinger?26:8):bottom+6;
          const x=spot?cp.x+9:cp.x-box.width/2;
          const inBounds=(x,y)=>({x:clamp(x,b.left+4,Math.max(b.left+4,b.right-box.width-4)),y:clamp(y,b.top+4,Math.max(b.top+4,b.bottom-box.height-4))});
          let position=inBounds(x,y);
          if(miss){
            const above=cp.y-box.height-(aboveFinger?26:8),below=cp.y+(aboveFinger?26:8);
            const left=cp.x-box.width-9,right=cp.x+9;
            const choices=[position,inBounds(left,y),inBounds(right,above),inBounds(left,above),
              inBounds(right,below),inBounds(left,below),inBounds(cp.x-box.width/2,above),inBounds(cp.x-box.width/2,below)];
            position=choices.find(p=>!DS.denScanFixtureGeometry.segmentHits(center,cp,
              {left:p.x,right:p.x+box.width,top:p.y,bottom:p.y+box.height},3))||position;
          }
          pos(label,position);
        }
      }
      if(pool.current){
        // The dashed footprint is a positioning guide. The room shader above
        // keeps using the committed direction until the owner releases.
        let outline='';
        if(showGuide&&!miss&&(!spot||lit)&&rim.length>2){
          const tiny=spot&&Math.min(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys))<22;
          outline=tiny&&cp?'M'+(cp.x-11)+' '+cp.y+'a11 11 0 1 0 22 0a11 11 0 1 0 -22 0Z':stroke(rim);
        }
        pool.current.setAttribute('d',outline);
        footprintUnder.current?.setAttribute('d',outline);
      }
    };
    useLayoutEffect(()=>{
      if(!compact){anchorKey.current='';setAnchor(null);}
    },[compact]);
    useLayoutEffect(()=>()=>{
      if(frameFit.current){engine.setDenVirtualFrame?.(id,null);frameFit.current=null;}
    },[engine,id,compact]);
    useLayoutEffect(()=>{
      const remove=presentation.subscribeProjection(frame=>draw.current(frame));presentation.frame();return remove;
    },[presentation]);
    useLayoutEffect(()=>{presentation.frame();});
    function position(e){const box=root.current.getBoundingClientRect();return {x:e.clientX-box.left,y:e.clientY-box.top};}
    function nearest(q,zoneHit,isTouch){
      const g=projection.current;
      if(single && g?.spokes){
        const index=radialHit(q,g.center,g.spokes,isTouch?22:16);
        return index==null?{tool:'hub'}:{tool:'pull',index};
      }
      if(!g?.tips)return {tool:'hub'};
      // Visible tips own their ink even inside the socket's larger touch box.
      const exact=g.tips.map((p,i)=>({i,d:distance(p,q)})).sort((a,b)=>a.d-b.d)[0];
      if(exact?.d<=4)return {tool:'handle',index:exact.i};
      let d=distance(g.center,q),tool=d<=(isTouch?22:12)?{tool:'hub'}:{tool:zoneHit?'fill':'hub'};
      let nearest=tool.tool==='hub'&&d<=(isTouch?22:12)?d:Infinity;
      g.tips.forEach((p,i)=>{const n=distance(q,p);if(n<(isTouch?22:16)&&n<nearest){nearest=n;tool={tool:'handle',index:i};}});
      if(tool.tool==='fill'&&onRim(q,g.contour))return {tool:'rim'};
      return tool;
    }
    function cancel(cancelled=true){
      const g=running.current;if(!g)return;running.current=null;clearTimeout(g.timer);
      if(g.orbit)snap.endOrbit?.(cancelled);
      if(g.token){
        if(cancelled)custom.current.cancel(g.token);
        else{
          // A releasing thumb can recoil on the last sample. A held sweep
          // lands the latest samples that preceded that final 100 ms.
          if(g.isTouch && g.samples?.length){
            const until=performance.now()-100,settled=g.samples.filter(s=>s.at<=until);
            if(settled.length){
              const levels=g.levels.slice();for(const s of settled)levels[s.index]=s.value;
              levels.forEach((value,i)=>custom.current.preview(g.token,ids[i],{brightness:value}));
            }
          }
          custom.current.commit(g.token);
        }
      }
      if(g.tool==='aim'){
        if(!cancelled && candidate.current && !g.invalid){
          const hit=candidate.current;
          const landing=hit.surfaceName==='Floor'?projection.current?.tools?.floorAt(hit):hit;
          if(landing&&custom.current.landAim(landing,'scan','beam'))say('Spot aimed at '+(landing.surfaceName||'the selected surface')+'.');
          else say('Aim unavailable. Previous aim restored.');
        }else if(g.invalid)say('Outside the den. Previous aim restored.');
        else if(g.moved||g.key)say('Aim cancelled. Previous aim restored.');
        resetAim();
      }
      g.restoreZoom?.(cancelled);
      if(g.capture?.hasPointerCapture(g.pointerId))g.capture.releasePointerCapture(g.pointerId);
      setPainting(false);setInspect(null);
    }
    useEffect(()=>()=>cancel(),[id]);
    useEffect(()=>{if(!active&&(running.current?.token||running.current?.tool==='aim'))cancel();},[active]);
    useEffect(()=>{if(running.current?.token)cancel();},[model.technique]);
    useEffect(()=>{if(running.current?.family && running.current.family!==(ring?'ring':selected))cancel();},[selected,ring]);
    useEffect(()=>{
      const blur=()=>cancel(),hide=()=>{if(document.hidden)cancel();};
      window.addEventListener('blur',blur);document.addEventListener('visibilitychange',hide);
      return ()=>{window.removeEventListener('blur',blur);document.removeEventListener('visibilitychange',hide);};
    },[]);
    function begin(e,tool){
      if(!e.isPrimary||e.button!==0||running.current)return;
      e.stopPropagation();e.preventDefault();
      const q=position(e),g=projection.current,isTouch=e.pointerType==='touch';if(!g)return;
      const handle=ring&&(showRing||single)&&(tool==='ring'||tool==='hub')?nearest(q,tool==='ring',isTouch):{tool:spot&&tool==='hub'?'spotHub':tool};
      const held={...handle,family:ring?'ring':selected,pointerId:e.pointerId,capture:e.currentTarget,start:q,last:q,isTouch,time:performance.now(),levels:ringIds.map(key=>model.outputs[key].brightness)};
      if(handle.tool==='pull'){
        const ch=ids[handle.index];held.ray=g.spokes[handle.index];held.initial={...model.outputs[ch]};
        setInspect(ch);
      }
      running.current=held;
      held.capture.setPointerCapture(e.pointerId);
      if(isTouch&&active&&ring&&!single&&['hub','fill'].includes(handle.tool)){
        const clientX=e.clientX,clientY=e.clientY;
        held.timer=setTimeout(()=>{
          if(running.current!==held||held.moved)return;
          held.restoreZoom=DS.denScanFixtureGeometry.levelZoom?.(presentation,root.current.parentElement,g.metric,clientX,clientY);
        },420);
      }
      if(handle.tool==='handle')setInspect(ids[handle.index]);
      if(active)hub.current?.focus({preventScroll:true});
    }
    function move(e){
      const d=running.current,g=projection.current;if(!d||e.pointerId!==d.pointerId||!g)return;
      const q=position(e),travel=distance(q,d.start);
      if(!d.moved){
        if(travel<(d.tool==='pull'?(d.isTouch?5:2):(d.isTouch?6:3)))return;
        d.moved=true;
        const held=performance.now()-d.time>=(d.isTouch?420:150);
        clearTimeout(d.timer);
        if(d.tool==='pull'){
          if(!active)scan.selectFixture?.(id);
          model.select(ids[d.index]);d.token=model.begin(ids[d.index],'pull','scan');setPainting(!!d.token);
        }else if(!active||d.tool==='rim'||((!ring||single)&&d.tool==='hub')||(['hub','fill','spotHub'].includes(d.tool)&&!held)){
          d.orbit=snap.beginOrbit?.()===true;
          d.tool='orbit';
        }else if(d.tool==='handle'){d.token=model.begin(ids[d.index],'stroke','scan');model.select(ids[d.index]);setPainting(!!d.token);}
        else if(d.tool==='spotHub'){d.tool='aim';setPainting(true);}
        else if(d.tool==='aim'){candidate.current=null;setPainting(true);}
      }
      if(d.tool==='orbit'){if(d.orbit)snap.moveOrbit?.(q.x-d.start.x,q.y-d.start.y);}
      else if(d.tool==='pull'&&d.token){
        const {u,travel}=d.ray,dx=q.x-d.start.x,dy=q.y-d.start.y;
        const axial=pastSlop(dx*u.x+dy*u.y,2),side=pastSlop(dy*u.x-dx*u.y,4);
        const initial=d.initial,brightness=clamp(Math.round(initial.brightness+axial/travel*100),0,100);
        const warm=1e6/initial.minKelvin,cool=1e6/initial.maxKelvin;
        const mired=clamp(1e6/initial.kelvin-side*(warm-cool)/110,cool,warm);
        const kelvin=side===0?initial.kelvin:clamp(Math.round(1e6/mired/100)*100,initial.minKelvin,initial.maxKelvin);
        d.showLevel ||= brightness!==initial.brightness || (brightness===0 && axial<=-3) || (brightness===100 && axial>=3);
        d.showWarmth ||= kelvin!==initial.kelvin || (kelvin===initial.minKelvin && side<=-3) || (kelvin===initial.maxKelvin && side>=3);
        model.preview(d.token,ids[d.index],{brightness,kelvin});
      }else if(d.tool==='handle'&&d.token){
        const a=angles[d.index],near=at(g.metric,reach(0),a),far=at(g.metric,reach(100),a);
        const length=distance(near,far),tip=at(g.metric,reach(d.levels[d.index]),a);
        if(length>.5){
          // Constrain finger travel to the visible spoke before inverting the
          // perspective projection. Sideways motion should not alter the level.
          const ux=(far.x-near.x)/length,uy=(far.y-near.y)/length;
          const shift=(q.x-d.start.x)*ux+(q.y-d.start.y)*uy;
          const now=g.metric.local(tip.x+ux*shift,tip.y+uy*shift);if(!now)return;
          const radius=now.x*Math.cos(a)+now.y*Math.sin(a);
          const step=d.isTouch?5:1;const value=clamp(Math.round((radius-reach(0))/1.16*100/step)*step,0,100);
          model.preview(d.token,ids[d.index],{brightness:value});
        }
      }else if(d.tool==='fill'||d.tool==='hub'){
        const steps=Math.min(90,Math.max(1,Math.ceil(distance(d.last,q)/4))),changes=new Map();
        for(let n=1;n<=steps;n++){
          const x=d.last.x+(q.x-d.last.x)*n/steps,y=d.last.y+(q.y-d.last.y)*n/steps;
          const local=g.metric.local(x,y);if(!local)continue;
          const r=Math.hypot(local.x,local.y),theta=Math.atan2(local.y,local.x);
          let index=angles.reduce((best,a,i)=>Math.cos(theta-a)>Math.cos(theta-angles[best])?i:best,0);
          if(r<.14&&d.zone!=null)index=d.zone;
          if(index!==d.zone){
            if(d.zone!=null && Math.cos(theta-angles[index])-Math.cos(theta-angles[d.zone])<.12)continue;
            d.zone=index;d.caught=false;d.detent=false;
          }
          const start=reach(d.levels[index]),prev=d.lastRadius??0;
          if(!d.caught)d.caught=(prev-start)*(r-start)<=0 || Math.abs(r-start)<.035 || d.levels[index]===0;
          d.lastRadius=r;if(!d.caught)continue;
          if(!d.token){d.token=model.begin(ids[index],'stroke','scan');setPainting(!!d.token);}if(!d.token)continue;
          if(d.picked!==index){model.select(ids[index]);setInspect(ids[index]);d.picked=index;}
          const step=d.isTouch?5:1,raw=clamp((r-.14)/1.16*100,0,100),saved=d.levels[index];
          const delta=distance({x,y},at(g.metric,reach(saved),theta));
          const difference=Math.abs(raw-saved);
          const off=r<.14||raw<=4;
          d.detent=!off&&saved>0&&(difference<=4||delta<=6||(d.detent&&(difference<6||delta<9)));
          const value=off?0:d.detent?saved:Math.round(raw/step)*step;
          changes.set(index,value);
        }
        for(const [index,value] of changes){
          model.preview(d.token,ids[index],{brightness:value});
          if(d.isTouch)(d.samples||=[]).push({at:performance.now(),index,value});
        }
      }else if(d.tool==='aim'){
        const next=pickTarget(q,d.isTouch);
        d.last=q;d.invalid=!next;
        if(next)showAim(next);
        else{candidate.current=null;setInvalid(true);presentation.frame();}
      }
      d.last=q;e.stopPropagation();
    }
    function end(e){
      const d=running.current;if(!d||e.pointerId!==d.pointerId)return;
      e.stopPropagation();e.preventDefault();
      if(d.moved&&d.tool==='aim'){
        const q=position(e);
        if(q.x!==d.last.x||q.y!==d.last.y){
          candidate.current=pickTarget(q,d.isTouch);d.invalid=!candidate.current;
        }
      }
      if(!d.moved){
        if(d.tool==='pull'){
          model.select(ids[d.index]);if(!active)scan.selectFixture?.(id);
        }else if(!active)scan.selectFixture?.(id);
        else if(d.tool==='handle')model.select(ids[d.index]);
        else if(compact&&['hub','spotHub'].includes(d.tool)&&performance.now()-d.time<(d.isTouch?420:150))scan.selectFixture?.(null);
      }
      cancel(false);
    }
    function keys(e){
      if(e.target!==hub.current)return;
      const k=e.key,mod=e.metaKey||e.ctrlKey;
      if(mod&&k.toLowerCase()==='z'){e.preventDefault();e.stopPropagation();model[e.shiftKey?'redo':'undo'](origin=>scan.restoreFixtureEdit?.(id,origin));return;}
      if(k==='Escape'){e.stopPropagation();e.preventDefault();if(running.current)cancel();else close();return;}
      if(k==='Enter'||k===' '){e.preventDefault();e.stopPropagation();if(!e.repeat&&!running.current)scan.selectFixture?.(compact?null:id);return;}
      if(!active||!(k in floorDirections||k==='PageUp'||k==='PageDown'||k==='Home'||k==='End'))return;
      e.preventDefault();e.stopPropagation();
      if(running.current&&running.current.key!==k)return;
      if(selected==='down'&&(k==='ArrowLeft'||k==='ArrowRight'||e.shiftKey&&k in floorDirections))return;
      if(ring && ['ArrowLeft','ArrowRight'].includes(k)){
        const i=(ringIds.indexOf(selected)+(k==='ArrowLeft'?5:1))%6;model.select(ids[i]);setInspect(ids[i]);return;
      }
      if(spot && (e.shiftKey||['ArrowLeft','ArrowRight'].includes(k))){
        const d=running.current || {tool:'aim',family:'spot',key:k};
        if(d.key!==k)return;running.current=d;
        let next;
        if(e.shiftKey)next=snap.nudgeAim?.(floorDirections[k],id,candidate.current,model.lastFloorTarget);
        else{const places=aimInfo.places,i=places.findIndex(p=>p.name===snap.aimName?.(candidate.current||model.aimedTarget,id));
          next=places.length?places[(i+(k==='ArrowLeft'?places.length-1:1)+places.length)%places.length].hit:null;}
        if(next)showAim(next);return;
      }
      const d=running.current || {tool:'key-level',family:ring?'ring':selected,key:k,token:model.begin(selected,'hub','scan'),value:model.outputs[selected].brightness};
      if(!d.token||d.key!==k)return;running.current=d;
      d.value=k==='End'?100:k==='Home'?0:clamp(d.value+(['ArrowDown','PageDown'].includes(k)?-1:1)*(k.startsWith('Page')?10:5),0,100);
      model.preview(d.token,selected,{brightness:d.value});
    }
    const cancelPointer=e=>{if(running.current?.pointerId===e.pointerId)cancel();};
    const handlers={onPointerMove:move,onPointerUp:end,onPointerCancel:cancelPointer,onLostPointerCapture:cancelPointer};
    function hover(e){
      if(!ring||e.pointerType==='touch'||running.current)return;
      clearTimeout(peekTimer.current);
      if(!active&&!scan.selectedId&&!scan.open&&single)setPeek(true);
      if(!active&&!single)return;
      const result=nearest(position(e),true,false);
      setInspect(result.tool==='handle'||result.tool==='pull'?ids[result.index]:null);
    }
    function leave(){
      if(running.current)return;
      setInspect(null);clearTimeout(peekTimer.current);peekTimer.current=setTimeout(()=>setPeek(false),380);
    }
    const inspection=inspect?lastReadout.current||{id:inspect}:null;
    return <div className="ds-virtual-scan" ref={root} data-scan-id={id} data-virtual-fixture={id} data-family={selected} data-technique={model.technique||'single'} data-direction={!!inspect} data-editing={active} data-painting={painting}>
      <canvas ref={glyph} aria-hidden="true" className="ds-virtual-emitter"/>
      {showRing && <svg className="ds-virtual-geometry" aria-hidden="true" data-apt-input-owner="fixture-scan" data-aim-ignore="true">
        {ring?<>{!single&&<><path ref={prior} className="ds-virtual-before"/><path ref={path} className="ds-virtual-contour" onPointerDown={e=>begin(e,'ring')} {...handlers}
          onPointerMove={e=>{move(e);hover(e);}} onPointerLeave={leave}/></>}
          <g ref={handles}>{ringIds.map((ch,i)=><g key={ch} data-zone={ch} data-off={model.outputs[ch].brightness===0} data-selected={selected===ch} data-inspected={inspect===ch}
            onPointerDown={e=>begin(e,'ring')} {...handlers} onPointerMove={e=>{move(e);hover(e);}} onPointerEnter={hover} onPointerLeave={leave}>
            {single?<><line className="ds-vf-spoke-under"/><line className="ds-vf-spoke"/>
              <line className="ds-vf-spoke-hit" data-ray={ch} role="button" aria-label={'Zone '+(i+1)} strokeWidth={touch?44:32}/></>:<circle className="ds-virtual-hit" r={touch?22:16}/>}
            <circle className="ds-virtual-tip" r={single?2.5:inspect===ch?4.75:selected===ch?3.6:model.outputs[ch].brightness?2.65:2.25}/></g>)}</g></>:
          <>{spot&&<path ref={footprintUnder} className="ds-virtual-aim-under"/>}
            <path ref={pool} className="ds-virtual-pool"/>
            {spot&&<><path ref={rayUnder} className="ds-virtual-aim-under"/><path ref={ray} className={'ds-virtual-ray'+(invalid?' invalid':'')}/></>}</>}
      </svg>}
      <button type="button" ref={hub} className="ds-virtual-hub" data-apt-input-owner="fixture-scan" data-aim-ignore="true" data-den-scan-device="" aria-label={row.number+' '+row.name+', modeled fixture'}
        aria-pressed={active} onKeyDown={keys} onKeyUp={e=>{if(running.current?.key===e.key){e.preventDefault();e.stopPropagation();cancel(false);}}}
        onBlur={()=>{if(running.current?.key)cancel();}}
        onPointerDown={e=>begin(e,'hub')} {...handlers} onPointerMove={e=>{move(e);hover(e);}} onPointerEnter={hover} onPointerLeave={leave}
        onClick={e=>{e.stopPropagation();if(e.detail===0)scan.selectFixture?.(compact?null:id);}}/>
      {active&&spot&&<button type="button" ref={target} className="ds-virtual-target" data-apt-input-owner="fixture-scan" data-aim-ignore="true" data-invalid={invalid} aria-label="Spot aim, drag to move"
        onKeyDown={e=>{if(e.key in floorDirections){e.preventDefault();e.stopPropagation();
          if(running.current&&running.current.key!==e.key)return;
          const next=snap.nudgeAim?.(floorDirections[e.key],id,candidate.current,model.lastFloorTarget);
          if(next){running.current={tool:'aim',family:'spot',key:e.key};showAim(next);}}else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(running.current)cancel();else close();}}}
        onKeyUp={e=>{if(running.current?.key===e.key)cancel(false);}} onBlur={()=>{if(running.current?.key)cancel();}}
        onPointerDown={e=>begin(e,'aim')} {...handlers}><span/></button>}
      {showRing&&<span ref={sourceName} aria-hidden="true" className="ds-virtual-reading ds-virtual-source-name"><span>{row.number}</span> <b>{row.name}</b></span>}
      {active&&!ring&&<span ref={poolName} aria-hidden="true" data-invalid={invalid} className="ds-virtual-reading ds-virtual-pool-name"/>}
      {showRing&&ring&&inspect&&(!single||painting)&&<span ref={readout} className="ds-virtual-reading ds-virtual-zone-value">
        {single?(running.current?.showLevel||!running.current?.showWarmth?model.outputs[inspect].brightness+'%':''):'Zone '+inspect.slice(1)+' · '+(model.outputs[inspect].brightness?model.outputs[inspect].brightness+'%':'Off')}
        {single&&running.current?.showWarmth&&(running.current.showLevel?' · ':'')+model.outputs[inspect].kelvin+' K'}</span>}
      {compact&&anchor&&DS.DenVirtualScanControls&&<DS.DenVirtualScanControls fixtures={scan.fixtures} id={id} anchor={anchor} inspection={inspection} scene={scene} historyFocus={scan.fixtureFocus} onDone={close}
        onOpenTray={()=>scan.onNavigate?.({kind:'fixture',fixtureId:id,from:'scan'})}/>}

      <span className="ds-visually-hidden" role="status">{announcement}</span>
    </div>;
  }
  DS.DenVirtualScanFixture=DenVirtualScanFixture;
})(window.HomeDS ||= {});
