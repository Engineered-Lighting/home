// Page-scoped synthetic Victoria. All state is discarded when the replay ends.
const base = '/api/den-live/v1/homes/den/coordinator';
const entities = ['light.den_front_left','light.front_right','light.den_rear_right','light.den_rear_left'];
const names = ['Front left','Front right','Rear right','Rear left'];
export async function installReplay(page, {stream, body, coordinatorPlayback = false, relativeDim = false} = {}) {
  const runtime = {home:'den',site:'victoria',coordinator:base,installedControls:true,installedWrites:true,
    installedControl:base+'/installed-control',householdFeedback:true,...(stream ? {stream} : {}),
    ...(body ? {body} : {}),...(coordinatorPlayback ? {virtual:true} : {})};
  await page.addInitScript(config => { window.HomeDenLive = Object.freeze(config); }, runtime);
  const lights = names.map((name,i) => {
    const id = 'victoria-den-mount-0' + (i+1);
    return {id,label:'Socket 0'+(i+1),sockets:[id],on:true,brightness_pct:40,kelvin:3000,min_kelvin:2200,
      max_kelvin:6500,verified:true,available:true,reason:null,channels:['power','brightness','kelvin']};
  });
  const sockets = lights.map((l,i)=>({id:l.id,number:i+1,entity:entities[i],verified:true}));
  const map = {ready:true,revision:1,sockets,entities:Object.fromEntries(entities.map((e,i)=>[e,names[i]]))};
  const commands=[], network=[], failures=new Set(), prefs=new Map(), receipts=new Map(), withdrawn=new Set(), tickets=new Map();
  const discovered = new Map(entities.map((entity,i)=>[entity,'synthetic-hue-'+(i+1)]));
  const operatorPins = new Map(discovered);
  const witnessed = new Map(sockets.map(s=>[s.id,discovered.get(s.entity)]));
  const replacements = new Map();
  let replacementNumber=0;
  let revision=1,offline=false,pending=null,task='resting',heldTargets=null;
  function readBinding(socket) {
    const light=lights.find(l=>l.id===socket.id), identity=discovered.get(socket.entity);
    light.verified=!!identity && socket.verified && witnessed.get(socket.id)===identity;
    light.available=light.verified && operatorPins.get(socket.entity)===identity;
    light.reason=!light.verified?'verified_readbacks_required':!light.available?'receiver_operator_approval_required':null;
  }
  const fence = () => ({visit_id:'synthetic-visit',mapping_revision:String(map.revision),epoch:'synthetic-receiver',control_revision:revision});
  function aggregate(id, targets) {
    const same=key=>targets.every(x=>x[key]===targets[0][key])?targets[0][key]:null;
    return {id,sockets:targets.map(x=>x.id),label:id,channels:id==='area:all'?(relativeDim?['power','dim']:['power']):['power','brightness','kelvin'],
      available:targets.every(x=>x.available),verified:targets.every(x=>x.verified),on:same('on'),
      brightness_pct:same('brightness_pct'),kelvin:same('kelvin'),min_kelvin:2200,max_kelvin:6500};
  }
  const targets = () => [...lights,aggregate('area:sofa',lights.slice(2)),aggregate('area:desk',lights.slice(0,2)),aggregate('area:all',lights)]
    .map(row=>row.verified?row:{...row,available:false,reason:'verified_readbacks_required',
      on:null,brightness_pct:null,kelvin:null,min_kelvin:null,max_kelvin:null,channels:[]});
  function apply(body) {
    const previous = receipts.get(body.event_id);
    if (previous) return JSON.stringify(previous.body) === JSON.stringify(body) ? [200,previous.reply] : [409,{error:'event_conflict'}];
    if (Object.entries(fence()).some(([k,v])=>body[k]!==v)) return [409,{error:'gesture_context_changed'}];
    const target=targets().find(t=>t.id===body.target);
    if (!target?.available || !target.channels.includes(body.channel)) return [409,{error:'receiver_binding_unavailable'}];
    const valid=body.channel==='power' ? typeof body.value==='boolean' : Number.isInteger(body.value) &&
      (body.channel==='kelvin'?body.value>=2200 && body.value<=6500:body.value>=1 && body.value<=100);
    if (!valid) return [400,{error:'invalid_installed_gesture'}];
    const affected=target.sockets.map(id=>lights.find(x=>x.id===id));
    let changed=false;
    const rows=affected.map(light=>{
      if (failures.has(light.id)) return {socket:light.id,status:'unconfirmed',actual:null};
      const old=JSON.stringify(light);
      if (body.channel==='power') light.on=body.value;
      else if (body.channel==='brightness') {light.on=true; light.brightness_pct=body.value;}
      else if (body.channel==='dim') {
        if(light.on) {
          const measured=Math.min(254,Math.round(light.brightness_pct*255/100));
          light.brightness_pct=Math.round(Math.min(measured,Math.max(3,measured-Math.floor((body.value*255+50)/100)))*100/255);
        }
      }
      else light.kelvin=Math.floor(1000000/Math.round(1000000/body.value));
      const didChange=old!==JSON.stringify(light);
      changed ||= didChange;
      return {socket:light.id,status:'confirmed',actual:{on:light.on,brightness:light.on?Math.min(254,Math.round(light.brightness_pct*255/100)):null,
        kelvin:light.on?light.kelvin:null},...(body.channel==='dim'?{changed:didChange}:{})};
    });
    revision++;
    const count=rows.filter(r=>r.status==='confirmed').length;
    const reply={event_id:body.event_id,status:count===rows.length?'confirmed':count?'partial':'unconfirmed',receipts:rows,
      ...(count===rows.length ? {control_revision:revision} : {}),
      lesson:count===1 && rows.length===1 && changed && body.channel!=='power' ? {area:'sofa',activity:task,scope:'household',scopes:['household']}:null};
    receipts.set(body.event_id,{body,reply,revision}); pending=reply; return [200,reply];
  }
  function installed(body) {
    if (!body) return [200,{schema:'den-installed-control-1',available:true,...fence(),targets:heldTargets ?? targets(),preferences:[...prefs.values()],last_receipt:pending}];
    if (body.action==='apply') return apply(body);
    if (body.action==='remember') {
      const original=receipts.get(body.event_id), activity=body.activity || original?.reply.lesson?.activity;
      if (!['reading','resting','working'].includes(activity) || body.scope!=='household') return [400,{error:'invalid_installed_gesture'}];
      const id='pref-'+body.event_id, prior=prefs.get(id);
      if (prior) return prior.activity===activity?[200,{status:'saved',preference_id:id}]:[409,{error:'lesson_changed'}];
      if (withdrawn.has(id) || !original?.reply.lesson || original.revision!==revision || original.body.mapping_revision!==String(map.revision))
        return [409,{error:'gesture_context_changed'}];
      const actual=original.reply.receipts[0].actual, channel=original.body.channel;
      prefs.set(id,{id,activity,axis:channel==='kelvin'?'warmth':'brightness',levels:{[original.body.target]:{on:actual.on,[channel]:actual[channel]}}});
      return [200,{status:'saved',preference_id:id}];
    }
    if (body.action==='undo' && (prefs.delete(body.preference_id) || withdrawn.has(body.preference_id))) {
      withdrawn.add(body.preference_id); return [200,{status:'removed'}];
    }
    return [409,{error:'preference_changed'}];
  }
  function mapping(body) {
    if (!body) return [200,map];
    if (body.revision!==map.revision) return [409,{error:'map_changed_refresh'}];
    const socket=sockets.find(s=>s.id===body.socket);
    if (body.action==='remove' && socket?.entity) {
      const replacement=replacements.get(socket.id);
      if (replacement && socket.entity===replacement.previousEntity) {
        delete map.entities[socket.entity];
        discovered.delete(socket.entity);
        map.entities[replacement.entity]=replacement.label;
        discovered.set(replacement.entity,replacement.identity);
        replacements.delete(socket.id);
      }
      socket.entity=null;socket.verified=false;map.revision++;tickets.clear();
      witnessed.delete(socket.id);readBinding(socket);
      return [200,{ok:true,revision:map.revision}];
    }
    if ((body.action==='identify' && Object.hasOwn(map.entities,body.entity)) || (body.action==='verify' && socket?.entity)) {
      tickets.clear();const token='witness-'+body.request_id;
      const entity=body.action==='identify'?body.entity:socket.entity;
      tickets.set(token,{action:body.action,entity,identity:discovered.get(entity),socket:socket?.id});
      return [200,{ok:true,token,entity,revision:map.revision}];
    }
    if (body.action==='confirm' && socket && tickets.has(body.token)) {
      const t=tickets.get(body.token);
      if (!t.identity || t.identity!==discovered.get(t.entity) || (t.socket && t.socket!==socket.id) ||
          (t.action==='verify' && socket.entity!==t.entity) ||
          sockets.some(s=>s!==socket && s.entity===t.entity)) return [409,{error:'wrong_socket_identify_again'}];
      tickets.clear();socket.entity=t.entity;socket.verified=t.action==='verify';map.revision++;
      if (socket.verified) witnessed.set(socket.id,t.identity);
      else witnessed.delete(socket.id);
      readBinding(socket);
      return [200,{ok:true,verified:socket.verified,revision:map.revision}];
    }
    return [409,{error:'identify_again_before_saving'}];
  }
  await page.route('**'+base+'**', async route=>{
    const request=route.request(), path=new URL(request.url()).pathname;
    if (![base,base+'/installed-control',base+'/hue-sockets'].includes(path)) return route.fallback();
    const body=request.method()==='POST'?request.postDataJSON():null;
    network.push({method:request.method(),path,body});
    const send=(status,json)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(json)});
    if (offline) return send(503,{error:'replay_offline'});
    if (body && request.headers()['x-home-den-live-csrf']!=='1') return send(403,{error:'den_live_csrf_required'});
    if (body) commands.push({...body,path});
    if (path.endsWith('/hue-sockets')) return send(...mapping(body));
    if (path.endsWith('/installed-control')) return send(...installed(body));
    if(body) return send(403,{error:'not_available_in_replay'});
    // The ordinary coordinator emits decision/v3. Where the later judgment producer
    // is present its separate last_completed record carries the human-readable reason.
    return send(200,{situation:task,fixture_situation:task,
      decision:{version:'decision/v3',decision_id:'synthetic-shadow-1',actuation:'shadow',
        subject:{track_id:'synthetic-track',camera_epoch:'synthetic-camera',association_revision:1,request_id:null},
        proposal:{kind:'pre_aim',fixture:null,refused:[],target_basis:null,joints_cdeg:null,gap_hold:false,gaming:false}},
      lighting_judgment:{status:'judged',mode:'shadow',last_completed:{decision_id:'synthetic-completed-1',
        decision:'keep',activity:task,reason:'The current light already suits the occupant at the sofa.',
        mode:'shadow',completed_at:1796380860,transition_s:0,lights:[]}}});
  });
  return {lights,commands,failures,network,preferences:prefs,map,runtime,setOffline(value){offline=!!value;},
    holdInstalledReadback(){
      heldTargets=structuredClone(targets());
      return ()=>{heldTargets=null;};
    },
    setActivity(value){task=value;},simulateReplacement(id=lights[3].id) {
      const s=sockets.find(s=>s.id===id);
      if (!s?.entity || replacements.has(id)) throw Error('Fixture is unassigned or replacement is pending');
      const n=++replacementNumber;
      // HA keeps its allowed entity name. The receiver must approve the replacement's new identity.
      const replacement={previousEntity:s.entity,previousIdentity:discovered.get(s.entity),label:map.entities[s.entity],
        entity:s.entity,identity:'synthetic-replacement-hue-'+n};
      replacements.set(id,replacement);witnessed.delete(id);s.verified=false;
      readBinding(s);tickets.clear();map.revision++;revision++;
      return {...replacement};
    },configureOperatorPin(entity,identity) {
      // Direct test input for a preconfigured receiver. No page route can change a pin.
      operatorPins.set(entity,identity);
      sockets.forEach(readBinding);revision++;
    }};
}
