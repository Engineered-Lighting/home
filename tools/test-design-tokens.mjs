import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateCss } from './generate-design-tokens.mjs';

const tokens = JSON.parse(await readFile(new URL('../design-system/tokens.json', import.meta.url), 'utf8'));
const css = (await readFile(new URL('../app/src/design-system-tokens.css', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const declarations = new Map([...css.matchAll(/^  (--ds-[\w-]+): (.+);$/gm)].map(([, key, value]) => [key, value]));
function value(name) {
  const result = declarations.get('--ds-' + name);
  assert.ok(result, 'Missing --ds-' + name);
  const alias = /^var\(--ds-([\w-]+)\)$/.exec(result);
  return alias ? value(alias[1]) : result;
}

test('committed properties match the canonical JSON and do not style an app element', () => {
  assert.equal(css, generateCss(tokens));
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').trim().split('\n');
  assert.equal(rules.shift(), ':root {');
  assert.equal(rules.pop(), '}');
  assert.ok(rules.filter(line => line.trim()).every(line => /^  --ds-[\w-]+: [^;]+;$/.test(line)));
  assert.equal(rules.filter(line => line.trim()).length, declarations.size, 'duplicate custom property');
  for (const [, key] of css.matchAll(/var\((--ds-[\w-]+)\)/g)) assert.ok(declarations.has(key), key);
});

test('CLI check detects a stale sheet and preserves the file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'home-ds-check-'));
  const file = join(dir, 'tokens.css');
  const generator = fileURLToPath(new URL('./generate-design-tokens.mjs', import.meta.url));
  const check = () => spawnSync(process.execPath, [generator, '--check', '--output', file], { encoding: 'utf8' });
  try {
    await writeFile(file, css);
    assert.equal(check().status, 0);
    const stale = css.replace('--ds-radius-mark: 4px;', '--ds-radius-mark: 5px;');
    assert.notEqual(stale, css);
    await writeFile(file, stale);
    const result = check();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /stale/);
    assert.equal(await readFile(file, 'utf8'), stale);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function luminance(hex) {
  const channels = hex.slice(1).match(/../g).map(part => parseInt(part, 16) / 255);
  const [r, g, b] = channels.map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const aL = luminance(a), bL = luminance(b);
  return Number(((Math.max(aL, bL) + 0.05) / (Math.min(aL, bL) + 0.05)).toFixed(2));
}
function composite(rgba, background) {
  const [r, g, b, alpha] = /^rgba\(([^)]+)\)$/.exec(rgba)[1].split(',').map(Number);
  return '#' + [r, g, b].map((fg, i) => {
    const bg = parseInt(background.slice(1 + i * 2, 3 + i * 2), 16);
    // The design's 8-bit reference compositor rounds half channels to even.
    const channel = fg * alpha + bg * (1 - alpha);
    const lower = Math.floor(channel);
    const rounded = channel - lower === 0.5 && lower % 2 === 0 ? lower : Math.round(channel);
    return rounded.toString(16).padStart(2, '0');
  }).join('');
}

test('four colour roles, every defined ladder step and contrast pair match revision 5', () => {
  const page = value('color-surface-page');
  const panel = value('color-surface-panel');
  const raised = value('color-surface-raised');
  const glassOverWhite = composite(value('color-surface-glass-background'), '#ffffff');
  for (const [key, role] of Object.entries(tokens.color.role).filter(([, token]) => token.steps)) {
    const path = 'color-role-' + key;
    assert.equal(value(path), role.value);
    for (const [step, token] of Object.entries(role.steps)) {
      const stepName = path + '-step-' + step;
      if (token.unused) { assert.equal(declarations.has('--ds-' + stepName + '-hex'), false); continue; }
      const color = value(stepName + '-hex');
      assert.equal(color, token.hex || role.steps[token.alias].hex);
      if (token.alpha) {
        assert.equal(value(stepName + '-alpha'), token.alpha);
        assert.equal(composite(token.alpha, panel), color);
        assert.equal(contrast(role.value, color), token.roleTextContrast);
      }
    }
    if (role.contrast.note) continue; // The light role has no text contrast specification.
    const backgrounds = { page, panel, raised, glassOverWhite, step3: value(path + '-step-3-hex'), step5: value(path + '-step-5-hex') };
    for (const [label, background] of Object.entries(backgrounds)) {
      assert.equal(contrast(value(path), background), role.contrast[label], key + '.' + label);
    }
    assert.equal(contrast(value(path + '-step-8-hex'), panel), role.contrast.step8AsText);
  }
  for (const [key, token] of Object.entries(tokens.color.text)) {
    const backgrounds = { page, panel, raised, selectedFill: composite(value('color-fill-active'), panel), glassOverWhite };
    for (const [label, background] of Object.entries(backgrounds)) {
      assert.equal(contrast(value('color-text-' + key), background), token.contrast[label], key + '.' + label);
    }
  }
});

test('all spring durations and linear stops, curve presets, fades, delays and holds match', () => {
  for (const [key, spring] of Object.entries(tokens.motion.spring)) {
    const authored = spring.alias ? tokens.motion.spring[spring.alias.split('.').at(-1)] : spring;
    assert.equal(value('motion-spring-' + key + '-duration'), authored.duration);
    const easing = value('motion-spring-' + key + '-easing');
    assert.equal(easing, authored.easing);
    assert.equal(easing, value('motion-curves-' + authored.preset + '-easing'));
    assert.equal(easing.slice(7, -1).split(',').length, tokens.motion.curves[authored.preset].stops);
  }
  for (const [preset, curve] of Object.entries(tokens.motion.curves)) {
    assert.equal(value('motion-curves-' + preset + '-easing'), curve.easing);
  }
  for (const [key, fade] of Object.entries(tokens.motion.fade)) {
    assert.equal(value('motion-fade-' + key + '-duration'), fade.duration);
    assert.equal(value('motion-fade-' + key + '-easing'), fade.easing);
  }
  for (const [key, timing] of Object.entries(tokens.motion.timing)) {
    const path = key.replace('.', '-').replace(/[A-Z]/g, m => '-' + m.toLowerCase());
    assert.equal(value('motion-' + path), timing.value);
  }
});

test('NumberFlow shares the source transitions and the reduced busy glyph pulses in place', () => {
  for (const [channel, timing] of [['transform', 'spring-control'], ['spin', 'spring-control'], ['opacity', 'fade-quick']]) {
    for (const key of ['duration', 'easing']) {
      assert.equal(declarations.get('--ds-motion-number-flow-' + channel + '-' + key), 'var(--ds-motion-' + timing + '-' + key + ')');
    }
  }
  assert.equal(value('motion-reduced-busy-from'), '0.4');
  assert.equal(value('motion-reduced-busy-to'), '1');
  assert.equal(value('motion-reduced-busy-duration'), '1s');
});

test('custom properties preserve the units and aliases of common composition recipes', () => {
  assert.equal(value('size-control-inline-phone'), '44px');
  assert.equal(value('size-field-max-lines-phone'), '4');
  assert.equal(value('layout-sheet-keyboard-floor'), '214px');
  assert.equal(value('layout-detail-tray-start-gutter'), '15px');
  assert.equal(value('layout-scroll-foot-phone'), 'calc(var(--ds-layout-scroll-foot) + env(safe-area-inset-bottom))');
  assert.equal(value('type-styles-role-family'), tokens.type.family.mono);
  assert.equal(value('type-styles-id-family'), tokens.type.family.sans);
  assert.equal(value('layout-sheet-grabber-rest'), 'rgba(255,255,255,0.45)');
  assert.equal(value('state-menu-checked-text'), '#ffffff');
  assert.equal(value('color-role-you'), '#ffb45f');
});
