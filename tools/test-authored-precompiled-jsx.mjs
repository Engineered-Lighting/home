import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { authoredPrecompiledJsx } from './fixtures/authored-precompiled-jsx.mjs';
import { APP_SRC, buildPrecompiledJsx, loadPrecompiledRuntime } from './lib/precompiled-jsx.mjs';

test('authored fixture serves only a complete, source-checked static build', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'authored-precompiled-jsx-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const src = path.join(tmp, 'src');
  const out = path.join(tmp, 'compiled');
  const babel = loadPrecompiledRuntime().BABEL_SRC;
  fs.mkdirSync(path.join(src, 'design-system'), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(src, babel)), { recursive: true });
  fs.copyFileSync(path.join(APP_SRC, babel), path.join(src, babel));
  fs.copyFileSync(path.join(APP_SRC, 'home-precompiled-jsx.js'), path.join(src, 'home-precompiled-jsx.js'));
  const app = path.join(src, 'app.jsx');
  const source = 'const app = <main />;';
  fs.writeFileSync(app, source);
  fs.writeFileSync(path.join(src, 'design-system/control.jsx'), 'const control = <button />;');
  const { manifest, failed } = buildPrecompiledJsx({ srcDir: src, outDir: out });
  assert.deepEqual(failed, []);
  fs.writeFileSync(path.join(out, 'unlisted.js'), 'void 0;');
  const assets = () => authoredPrecompiledJsx(src, out);
  const manifestFile = path.join(out, 'manifest.json');
  assert.deepEqual([...assets().keys()].sort(), [
    '/precompiled/app.js', '/precompiled/design-system__control.js', '/precompiled/manifest.json',
  ]);
  assert.equal(authoredPrecompiledJsx(src, '').size, 0);

  fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, verified: true }));
  assert.throws(assets, /static manifest/);
  const redirected = structuredClone(manifest);
  redirected.files['app.jsx'].output = 'precompiled/unlisted.js';
  fs.writeFileSync(manifestFile, JSON.stringify(redirected));
  assert.throws(assets, /canonical output/);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  fs.writeFileSync(path.join(src, 'another.jsx'), 'const extra = <aside />;');
  assert.throws(assets, /every public JSX file/);
  fs.unlinkSync(path.join(src, 'another.jsx'));
  fs.appendFileSync(app, '\n// edited since build');
  assert.throws(assets, /source-verified entries/);
  fs.writeFileSync(app, source);
  fs.unlinkSync(path.join(out, 'app.js'));
  assert.throws(assets, /source-verified entries/);
});
