/* The Den's installed owner route and the apartment's local modeled-light bridge. */
(function (global) {
  const installedPath = '/api/den-live/v1/homes/den/coordinator/installed-control';
  const names = { '01': 'Front left', '02': 'Front right', '03': 'Rear right', '04': 'Rear left' };
  const numberOf = id => /(?:mount-|fixture-)(\d\d)(?:-|$)/.exec(id)?.[1] || '';
  const fenceKeys = ['visit_id', 'mapping_revision', 'epoch', 'control_revision'];
  const installedReadbackWindow = 5000;
  // Installed changes wait for the receiver's physical readback. The
  // gateway's 55-second response limit is shorter than this fetch deadline.
  const installedRequestTimeout = 56_000;
  const sameInstalledScope = (a,b) => !!a && !!b && a.mapping_revision === b.mapping_revision &&
    a.epoch === b.epoch && a.visit_id === b.visit_id;
  const sameReadback = (a,b) => a.on === b.on && a.brightness === b.brightness && a.kelvin === b.kelvin;
  const clockText = date => new Date(date).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'});
  const display = (channel, value) => channel === 'power' ? (value ? 'on' : 'off') :
    channel === 'kelvin' ? value + ' K' : value + '%';
  function activityName(value) {
    const task = typeof value === 'string' ? value.toLowerCase() : '';
    return ({reading: 'reading', resting: 'resting', working: 'working', computer_work: 'working'})[task] || null;
  }
  function requestId() {
    if (global.crypto.randomUUID) return global.crypto.randomUUID();
    const bytes = global.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  }
  function installedClient(runtime, request) {
    if (!runtime?.installedControls || runtime.installedControl !== installedPath) return null;
    async function exchange(body, signal) {
      if (body && runtime.installedWrites !== true) throw new Error('Owner controls unavailable');
      const options = {method: body ? 'POST' : 'GET', credentials: 'same-origin', redirect: 'error',
        cache: 'no-store', signal, headers: {'Accept': 'application/json'}};
      if (body) {
        options.headers['Content-Type'] = 'application/json';
        options.headers['x-home-den-live-csrf'] = '1';
        options.body = JSON.stringify(body);
      }
      const response = await request(installedPath, options);
      if (!response.ok) {
        const error = new Error('Owner lighting request failed (' + response.status + ')');
        error.rejected = response.status >= 400 && response.status < 500;
        throw error;
      }
      let data;
      try { data = await response.json(); }
      catch { throw Object.assign(new Error('Invalid installed-light response'), {invalidReadback:true}); }
      if (!body && (data?.schema !== 'den-installed-control-1' || !Array.isArray(data.targets))) {
        throw Object.assign(new Error('Installed-light readback unavailable'), {invalidReadback:true});
      }
      return data;
    }
    return {writable: runtime.installedWrites === true, read: signal => exchange(null, signal), post: exchange};
  }
  function installedRows(state, writable) {
    return (state?.targets || []).filter(t => t.id && !t.id.startsWith('area:') && t.sockets?.length === 1).map(t => {
      const number = numberOf(t.id);
      return {id: t.id, number, name: names[number] || t.label, mode: 'installed', on: t.on, brightness: t.brightness_pct,
        kelvin: t.kelvin, minKelvin: t.min_kelvin, maxKelvin: t.max_kelvin, channels: t.channels || [],
        verified: t.verified, model: t.verified === true ? 'Hue bulb' : undefined,
        available: !!(state.available && t.available && writable),
        reason: t.reason || state.reason || (!writable && 'read_only'),
        readback: t.on === true || t.on === false};
    });
  }
  function roomRef(room, id) { return {siteId: room.siteId, key: room.key, kind: 'light', id}; }
  function activeRadials(state, channels) {
    return Array.isArray(state.radials) ? state.radials.filter(r => Number.isInteger(r?.number) &&
      (channels.includes('ring') || channels.includes('zone-' + r.number))) : [];
  }
  const customIds = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'down', 'spot'];
  const familyOf = output => output === 'down' ? 'downward' : output === 'spot' ? 'spotlight' : 'radials';
  function nativeOutput(state, output) {
    return output[0] === 'r' ? state.radials.find(zone => zone?.number === Number(output.slice(1))) : state[familyOf(output)];
  }
  function customOutputs(descriptor) {
    if (descriptor?.fixture_kind !== 'engineered_den_fixture_v1' || descriptor.spot_only !== false ||
        descriptor.radial_zone_count !== 6 || descriptor.downward_zone_count !== 1 || descriptor.robotic_spotlight_count !== 1 ||
        !Number.isInteger(descriptor.generation) || !Array.isArray(descriptor.state?.radials) || descriptor.state.radials.length !== 6) return null;
    const result = {};
    for (const id of customIds) {
      const output = nativeOutput(descriptor.state, id), range = descriptor.color_temp_ranges?.[familyOf(id)];
      if (!output || typeof output.on !== 'boolean' || !Number.isFinite(output.brightness) ||
          output.brightness < 0 || output.brightness > 1 || !Array.isArray(range) || range.length !== 2 ||
          !range.every(Number.isFinite) || range[0] <= 0 || range[0] >= range[1] ||
          !Number.isFinite(output.color_temp_kelvin) || output.color_temp_kelvin < range[0] || output.color_temp_kelvin > range[1]) return null;
      result[id] = {brightness: output.on ? Math.round(output.brightness * 100) : 0,
        kelvin: output.color_temp_kelvin, minKelvin: range[0], maxKelvin: range[1]};
    }
    return result;
  }
  // The renderer stores full-precision brightness and a separate off bit. Keep those
  // fields in history instead of converting the displayed percentage back on Undo.
  function editPatch(edits, when) {
    const patch = {};
    for (const [id, edit] of edits) {
      const fields = {};
      for (const field of Object.keys(edit.after)) {
        if (edit.before[field] !== edit.after[field]) fields[field] = edit[when][field];
      }
      if (!Object.keys(fields).length) continue;
      if (id[0] === 'r') (patch.radials ||= []).push({number: Number(id.slice(1)), ...fields});
      else patch[familyOf(id)] = fields;
    }
    return patch;
  }
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  function modeledRows(room) {
    if (!room || room.siteId !== 'victoria') return [];
    return (room.lights || []).map(light => {
      const number = numberOf(light.id), descriptor = room.readLayoutModeledLight?.(roomRef(room, light.id));
      const state = descriptor?.state, outputs = customOutputs(descriptor);
      const channels = [], values = {};
      let mixedRing = false;
      function add(channel, data) {
        if (!data || typeof data.on !== 'boolean' || !Number.isFinite(data.brightness)) return;
        channels.push(channel);
        values[channel] = data.on ? Math.round(data.brightness * 100) : 0;
      }
      add('down', state?.downward);
      if (state?.spotlight && (outputs || !state.radials?.length || number === '03')) add('spot', state.spotlight);
      if (Array.isArray(state?.radials) && state.radials.length && (outputs || number !== '03')) {
        if (outputs || number === '02') {
          for (const radial of state.radials) if (Number.isInteger(radial?.number)) add('zone-' + radial.number, radial);
        } else if (state.radials.every(r => Number.isInteger(r?.number) && typeof r.on === 'boolean' && Number.isFinite(r.brightness))) {
          channels.push('ring');
          const levels = state.radials.map(r => r.on ? Math.round(r.brightness * 100) : 0);
          mixedRing = levels.some(n => n !== levels[0]);
          values.ring = Math.round(levels.reduce((a,b) => a + b, 0) / levels.length);
        }
      }
      const available = channels.length > 0;
      const on = available ? (channels.includes('down') && state.downward.on) ||
        (channels.includes('spot') && state.spotlight.on) || activeRadials(state, channels).some(r => r.on) : null;
      return {id: light.id, number, name: names[number] || light.label, mode: 'virtual', available,
        reason: available ? null : 'model_unavailable', readback: available, channels: available ? ['power', ...channels] : [],
        model: outputs ? 'Custom fixture' : state ? (channels.includes('spot') ? 'Modeled spot' : 'Modeled ring') : undefined,
        on, brightness: values.down, values, mixedRing, state, outputs, descriptor};
    });
  }
  function modeledPatch(row, channel, value) {
    const state = row.state;
    if (!state || !row.channels.includes(channel)) return null;
    if (channel === 'power') {
      if (typeof value !== 'boolean') return null;
      const patch = {};
      if (row.channels.includes('down')) patch.downward = {on: value};
      if (row.channels.includes('spot')) patch.spotlight = {on: value};
      const radials = activeRadials(state, row.channels);
      if (radials.length) patch.radials = radials.map(r => ({number: r.number, on: value}));
      return patch;
    }
    if (!Number.isInteger(value) || value < 0 || value > 100) return null;
    const setting = {on: value > 0, brightness: value / 100};
    if (channel === 'down' || channel === 'spot') return {[channel === 'down' ? 'downward' : 'spotlight']: setting};
    const radials = activeRadials(state, [channel]);
    return radials.length ? {radials: radials.map(r => ({number: r.number, ...setting}))} : null;
  }
  // Record only the affected controls, so Undo never overwrites another modeled channel.
  function project(state, patch) {
    const result = {};
    for (const [name, value] of Object.entries(patch)) {
      if (name === 'radials') {
        result.radials = value.map(row => {
          const actual = state.radials?.find(r => r?.number === row.number);
          return Object.fromEntries(Object.keys(row).map(k => [k, actual?.[k]]));
        });
      } else {
        result[name] = Object.fromEntries(Object.keys(value).map(k => [k, state[name]?.[k]]));
      }
    }
    return result;
  }
  function valueAt(row, channel) { return channel === 'power' ? row?.on : row?.[channel]; }
  function reverse(row, channel) {
    if (channel === 'brightness' && row.on === false) return {channel: 'power', value: false};
    return {channel, value: valueAt(row, channel)};
  }
  function confirmed(receipt, id, channel, value) {
    const item = receipt?.receipts?.find(r => r.socket === id);
    if (item?.status !== 'confirmed' || typeof item.actual?.on !== 'boolean') return false;
    if (channel === 'power') return item.actual.on === value;
    return item.actual.on && (channel === 'brightness' ?
      item.actual.brightness === Math.min(254, Math.round(value * 255 / 100)) :
      item.actual.kelvin === Math.floor(1000000 / Math.round(1000000 / value)));
  }
  function retainOffKelvin(row, previous) {
    // Off readbacks may omit warmth. A prior verified reading is display-only.
    if (row.on !== false || row.kelvin != null || row.verified !== true || previous?.verified !== true ||
        row.minKelvin !== previous.minKelvin || row.maxKelvin !== previous.maxKelvin) return;
    const last = previous.kelvin ?? previous.lastKelvin;
    if (Number.isFinite(last) && last >= row.minKelvin && last <= row.maxKelvin) row.lastKelvin = last;
  }
  function stampReading(row, previous, receivedAt) {
    if (!Number.isFinite(receivedAt) || row.verified !== true || !row.readback || (!row.available && row.reason !== 'read_only')) return;
    // The receiver reports the values, without a per-bulb observation time.
    const unchanged = previous?.confirmedAt != null && sameReadback(previous,row);
    row.confirmedAt = unchanged ? previous.confirmedAt : receivedAt;
  }
  function restoredState(row, receipt, receivedAt) {
    const actual = receipt?.receipts?.find(r => r.socket === row.id && r.status === 'confirmed')?.actual;
    if (typeof actual?.on !== 'boolean') return row;
    const result = {...row,on:actual.on,brightness:Number.isFinite(actual.brightness) ?
      Math.round(actual.brightness * 100 / 255) : null,kelvin:actual.kelvin ?? null,lastKelvin:undefined,readback:true};
    retainOffKelvin(result,row);
    stampReading(result,row,receivedAt);
    return result;
  }
  function offlineRows(rows, history) {
    return rows.map(row => {
      const previous = history?.find(item => item.id === row.id);
      const lastKnown = previous?.verified === true && previous.readback ? {
        on:previous.on, brightness:previous.brightness, kelvin:previous.kelvin, lastKelvin:previous.lastKelvin,
        channels:[...previous.channels], minKelvin:previous.minKelvin, maxKelvin:previous.maxKelvin,
        verified:true, model:previous.model, confirmedAt:previous.confirmedAt
      } : null;
      return {id:row.id, number:row.number, name:row.name, mode:'installed', reason:'offline',
        available:false, readback:false, verified:false, channels:[], on:null, brightness:null, kelvin:null,
        minKelvin:null, maxKelvin:null, lastKnown};
    });
  }
  function supersedesGroupChange(row, expected) {
    return row?.readback && Object.entries(expected).some(([key,value]) =>
      value != null && row[key] != null && row[key] !== value);
  }
  class FixtureStore {
    constructor({client, room, delivery, timing, clock = global, uuid = requestId, now = Date.now}) {
      Object.assign(this, {client, room, delivery, timing, clock, uuid, now});
      this.gestureOwner=Symbol();
      this.mode = 'installed'; this.rows = []; this.connection = 'unavailable'; this.state = null;
      this.installedSnapshot = null; this.bridgeOutage = null;
      this.entries = new Map(); this.histories = new Map(); this.repeats = new Map(); this.lessons = new Map();
      this.confirmedCorrections = new Map();
      this.sliderReadbacks = new Map();
      this.customPreferences = new Map(); this.modelEdit = null;
      this.listeners = new Set(); this.version = 0; this.readId = 0; this.generation = 0; this.active = false;
    }
    emit() { this.version++; for (const fn of this.listeners) fn(); }
    subscribe = fn => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
    versionOf = () => this.version;
    setMode(mode) {
      this.stop(); this.mode = mode; this.active = true;
      const roomKey = this.room()?.key;
      if (this.roomKey !== roomKey) { this.installedSnapshot = null; this.bridgeOutage = null; this.mappingEdit = null; }
      this.roomKey = roomKey;
      if (mode === 'virtual') { this.syncModel(); return; }
      if (this.mappingEdit) this.busy = true;
      this.rows = this.bridgeOutage?.rows || []; this.state = this.bridgeOutage?.scope || null;
      this.connection = this.client ? (this.bridgeOutage ? 'offline' : 'loading') : 'unavailable'; this.emit();
      if (this.client) this.refresh();
    }
    stop() {
      if (this.modelEdit) this.finishCustom(this.modelEdit.token, false);
      this.active = false; this.readId++; this.abort?.abort(); this.retireActions();
      this.modelAnnouncement = '';
    }
    retireActions() {
      this.generation++; this.busy = false;
      for (const entry of this.entries.values()) entry.delivery.dispose();
      this.entries.clear(); this.lessons.clear(); this.repeats.clear(); this.confirmedCorrections.clear(); this.sliderReadbacks.clear();
      this.groupFailures = []; this.groupUndo = [];
    }
    get bridgeOfflineSince() { return this.mode === 'installed' ? this.bridgeOutage?.since ?? null : null; }
    bridgeLost(state) {
      if (!this.bridgeOutage) this.retireActions();
      // A command receipt can update a row just before its follow-up GET fails.
      if (this.connection === 'online') this.rememberInstalled();
      const history = this.installedSnapshot;
      if (state && history && !sameInstalledScope(state,history.scope)) {
        this.installedSnapshot = null;
      }
      const scope = state ? {visit_id:state.visit_id, epoch:state.epoch, mapping_revision:state.mapping_revision} :
        this.bridgeOutage?.scope || this.installedSnapshot?.scope || null;
      const rows = state ? installedRows(state,false) : this.bridgeOutage?.rows || this.installedSnapshot?.rows || [];
      this.rows = offlineRows(rows,this.installedSnapshot?.rows);
      this.bridgeOutage = {since:this.bridgeOutage?.since ?? this.now(),rows:this.rows,scope};
      this.state = scope; this.connection = 'offline'; this.emit();
    }
    rememberInstalled() {
      const {mapping_revision,epoch,visit_id} = this.state || {};
      this.installedSnapshot = mapping_revision && epoch && visit_id ?
        {scope:{mapping_revision,epoch,visit_id},rows:this.rows} : null;
    }
    byId(id) { return this.rows.find(row => row.id === id); }
    async editMapping(id, edit) {
      if (!this.active || this.mode !== 'installed' || this.mappingEdit || this.busy || this.connection !== 'online' || !this.byId(id) ||
          !this.client?.writable) throw Error('Socket mapping unavailable');
      // A mapping change retires gestures for the old identity. Only a new
      // installed-control GET can re-enable lighting, including after a lost reply.
      this.readId++; this.abort?.abort(); this.retireActions(); this.installedSnapshot = null;
      const token = Symbol(); this.mappingEdit = token; this.busy = true; this.connection = 'loading';
      this.rows = this.rows.map(row => row.id === id ? {...row,on:null,brightness:null,kelvin:null,lastKelvin:undefined,
        confirmedAt:undefined,available:false,readback:false,verified:false,channels:[],reason:'verified_readbacks_required'} : row);
      this.emit();
      try { return await edit(); }
      finally {
        if (this.mappingEdit === token) {
          this.mappingEdit = null;
          if(this.active && this.mode==='installed') {this.busy=false;await this.refresh();}
        }
      }
    }
    syncModel() {
      const room = this.room();
      this.rows = modeledRows(room);
      const edit = this.modelEdit;
      if (edit && (room?.key !== edit.scope.key || this.byId(edit.scope.id)?.descriptor?.generation !== edit.scope.generation)) {
        this.modelEdit = null;
      }
      this.connection = room?.siteId === 'victoria' ? 'online' : 'unavailable';
      this.emit();
    }
    activate(id) {
      if (this.mode !== 'virtual') return;
      const room = this.room();
      if (room?.siteId === 'victoria' && room.lights.some(l => l.id === id)) room.select?.(roomRef(room, id));
    }
    rememberSliderReadback(row, packet, receipt, at) {
      this.sliderReadbacks.delete(row.id);
      if (!packet || !['brightness','kelvin'].includes(packet.channel) || !row.readback || row.verified !== true ||
          sameReadback(row,restoredState(row,receipt))) return;
      const revision = Number.isInteger(receipt.control_revision) && receipt.control_revision > packet.control_revision ?
        receipt.control_revision : null;
      this.sliderReadbacks.set(row.id,{before:row,packet,receipt,revision,at,priorEvent:this.state?.last_receipt?.event_id});
    }
    keepSliderReadback(row, state) {
      const held = this.sliderReadbacks.get(row.id);
      if (!held) return false;
      const age = this.now() - held.at;
      const latest = state.last_receipt?.event_id;
      // The receiver can acknowledge a direct bulb read before the polled
      // snapshot replaces its previous values, even in a GET with that receipt.
      const staleRevision = held.revision != null && Number.isInteger(state.control_revision) ?
        state.control_revision <= held.revision : age >= 0 && age < installedReadbackWindow;
      if (staleRevision && sameInstalledScope(held.packet,state) &&
          row.verified === true && row.readback && (row.available || row.reason === 'bulb_in_motion') &&
          sameReadback(row,held.before) && (!latest || latest === held.receipt.event_id || latest === held.priorEvent)) {
        Object.assign(row,restoredState(row,held.receipt,held.at));
        return true;
      }
      this.sliderReadbacks.delete(row.id);
      return false;
    }
    async refresh() {
      if (!this.active || this.mode !== 'installed' || !this.client || this.mappingEdit) return false;
      const sequence = ++this.readId;
      this.abort?.abort();
      const abort = new AbortController(); this.abort = abort;
      try {
        const state = await this.client.read(abort.signal);
        if (sequence !== this.readId) return false;
        if (state.available === false && state.reason === 'fresh_receiver_required') {
          this.bridgeLost(state); return false;
        }
        const rows = installedRows(state, this.client.writable);
        const scopeChanged = this.state && !sameInstalledScope(state,this.state);
        if (scopeChanged) this.retireActions();
        if (Array.isArray(state.preferences) && !this.busy) {
          const reported = new Set(state.preferences.map(item=>item.id));
          for (const id of this.confirmedCorrections.keys()) if (!reported.has(id)) this.confirmedCorrections.delete(id);
        }
        const latest = state.last_receipt;
        const readAt = state.available === true && state.mapping_revision && state.epoch && state.visit_id &&
          Number.isInteger(state.control_revision) ? this.now() : null;
        const resumedRows = this.connection === 'loading' && sameInstalledScope(state,this.installedSnapshot?.scope) ?
          this.installedSnapshot.rows : [];
        for (const row of rows) {
          const old = this.byId(row.id), entry = this.entries.get(row.id);
          if (!scopeChanged) retainOffKelvin(row,old);
          stampReading(row,scopeChanged ? null : old || resumedRows.find(item => item.id === row.id),readAt);
          const reconciled = entry?.packet && latest?.event_id === entry.packet.event_id && state.epoch === entry.packet.epoch &&
              state.mapping_revision === entry.packet.mapping_revision && latest.status === 'confirmed' &&
              confirmed(latest,row.id,entry.channel,entry.value);
          if (reconciled) {
            if (old && sameInstalledScope(state,entry.packet)) this.rememberSliderReadback(old,entry.packet,latest,this.now());
            this.recordConfirmed(row.id,entry,latest);
            entry.delivery.resolve(entry.request,true,entry.value); entry.packet = null;
          }
          const holdingReadback = this.keepSliderReadback(row,state);
          const owned = entry?.ownerChange;
          if (owned && !holdingReadback) {
            if (owned.revision == null && (!latest || latest.event_id === owned.event)) owned.revision = state.control_revision;
            if (owned.revision !== state.control_revision || !sameReadback(row,owned)) {
              entry.ownerChange = null; this.lessons.delete(row.id);
            }
          }
          if (!old || this.busy || reconciled) continue;
          if (!sameReadback(old,row)) {
            entry?.delivery.reset(); this.lessons.delete(row.id);
            this.groupUndo = this.groupUndo.filter(item => item.id !== row.id);
          }
        }
        const previousRows = this.rows;
        this.rows = rows; this.state = state; this.connection = 'online'; this.bridgeOutage = null; this.rememberInstalled();
        if (!this.busy) this.reconcileGroupReadback(previousRows);
        this.emit(); return true;
      } catch (error) {
        if (sequence !== this.readId) return false;
        if (error.rejected || error.invalidReadback) {
          this.retireActions(); this.connection = 'unavailable'; this.state = null;
          this.rows = []; this.bridgeOutage = null; this.installedSnapshot = null; this.emit();
        } else this.bridgeLost(null);
        return false;
      }
    }
    entry(id) {
      if (!this.entries.has(id)) {
        const delivery = this.delivery(this.timing, this.clock, {holdNotes: true});
        delivery.subscribe(() => this.emit());
        this.entries.set(id, {delivery});
      }
      return this.entries.get(id);
    }
    hold(id, active, reason = 'host') { this.entries.get(id)?.delivery.pause(reason, active); }
    captureGesture(id) {
      return {owner:this.gestureOwner,id,generation:this.generation,mode:this.mode,
        unavailable:this.mode === 'installed' && this.connection !== 'online',
        fence:Object.fromEntries(fenceKeys.map(key=>[key,this.state?.[key]]))};
    }
    gestureCurrent(id,gesture,checkControl=true) {
      return !!gesture && !gesture.unavailable && gesture.owner===this.gestureOwner && gesture.id===id && gesture.generation===this.generation &&
        gesture.mode===this.mode && this.active && (this.mode==='virtual' ||
          fenceKeys.every(key=>(!checkControl && key==='control_revision') || this.state?.[key]===gesture.fence[key]));
    }
    preview(id) {
      if (this.busy) return;
      for (const lesson of this.lessons.values()) lesson.inRow = false;
      const entry = this.entries.get(id);
      if (entry && entry.delivery.getState().phase !== 'idle') entry.delivery.reset();
      this.emit();
    }
    async post(packet, timeoutMs = this.timing.fail) {
      const controller = new AbortController();
      const timeout = this.clock.setTimeout(() => controller.abort(), timeoutMs);
      try { return await this.client.post(packet, controller.signal); }
      finally { this.clock.clearTimeout(timeout); }
    }
    async physical(target, channel, value, previousPacket) {
      const packet = previousPacket || {action: 'apply', event_id: this.uuid(), target, channel, value,
        ...Object.fromEntries(fenceKeys.map(key => [key, this.state[key]]))};
      try {
        const receipt = await this.post(packet, installedRequestTimeout);
        if (receipt?.event_id !== packet.event_id || !Array.isArray(receipt.receipts)) throw new Error('Invalid receipt');
        return {receipt, packet};
      } catch (error) {
        // An HTTP rejection of a retry does not establish the outcome of its
        // first attempt. Keep the original ID and its bound receiver context.
        return {receipt: null, packet: previousPacket || !error.rejected ? packet : null};
      }
    }
    recordConfirmed(id, entry, receipt) {
      entry.at = this.now(); entry.actual = receipt;
      this.groupUndo = this.groupUndo.filter(item => item.id !== id);
      this.groupFailures = this.groupFailures.filter(item => item.id !== id);
      const actual = restoredState(this.byId(id),receipt);
      entry.ownerChange = entry.op === 'undo' ? null : {event:receipt.event_id,channel:entry.channel,value:entry.value,
        at:entry.at,on:actual.on,brightness:actual.brightness,kelvin:actual.kelvin,revision:null};
      const scopes = receipt.lesson?.scopes;
      if (entry.op === 'undo' || !Array.isArray(scopes) || !scopes.includes('household') ||
          !['brightness','kelvin'].includes(entry.channel)) return;
      const inferred = activityName(receipt.lesson.activity);
      const task = activityName(this.correction) || inferred;
      const key = [this.state.visit_id,id,task || 'unknown',entry.channel].join('|');
      const count = (this.repeats.get(key) || 0) + 1;
      this.repeats.set(key,count); entry.repeatKey = key;
      this.lessons.set(id,{event:receipt.event_id,task:inferred,inRow:count >= 2 && entry.source === 'tray'});
    }
    ownerChange(id) {
      return this.mode === 'installed' && this.active && this.byId(id)?.available ? this.entries.get(id)?.ownerChange || null : null;
    }
    savedCorrection(activity) {
      return this.mode === 'installed' && this.active && [...this.confirmedCorrections.values()].includes(activity);
    }
    offer(id, detail) {
      if (!this.active || this.mode !== 'installed') return null;
      const entry = this.entries.get(id);
      if (entry?.op === 'save') {
        if (entry.lessonRetry || entry.delivery.getState().phase !== 'sending') return null;
        const offer = entry.pendingOffer;
        return offer && (detail || offer.inRow) ? offer : null;
      }
      const offer = this.lessons.get(id), task = activityName(this.correction) || offer?.task;
      return offer && task && (detail || offer.inRow) ? {...offer,task} : null;
    }
    canWrite(row, channel, value) {
      const held = row && this.sliderReadbacks.get(row.id);
      return this.active && this.mode === 'installed' && this.connection === 'online' && this.client?.writable &&
        (!held || this.state.control_revision >= (held.revision ?? held.packet.control_revision + 1)) &&
        row?.available && row.channels.includes(channel) &&
        (channel === 'power' ? typeof value === 'boolean' : Number.isInteger(value) &&
          (channel === 'brightness' ? value >= 1 && value <= 100 : channel === 'kelvin' && value >= row.minKelvin && value <= row.maxKelvin));
    }
    async change(id, channel, value, source = 'tray', action = {}) {
      if (!this.active || this.busy || (action.gesture && !this.gestureCurrent(id,action.gesture))) return false;
      if (this.mode === 'virtual') return this.modelChange(id, channel, value);
      const row = this.byId(id);
      if (!this.canWrite(row, channel, value)) return false;
      this.preview(id); this.lessons.clear();
      const entry = this.entry(id);
      const op = action.op || 'send';
      Object.assign(entry, {source, channel, value, op, repeatKey:null, packet:null, preference:null,
        pendingOffer:null, lessonPacket:null, retainedLine:null, lessonRetry:false,
        reverse: action.reverse || reverse(row, channel), at: this.now()});
      const request = entry.delivery.send(value, entry.reverse.value, op, {waitForResult:true});
      entry.request = request;
      const gen = this.generation; this.busy = true; this.emit();
      try {
        const {receipt, packet} = await this.physical(id, channel, value, action.packet);
        if (gen !== this.generation || this.entries.get(id) !== entry) return false;
        const ok = receipt?.status === 'confirmed' && confirmed(receipt, id, channel, value);
        entry.packet = receipt ? null : packet; entry.at = this.now(); entry.actual = receipt;
        if (ok) {
          this.rememberSliderReadback(row,packet,receipt,entry.at);
          this.rows = this.rows.map(r => restoredState(r, receipt,entry.at));
          this.recordConfirmed(id,entry,receipt);
        }
        if (ok || !entry.packet) entry.delivery.resolve(request, !!ok, value);
        await this.refresh();
        if (gen === this.generation && this.entries.get(id) === entry && entry.packet) {
          entry.delivery.uncertain(request);
        }
        return !!ok || (!entry.packet && entry.actual?.status === 'confirmed' && confirmed(entry.actual,id,channel,value));
      } finally { if (gen === this.generation) { this.busy = false; this.emit(); } }
    }
    modelChange(id, channel, value) {
      const room = this.room(), row = modeledRows(room).find(r => r.id === id);
      if (!row?.available || !this.active || this.mode !== 'virtual' || this.modelEdit) return false;
      const patch = modeledPatch(row, channel, value);
      if (!patch) return false;
      const before = project(row.state, patch);
      const generation = row.descriptor?.generation;
      const result = room.applyLayoutModeledPatch?.(roomRef(room, id), patch, generation);
      if (!result?.ok || !result.state || JSON.stringify(project(result.state, patch)) !== JSON.stringify(patch)) return false;
      const history = this.history(id);
      history.undo.push({before, after: patch, generation}); history.redo = []; this.syncModel(); return true;
    }
    // Snapshot reads also check the live room. A callback from an old sheet must
    // never edit a replacement scene, even if its DOM used the same socket ID.
    customRead(scope) {
      const room = this.room();
      if (!this.active || this.mode !== 'virtual' || this.generation !== scope.visit ||
          room?.siteId !== 'victoria' || room.key !== scope.key) return null;
      const descriptor = room.readLayoutModeledLight?.(roomRef(room,scope.id));
      return descriptor?.generation === scope.generation && customOutputs(descriptor) ? descriptor : null;
    }
    custom(id) {
      const row = this.byId(id);
      if (this.mode !== 'virtual' || !this.active || !row?.outputs || this.room()?.key !== this.roomKey) return null;
      const scope = {id, key:this.roomKey, visit:this.generation, generation:row.descriptor.generation};
      const prefsKey = JSON.stringify([scope.key,id]);
      if (this.customPreferences.get(prefsKey)?.generation !== scope.generation) {
        this.customPreferences.set(prefsKey,{generation:scope.generation,initialAim:row.descriptor.aim,lastFloorTarget:null,
          selected:'r2',lastRadial:'r2',technique:'single',white:false,solo:false});
      }
      const prefs = this.customPreferences.get(prefsKey), history = this.history(id);
      const set = (field,value) => {
        if (!this.customRead(scope)) return false;
        if (field === 'selected' && !customIds.includes(value)) return false;
        if (field === 'technique' && value !== 'single' && value !== 'sweep') return false;
        if ((field === 'white' || field === 'solo') && typeof value !== 'boolean') return false;
        if (prefs[field] !== value) {
          if (field === 'technique' && this.modelEdit?.scope.id === id) this.finishCustom(this.modelEdit.token,false);
          prefs[field] = value;
          if (field === 'selected' && value[0] === 'r') prefs.lastRadial = value;
          this.emit();
        }
        return true;
      };
      const owner = this.modelEdit?.scope.id === id && this.modelEdit.scope.generation === scope.generation ? this.modelEdit : null;
      const outputs = {...row.outputs};
      for (const [output,edit] of owner?.edits || []) {
        const fields = edit.after;
        outputs[output] = {...outputs[output],
          ...('brightness' in fields ? {brightness:fields.on ? Math.round(fields.brightness * 100) : 0} : {}),
          ...('color_temp_kelvin' in fields ? {kelvin:fields.color_temp_kelvin} : {})};
      }
      const editOrigin = (surface,field,output=prefs.selected) => surface && {surface,field,output,technique:prefs.technique};
      const travel = (redo,restore) => {
        const entry=(redo?history.redo:history.undo).at(-1);
        if(!this.customRead(scope) || !this.stepModel(id,redo))return false;
        if(entry?.origin && restore) {
          const {output,technique}=entry.origin;
          if(output[0]==='r')set('technique',technique);
          set('selected',output);
          restore(entry.origin);
        }
        return true;
      };
      return {selected:prefs.selected,lastRadial:prefs.lastRadial,technique:prefs.technique,white:prefs.white,solo:prefs.solo,outputs,aimedTarget:row.descriptor.aim?.target ?? null,
        lastFloorTarget:prefs.lastFloorTarget,beforeRing:owner?.beforeRing ?? null,
        select:output=>set('selected',output), setTechnique:value=>set('technique',value), setWhite:value=>set('white',value), setSolo:value=>set('solo',value),
        begin:(output,field,surface)=>this.beginCustom(scope,output,field,editOrigin(surface,field,output)), preview:(token,output,delta)=>this.previewCustom(token,output,delta),
        cancel:token=>this.finishCustom(token,false), commit:token=>this.finishCustom(token,true),
        landAim:(target,surface,field='target')=>!!target && this.applyCustomAim(scope,{target},editOrigin(surface,field,'spot')),
        canResetAim:!!prefs.initialAim && !this.modelEdit && !equal(prefs.initialAim,row.descriptor.aim),
        resetAim:surface=>!!prefs.initialAim && this.applyCustomAim(scope,prefs.initialAim,editOrigin(surface,'reset','spot')),
        canUndo:!this.modelEdit && history.undo.length > 0, canRedo:!this.modelEdit && history.redo.length > 0,
        undo:restore=>travel(false,restore), redo:restore=>travel(true,restore)};
    }
    beginCustom(scope, output, field, origin) {
      const d = this.customRead(scope);
      if (this.modelEdit || !d) return null;
      const heldZone = field === 'pull' ? output : null;
      if (field === 'pull' && !customIds.slice(0,6).includes(heldZone)) return null;
      const token = Symbol('fixture edit');
      const outputs = customOutputs(d);
      const ring = customIds.slice(0,6).map(id=>outputs[id].brightness);
      this.modelEdit = {scope,token,edits:new Map(),start:d,ring,heldZone,origin,
        beforeRing:customIds.includes(output) && output[0] === 'r' && (field==='brightness'||field==='stroke') ? ring : null};
      if (this.modelEdit.beforeRing) this.emit();
      return token;
    }
    previewCustom(token, output, delta) {
      const owner = this.modelEdit;
      if (!owner || token !== owner.token || !customIds.includes(output) || !delta ||
          !Object.keys(delta).length || Object.keys(delta).some(key=>key !== 'brightness' && key !== 'kelvin')) return false;
      if (owner.heldZone && owner.heldZone !== output) return false;
      const {scope,edits,start} = owner;
      if (!this.active || this.mode !== 'virtual' || scope.visit !== this.generation ||
          this.room()?.key !== scope.key || this.byId(scope.id)?.descriptor?.generation !== scope.generation) return false;
      const original = nativeOutput(start.state, output), fields = {};
      if ('brightness' in delta) {
        if (!Number.isInteger(delta.brightness) || delta.brightness < 0 || delta.brightness > 100) return false;
        const originalLevel = original.on ? Math.round(original.brightness * 100) : 0;
        Object.assign(fields,delta.brightness === originalLevel ? {on:original.on,brightness:original.brightness} :
          {on:delta.brightness > 0,brightness:delta.brightness / 100});
      }
      if ('kelvin' in delta) {
        const [min,max] = start.color_temp_ranges[familyOf(output)];
        if (!Number.isInteger(delta.kelvin) || delta.kelvin < min || delta.kelvin > max) return false;
        fields.color_temp_kelvin = delta.kelvin;
      }
      const edit = edits.get(output) || {before:{},after:{}};
      if (Object.keys(fields).every(key=>(key in edit.after ? edit.after[key] : original[key]) === fields[key])) return true;
      for (const key of Object.keys(fields)) {
        if (!(key in edit.before)) edit.before[key] = original[key];
        edit.after[key] = fields[key];
      }
      edits.set(output,edit);
      if (!owner.heldZone && !owner.beforeRing && output[0] === 'r' && 'brightness' in delta) {
        owner.beforeRing = owner.ring;
      }
      this.emit();
      return true;
    }
    finishCustom(token, commit) {
      const owner = this.modelEdit;
      if (!owner || token !== owner.token) return false;
      this.modelEdit = null;
      if (!commit) { this.emit(); return true; }
      const {edits,scope} = owner, d = this.customRead(scope);
      const before = editPatch(edits,'before'), after = editPatch(edits,'after');
      // Compare and commit the touched fields as a single local engine patch. A
      // canceled stroke or a remapped room never needs a compensating write.
      if (!d || !Object.keys(after).length || !equal(project(d.state,before),before)) { this.syncModel(); return false; }
      const room = this.room();
      const result = room.applyLayoutModeledPatch?.(roomRef(room,scope.id),after,scope.generation);
      const landed = !!result?.ok && !!result.state && equal(project(result.state,after),after);
      if (landed) {
        this.recordCustom(scope,{before,after,origin:owner.origin});
      }
      this.syncModel(); return landed;
    }
    applyCustomAim(scope,aim,origin) {
      const d = this.customRead(scope), room = this.room();
      if (!d?.aim || this.modelEdit || !room.applyLayoutModeledAim || equal(d.aim,aim)) return false;
      const result = room.applyLayoutModeledAim(roomRef(room,scope.id),aim,scope.generation);
      const next = result?.ok && this.customRead(scope)?.aim;
      if (!next) return false;
      if (!equal(d.aim,next)) {
        const prefs=this.customPreferences.get(JSON.stringify([scope.key,scope.id]));
        const beforeFloor=prefs.lastFloorTarget;
        if(aim.target?.surfaceName==='Floor')prefs.lastFloorTarget=next.target;
        this.recordCustom(scope,{aim:true,before:d.aim,after:next,beforeFloor,afterFloor:prefs.lastFloorTarget,origin});
      }
      this.syncModel(); return true;
    }
    recordCustom(scope, entry) {
      const history = this.history(scope.id);
      history.undo.push({...entry,generation:scope.generation});
      if (history.undo.length > 30) history.undo.shift();
      history.redo = [];
    }
    history(id) {
      const key = this.roomKey + '/' + id;
      const generation = this.byId(id)?.descriptor?.generation;
      if (!this.histories.has(key) || this.histories.get(key).generation !== generation) {
        this.histories.set(key, {generation, undo: [], redo: []});
      }
      return this.histories.get(key);
    }
    stepModel(id, redo) {
      const history = this.history(id), from = redo ? history.redo : history.undo, item = from.at(-1);
      const room = this.room(), row = modeledRows(room).find(r => r.id === id);
      if (!this.active || this.mode !== 'virtual' || !row?.state || !item || this.modelEdit ||
          item.generation !== row.descriptor?.generation) return false;
      const expected = redo ? item.before : item.after, patch = redo ? item.after : item.before;
      if (item.aim) {
        if (!equal(row.descriptor.aim,expected)) return false;
        const result = room.applyLayoutModeledAim?.(roomRef(room,id),patch,item.generation);
        if (!result?.ok || !equal(room.readLayoutModeledLight(roomRef(room,id))?.aim,patch)) return false;
        const prefs=this.customPreferences.get(JSON.stringify([this.roomKey,id]));
        if(prefs?.generation===item.generation && 'beforeFloor' in item)prefs.lastFloorTarget=redo?item.afterFloor:item.beforeFloor;
      } else {
        if (!equal(project(row.state,expected),expected)) return false;
        const result = room.applyLayoutModeledPatch?.(roomRef(room,id),patch,item.generation);
        if (!result?.ok || !result.state || !equal(project(result.state,patch),patch)) return false;
      }
      from.pop(); (redo ? history.undo : history.redo).push(item); this.syncModel(); return true;
    }
    async lesson(id, remove = false, retry = false) {
      const entry = this.entries.get(id), offer = this.lessons.get(id);
      if (this.mode !== 'installed' || !this.active || this.busy || !this.byId(id)?.available ||
          !entry || (remove ? !entry.preference : !offer)) return false;
      if (!remove && !retry && entry.op === 'save') return false;
      const correction = activityName(this.correction);
      const task = remove || retry ? entry.task : correction || offer.task;
      if (!task || (retry && !remove && entry.lessonPacket?.event_id !== offer.event)) return false;
      if (!remove && !retry) {
        entry.pendingOffer = {...offer,task};
        entry.retainedLine = {source:entry.source,line:this.line(id,entry.source)};
        entry.lessonPacket = {action:'remember',event_id:offer.event,scope:'household'};
        if (correction) entry.lessonPacket.activity = correction;
      }
      const packet = remove ? {action:'undo',preference_id:entry.preference} : entry.lessonPacket;
      Object.assign(entry, {op: remove ? 'withdraw' : 'save', task, source: 'tray', at: this.now(),lessonRetry:retry});
      const req = entry.delivery.send(task, null, remove ? 'withdraw' : 'save');
      this.busy = true; const gen = this.generation; this.emit();
      try {
        const answer = await this.post(packet);
        if (gen !== this.generation || this.entries.get(id) !== entry) return false;
        const ok = remove ? answer?.status === 'removed' : answer?.status === 'saved' &&
          typeof answer.preference_id === 'string' && !!answer.preference_id.trim();
        if (ok) {
          // A read begun before this acknowledgment may still contain the previous preference list.
          this.readId++; this.abort?.abort();
          if (remove) this.confirmedCorrections.delete(packet.preference_id);
          else if (packet.activity) this.confirmedCorrections.set(answer.preference_id,packet.activity);
          entry.preference = remove ? null : answer.preference_id; this.lessons.delete(id);
        }
        entry.delivery.resolve(req, !!ok); return !!ok;
      } catch { if (gen === this.generation) entry.delivery.resolve(req, false); return false; }
      finally { if (gen === this.generation) { this.busy = false; this.emit(); } }
    }
    async undo(id) {
      if (this.mode === 'virtual') return this.stepModel(id, false);
      if (id === 'group') return this.entries.get(id)?.delivery.getState().phase === 'confirmed' && this.group(null, true);
      const e = this.entries.get(id);
      if (e?.delivery.getState().phase !== 'confirmed') return false;
      if (e.op === 'save') return this.lesson(id, true);
      if (!e.reverse || e.reverse.value == null) return false;
      const key = e.repeatKey;
      const ok = await this.change(id, e.reverse.channel, e.reverse.value, e.source, {op: 'undo'});
      if (ok && key) this.repeats.set(key, Math.max(0, (this.repeats.get(key) || 0) - 1));
      return ok;
    }
    retry(id, source) {
      const e = this.entries.get(id);
      if (!e || e.delivery.getState().phase !== 'failed') return false;
      if (e.op === 'withdraw' || e.op === 'save') return this.lesson(id, e.op === 'withdraw', true);
      return this.change(id, e.channel, e.value, source || e.source, {op: e.op, packet: e.packet, reverse: e.reverse});
    }
    groupCount(entry) {
      const unresolved = new Set(this.groupFailures.map(item => item.id));
      entry.total = this.rows.length;
      entry.count = this.rows.filter(row => row.readback && row.on === entry.value && !unresolved.has(row.id)).length;
    }
    recordGroupResult(item, receipt, packet) {
      const row = this.byId(item.id);
      const ok = row && ['confirmed','partial'].includes(receipt?.status) && confirmed(receipt,item.id,'power',item.value);
      if (!ok) {
        this.groupFailures.push({...item,name:row?.name || item.name,packet,uncertain:!!packet,retryable:!packet});
        return false;
      }
      this.sliderReadbacks.delete(item.id);
      if (!item.restoring && typeof item.previous === 'boolean' && item.previous !== item.value) {
        const after = restoredState(row,receipt);
        this.groupUndo.push({id:item.id,name:row.name,value:item.previous,restoring:true,event:receipt.event_id,at:this.now(),
          expected:{on:after.on,brightness:after.brightness,kelvin:after.kelvin}});
      }
      return true;
    }
    confirmGroupOwnership() {
      // The strip owns the receipt. The graph can still attribute each confirmed
      // manual light to its owner after the receiver publishes the final readback.
      for (const item of this.groupUndo) {
        const row = this.byId(item.id);
        if (!row?.available || supersedesGroupChange(row,item.expected)) continue;
        this.entry(item.id).ownerChange = {event:item.event,channel:'power',value:row.on,at:item.at,
          on:row.on,brightness:row.brightness,kelvin:row.kelvin,revision:this.state.control_revision};
      }
    }
    reconcileGroupReadback(previousRows = []) {
      const e = this.entries.get('group'), latest = this.state.last_receipt;
      if (!e || !this.groupFailures.length) return;
      const prior = this.groupFailures;
      this.groupFailures = [];
      let resolved = false;
      for (const item of prior) {
        // Current power alone cannot confirm an operation whose response was lost.
        const row = this.byId(item.id);
        if (item.packet && latest?.event_id === item.packet.event_id) {
          // If the setting has since changed, the historical confirmation no longer owns Undo.
          if (row?.on === item.value || !confirmed(latest,item.id,'power',item.value)) {
            this.recordGroupResult(item,latest,null);
          }
          resolved = true;
        } else if (row?.readback && row.on === item.value && !item.uncertain &&
            previousRows.some(old => old.id === item.id && old.on !== row.on)) {
          resolved = true; // Reached independently; never enroll this light in Undo.
        } else this.groupFailures.push(item);
      }
      this.groupCount(e);
      if (resolved && e.delivery.getState().phase === 'failed') {
        if (this.groupUndo.length) {
          e.note = null; e.delivery.resolve(e.delivery.send(e.value,null,'send'),true);
        } else if (!this.groupFailures.length) {
          e.note = e.op.includes('undo') ? 'Restored '+clockText(e.at) : 'Already '+(e.value?'on':'off');
          e.delivery.note(e.value);
        }
      }
      if (resolved) this.confirmGroupOwnership();
    }
    async group(on, undo = false, retryId = null, gesture = this.captureGesture('group')) {
      if (!this.gestureCurrent('group',gesture) || this.busy) return false;
      if (this.mode === 'virtual') {
        if (undo || retryId || typeof on !== 'boolean') return false;
        const rows = modeledRows(this.room());
        if (!rows.length) return false;
        let count = 0;
        for (const row of rows) {
          if (row.available && (row.on === on || this.modelChange(row.id, 'power', on))) count++;
        }
        const set = count === 4 && rows.length === 4 ? 'All four' : count + ' of ' + rows.length;
        this.modelAnnouncement = set + (on ? ' on' : ' off') + ', in the model.';
        this.emit();
        return count === rows.length;
      }
      if (this.mode !== 'installed' || !this.client?.writable || this.connection !== 'online' || !this.state?.available || !this.rows.length) return false;
      const e = this.entry('group');
      const failure = retryId && this.groupFailures.find(item => item.id === retryId);
      if (retryId && (!failure?.retryable || failure.value !== on || !this.canWrite(this.byId(retryId),'power',on))) return false;
      const restoring = undo || !!failure?.restoring;
      const wanted = failure ? [failure] : undo ? [...this.groupUndo] : this.rows.filter(r => !r.readback || r.on !== on)
        .map(r => ({id:r.id,name:r.name,value:on,previous:r.on,restoring:false}));
      if (!retryId) { this.groupUndo = []; this.groupFailures = []; }
      if (!wanted.length) { e.note = undo ? 'Already restored' : 'Already ' + (on ? 'on' : 'off'); e.delivery.note(on); return true; }
      const gen = this.generation;
      const previousLine = retryId ? this.line('group') : null;
      this.busy = true;
      this.lessons.clear();
      for (const item of wanted) {
        const entry = this.entries.get(item.id);
        if (entry) { entry.delivery.reset(); entry.ownerChange = null; }
      }
      Object.assign(e, {source: 'tray', op: retryId ? (restoring ? 'undo-retry' : 'retry') : (undo ? 'undo' : 'send'), channel: 'power',
        retryId,retryName:failure?.name,retainedLine:previousLine?.tone === 'you' ? previousLine : null,
        requestedPower: new Map(wanted.filter(item => this.canWrite(this.byId(item.id), 'power', item.value)).map(item => [item.id,item.value])),
        value: restoring ? e.value : on, note: null, at: this.now()});
      const req = e.delivery.send(on, null, restoring ? 'undo' : 'send', {waitForResult:true});
      try {
        const all = this.state.targets.find(t => t.id === 'area:all');
        const bulk = !undo && !retryId && all?.available && all.sockets?.length === wanted.length &&
          wanted.length === this.rows.length && wanted.every(i => all.sockets.includes(i.id) && this.canWrite(this.byId(i.id),'power',on));
        const batch = bulk && await this.physical('area:all','power',on);
        for (const item of wanted) {
          if (gen !== this.generation) return false;
          // A preceding socket may advance the control revision. A new mapping,
          // visit or receiver always ends the remaining part of the gesture.
          if(!this.gestureCurrent('group',gesture,false)){e.delivery.reset();return false;}
          const row = this.byId(item.id);
          const superseded = item.restoring && supersedesGroupChange(row,item.expected);
          if (superseded || (row?.readback && row.on === item.value)) {
            if (retryId) this.groupFailures = this.groupFailures.filter(f => f.id !== retryId);
            e.requestedPower.delete(item.id); continue;
          }
          const result = bulk ? batch : this.canWrite(row,'power',item.value) && await this.physical(item.id,'power',item.value);
          if (gen !== this.generation || this.entries.get('group') !== e) return false;
          if (retryId) this.groupFailures = this.groupFailures.filter(f => f.id !== retryId);
          if (this.recordGroupResult(item,result?.receipt,result?.receipt ? null : result?.packet)) {
            this.rows = this.rows.map(r => r.id===item.id ? restoredState(r,result.receipt,this.now()) : r);
          }
          e.requestedPower.delete(item.id);
          if (!bulk) await this.refresh();
        }
        if (gen !== this.generation) return false;
        await this.refresh();
        if (gen !== this.generation || this.entries.get('group') !== e) return false;
        this.reconcileGroupReadback();
        this.groupCount(e); e.at = this.now();
        this.confirmGroupOwnership();
        if (!restoring && !this.groupUndo.length && !this.groupFailures.length) {
          e.note = 'Already '+(e.value?'on':'off'); e.delivery.note(e.value);
        } else e.delivery.resolve(req, restoring ? !this.groupFailures.length : !!e.count);
        return !this.groupFailures.length;
      } finally { if (gen === this.generation) { this.busy = false; this.emit(); } }
    }
    line(id, source = 'tray') {
      const e = this.entries.get(id), state = e?.delivery.getState();
      if (e?.op === 'save' && state.phase === 'sending' && !e.lessonRetry) {
        return e.retainedLine?.source === source ? e.retainedLine.line : null;
      }
      if (!e || !state || state.phase === 'idle' || (e.source && e.source !== source)) return null;
      const group = id === 'group', time = clockText(e.at), amount = display(e.channel, e.value);
      if (group && state.phase === 'sending' && e.retryId) return e.retainedLine;
      if (group && state.phase === 'sending' && e.op === 'undo') return {text:'Undoing All '+amount+'…',glyph:state.busy?'busy':'none'};
      if (group && state.phase === 'failed' && this.groupFailures.length) return null;
      if (state.phase === 'sending') return {text: e.op === 'save' ? 'Saving…' : e.op === 'withdraw' ? 'Removing…' :
        group ? 'Sending…' : e.channel === 'power' ? 'Turning ' + amount + '…' : 'Sending…',
        glyph: state.busy && (group || e.channel !== 'power' || ['save','withdraw'].includes(e.op)) ? 'busy' : 'none'};
      if (state.phase === 'failed') return {text: e.op === 'save' ? 'Couldn’t save for ' + e.task :
        e.op === 'withdraw' ? 'Couldn’t remove preference' : group ? 'Couldn’t confirm group change' :
        e.channel === 'power' && !e.packet ? 'Couldn’t turn ' + amount : 'Couldn’t confirm ' + amount, tone: 'wrong',
        glyph: 'alert', action: group ? 'none' : 'retry'};
      if (state.phase === 'note' || state.phase === 'restored') return {text: e.op === 'withdraw' ? 'Removed' :
        e.note || 'Restored ' + time, tone: group && (state.phase === 'restored' || e.note?.startsWith('Restored ')) ? 'default' : 'muted'};
      if (group && !this.groupUndo.length && this.groupFailures.length) {
        return {text:e.count+' of '+e.total+' '+amount,tone:'muted',action:'none'};
      }
      const outcome = e.op === 'save' ? 'Saved for ' + e.task : group ?
        (e.count === e.total ? 'All ' + amount : e.count + ' of ' + e.total + ' ' + amount) + ' · Confirmed ' + time : 'Confirmed ' + time;
      return {text: outcome, tone: 'you', glyph: 'check', action: group && !this.groupUndo.length ? 'none' : 'undo'};
    }
  }
  const api = {FixtureStore, installedClient, installedRows, modeledRows, activityName, installedPath, display};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign((global.HomeDS ||= {}), {denFixtures: api});
})(globalThis);
