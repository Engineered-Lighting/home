/* Relative display optics for the local eight-output fixture. Distances are in
 * the admitted apartment frame (metres, Z up). No measured photometry implied. */
(function (DS) {
  const ids=['r1','r2','r3','r4','r5','r6','down','spot'];
  const ice=[184,216,255], rad=Math.PI/180;
  const clamp=(value,lo,hi)=>Math.min(hi,Math.max(lo,value));
  const unit=vector=>{const length=Math.hypot(...vector)||1;return vector.map(n=>n/length);};
  const dot=(a,b)=>a.reduce((sum,value,i)=>sum+value*b[i],0);
  const valid=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
  const smooth=x=>{const t=clamp(x,0,1);return t*t*(3-2*t);};
  const reach=level=>.14+1.16*clamp(level,0,100)/100;
  const colors=[[2200,254,207,144],[2700,255,221,176],[3000,255,227,190],[3500,255,234,207],[4000,255,240,220],[5000,255,248,238],[6500,255,255,255]];
  function tint(kelvin) {
    const k=clamp(kelvin,colors[0][0],colors.at(-1)[0]),i=colors.findIndex(row=>row[0]>=k);
    const a=colors[Math.max(0,i-1)],b=colors[i],t=a===b?0:(k-a[0])/(b[0]-a[0]);
    return a.slice(1).map((v,j)=>Math.round(v+(b[j+1]-v)*t));
  }
  function bearings(descriptor) {
    return ids.slice(0,6).map((_,i)=>{
      const az=descriptor?.state?.radials?.find(z=>z.number===i+1)?.azimuth_deg;
      return (Number.isFinite(az)?az:30+i*60)*rad;
    });
  }
  function optics(outputs,angles,source,direction,view,white,solo,lighting=true) {
    const v=unit(view),side=Math.sqrt(Math.max(0,1-v[2]*v[2])),rgb=[0,0,0];
    let total=0;
    const apertures=ids.map((id,i)=>{
      const level=!lighting || (solo && id!==solo)?0:clamp(outputs[id].brightness/100,0,1);
      let normal,offset,weight;
      if(i<6){
        const x=Math.cos(angles[i]),y=Math.sin(angles[i]);normal=unit([1.6*x,1.6*y,.9-source[2]]);
        const front=Math.max(0,x*v[0]+y*v[1]);
        weight=.012+.988*front*(.52+.48*Math.max(0,dot(normal,v)));
        offset=[x*.066,y*.066,0];
      } else if(id==='down'){
        normal=[0,0,-1];offset=[0,0,-.035];
        weight=.008+.11*side**3+.882*Math.max(0,-v[2]);
      } else {
        normal=unit(direction);const align=dot(normal,v),face=smooth((1+align)/2);
        const outer=Math.cos(12*rad),inner=Math.cos(6*rad);
        weight=.006+.095*face*face+.899*smooth((align-outer)/(inner-outer));
        offset=normal.map((n,j)=>.047*n-(j===2?.028:0));
      }
      const color=white?tint(outputs[id].kelvin):ice;
      const power=level*weight;total+=power;color.forEach((c,j)=>rgb[j]+=c*power);
      return {id,level,power,color,direction:normal,offset};
    });
    return {apertures,intensity:1-Math.exp(-1.8*total),color:total?rgb.map(c=>Math.round(c/total)):ice};
  }
  // Six adjacent cubic arcs stay on their spokes at the tips. A low output beside
  // two high ones gets longer tangents, preserving the round valley from the board.
  function contour(levels,angles) {
    const nodes=angles.map((angle,i)=>({angle,r:reach(levels[i])})).sort((a,b)=>a.angle-b.angle);
    const points=[];
    for(let i=0;i<nodes.length;i++){
      const {angle:a,r}=nodes[i],{angle:b,r:q}=nodes[(i+1)%nodes.length];
      const span=(b-a+Math.PI*2)%(Math.PI*2),circular=4/3*Math.tan(span/4);
      const ta=Math.min(1.5*r,circular*r+.30*Math.max(0,q-r)),tb=Math.min(1.5*q,circular*q+.30*Math.max(0,r-q));
      const ca=Math.cos(a),sa=Math.sin(a),cb=Math.cos(b),sb=Math.sin(b);
      for(let j=0;j<24;j++){
        const t=j/24,s=1-t,x=s*s*s*r*ca+3*s*s*t*(r*ca-ta*sa)+3*s*t*t*(q*cb+tb*sb)+t*t*t*q*cb,
          y=s*s*s*r*sa+3*s*s*t*(r*sa+ta*ca)+3*s*t*t*(q*sb-tb*cb)+t*t*t*q*sb;
        const length=Math.hypot(x,y),k=clamp(length,Math.min(r,q),Math.max(r,q))/length;
        points.push([x*k,y*k]);
      }
    }
    return points;
  }
  function frameForThrows(samples,bounds,width,height,margin) {
    const xs=samples.map(p=>p.x),ys=samples.map(p=>p.y);
    const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
    const x0=bounds.left+margin,x1=bounds.right-margin,y0=bounds.top+margin,y1=bounds.bottom-margin;
    const scale=clamp(Math.min((x1-x0)/Math.max(1,right-left),(y1-y0)/Math.max(1,bottom-top)),.01,1);
    const dx=clamp(0,x0-(width/2+(left-width/2)*scale),x1-(width/2+(right-width/2)*scale));
    const dy=clamp(0,y0-(height/2+(top-height/2)*scale),y1-(height/2+(bottom-height/2)*scale));
    return {scale,dx,dy};
  }
  function supportedRim(engine,center,radius) {
    if(!center)return [];
    return Array.from({length:36},(_,i)=>{
      const angle=i*Math.PI/18;
      let landed=center;
      // Walk out from the receiver. A ray on the far side of a cutaway
      // could hit another floor triangle beyond a hole.
      for(const step of [.25,.5,.75,1]){
        const x=center[0]+Math.cos(angle)*radius*step,y=center[1]+Math.sin(angle)*radius*step;
        const hit=engine.beamPath?.([x,y,center[2]+.12],[x,y,center[2]-.12])?.hit;
        if(!hit||hit.normal_m[2]<.65||Math.abs(hit.point_m[2]-center[2])>.12)break;
        landed=hit.point_m;
      }
      return landed;
    });
  }
  // Trace the cone on the receiving plane in angular order. A support check
  // may end an arc, but it never moves a vertex in towards the landing point.
  function spotFootprint(engine,source,center,normal,surface,box) {
    const bounds=engine.scanBounds?.();
    if(!valid(center)||!valid(normal)||!bounds||!engine.beamPath)return [];
    const n=unit(normal),axis=unit(center.map((x,i)=>x-source[i]));
    const right=Math.hypot(axis[0],axis[1])>.001?unit([-axis[1],axis[0],0]):[1,0,0];
    const up=[axis[1]*right[2]-axis[2]*right[1],axis[2]*right[0]-axis[0]*right[2],axis[0]*right[1]-axis[1]*right[0]];
    const numerator=dot(n,center.map((x,i)=>x-source[i])),slope=Math.tan(12*rad);
    const yaw=(box?.yaw_deg||0)*rad,c=Math.cos(yaw),s=Math.sin(yaw);
    function point(angle) {
      const u=slope*Math.cos(angle),v=slope*Math.sin(angle);
      const direction=axis.map((x,j)=>x+u*right[j]+v*up[j]);
      const t=numerator/dot(n,direction);
      return t>0&&t<20?source.map((x,j)=>x+t*direction[j]):null;
    }
    function supported(p) {
      if(!p||p.some((x,j)=>x<bounds.min[j]-.12||x>bounds.max[j]+.12))return false;
      if(box){
        const x=p[0]-box.centre_m[0],y=p[1]-box.centre_m[1];
        if(Math.abs(c*x+s*y)>box.size_m[0]/2||Math.abs(-s*x+c*y)>box.size_m[1]/2)return false;
      }
      const h=engine.beamPath(p.map((x,j)=>x+n[j]*.13),p.map((x,j)=>x-n[j]*.13))?.hit;
      return valid(h?.normal_m)&&Math.abs(dot(n,h.normal_m))>=.65&&
        (!['floor','wall','ceiling'].includes(surface)||h.surface_class===surface);
    }
    const count=96,step=2*Math.PI/count;
    const samples=Array.from({length:count},(_,i)=>point(i*step));
    const hits=samples.map(supported);
    // Bridge only a single sub-6 cm registration pinhole on an otherwise
    // continuous arc. Larger missing stretches keep their open endpoints.
    const flags=hits.map((hit,i)=>{
      if(hit)return true;
      const prev=(i+count-1)%count,next=(i+1)%count;
      return hits[prev]&&hits[next]&&samples[i]&&Math.hypot(...samples[prev].map((x,j)=>x-samples[next][j]))<.06;
    });
    const gap=flags.findIndex(ok=>!ok);
    if(gap<0)return [[...samples,samples[0]]];
    function boundary(inside,outside) {
      for(let j=0;j<5;j++){
        const mid=(inside+outside)/2;
        if(supported(point(mid)))inside=mid;else outside=mid;
      }
      return point(inside);
    }
    const runs=[];let run=null;
    for(let i=gap+1;i<=gap+count;i++){
      const now=i%count,prev=(now+count-1)%count;
      if(flags[now]){
        if(!run){run=[boundary(i*step,(i-1)*step)];runs.push(run);}
        run.push(samples[now]);
      }else if(run){
        run.push(boundary((i-1)*step,i*step));run=null;
      }
    }
    return runs.filter(segment=>segment.length>=2);
  }
  function targetPoint(descriptor,engine){
    if(valid(descriptor.target?.point))return descriptor.target.point;
    const source=descriptor.display_origin_m,state=descriptor.state;
    const dir=window.HomeApartmentAiming?.directionFromAim(state.pan_deg,state.tilt_deg,{horizontal_world_reference:descriptor.horizontal_world_reference}) || [0,0,-1];
    const distance=dir[2]<-.01?clamp(((engine.scanBounds?.()?.min?.[2]??0)-source[2])/dir[2],.02,8):3;
    return source.map((x,i)=>x+dir[i]*distance);
  }
  const placeCaches=new WeakMap();
  function aimTools(engine,id,presentation,rememberedFloor=null){
    const descriptor=engine?.overlay?.virtualFixtureLayoutDescriptor?.(id)||engine?.overlay?.virtualFixtureInteractionDescriptor?.(id);
    if(!descriptor||!presentation||engine.siteId!=='victoria')return null;
    const limits=engine.overlay.virtualFixturesReadback?.().fixtures?.find(f=>f.fixture_id===id)?.limits;
    function admit(hit) {return valid(hit?.point)&&valid(hit?.normal)&&presentation.describeDirectAim(descriptor,limits,hit)?.valid?hit:null;}
    function floorAt(target) {
      if(!valid(target?.point)||!valid(target.normal)||target.normal[2]<.65)return null;
      const [x,y,z]=target.point,bounds=engine.scanBounds?.();
      if(!bounds||x<bounds.min[0]||x>bounds.max[0]||y<bounds.min[1]||y>bounds.max[1])return null;
      // A remembered point must still land on the same registered face and
      // pass the fixture's current aim limits and line-of-sight check.
      const hit=engine.beamPath([x,y,z+.12],[x,y,z-.12])?.hit;
      if(hit?.surface_class!=='floor'||!valid(hit.point_m)||!valid(hit.normal_m)||
          Math.abs(hit.point_m[2]-z)>.001||dot(unit(target.normal),unit(hit.normal_m))<.999)return null;
      return admit({point:target.point,normal:target.normal,kind:'registered_mesh',surfaceName:'Floor'});
    }
    function places(){
      const bounds=engine.scanBounds?.();if(!bounds)return [];
      const records=window.HomeDenLabelsView?.registeredLabels(engine)||[],mesh=engine.modes?.getCollision?.();
      const signature=JSON.stringify([descriptor.generation,descriptor.display_origin_m,descriptor.target?.point,rememberedFloor,records.map(r=>[r.name,r.box?.centre_m,r.box?.size_m,r.box?.yaw_deg])]);
      let cache=placeCaches.get(engine);if(!cache){cache=new Map();placeCaches.set(engine,cache);}
      const saved=cache.get(id);
      if(mesh&&saved?.mesh===mesh&&saved.signature===signature)return saved.results;
      const results=[];
      const probe=(name,x,y,z,tol,floor=false)=>{
        const h=engine.beamPath([x,y,z+tol],[x,y,z-tol])?.hit;
        if(!h || h.normal_m[2]<.65 || Math.abs(h.point_m[2]-z)>tol || (floor&&h.surface_class!=='floor'))return null;
        const hit=admit({point:h.point_m,normal:h.normal_m,kind:'registered_mesh',surfaceName:name});
        return hit?{name,hit}:null;
      };
      for(const [name,kind,matcher] of [['Sofa','seat',/\bsofa\b/i],['Table','table',/\btable\b/i],['Desk','table',/\bdesk\b/i]]){
        const box=records.find(r=>r.kind===kind&&matcher.test(r.name))?.box;if(!box)continue;
        const [x,y,z]=box.centre_m,[w,h,depth]=box.size_m,angle=(box.yaw_deg||0)*rad;
        // A scan may have a hole at the labelled centre (e.g. the desktop).
        // Search inside the registered face, retaining only upward lit hits.
        for(const [u,v] of [[0,0],[-.28,0],[.28,0],[0,-.28],[0,.28],[-.36,-.34],[.36,-.34],[-.36,.34],[.36,.34]]){
          const dx=u*w,dy=v*h,at=probe(name,x+Math.cos(angle)*dx-Math.sin(angle)*dy,y+Math.sin(angle)*dx+Math.cos(angle)*dy,z+depth/2,Math.min(.26,Math.max(.14,depth*.4)));
          if(at){results.push({...at,box});break;}
        }
      }
      const [x0,y0,z0]=bounds.min,[x1,y1]=bounds.max;
      const locations=[[.5,.5],[.38,.55],[.55,.67],[.24,.52],[.40,.67],[.50,.35],[.62,.52]];
      const previous=descriptor.target;
      let floor;
      if(rememberedFloor){
        const hit=floorAt(rememberedFloor);
        floor=hit?{name:'Floor',hit}:null;
      }else{
        floor=previous?.normal?.[2]>.7&&previous.point[2]<.15?probe('Floor',previous.point[0],previous.point[1],previous.point[2],.12,true):null;
        for(const [u,v] of locations){
          if(floor)break;
          floor=probe('Floor',x0+u*(x1-x0),y0+v*(y1-y0),Math.max(z0,0),.24,true);
        }
      }
      if(floor)results.push(floor);
      if(mesh)cache.set(id,{signature,mesh,results});
      return results;
    }
    const name=target=>{
      if(!valid(target?.point))return null;
      const snaps=places(),named=snaps.find(p=>Math.hypot(...p.hit.point.map((n,i)=>n-target.point[i]))<.04);
      if(named)return named.name;
      return floorAt(target)?'Floor':null;
    };
    function onFurniture(hit) {
      if(!valid(hit?.point)||!valid(hit?.normal)||hit.normal[2]<.65)return null;
      for(const entry of places()){
        if(!entry.box)continue;
        const {centre_m:[cx,cy,cz],size_m:[w,h,depth],yaw_deg}=entry.box;
        const angle=(yaw_deg||0)*rad,dx=hit.point[0]-cx,dy=hit.point[1]-cy;
        if(Math.abs(hit.point[2]-cz-depth/2)<=Math.min(.26,Math.max(.14,depth*.4)) &&
          Math.abs(Math.cos(angle)*dx+Math.sin(angle)*dy)<=w/2 &&
          Math.abs(-Math.sin(angle)*dx+Math.cos(angle)*dy)<=h/2)return entry.hit;
      }
      return null;
    }
    function nudge(direction,priorTarget) {
      const v={left:[-1,0],right:[1,0],up:[0,-1],down:[0,1]}[String(direction).toLowerCase()];
      const floor=places().find(p=>p.name==='Floor')?.hit;if(!v||!floor)return null;
      const bounds=engine.scanBounds?.(),prev=priorTarget?.point || descriptor.target?.point;
      const pt=prev && Math.abs(prev[2]-floor.point[2])<.16?prev:floor.point;
      const project=point=>engine.picking.projectToScreen(engine.apartmentRoot.localToWorld(engine.camera.position.clone().fromArray(point)));
      const z=pt[2],o=project(pt),ex=project([pt[0]+.05,pt[1],z]),ey=project([pt[0],pt[1]+.05,z]);if(!o||!ex||!ey)return null;
      const a=ex.x-o.x,b=ey.x-o.x,c=ex.y-o.y,d=ey.y-o.y,det=a*d-b*c;if(Math.abs(det)<1e-6)return null;
      const offset=unit([(d*v[0]-b*v[1])/det,(a*v[1]-c*v[0])/det]);
      const x=pt[0]+offset[0]*.25,y=pt[1]+offset[1]*.25;
      if(!bounds||x<bounds.min[0]||x>bounds.max[0]||y<bounds.min[1]||y>bounds.max[1])return null;
      const hit=engine.beamPath([x,y,z+.16],[x,y,z-.16])?.hit;
      return hit?.surface_class==='floor'&&Math.abs(hit.point_m[2]-z)<=.16?admit({point:hit.point_m,normal:hit.normal_m,kind:'registered_mesh',surfaceName:'Floor'}):null;
    }
    function named(value){
      const key=String(value).toLowerCase();
      if(key==='floor'&&rememberedFloor)return floorAt(rememberedFloor);
      return places().find(p=>p.name.toLowerCase()===key)?.hit||null;
    }
    return {get places(){return places();},named,name,nudge,admit,onFurniture,floorAt};
  }
  DS.denVirtualOptics={ids,ice,clamp,unit,reach,tint,bearings,optics,contour,targetPoint,frameForThrows,supportedRim,spotFootprint};
  DS.denVirtualAimTools=aimTools;
})(window.HomeDS ||= {});
