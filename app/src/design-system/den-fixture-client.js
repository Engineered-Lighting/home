/* The Den's installed owner route and the apartment's local modeled-light bridge. */
(function (global) {
  const installedPath = '/api/den-live/v1/homes/den/coordinator/installed-control';
  const names = { '01': 'Front left', '02': 'Front right', '03': 'Rear right', '04': 'Rear left' };
  const numberOf = id => /(?:mount-|fixture-)(\d\d)(?:-|$)/.exec(id)?.[1] || '';
  const fenceKeys = ['visit_id', 'mapping_revision', 'epoch', 'control_revision'];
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
      const data = await response.json();
      if (!body && (data?.schema !== 'den-installed-control-1' || !Array.isArray(data.targets))) {
        throw new Error('Installed-light readback unavailable');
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
    return (state.radials || []).filter(r => channels.includes('ring') || channels.includes('zone-' + r.number));
  }
  function modeledRows(room) {
    if (!room || room.siteId !== 'victoria') return [];
    return (room.lights || []).map(light => {
      const number = numberOf(light.id), state = room.readLayoutModeledLight?.(roomRef(room, light.id))?.state;
      const channels = [], values = {};
      let mixedRing = false;
      function add(channel, data) {
        if (!data || typeof data.on !== 'boolean' || !Number.isFinite(data.brightness)) return;
        channels.push(channel);
        values[channel] = data.on ? Math.round(data.brightness * 100) : 0;
      }
      add('down', state?.downward);
      if (state?.spotlight && (!state.radials?.length || number === '03')) add('spot', state.spotlight);
      if (state?.radials?.length && number !== '03') {
        if (number === '02') for (const radial of state.radials) add('zone-' + radial.number, radial);
        else if (state.radials.every(r => typeof r.on === 'boolean' && Number.isFinite(r.brightness))) {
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
        model: state ? (channels.includes('spot') ? 'Modeled spot' : 'Modeled ring') : undefined,
        on, brightness: values.down, values, mixedRing, state};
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
    const radials = state.radials?.filter(r => channel === 'ring' || channel === 'zone-' + r.number);
    return radials?.length ? {radials: radials.map(r => ({number: r.number, ...setting}))} : null;
  }
  // Record only the affected controls, so Undo never overwrites another modeled channel.
  function project(state, patch) {
    const result = {};
    for (const [name, value] of Object.entries(patch)) {
      if (name === 'radials') {
        result.radials = value.map(row => {
          const actual = state.radials?.find(r => r.number === row.number);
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
  function restoredState(row, receipt) {
    const actual = receipt?.receipts?.find(r => r.socket === row.id && r.status === 'confirmed')?.actual;
    return actual ? {...row, on: actual.on, brightness: Number.isFinite(actual.brightness) ?
      Math.round(actual.brightness * 100 / 255) : null, kelvin: actual.kelvin ?? null, readback: true} : row;
  }
  class FixtureStore {
    constructor({client, room, delivery, timing, clock = global, uuid = requestId, now = Date.now}) {
      Object.assign(this, {client, room, delivery, timing, clock, uuid, now});
      this.gestureOwner=Symbol();
      this.mode = 'installed'; this.rows = []; this.connection = 'unavailable'; this.state = null;
      this.entries = new Map(); this.histories = new Map(); this.repeats = new Map(); this.lessons = new Map();
      this.listeners = new Set(); this.version = 0; this.readId = 0; this.generation = 0; this.active = false;
    }
    emit() { this.version++; for (const fn of this.listeners) fn(); }
    subscribe = fn => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
    versionOf = () => this.version;
    setMode(mode) {
      this.stop(); this.mode = mode; this.active = true; this.roomKey = this.room()?.key;
      if (mode === 'virtual') { this.syncModel(); return; }
      this.rows = []; this.state = null; this.connection = this.client ? 'loading' : 'unavailable'; this.emit();
      if (this.client) this.refresh();
    }
    stop() {
      this.active = false; this.generation++; this.readId++; this.abort?.abort(); this.busy = false;
      for (const entry of this.entries.values()) entry.delivery.dispose();
      this.entries.clear(); this.lessons.clear(); this.repeats.clear(); this.groupFailures = []; this.groupUndo = [];
    }
    byId(id) { return this.rows.find(row => row.id === id); }
    syncModel() {
      const room = this.room();
      this.rows = modeledRows(room);
      this.connection = room?.siteId === 'victoria' ? 'online' : 'unavailable';
      this.emit();
    }
    activate(id) {
      if (this.mode !== 'virtual') return;
      const room = this.room();
      if (room?.siteId === 'victoria' && room.lights.some(l => l.id === id)) room.select?.(roomRef(room, id));
    }
    async refresh() {
      if (!this.active || this.mode !== 'installed' || !this.client) return false;
      const sequence = ++this.readId;
      this.abort?.abort();
      const abort = new AbortController(); this.abort = abort;
      try {
        const state = await this.client.read(abort.signal);
        if (sequence !== this.readId) return false;
        const rows = installedRows(state, this.client.writable);
        if (this.state && (state.mapping_revision !== this.state.mapping_revision || state.epoch !== this.state.epoch ||
            state.visit_id !== this.state.visit_id)) {
          for (const entry of this.entries.values()) entry.delivery.reset();
          this.entries.clear(); this.lessons.clear(); this.repeats.clear(); this.groupUndo = []; this.groupFailures = [];
        }
        const latest = state.last_receipt;
        for (const row of rows) {
          const old = this.byId(row.id), entry = this.entries.get(row.id);
          if (entry?.packet && latest?.event_id === entry.packet.event_id && state.epoch === entry.packet.epoch &&
              state.mapping_revision === entry.packet.mapping_revision && latest.status === 'confirmed' &&
              confirmed(latest,row.id,entry.channel,entry.value)) {
            this.recordConfirmed(row.id,entry,latest);
            entry.delivery.resolve(entry.request,true,entry.value); entry.packet = null; continue;
          }
          if (!old || this.busy) continue;
          if (old.on !== row.on || old.brightness !== row.brightness || old.kelvin !== row.kelvin) {
            entry?.delivery.reset(); this.lessons.delete(row.id);
            this.groupUndo = this.groupUndo.filter(item => item.id !== row.id);
          }
        }
        this.rows = rows; this.state = state; this.connection = 'online'; this.emit(); return true;
      } catch {
        if (sequence !== this.readId) return false;
        this.connection = 'offline';
        this.rows = this.rows.map(row => ({...row, available: false, reason: 'offline'})); this.emit(); return false;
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
        fence:Object.fromEntries(fenceKeys.map(key=>[key,this.state?.[key]]))};
    }
    gestureCurrent(id,gesture,checkControl=true) {
      return !!gesture && gesture.owner===this.gestureOwner && gesture.id===id && gesture.generation===this.generation &&
        gesture.mode===this.mode && this.active && (this.mode==='virtual' ||
          fenceKeys.every(key=>(!checkControl && key==='control_revision') || this.state?.[key]===gesture.fence[key]));
    }
    preview(id) {
      if (this.busy) return;
      for (const lesson of this.lessons.values()) lesson.inRow = false;
      const entry = this.entries.get(id);
      if (entry && entry.delivery.getState().phase !== 'idle') entry.delivery.reset();
      if (this.groupUndo?.length) this.groupUndo = this.groupUndo.filter(item => item.id !== id);
      this.emit();
    }
    async post(packet) {
      const controller = new AbortController();
      const timeout = this.clock.setTimeout(() => controller.abort(), this.timing.fail);
      try { return await this.client.post(packet, controller.signal); }
      finally { this.clock.clearTimeout(timeout); }
    }
    async physical(target, channel, value, previousPacket) {
      const packet = previousPacket || {action: 'apply', event_id: this.uuid(), target, channel, value,
        ...Object.fromEntries(fenceKeys.map(key => [key, this.state[key]]))};
      try {
        const receipt = await this.post(packet);
        if (receipt?.event_id !== packet.event_id || !Array.isArray(receipt.receipts)) throw new Error('Invalid receipt');
        return {receipt, packet};
      } catch (error) { return {receipt: null, packet: error.rejected ? null : packet}; }
    }
    recordConfirmed(id, entry, receipt) {
      entry.at = this.now(); entry.actual = receipt;
      if (entry.op === 'undo' || !receipt.lesson || !['brightness','kelvin'].includes(entry.channel)) return;
      const task = activityName(this.activity) || activityName(receipt.lesson.activity);
      const key = [this.state.visit_id,id,task || 'unknown',entry.channel].join('|');
      const count = (this.repeats.get(key) || 0) + 1;
      this.repeats.set(key,count); entry.repeatKey = key;
      this.lessons.set(id,{event:receipt.event_id,task,inRow:count >= 2 && entry.source === 'tray'});
    }
    canWrite(row, channel, value) {
      return this.active && this.mode === 'installed' && this.connection === 'online' && this.client?.writable &&
        row?.available && row.channels.includes(channel) &&
        (channel === 'power' ? typeof value === 'boolean' : Number.isInteger(value) &&
          (channel === 'brightness' ? value >= 1 && value <= 100 : channel === 'kelvin' && value >= row.minKelvin && value <= row.maxKelvin));
    }
    async change(id, channel, value, source = 'tray', action = {}) {
      if (!this.active || this.busy || (action.gesture && !this.gestureCurrent(id,action.gesture))) return false;
      if (this.mode === 'virtual') return this.modelChange(id, channel, value);
      const row = this.byId(id);
      if (!this.canWrite(row, channel, value)) return false;
      this.preview(id); this.lessons.delete(id);
      const entry = this.entry(id);
      const op = action.op || 'send';
      Object.assign(entry, {source, channel, value, op, repeatKey:null, packet:null,
        reverse: action.reverse || reverse(row, channel), at: this.now()});
      const request = entry.delivery.send(value, entry.reverse.value, op);
      entry.request = request;
      const gen = this.generation; this.busy = true; this.emit();
      try {
        const {receipt, packet} = await this.physical(id, channel, value, action.packet);
        if (gen !== this.generation) return false;
        const ok = receipt?.status === 'confirmed' && confirmed(receipt, id, channel, value);
        entry.packet = receipt ? null : packet; entry.at = this.now(); entry.actual = receipt;
        if (ok) {
          this.rows = this.rows.map(r => restoredState(r, receipt));
          this.recordConfirmed(id,entry,receipt);
        }
        if (ok || !entry.packet) entry.delivery.resolve(request, !!ok, value);
        await this.refresh(); return !!ok || (entry.actual?.status === 'confirmed' && !entry.packet);
      } finally { if (gen === this.generation) { this.busy = false; this.emit(); } }
    }
    modelChange(id, channel, value) {
      const room = this.room(), row = modeledRows(room).find(r => r.id === id);
      if (!row?.available || !this.active || this.mode !== 'virtual') return false;
      const patch = modeledPatch(row, channel, value);
      if (!patch) return false;
      const before = project(row.state, patch);
      const result = room.applyLayoutModeledPatch?.(roomRef(room, id), patch);
      if (!result?.ok || !result.state || JSON.stringify(project(result.state, patch)) !== JSON.stringify(patch)) return false;
      const history = this.history(id);
      history.undo.push({before, after: patch}); history.redo = []; this.syncModel(); return true;
    }
    history(id) {
      const key = this.roomKey + '/' + id;
      if (!this.histories.has(key)) this.histories.set(key, {undo: [], redo: []});
      return this.histories.get(key);
    }
    stepModel(id, redo) {
      const history = this.history(id), from = redo ? history.redo : history.undo, item = from.at(-1);
      const room = this.room(), row = modeledRows(room).find(r => r.id === id);
      if (!this.active || this.mode !== 'virtual' || !row?.state || !item) return false;
      const expected = redo ? item.before : item.after, patch = redo ? item.after : item.before;
      if (JSON.stringify(project(row.state, expected)) !== JSON.stringify(expected)) return false;
      const result = room.applyLayoutModeledPatch?.(roomRef(room, id), patch);
      if (!result?.ok || JSON.stringify(project(result.state, patch)) !== JSON.stringify(patch)) return false;
      from.pop(); (redo ? history.undo : history.redo).push(item); this.syncModel(); return true;
    }
    async lesson(id, remove = false) {
      const entry = this.entry(id), offer = this.lessons.get(id);
      const task = activityName(this.activity) || offer?.task;
      if (this.mode !== 'installed' || !this.active || this.busy || !this.byId(id)?.available ||
          (remove ? !entry.preference : !offer || !task)) return false;
      const savedId = entry.preference;
      Object.assign(entry, {op: remove ? 'withdraw' : 'save', task, source: 'tray', at: this.now()});
      const req = entry.delivery.send(task, null, remove ? 'withdraw' : 'save');
      this.busy = true; const gen = this.generation; this.emit();
      try {
        const answer = await this.post(remove ? {action: 'undo', preference_id: savedId} :
          {action: 'remember', event_id: offer.event, scope: 'household', activity: task});
        if (gen !== this.generation) return false;
        const ok = remove ? answer?.status === 'removed' : answer?.status === 'saved' && typeof answer.preference_id === 'string';
        if (ok) { entry.preference = remove ? null : answer.preference_id; this.lessons.delete(id); }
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
      if (e.op === 'withdraw' || e.op === 'save') return this.lesson(id, e.op === 'withdraw');
      return this.change(id, e.channel, e.value, source || e.source, {op: e.op, packet: e.packet, reverse: e.reverse});
    }
    async group(on, undo = false, retryId = null, gesture = this.captureGesture('group')) {
      if (!this.active || this.mode !== 'installed' || this.busy || !this.client?.writable || this.connection !== 'online') return false;
      if (!this.gestureCurrent('group',gesture)) return false;
      const e = this.entry('group');
      const wanted = undo ? [...this.groupUndo] : this.rows.filter(r => r.on !== on && (!retryId || r.id === retryId))
        .map(r => ({id: r.id, value: on, previous: r.on}));
      if (!wanted.length) { e.note = undo ? 'Already restored' : 'Already ' + (on ? 'on' : 'off'); e.delivery.note(on); return true; }
      const gen = this.generation; this.busy = true;
      const previouslyChanged = retryId ? [...this.groupUndo] : [];
      const unresolved = retryId ? this.groupFailures.filter(r => r.id !== retryId) : [];
      this.groupFailures = unresolved; this.groupUndo = previouslyChanged;
      this.lessons.clear();
      for (const item of wanted) this.entries.get(item.id)?.delivery.reset();
      Object.assign(e, {source: 'tray', op: undo ? 'undo' : 'send', channel: 'power',
        value: undo ? e.value : on, note: null, at: this.now()});
      const req = e.delivery.send(on, null, undo ? 'undo' : 'send');
      try {
        const all = this.state.targets.find(t => t.id === 'area:all');
        const bulk = !undo && !retryId && all?.available && wanted.length === this.rows.length && wanted.every(i => this.canWrite(this.byId(i.id), 'power', on));
        let bulkReceipt = null;
        if (bulk) bulkReceipt = (await this.physical('area:all', 'power', on)).receipt;
        for (const item of wanted) {
          if (gen !== this.generation) return false;
          // A preceding socket may advance the control revision. A new mapping,
          // visit or receiver always ends the remaining part of the gesture.
          if(!this.gestureCurrent('group',gesture,false)){e.delivery.reset();return false;}
          const row = this.byId(item.id);
          if (undo && row?.on !== item.expected) continue;
          let receipt = bulkReceipt;
          if (!bulk && this.canWrite(row, 'power', item.value)) receipt = (await this.physical(item.id, 'power', item.value)).receipt;
          if (gen !== this.generation) return false;
          if (confirmed(receipt, item.id, 'power', item.value)) {
            if (!undo && typeof item.previous === 'boolean' && item.previous !== item.value) {
              this.groupUndo.push({id: item.id, value: item.previous, expected: item.value});
            }
            this.rows = this.rows.map(r => restoredState(r, receipt));
          } else this.groupFailures.push({id: item.id, name: row?.name, value: item.value, available: !!row?.available});
          if (!bulk) await this.refresh();
        }
        if (gen !== this.generation) return false;
        await this.refresh();
        if (gen !== this.generation) return false;
        e.total = this.rows.length; e.count = this.rows.filter(r => r.on === e.value).length; e.at = this.now();
        e.delivery.resolve(req, undo ? this.groupFailures.length === 0 : !!this.groupUndo.length);
        return !this.groupFailures.length;
      } finally { if (gen === this.generation) { this.busy = false; this.emit(); } }
    }
    line(id, source = 'tray') {
      const e = this.entries.get(id), state = e?.delivery.getState();
      if (!e || !state || state.phase === 'idle' || (e.source && e.source !== source)) return null;
      const group = id === 'group', time = clockText(e.at), amount = display(e.channel, e.value);
      if (state.phase === 'sending') return {text: e.op === 'save' ? 'Saving…' : e.op === 'withdraw' ? 'Removing…' :
        group ? 'Sending…' : e.channel === 'power' ? 'Turning ' + amount + '…' : 'Sending…',
        glyph: state.busy && (group || e.channel !== 'power' || ['save','withdraw'].includes(e.op)) ? 'busy' : 'none'};
      if (state.phase === 'failed') return {text: e.op === 'save' ? 'Couldn’t save for ' + e.task :
        e.op === 'withdraw' ? 'Couldn’t remove preference' : group ? 'Couldn’t confirm group change' :
        e.channel === 'power' ? 'Couldn’t turn ' + amount : 'Couldn’t confirm ' + amount, tone: 'wrong',
        glyph: 'alert', action: group ? 'none' : 'retry'};
      if (state.phase === 'note' || state.phase === 'restored') return {text: e.op === 'withdraw' ? 'Removed' :
        e.note || 'Restored ' + time, tone: 'muted'};
      const outcome = e.op === 'save' ? 'Saved for ' + e.task : group ?
        (e.count === e.total ? 'All ' + amount : e.count + ' of ' + e.total + ' ' + amount) + ' · Confirmed ' + time : 'Confirmed ' + time;
      return {text: outcome, tone: 'you', glyph: 'check', action: group && !this.groupUndo.length ? 'none' : 'undo'};
    }
  }
  const api = {FixtureStore, installedClient, installedRows, modeledRows, activityName, installedPath, display};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign((global.HomeDS ||= {}), {denFixtures: api});
})(globalThis);
