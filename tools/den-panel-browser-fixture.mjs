import { fileURLToPath } from 'node:url';

/** Serve the coordinator's real browser module graph without a gateway or lighting connection. */
export async function openPanelFixture(page) {
    const assets = new Set(['home-den-coordinator-panel.mjs', 'home-den-light-decision.mjs', 'home-den-fixture-effects.mjs', 'home-den-hue-map.mjs', 'home-den-reading-map.mjs', 'home-den-sofa-brightness.mjs', 'home-den-scene-policy.mjs', 'home-den-installed-control.mjs', 'home-tokens.css']);
    await page.route('http://localhost/**', route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ body: '<!doctype html><html lang="en"><head><link rel="stylesheet" href="/home-tokens.css"></head><body></body></html>',
            contentType: 'text/html', headers: { 'Content-Security-Policy': "frame-ancestors 'none'" } });
        const name = path.slice(1);
        if (!assets.has(name)) return route.abort();
        return route.fulfill({ path: fileURLToPath(new URL('../app/src/' + name, import.meta.url)),
            contentType: name.endsWith('.mjs') ? 'text/javascript' : 'text/css' });
    });
    await page.goto('http://localhost/');
}
