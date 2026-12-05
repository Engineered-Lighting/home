import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPrecompiledManifestVerifier } from '../../web-gateway/precompiled-jsx.mjs';
import { listJsx } from '../lib/precompiled-jsx.mjs';

// The shard supplies a fresh production build from its checkout. Expose only
// that build's inventory. Serving its ordinary static manifest also keeps the
// browser's per-file comparison against the actual JSX source enabled.
export function authoredPrecompiledJsx(srcDir, dir = process.env.HOME_TEST_PRECOMPILED_DIR) {
  const assets = new Map();
  if (!dir) return assets;
  assert.ok(fs.lstatSync(dir).isDirectory(), 'private JSX build directory');
  const manifestFile = path.join(dir, 'manifest.json');
  assert.ok(fs.lstatSync(manifestFile).isFile(), 'regular static JSX manifest');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const checked = createPrecompiledManifestVerifier(srcDir, dir).verifiedManifest();
  assert.ok(checked, 'production verifier accepts the JSX build');
  const { verified, ...staticManifest } = checked;
  assert.equal(verified, true);
  assert.deepEqual(manifest, staticManifest, 'static manifest contains only source-verified entries');
  assert.deepEqual(Object.keys(manifest.files).sort(), listJsx(srcDir), 'every public JSX file was compiled');
  for (const [name, { output }] of Object.entries(manifest.files)) {
    assert.equal(output, 'precompiled/' + name.replace('/', '__').replace(/\.jsx$/, '.js'), 'canonical output for ' + name);
    const file = path.join(dir, path.basename(output));
    assert.ok(fs.lstatSync(file).isFile(), 'regular precompiled file for ' + name);
    assets.set('/' + output, file);
  }
  assets.set('/precompiled/manifest.json', manifestFile);
  return assets;
}
