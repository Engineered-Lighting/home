// Host-owned request and receipt clocks. Supply the same clock for all timers.
(function (root) {
  function createDelivery(timing, clock = globalThis, { holdBusy = true, trackReadbacks = false, freshWindow = false, holdNotes = false, transferBusy = false } = {}) {
    const now = () => clock.performance.now();
    const listeners = new Set();
    const timers = new Map();
    const pauses = new Set();
    let id = 0, retiredThrough = 0, glyphAt = null, remaining = 0, expiry = null, answered = false;
    const initial = { phase: 'idle', busy: false, operation: 'send', value: undefined, confirmed: undefined, previous: undefined };
    let state = { ...initial };
    let intent = 'send';
    function patch(changes) {
      state = { ...state, ...changes };
      for (const notify of listeners) notify(state);
    }
    function clear(name) {
      clock.clearTimeout(timers.get(name));
      timers.delete(name);
    }
    function schedule(name, ms, fn) {
      clear(name);
      timers.set(name, clock.setTimeout(() => { timers.delete(name); fn(); }, Math.max(0, ms)));
    }
    function clearClocks() {
      for (const name of timers.keys()) clear(name);
      remaining = 0; expiry = null; glyphAt = null;
    }
    function startExpiry() {
      if (!remaining || (canPause() && pauses.size)) return;
      expiry = now() + remaining;
      schedule('expiry', remaining, () => {
        remaining = 0; expiry = null;
        patch({ phase: 'idle', busy: false });
      });
    }
    function canPause() {
      return state.phase === 'confirmed' || ((freshWindow || holdNotes) && ['note','restored'].includes(state.phase));
    }
    function pause(reason, on) {
      if (on) pauses.add(reason); else pauses.delete(reason);
      if (!canPause()) return;
      if (pauses.size && expiry !== null) {
        remaining = freshWindow ? (state.phase === 'confirmed' ? timing.receipt : timing.note) : Math.max(0, expiry - now());
        clear('expiry'); expiry = null;
      } else if (!pauses.size && expiry === null) {
        if (remaining > 0) startExpiry();
        else patch({ phase: 'idle', busy: false });
      }
    }
    function show(phase) {
      remaining = phase === 'confirmed' ? timing.receipt : phase === 'restored' || phase === 'note' ? timing.note : 0;
      patch({ phase, busy: false });
      startExpiry();
    }
    function resolve(request, ok, value = state.value) {
      if (request < id && request > retiredThrough && trackReadbacks && ok && arguments.length === 3) {
        patch({ confirmed: value }); // The physical switch track follows even a superseded answer.
        return false;
      }
      if (request !== id || answered || !['sending', 'failed'].includes(state.phase)) return false;
      answered = true;
      clear('busy'); clear('timeout'); clear('display');
      if (ok) patch({ confirmed: value });
      const phase = !ok ? 'failed' : intent === 'withdraw' ? 'note' : intent === 'undo' ? 'restored' : 'confirmed';
      const wait = glyphAt !== null && holdBusy ? glyphAt + timing.busyHold - now() : 0;
      if (wait > 0) schedule('display', wait, () => show(phase)); else show(phase);
      return true;
    }
    function send(value, previous = state.confirmed, operation = 'send', { waitForResult = false } = {}) {
      const priorGlyph = transferBusy && state.phase === 'sending' && state.busy ? glyphAt : null;
      clearClocks(); answered = false;
      glyphAt = priorGlyph;
      if (operation !== 'retry') intent = operation;
      const request = ++id;
      patch({ value, previous, operation, phase: 'sending', busy: priorGlyph !== null });
      if (priorGlyph === null) schedule('busy', timing.busyDelay, () => { glyphAt = now(); patch({ busy: true }); });
      // A timeout can still receive a genuine late readback until another request supersedes it.
      if (!waitForResult) schedule('timeout', timing.fail, () => uncertain(request));
      return request;
    }
    function uncertain(request) {
      if (request !== id || answered || state.phase !== 'sending') return false;
      clear('busy'); clear('timeout'); show('failed');
      return true;
    }
    function reset() { retiredThrough = ++id; clearClocks(); answered = false; patch({ ...initial }); }
    return {
      getState: () => state, send, resolve, uncertain, reset, pause,
      note(value) { id++; clearClocks(); answered = true; patch({ value }); show('note'); },
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      dispose() { retiredThrough = ++id; clearClocks(); listeners.clear(); pauses.clear(); }
    };
  }
  function readTiming(element = document.documentElement) {
    const css = getComputedStyle(element);
    const ms = name => {
      const raw = css.getPropertyValue('--ds-motion-' + name).trim();
      if (!/^\d+(?:\.\d+)?(?:ms|s)$/.test(raw)) throw Error('Missing duration token ' + name);
      return parseFloat(raw) * (raw.endsWith('ms') ? 1 : 1000);
    };
    return { busyDelay: ms('delay-busy'), busyHold: ms('hold-busy'), fail: ms('delay-fail'), receipt: ms('hold-receipt'), note: ms('hold-note') };
  }
  function useDelayedBusy(active, { hold = false } = {}) {
    const { useEffect, useRef, useState } = root.React;
    const started = useRef(null);
    const [visible, setVisible] = useState(false);
    useEffect(() => {
      const timing = readTiming();
      let timer;
      // Measure the hold after React commits the visible indicator. Rendering
      // a busy room can take a frame after the delay timer fires.
      if(visible)started.current ??= performance.now();
      else started.current = null;
      if (active && !visible) {
        timer = setTimeout(() => setVisible(true), timing.busyDelay);
      } else if (!active && visible) {
        const delay = hold ? Math.max(0, started.current + timing.busyHold - performance.now()) : 0;
        const hide = () => { started.current = null; setVisible(false); };
        if (delay) timer = setTimeout(hide, delay); else hide();
      }
      return () => clearTimeout(timer);
    }, [active, hold, visible]);
    return visible && (active || hold);
  }
  const api = { createDelivery, readTiming, useDelayedBusy };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(root.HomeDS ||= {}, api);
})(globalThis);
