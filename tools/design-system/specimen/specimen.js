const response = await fetch('/tokens.json');
if (!response.ok) throw new Error('Cannot load the foundations token source');
const tokens = await response.json();
const rootStyle = getComputedStyle(document.documentElement);
const byId = id => document.getElementById(id);
const css = name => 'var(--ds-' + name + ')';
const read = name => {
  const value = rootStyle.getPropertyValue('--ds-' + name).trim();
  if (!value) throw new Error('Undefined specimen token: --ds-' + name);
  return value;
};
const label = name => name[0].toUpperCase() + name.slice(1);
const kebab = name => name.replace(/([a-z])([A-Z])/g, '$1-$2').replaceAll('.', '-').toLowerCase();

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

byId('edition').textContent = 'Home · tokens ' + tokens.meta.version + ' · revision ' + tokens.meta.revision;
for (const name of Object.keys(tokens.color.text)) {
  const color = 'color-text-' + name;
  const item = element('div');
  const sample = element('span', 'Den lighting', 'sample');
  sample.style.color = css(color);
  sample.dataset.text = name;
  item.append(sample, element('strong', label(name)), element('small', read(color)));
  byId('text-roles').append(item);
}

for (const name of Object.keys(tokens.color.surface)) {
  const item = element('div');
  const sample = element('div', undefined, 'surface');
  const glass = name === 'glass';
  const color = 'color-surface-' + name + (glass ? '-background' : '');
  if (glass) {
    sample.classList.add('glass');
    sample.append(element('i'));
  } else {
    sample.style.backgroundColor = css(color);
  }
  item.append(sample, element('strong', label(name)), element('small', read(color)));
  byId('surfaces').append(item);
}

for (const {step} of tokens.color.ladder.steps) {
  const token = 'color-ladder-step-' + step;
  const tile = element('div');
  const sample = element('div', undefined, 'alpha');
  sample.style.backgroundColor = css(token + '-over-panel');
  sample.dataset.ladder = step;
  tile.append(sample, element('small', read(token + '-alpha') + ' · ' + read(token + '-over-panel')));
  byId('ladder').append(tile);
}

const meaning = {
  you: 'Your confirmed change',
  wrong: 'A failure or its fix',
  light: 'Light from a real fixture',
  virtual: 'A modeled fixture or guide',
};
for (const [name, role] of Object.entries(tokens.color.role)) {
  if (!role.steps) continue;
  const row = element('div', undefined, 'role-row');
  const text = element('div', undefined, 'role-description');
  text.append(element('strong', label(name) + ' · ' + read('color-role-' + name)), element('small', meaning[name]));
  const steps = element('div', undefined, 'steps');
  for (const [step, data] of Object.entries(role.steps)) {
    const prefix = 'color-role-' + name + '-step-' + step;
    const chip = element('span', undefined, 'chip');
    const face = element('i');
    face.dataset.swatch = name + '.' + step;
    if (data.unused) {
      face.classList.add('empty');
      face.title = 'Unused';
    } else {
      if (data.alias) {
        face.textContent = 'Aa';
        face.className = 'text-chip';
        face.style.color = css(prefix + '-hex');
      } else {
        face.style.backgroundColor = css(prefix + '-hex');
      }
      face.title = read(prefix + '-hex');
    }
    chip.append(face, element('small', step));
    steps.append(chip);
  }
  row.append(text, steps);
  byId('roles').append(row);
}

const typeExamples = {title: 'Den lighting', heading: 'Front right', body: 'Brightness and warmth', meta: 'Confirmed 10:41', role: 'Perception', id: '03 · 2700 K'};
for (const [name, style] of Object.entries(tokens.type.styles)) {
  const rows = style.weights || [style.weight];
  for (const weight of rows) {
    const prefix = 'type-styles-' + name;
    const item = element('div', undefined, 'type-row');
    const sample = element('span', typeExamples[name]);
    sample.dataset.type = name;
    sample.dataset.weight = weight;
    const inherited = name === 'id';
    const metrics = inherited ? 'type-styles-meta' : prefix;
    const weightName = Object.keys(tokens.type.weights).find(key => tokens.type.weights[key] === weight);
    Object.assign(sample.style, {
      fontFamily: css('type-family-' + style.family), fontSize: css(metrics + '-size'),
      lineHeight: css(metrics + '-line-height'), letterSpacing: css(metrics + '-tracking'),
      fontWeight: css('type-weights-' + weightName),
      color: css('color-text-' + (name === 'role' || inherited ? 'muted' : name === 'heading' || name === 'title' ? 'strong' : 'default')),
    });
    if (style.transform) sample.style.textTransform = css(prefix + '-transform');
    if (inherited) sample.style.fontVariantNumeric = 'tabular-nums';
    const computed = [read(metrics + '-size') + ' / ' + read(metrics + '-line-height'), weight, read(metrics + '-tracking')];
    item.append(element('strong', name === 'id' ? 'Id and key' : label(name)), sample, element('small', computed.join(' · ')));
    byId('type-rows').append(item);
  }
}

for (const size of Object.values(tokens.space.scale).sort((a,b) => a-b)) {
  const row = element('div', undefined, 'space-row');
  const bar = element('i');
  bar.style.width = css('space-' + size);
  bar.dataset.space = size;
  row.append(element('small', read('space-' + size)), bar);
  byId('space-rows').append(row);
}
for (const [name, data] of Object.entries(tokens.radius)) {
  if (typeof data !== 'object') continue;
  const item = element('div');
  const sample = element('div', undefined, 'radius-box');
  sample.dataset.radius = name;
  sample.style.borderRadius = css('radius-' + name);
  item.append(sample, element('strong', label(name)), element('small', read('radius-' + name)));
  byId('radius-rows').append(item);
}

function motionRow(name, kind, duration, easing) {
  const row = element('div', undefined, 'motion-row');
  row.dataset.kind = kind;
  row.dataset.motion = name;
  const track = element('span', undefined, 'track');
  const marker = element('i', undefined, 'marker');
  track.append(marker);
  const button = element('button', 'Play');
  button.type = 'button';
  button.setAttribute('aria-label', 'Play ' + name);
  const description = element('small', read(duration));
  if (name === 'spring.reveal') description.title = 'Alias of spring.confirm';
  row.append(element('strong', name), track, description, button);
  marker.style.animationDuration = css(duration);
  if (easing) marker.style.animationTimingFunction = css(easing);
  button.addEventListener('click', () => {
    for (const animation of marker.getAnimations()) animation.cancel();
    const style = getComputedStyle(marker);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const options = {duration: parseFloat(read(duration)), easing: style.animationTimingFunction, fill: 'forwards'};
    let keyframes;
    if (kind === 'spring' && !reduced) {
      keyframes = [{transform: 'translateX(0)'}, {transform: 'translateX(' + (track.clientWidth - marker.offsetWidth) + 'px)'}];
    } else if (kind === 'delay' || kind === 'hold') {
      const isHold = kind === 'hold';
      options.easing = 'steps(1, end)';
      keyframes = [{opacity: isHold ? 1 : 0.12}, {opacity: isHold ? 0.12 : 1}];
    } else {
      if (kind === 'spring') {
        const instant = name === 'spring.control' || name === 'spring.reveal';
        const fade = name === 'spring.confirm' ? 'quick' : 'base';
        options.duration = instant ? 0 : parseFloat(read('motion-fade-' + fade + '-duration'));
        options.easing = read('motion-fade-' + fade + '-easing');
      }
      keyframes = [{opacity: 0.12}, {opacity: 1}];
    }
    marker.animate(keyframes, options);
  });
  return row;
}

for (const name of Object.keys(tokens.motion.spring)) {
  const prefix = 'motion-spring-' + name;
  byId('springs').append(motionRow('spring.' + name, 'spring', prefix + '-duration', prefix + '-easing'));
}
for (const [name, curve] of Object.entries(tokens.motion.curves)) {
  const item = element('div');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const line = document.createElementNS(svg.namespaceURI, 'polyline');
  const stops = read('motion-curves-' + name + '-easing').slice(7, -1).split(',').map(stop => stop.trim().split(/\s+/));
  const points = stops.map(([response, at], i) => {
    const time = at ? parseFloat(at) : (i === 0 ? 0 : 100);
    return (3 * time + 2) + ',' + (83 - 76 * Number(response));
  });
  svg.setAttribute('viewBox', '0 0 304 88');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-label', label(name) + ' sampled spring response');
  svg.setAttribute('role', 'img');
  line.setAttribute('points', points.join(' '));
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-width', '1.5');
  svg.append(line);
  item.append(svg, element('strong', label(name)), element('small', curve.stops + ' stops · bounce ' + curve.bounce + (name === 'bouncy' ? ' · unused' : '')));
  byId('curves').append(item);
}
for (const name of Object.keys(tokens.motion.fade)) {
  const prefix = 'motion-fade-' + name;
  byId('fades').append(motionRow('fade.' + name, 'fade', prefix + '-duration', prefix + '-easing'));
}
for (const name of Object.keys(tokens.motion.timing)) {
  byId('timings').append(motionRow(name, name.split('.')[0], 'motion-' + kebab(name)));
}
const pushStage = byId('push-stage');
byId('push-sample').addEventListener('click', event => {
  const open = pushStage.classList.toggle('open');
  pushStage.querySelector('.push-list').setAttribute('aria-hidden', String(open));
  pushStage.querySelector('.push-detail').setAttribute('aria-hidden', String(!open));
  event.currentTarget.textContent = open ? 'Back' : 'Open detail';
});

// This specimen illustrates the timing contract without loading a number component.
const output = byId('number-sample');
const digits = output.querySelector('.digits');
let level = 9;
output.setAttribute('aria-label', level + '%');
byId('number-change').addEventListener('click', () => {
  const previous = level;
  level = previous === 9 ? 10 : 9;
  const oldWidth = digits.getBoundingClientRect().width;
  for (const animation of digits.getAnimations({subtree:true})) animation.cancel();
  const incoming = element('span', String(level));
  digits.replaceChildren(incoming);
  digits.style.width = String(level).length + 'ch';
  output.setAttribute('aria-label', level + '%');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const timing = name => ({
    duration: parseFloat(read('motion-number-flow-' + name + '-duration')),
    easing: read('motion-number-flow-' + name + '-easing'),
  });
  const outgoing = element('span', String(previous));
  digits.append(outgoing);
  const direction = level > previous ? 1 : -1;
  digits.animate([{width:oldWidth+'px'},{width:getComputedStyle(digits).width}], timing('transform'));
  incoming.animate([{transform:'translateY('+direction+'em)'},{transform:'none'}], timing('spin'));
  incoming.animate([{opacity:0},{opacity:1}], timing('opacity'));
  outgoing.animate([{opacity:1},{opacity:0}], {...timing('opacity'), fill:'forwards'});
  const leave = outgoing.animate([{transform:'none'},{transform:'translateY('+(-direction)+'em)'}], timing('spin'));
  leave.onfinish = () => outgoing.remove();
});

byId('busy-change').addEventListener('click', event => {
  const playing = byId('busy-sample').classList.toggle('playing');
  event.currentTarget.setAttribute('aria-pressed', String(playing));
  event.currentTarget.textContent = playing ? 'Stop pulse' : 'Play pulse';
});
document.documentElement.dataset.ready = 'true';
