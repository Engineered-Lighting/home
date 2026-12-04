// Pure view and input rules shared by the single controls and their tests.
(function (global) {
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  const booleanProp = value => value === true || value === 'true' || value === '';
  function switchView(checked, confirmed, state, tone) {
    const waiting = tone !== 'virtual' && (state === 'asked' || state === 'sending');
    return {
      knob: booleanProp(checked),
      track: waiting ? (confirmed == null ? !booleanProp(checked) : booleanProp(confirmed)) : booleanProp(checked),
      busy: waiting && state === 'sending'
    };
  }
  function sliderRange(kind, tone, min, max, step) {
    const warmth = kind === 'warmth';
    const low = Number(min ?? (warmth ? 2200 : tone === 'virtual' ? 0 : 1));
    const high = Number(max ?? (warmth ? 6500 : 100));
    return { min: low, max: Math.max(low + 1, high), step: Math.max(Number.EPSILON, Number(step ?? (warmth ? 100 : 1))), warmth };
  }
  function fraction(value, {min, max, warmth}) {
    const v = clamp(value, min, max);
    return warmth ? (1 / min - 1 / v) / (1 / min - 1 / max) : (v - min) / (max - min);
  }
  function fromFraction(f, {min, max, warmth}) {
    f = clamp(f, 0, 1);
    return warmth ? 1 / (1 / min - f * (1 / min - 1 / max)) : min + f * (max - min);
  }
  function snap(value, range, touch) {
    const {min, max, step, warmth} = range;
    const coarse = touch && !warmth && step < 5;
    const grid = coarse ? 5 : step;
    const start = coarse ? 0 : min;
    return clamp(Number((start + Math.round((value - start) / grid) * grid).toFixed(8)), min, max);
  }
  function keyValue(key, shift, current, range, off) {
    const {min, max, step} = range;
    if (key === 'Home') return off ? 0 : min;
    if (key === 'End') return max;
    const up = ['ArrowUp','ArrowRight','PageUp'].includes(key);
    if (!up && !['ArrowDown','ArrowLeft','PageDown'].includes(key)) return null;
    const increment = step * (shift || key.startsWith('Page') ? 10 : 1);
    if (off && current === 0 && !up) return 0;
    return snap(clamp(current + (up ? increment : -increment), min, max), range);
  }
  function format(value, range, off) {
    if (off || (!range.warmth && value === 0)) return 'Off';
    return range.warmth ? value + ' K' : value + '%';
  }
  const api = {booleanProp, switchView, sliderRange, fraction, fromFraction, snap, keyValue, format};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  (global.HomeDS ||= {}).powerRangeModel = api;
})(typeof window === 'undefined' ? globalThis : window);
