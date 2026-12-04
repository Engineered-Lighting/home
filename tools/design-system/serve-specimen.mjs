import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { serveControls } from './controls-page.mjs';

const root = new URL('../../', import.meta.url);
const routes = new Map([
  ['/', ['tools/design-system/specimen/index.html', 'text/html']],
  ['/specimen.css', ['tools/design-system/specimen/specimen.css', 'text/css']],
  ['/specimen.js', ['tools/design-system/specimen/specimen.js', 'text/javascript']],
  ['/tokens.css', ['app/src/design-system-tokens.css', 'text/css']],
  ['/tokens.json', ['design-system/tokens.json', 'application/json']],
  ['/geist.woff2', ['app/src/vendor/fonts/geist-latin.woff2', 'font/woff2']],
  ['/geist-mono.woff2', ['app/src/vendor/fonts/geist-mono-latin.woff2', 'font/woff2']],
]);

export function serveSpecimen(port = 5181) {
  if (process.env.NODE_ENV === 'production') throw new Error('The foundations specimen is available only in development');
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/controls' || url.pathname.startsWith('/controls/')) {
      if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
      try {
        const resource = await serveControls(url);
        if (!resource) { res.writeHead(404).end(); return; }
        res.writeHead(200, { 'Content-Type': resource.type + '; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : resource.body);
      } catch (error) {
        console.error(error.message);
        res.writeHead(500).end('Unable to read control specimen');
      }
      return;
    }
    const route = routes.get(req.url.split('?')[0]);
    if (!route || !['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(route ? 405 : 404).end();
      return;
    }
    try {
      const bytes = await readFile(new URL(route[0], root));
      res.writeHead(200, { 'Content-Type': route[1], 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (error) {
      console.error(fileURLToPath(new URL(route[0], root)), error.message);
      res.writeHead(500).end('Unable to read specimen asset');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = process.argv[2] === '--port' ? Number(process.argv[3]) : 5181;
  const server = await serveSpecimen(port);
  console.log('Foundations specimen at http://127.0.0.1:' + server.address().port + '/');
}
