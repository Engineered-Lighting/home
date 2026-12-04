import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const source = new URL('../design-system/tokens.json', import.meta.url);
const stylesheet = new URL('../app/src/design-system-tokens.css', import.meta.url);
const kebab = name => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replaceAll('.', '-').toLowerCase();
const property = path => '--ds-' + kebab(path);
const ref = path => 'var(' + property(path) + ')';
const px = value => value + 'px';
const entries = Object.entries;

export function generateCss(tokens) {
  const { color, type, space, radius, elevation, motion, icon, size, layout, state } = tokens;
  const groups = new Map();
  const names = new Set();
  function put(path, value) {
    const name = property(path);
    if (value == null || names.has(name)) throw new Error('Missing or duplicate token ' + name);
    names.add(name);
    const group = path.split('.')[0];
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push('  ' + name + ': ' + value + ';');
  }
  function fields(path, object, keys) {
    for (const key of keys.split(' ')) put(path + '.' + key, object[key]);
  }
  // Numeric size and layout leaves are CSS pixels, except the field's line count.
  function lengths(path, obj) {
    for (const [key, value] of entries(obj)) {
      const child = key === 'value' ? path : path + '.' + key;
      if (typeof value === 'number') put(child, path === 'size.field.maxLines' ? value : px(value));
      else if (value && typeof value === 'object' && !Array.isArray(value)) lengths(child, value);
    }
  }
  // A few revision-5 values mix several measurements with prose in the same JSON
  // string. Match the named recipe explicitly and fail at generation if it changes.
  function recipe(path, pattern, names, convert = px) {
    const sourceValue = path.split('.').reduce((node, key) => node[key], tokens);
    const match = pattern.exec(sourceValue);
    if (!match) throw new Error('Unrecognised recipe in ' + path);
    names.split(' ').forEach((name, i) => put(name, convert(match[i + 1])));
  }

  for (const step of color.ladder.steps) fields('color.ladder.step.' + step.step, step, 'alpha overPanel');
  for (const group of ['text', 'surface', 'line', 'fill', 'scanLine', 'black']) {
    for (const [key, item] of entries(color[group])) {
      const path = 'color.' + group + '.' + key;
      if (item.value && path !== 'color.black.keyline') put(path, item.value);
      if (typeof item.width === 'string') put(path + '.width', item.width);
    }
  }
  fields('color.surface.glass', color.surface.glass, 'background backdropFilter border reducedTransparency');
  put('color.black.scrim.phone', color.black.scrim.phone);
  put('color.black.scrim.band', color.black.scrim.band.value);
  recipe('color.black.keyline.value', /solid (#[a-f\d]+).*?, ([\d.]+) units.*?filter: (drop-shadow\([^)]+\))/, 'color.black.keyline.color color.black.keyline.width color.black.keyline.filter', String);
  fields('color.focus', color.focus, 'ring width offset');
  recipe('color.focus.gap', /^(#[\da-f]+)/, 'color.focus.gap', String);
  for (const channel of ['points', 'held', 'crest']) {
    recipe('color.person.' + channel, /(#[a-f\d]{6})/, 'color.person.' + channel, String);
  }
  put('color.caret', ref(color.caret.alias));
  recipe('color.scanLine.virtual.ring', /stroke-dasharray (\d+ \d+)/, 'color.scanLine.virtual.dashArray', String);
  recipe('color.scanLine.width.understroke', /([\d.]+)px under a [\d.]+px line, ([\d.]+)px under a guide/, 'color.scanLine.understroke.width color.scanLine.guide.understroke.width');
  recipe('color.black.outline.prefersContrastMore', /^(\d+px) on the four axes/, 'color.black.outline.axisMore', String);
  for (const [key, role] of entries(color.role)) {
    if (!role.steps) continue;
    const path = 'color.role.' + key;
    put(path, role.value);
    for (const [step, item] of entries(role.steps)) {
      if (item.unused) continue;
      const base = path + '.step.';
      put(base + step + '.hex', item.alias ? ref(base + item.alias + '.hex') : item.hex);
      if (item.alpha) put(base + step + '.alpha', item.alpha);
    }
  }
  for (const [kelvin, value] of entries(color.kelvin.ramp)) put('color.kelvin.' + kelvin, value);
  put('light.virtualGain', tokens.light.virtualGain.value);
  put('light.virtualGain.filter', tokens.light.virtualGain.css);

  fields('type.family', type.family, 'sans mono');
  fields('type.weights', type.weights, 'regular medium semibold');
  for (const [name, style] of entries(type.styles)) {
    const path = 'type.styles.' + name;
    put(path + '.family', ref('type.family.' + style.family));
    // IDs inherit their enclosing 12/13 px style; meta colour depends on its job.
    if (name !== 'id') fields(path, style, 'size lineHeight tracking');
    for (const key of ['weight', 'numerals', 'transform']) if (style[key]) put(path + '.' + key, style[key]);
    if (style.color?.startsWith('#') && /^#[a-f\d]{6}$/.test(style.color)) put(path + '.color', style.color);
  }
  put('space.base', px(space.base));
  for (const [step, length] of entries(space.scale)) {
    put('space.' + length, px(length));
    put('space.scale.' + step, ref('space.' + length));
  }
  lengths('space.recipes', space.recipes);
  put('space.anchor', px(space.anchor.value));
  lengths('radius', radius);

  for (const [key, z] of entries(elevation.z)) put('elevation.z.' + key, z);
  put('elevation.shadow', elevation.shadows.split('.')[0].toLowerCase());
  recipe('elevation.hairlines', /Real (\d+) px borders/, 'elevation.hairline');
  recipe('elevation.scrollEdge', /over (\d+) px/, 'elevation.scrollEdge');
  fields('icon', icon, 'stroke caps joins fill color');
  lengths('icon.sizes', icon.sizes);
  lengths('size', size);
  put('size.control.keycap.padding', size.control.keycap.padding);
  recipe('size.dot.unread.color', /^(#[\da-f]+)/, 'size.dot.unread.color', String);
  recipe('size.dot.unread.place', /^(\d+) after.*?top ([\d.]+) in/, 'size.dot.unread.gap size.dot.unread.offset');
  recipe('size.control.switch.hit', /^(\d+) x (\d+) desktop, (\d+) x (\d+) phone/, 'size.control.switch.hitWidth size.control.switch.hitHeight size.control.switch.phoneHitWidth size.control.switch.phoneHitHeight');
  for (const density of ['desktop', 'phone']) recipe('size.control.icon.' + density, /^(\d+) x (\d+)$/, 'size.control.icon.' + density + '.width size.control.icon.' + density + '.height');
  recipe('size.control.switch.track', /^(\d+) x (\d+)$/, 'size.control.switch.width size.control.switch.height');
  recipe('size.control.switch.knob', /^(\d+), travel (\d+), stretches to (\d+)/, 'size.control.switch.knob size.control.switch.travel size.control.switch.pressedKnob');
  recipe('size.control.checkbox.box', /^(\d+) x \d+/, 'size.control.checkbox.box');
  for (const density of ['fine', 'coarse']) recipe('size.hit.' + density, /^(\d+) x \d+ minimum/, 'size.hit.' + density);
  recipe('size.picture.tray.aspect', /^(\d+:\d+)$/, 'size.picture.tray.aspect', v => v.replace(':', ' / '));
  recipe('size.message.maxWidth.value', /^(\d+%)/, 'size.message.maxWidth', String);
  lengths('layout', layout);
  fields('layout.tray', layout.tray, 'wide narrow');
  recipe('layout.topBand.line', /^(\d+):/, 'layout.topBand.line');
  recipe('layout.topBand.stage', /^(\d+):/, 'layout.topBand.stage');
  for (const key of ['strip', 'corners', 'stage']) recipe('layout.topBand.phone.' + key, /^safe area \+ (\d+)/, 'layout.topBand.phone.' + key, v => 'calc(env(safe-area-inset-top) + ' + px(v) + ')');
  recipe('layout.sheet.heights.half', /under (\d+%) of the app height/, 'layout.sheet.heights.halfMin', String);
  recipe('layout.sheet.heights.full', /^safe top \+ (\d+)/, 'layout.sheet.heights.fullTop', v => 'calc(env(safe-area-inset-top) + ' + px(v) + ')');
  recipe('layout.sheet.heights.pastFull', /of (\d+) at most/, 'layout.sheet.heights.pastFull');
  recipe('layout.sheet.readingRise.value', /the (\d+) detent/, 'layout.sheet.readingRise');
  recipe('layout.list.rows.desktop', /rows \((\d+)\)/, 'layout.list.maxHeight.desktop');
  recipe('layout.list.rows.phone', /= (\d+)\)/, 'layout.list.maxHeight.phone');
  recipe('layout.breakpoint.short.value', /height < (\d+)px and width >= (\d+)px/, 'layout.breakpoint.shortHeight layout.breakpoint.shortWidth');
  recipe('layout.breakpoint.narrow', /width (\d+) to (\d+)px/, 'layout.breakpoint.narrowMin layout.breakpoint.narrowMax');
  recipe('layout.breakpoint.wide', /width >= (\d+)px/, 'layout.breakpoint.wideMin');
  put('layout.sheet.radius', layout.sheet.radius.split(' ').map(px).join(' '));
  recipe('layout.sheet.grabber.size', /^(\d+) x (\d+)/, 'layout.sheet.grabber.width layout.sheet.grabber.height');
  for (const phase of ['rest', 'hover']) recipe('layout.sheet.grabber.' + phase, /^white ([\d.]+)[: ]/, 'layout.sheet.grabber.' + phase, alpha => 'rgba(255,255,255,' + alpha + ')');
  recipe('layout.sheet.grabber.held', /^(#[\da-f]+)/, 'layout.sheet.grabber.held', String);
  recipe('layout.scroll.foot.value', /^(\d+),/, 'layout.scroll.foot');
  put('layout.scroll.foot.phone', 'calc(' + ref('layout.scroll.foot') + ' + env(safe-area-inset-bottom))');
  recipe('layout.divider.value', /^(line\.\w+)/, 'layout.divider', key => ref('color.' + key));
  recipe('layout.detail.startGutter', /insetStart: (\d+) on its own, (\d+) inside/, 'layout.detail.startGutter layout.detail.trayStartGutter');
  recipe('layout.rail.strip.value', /top safe area \+ (\d+), (\d+) tall, (\d+) from/, 'layout.rail.strip.topInset layout.rail.strip.height layout.rail.strip.endInset');
  recipe('layout.corner.phoneTop.value', /\+ (\d+) with the graph strip; safe area \+ (\d+) without/, 'layout.corner.phoneTop.withGraph layout.corner.phoneTop.withoutGraph');
  recipe('layout.strip.lineSlots', /^(\d+); phone (\d+); coarse pointer (\d+); a continuation (\d+)/, 'layout.strip.line layout.strip.linePhone layout.strip.lineCoarse layout.strip.continuation');
  recipe('layout.kv.pitch', /list: (\d+); (\d+) with a Copy; (\d+) on the phone/, 'layout.kv.pitch layout.kv.pitchCopy layout.kv.pitchPhone');
  recipe('layout.transcript.gaps', /^(\d+) between one speaker.*?, (\d+) to an answer, (\d+) to a new exchange/, 'layout.transcript.messageGap layout.transcript.replyGap layout.transcript.exchangeGap');
  recipe('layout.detail.head', /padding (\d+) (\d+) \d+, (\d+) between.*?one (\d+) px slot/, 'layout.detail.head.top layout.detail.head.inline layout.detail.head.gap layout.detail.head.slot');
  recipe('layout.detail.parts', /^(\d+) to a part; (\d+) to the rows \((\d+) straight/, 'layout.detail.partGap layout.detail.rowsGap layout.detail.titleRowsGap');
  put('layout.detail.foot', ref(layout.detail.foot));
  recipe('layout.transcript.timeLine', /after \d+ minutes apart, (\d+) above it and (\d+) below/, 'layout.transcript.timeAbove layout.transcript.timeBelow');
  recipe('layout.strip.padding', /^(\d+) (\d+) inline; (\d+) stacked/, 'layout.strip.paddingBlock layout.strip.paddingInline layout.strip.paddingStacked');
  recipe('layout.kv.valuesFrom', /^(\d+) from/, 'layout.kv.valuesFrom');

  for (const [name, curve] of entries(motion.curves)) put('motion.curves.' + name + '.easing', curve.easing);
  const springFields = 'duration easing perceptualDuration stiffness damping dampingRatio omega0 bounce';
  for (const [name, spring] of entries(motion.spring)) {
    const path = 'motion.spring.' + name;
    if (spring.alias) {
      for (const key of springFields.split(' ')) put(path + '.' + key, ref(spring.alias + '.' + key));
    } else fields(path, spring, springFields);
  }
  for (const [name, fade] of entries(motion.fade)) fields('motion.fade.' + name, fade, 'duration easing');
  for (const [name, timing] of entries(motion.timing)) put('motion.' + name, timing.value);
  recipe('motion.push.enter', /enters (\d+)px from the right/, 'motion.push.offset');
  recipe('motion.press', /with a (\d+) ms transition/, 'motion.press.duration', v => v + 'ms');
  for (const channel of ['transform', 'spin', 'opacity']) {
    for (const key of ['duration', 'easing']) {
      recipe('motion.numberFlow.' + channel + 'Timing', /^((?:spring|fade)\.\w+)/,
        'motion.numberFlow.' + channel + '.' + key, target => ref('motion.' + target + '.' + key));
    }
  }
  recipe('motion.reducedMotion', /opacity pulse \(([\d.]+) to ([\d.]+), ([\d.]+ (?:ms|s)) each way\)/,
    'motion.reduced.busy.from motion.reduced.busy.to motion.reduced.busy.duration', v => v.replace(' ', ''));

  // A state's prose includes when to apply these layers. Emit the actual CSS paints.
  for (const kind of ['neutral', 'virtual', 'red']) {
    for (const [stateName, style] of entries(state[kind])) {
      if (!style || typeof style !== 'object') continue;
      const path = 'state.' + kind + '.' + stateName;
      for (const key of ['fill', 'border', 'text', 'transform']) {
        if (!style[key] || style[key] === 'unchanged') continue;
        const paint = /#[\da-f]{6}|rgba\([^)]+\)|scale\([^)]+\)|^none$/.exec(style[key]);
        if (!paint) throw new Error('Unrecognised paint in ' + path + '.' + key);
        put(path + '.' + key, paint[0] === 'none' ? 'transparent' : paint[0]);
      }
      for (const key of ['outline', 'outlineOffset', 'boxShadow', 'cursor']) if (style[key]) put(path + '.' + key, style[key]);
    }
  }
  for (const [name, text] of entries(state.combined)) {
    const fill = /fill ([\d.]+)/.exec(text);
    if (fill) put('state.combined.' + name + '.fill', 'rgba(255,255,255,' + fill[1] + ')');
    const edge = /edge ([\d.]+)/.exec(text);
    if (edge) put('state.combined.' + name + '.border', 'rgba(255,255,255,' + edge[1] + ')');
    const ink = /text (#[\da-f]+)/.exec(text);
    if (ink) put('state.combined.' + name + '.text', ink[1]);
  }
  for (const [name, text] of entries(state.menu)) {
    const fill = /^fill ([\d.]+)/.exec(text);
    if (fill) put('state.menu.' + name + '.fill', 'rgba(255,255,255,' + fill[1] + ')');
    const colour = text.match(/#[\da-f]{6}/);
    if (colour && ['rest', 'checked', 'disabled'].includes(name)) put('state.menu.' + name + '.text', colour[0]);
  }
  const sections = [...groups].map(([group, lines]) => '  /* ' + group + ' */\n' + lines.join('\n'));
  const fingerprint = createHash('sha256').update(JSON.stringify(tokens)).digest('hex');
  return '/* Generated from design-system/tokens.json, revision ' + tokens.meta.revision + '.\n' +
    ' * Source SHA-256 (compact JSON): ' + fingerprint + '\n' +
    ' * Regenerate with node tools/generate-design-tokens.mjs. */\n:root {\n' + sections.join('\n\n') + '\n}\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { check: { type: 'boolean' }, output: { type: 'string' } } });
  const target = values.output || stylesheet;
  const css = generateCss(JSON.parse(await readFile(source, 'utf8')));
  if (values.check) {
    // Git may check out text with a different line ending. Compare the declarations.
    const current = (await readFile(target, 'utf8')).replaceAll('\r\n', '\n');
    if (css !== current) {
      console.error('Design tokens are stale. Run node tools/generate-design-tokens.mjs.');
      process.exitCode = 1;
    } else console.log('Design tokens match the generated CSS (' + (css.match(/^  --ds-/gm) || []).length + ' properties).');
  } else await writeFile(target, css);
}
