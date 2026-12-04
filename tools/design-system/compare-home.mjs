// Usage: node tools/design-system/compare-home.mjs <clean origin/main app/src folder>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runFullUiShell } from '../fixtures/home-full-ui-harness.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const phaseTwo = process.argv.includes('--phase-2');
const evidence = path.join(repo, 'docs/design-system', phaseTwo ? 'phase-2' : 'phase-1');
const baseline = process.argv[2];
assert.ok(baseline && fs.statSync(path.join(baseline, 'index.html')).isFile(), 'Provide an extracted, unmodified app/src directory');
fs.mkdirSync(evidence, { recursive: true });
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.jsx': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml' };
const sizes = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const results = [];
const images = new Map();

for (const revision of ['before', 'after']) {
  await runFullUiShell('foundations-' + revision, async ({ page, origin, openShell, menu, tab }) => {
    // Only application files come from the baseline. Both revisions share the same
    // isolated HTTP and WebSocket fixture responses and identical authored room.
    if (revision === 'before') {
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.fallback();
        const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
        const root = path.resolve(baseline);
        const file = path.resolve(root, name);
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fallback();
        const contentType = types[path.extname(file)];
        await route.fulfill({ path: file, ...(contentType && { contentType }) });
      });
    }
    await page.clock.setFixedTime(new Date('2026-12-04T18:00:00Z'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openShell();
    // Startup chat messages from the local fixtures may arrive in either order.
    // Select the existing Controls tab so the background is in the same state.
    await tab('Controls');
    await page.evaluate(() => document.fonts.ready);
    const runtime = await page.evaluate(() => ({
      baseUI: window.BaseUI?.version || null,
      coreExports: ['Button','Checkbox','Select','Field'].filter(key => window.BaseUI?.[key]),
      controlSpecimens: document.querySelectorAll('#controls-root').length,
      tokens: [...document.styleSheets].some(sheet => sheet.href?.endsWith('/design-system-tokens.css') && sheet.cssRules.length > 0)
    }));
    assert.equal(runtime.baseUI, phaseTwo || revision === 'after' ? '1.9.0' : null);
    assert.equal(runtime.tokens, phaseTwo || revision === 'after');
    if (phaseTwo) {
      assert.equal(runtime.controlSpecimens, 0);
      assert.equal(runtime.coreExports.length, revision === 'after' ? 4 : 0);
    }
    async function capture(state, size) {
      await page.setViewportSize(size);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      await page.mouse.move(0, 0);
      const key = state + '-' + size.width;
      const name = 'home-' + revision + '-' + key + '.png';
      const bytes = await page.screenshot({ path: path.join(evidence, name), animations: 'disabled', caret: 'hide' });
      const record = { revision, state, ...size, file: name, ...runtime, sha256: createHash('sha256').update(bytes).digest('hex') };
      if (revision === 'before') images.set(key, bytes);
      else {
        record.changedPixels = await page.evaluate(async ([left, right]) => {
          async function decode(base64) {
            const image = new Image();
            image.src = 'data:image/png;base64,' + base64;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.width; canvas.height = image.height;
            const context = canvas.getContext('2d');
            context.drawImage(image, 0, 0);
            return context.getImageData(0, 0, canvas.width, canvas.height).data;
          }
          const [a,b] = await Promise.all([decode(left), decode(right)]);
          let count = 0;
          for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i+1] !== b[i+1] || a[i+2] !== b[i+2] || a[i+3] !== b[i+3]) count++;
          return count;
        }, [images.get(key).toString('base64'), bytes.toString('base64')]);
      }
      results.push(record);
    }
    for (const size of sizes) await capture('controls', size);
    await page.setViewportSize(sizes[0]);
    await menu('Preferences / connection');
    await page.getByRole('dialog', { name: 'Remote profile', exact: true }).waitFor();
    for (const size of sizes) await capture('preferences', size);
  });
}
fs.writeFileSync(path.join(evidence, 'home-parity.json'), JSON.stringify(results, null, 2) + '\n');
console.table(results);
assert.ok(results.filter(row => row.revision === 'after').every(row => row.changedPixels === 0), 'Both viewports must match pixel for pixel');
