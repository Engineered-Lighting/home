import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

export const boardSizes = Object.freeze({ 1440: 900, 1180: 820, 390: 844 });
const origin = 'http://127.0.0.1:8173';
const fontCss = ['Geist', 'Geist Mono'].map((name, i) =>
  `@font-face{font-family:"${name}";font-style:normal;font-weight:100 900;src:url("${origin}/${i ? 'geist-mono' : 'geist'}.woff2") format("woff2")}`).join('\n');
const sha = data => createHash('sha256').update(data).digest('hex');

async function inside(root, filename) {
  const resolved = await realpath(path.join(root, filename));
  const relative = path.relative(await realpath(root), resolved);
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw Error('Reference path outside root');
  return readFile(resolved);
}

// Every HTTP resource is fulfilled by the browser route. No server or external origin is contacted.
export async function openReference(browser, { handoffRoot, fontsDir, width, board, height = boardSizes[width], boardWidth = width, probe }) {
  assert.match(board, /^[a-zA-Z0-9-]+$/);
  assert.ok(height > 0 && boardWidth > 0);
  const render = path.join(handoffRoot, 'render-site');
  const canonical = path.join(handoffRoot, 'den-canvas/project');
  const blobPaths = JSON.parse(await readFile(path.join(render, 'blobs.json'), 'utf8'));
  const errors = [], hashes = {};
  const context = await browser.newContext({viewport: { width: boardWidth, height }, deviceScaleFactor: 1,
    hasTouch: width === 390, reducedMotion: 'reduce', serviceWorkers: 'block'});
  try {
    await context.routeWebSocket('**/*', socket => { errors.push('Unexpected reference WebSocket'); socket.close(); });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      try {
        assert.equal(route.request().method(), 'GET');
        if (url.origin === 'https://fonts.googleapis.com' && url.pathname === '/css2') {
          return await route.fulfill({ contentType: 'text/css', body: fontCss });
        }
        assert.equal(url.origin, origin, 'Unexpected board origin');
        const name = decodeURIComponent(url.pathname.slice(1));
        let body, contentType;
        if (probe && name==='TrayProof.dc.html') {
          const attrs = Object.entries(probe.props).map(([key,value])=>{
            assert.match(key,/^[a-z][a-z-]+$/);
            if(value && typeof value==='object')return key+'="{{ authored.'+key+' }}"';
            const escaped=String(value).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
            return key+'="'+escaped+'"';
          }).join(' ');
          assert.ok(Number.isInteger(probe.width) && probe.width>0 && probe.width<=boardWidth);
          body = '<!doctype html><html><head><meta charset="utf-8"><script src="./support.js"></script></head><body><x-dc><helmet><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist"><style>body{margin:0;background:black;color:#ededed;font-family:Geist, sans-serif}</style></helmet>'+
            '<main id="gate-one" style="width:'+probe.width+'px;background:#0a0a0a"><dc-import name="'+board+'" mode="one" '+attrs+'></dc-import></main></x-dc>'+
            '<script type="text/x-dc" data-dc-script>class Component extends DCLogic { renderVals(){return {authored:'+
            JSON.stringify(probe.props).replaceAll('<','\\u003c')+'}} }</script></body></html>';
          contentType='text/html; charset=utf-8';
        } else if (/^[A-Za-z0-9-]+\.dc\.html$/.test(name)) {
          body = await inside(canonical, name);
          assert.ok(body.equals(await inside(render, name)), 'Render-site differs from authored project: ' + name);
          hashes[name] = sha(body);
          contentType = 'text/html; charset=utf-8';
        } else if (name === 'support.js') {
          body = await inside(render, name);
          contentType = 'text/javascript; charset=utf-8';
        } else if (['geist.woff2', 'geist-mono.woff2'].includes(name)) {
          const file = name.replace('.woff2', '-latin.woff2');
          body = await inside(fontsDir, file);
          contentType = 'font/woff2';
        } else if (/^_blob\/[0-9a-f]{32}$/.test(name)) {
          const parts = blobPaths[name.slice(6)]?.split(/[/\\]/);
          const index = parts?.lastIndexOf('scan-render') ?? -1;
          assert.ok(index >= 0, 'Unmapped board image ' + name);
          const file = parts.slice(index + 1).join('/');
          body = await inside(path.join(handoffRoot, 'scan-render'), file);
          contentType = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg' }[path.extname(file)];
          assert.ok(contentType);
        } else throw Error('Unexpected board resource ' + name);
        await route.fulfill({ contentType, body });
      } catch (error) {
        errors.push(error.message);
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/${probe ? 'TrayProof' : board}.dc.html`, { waitUntil: 'load' });
    return { page, board, hashes, errors, size: {width, height}, context, probe,
      async ready(anchor) {
        await page.locator(anchor).first().waitFor({state:'visible',timeout:30000});
        await page.evaluate(async () => {
          await Promise.all([document.fonts.load('500 13px Geist'),document.fonts.load('400 12px "Geist Mono"')]);
          await document.fonts.ready;
          await Promise.all([...document.images].filter(image => image.currentSrc).map(image => image.decode()));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        assert.deepEqual(errors, [], 'Board resources or runtime');
      },
      close: () => context.close() };
  } catch (error) {
    await context.close();
    throw error;
  }
}
