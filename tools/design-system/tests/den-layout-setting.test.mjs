import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../../app/src/design-system/den-layout-setting.js', import.meta.url), 'utf8');
const key = 'home.den.scanFirst.v1';

function loadPreference(localStorage) {
  const window = new EventTarget();
  vm.runInNewContext(source, { window, localStorage, Event });
  return { window, preference: window.HomeDenLayout };
}

test('a new profile or an unrecognised stored value gets the scan-first layout without saving a choice', () => {
  for (const value of [null, '', 'invalid']) {
    const reads = [], writes = [];
    const { preference } = loadPreference({
      getItem(name) { reads.push(name); return value; },
      setItem(name) { writes.push(name); },
    });
    assert.equal(preference.read(), true);
    assert.deepEqual(reads, [key]);
    assert.deepEqual(writes, []);
  }
});

test('an existing opt-out survives reloads and changing the layout saves the choice before notifying the shell', () => {
  const stored = new Map([[key, '0']]);
  const storage = {
    getItem(name) { return stored.get(name) ?? null; },
    setItem(name, value) { stored.set(name, value); },
  };
  const { window, preference } = loadPreference(storage);
  assert.equal(preference.read(), false);
  const changes = [];
  window.addEventListener('den-layout-setting', () => changes.push(preference.read()));
  for (const enabled of [true, false]) {
    preference.set(enabled);
    assert.equal(stored.get(key), enabled ? '1' : '0');
    assert.equal(loadPreference(storage).preference.read(), enabled);
  }
  assert.deepEqual(changes, [true, false]);
});

test('unavailable storage falls back to the default and a failed save does not announce a change', () => {
  const { window, preference } = loadPreference({
    getItem() { throw new Error('storage unavailable'); },
    setItem() { throw new Error('storage unavailable'); },
  });
  let changes = 0;
  window.addEventListener('den-layout-setting', () => { changes++; });
  assert.equal(preference.read(), true);
  assert.throws(() => preference.set(false), /storage unavailable/);
  assert.equal(changes, 0);
});
