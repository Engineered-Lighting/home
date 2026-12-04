// Base UI route proof: app/src/vendor/base-ui-1.9.0/base-ui.min.js on Home's
// React 18.3.1 UMD globals, with no bundler at runtime. Drives
// tools/vendor-base-ui/spike.html with real pointer and keyboard input. Only
// the repo files the page names are served; every other request is aborted.
// Not wired into the den UI: this proves the route only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'http://base-ui-spike.localhost';
const PAGE = '/tools/vendor-base-ui/spike.html';
const BUNDLE = 'app/src/vendor/base-ui-1.9.0/base-ui.min.js';
const BUNDLE_SHA256 = 'b4289c286b35f50609607137d8c85290570afed936af9365137fb47f2cef63e8';
const REACT = 'app/src/vendor/react-18.3.1/react.production.min.js';
const REACT_DOM = 'app/src/vendor/react-18.3.1/react-dom.production.min.js';
const SERVED = new Set([PAGE, '/' + REACT, '/' + REACT_DOM, '/app/src/home-overlay.js', '/' + BUNDLE,
  '/app/src/vendor/babel-7.29.0/babel.min.js']);
const read = name => fs.readFileSync(path.join(ROOT, name));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const EXPORTS = ['version', 'Slider', 'Switch', 'Toggle', 'ToggleGroup', 'Tabs', 'Toolbar', 'ScrollArea', 'Drawer', 'Popover', 'Menu', 'Tooltip', 'Toast', 'Button', 'Checkbox', 'Select', 'Field'];

test('vendored Base UI runs on Home React 18 UMD: slider commits once, non-modal tray, focus and Escape', { timeout: 120000 }, async () => {
  const run = path.join(ROOT, '.tmp/base-ui-vendor-browser', 'run-' + Date.now());
  fs.mkdirSync(run, { recursive: true });
  const receipt = {
    schema: 'home-base-ui-vendor-browser-1', bundle: BUNDLE, bundle_sha256: hash(read(BUNDLE)),
    react: '18.3.1', den_ui_wired: false, checks: [], observations: {}, requests: [], blocked_requests: [],
    websocket_attempts: [], errors: [], console_errors: [],
  };
  let browser;
  try {
    const installed = fs.existsSync(chromium.executablePath());
    browser = await chromium.launch({ headless: true,
      args: ['--disable-background-networking', '--renderer-process-limit=2', '--js-flags=--max-old-space-size=512'],
      ...(!installed && process.platform === 'win32' ? { channel: 'msedge' } : {}) });
    const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === ORIGIN && SERVED.has(url.pathname)) {
        receipt.requests.push(url.pathname);
        return route.fulfill({ body: read(url.pathname.slice(1)),
          contentType: url.pathname.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' });
      }
      receipt.blocked_requests.push(url.href);
      return route.abort();
    });
    await context.routeWebSocket('**/*', socket => { receipt.websocket_attempts.push(socket.url()); socket.close(); });
    const check = async (name, callback) => { await callback(); receipt.checks.push(name); };

    await check('the IIFE adds exactly one global, BaseUI, and fails clearly without React', async () => {
      assert.equal(receipt.bundle_sha256, BUNDLE_SHA256);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setContent('<!doctype html><title>globals</title>');
      await page.addScriptTag({ content: read(BUNDLE).toString('utf8') }).catch(() => {});
      assert.ok(errors.some(message => message.includes('load vendor/react-18.3.1/react.production.min.js before base-ui.min.js')), errors.join('\n'));
      assert.equal(await page.evaluate(() => typeof window.BaseUI), 'undefined');
      await page.setContent('<!doctype html><title>globals</title>');
      for (const name of [REACT, REACT_DOM]) await page.addScriptTag({ content: read(name).toString('utf8') });
      const before = await page.evaluate(() => Object.getOwnPropertyNames(window));
      await page.addScriptTag({ content: read(BUNDLE).toString('utf8') });
      const added = await page.evaluate(names => Object.getOwnPropertyNames(window).filter(name => !names.includes(name)), before);
      assert.deepEqual(added, ['BaseUI']);
      assert.deepEqual(await page.evaluate(() => [Object.isFrozen(window.BaseUI), Object.keys(window.BaseUI)]), [true, EXPORTS]);
      await page.close();
    });

    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => receipt.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') receipt.console_errors.push(message.text()); });
    await page.goto(ORIGIN + PAGE);
    await page.waitForSelector('#tray-trigger');
    const events = name => page.evaluate(n => window.__baseUiSpike.events.filter(event => event.name === n), name);
    const clearEvents = () => page.evaluate(() => { window.__baseUiSpike.events.length = 0; });
    const active = () => page.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.tagName));
    const activeInside = selector => page.evaluate(s => !!document.querySelector(s)?.contains(document.activeElement), selector);
    const isOpen = selector => page.evaluate(s => { const node = document.querySelector(s); return !!node && !node.hasAttribute('data-closed') && !node.hidden; }, selector);
    const waitClosed = selector => page.waitForFunction(s => { const node = document.querySelector(s); return !node || node.hasAttribute('data-closed') || node.hidden; }, selector);
    const topLayer = () => page.evaluate(() => window.HomeOverlay.topKey());

    await check('the page runs window.BaseUI 1.9.0 on React 18.3.1 and forwards refs', async () => {
      assert.deepEqual(await page.evaluate(() => [window.BaseUI.version, React.version]), ['1.9.0', '18.3.1']);
      assert.equal(await page.evaluate(() => window.__baseUiSpike.refs.sliderThumb), 'DIV');
    });

    await check('a slider drag fires onValueChange on every move and onValueCommitted once, on release', async () => {
      await clearEvents();
      const thumb = await page.getByTestId('slider-thumb').boundingBox();
      const x = thumb.x + thumb.width / 2, y = thumb.y + thumb.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let step = 1; step <= 12; step++) await page.mouse.move(x + step * 12, y);
      const midDrag = { changes: await events('slider-change'), commits: await events('slider-commit') };
      assert.ok(midDrag.changes.length >= 5, 'several changes while dragging: ' + midDrag.changes.length);
      assert.equal(midDrag.commits.length, 0, 'nothing commits before release');
      await page.mouse.up();
      const commits = await events('slider-commit'), changes = await events('slider-change');
      assert.equal(commits.length, 1, 'exactly one commit on release');
      assert.equal(commits[0].reason, 'drag');
      assert.equal(commits[0].value, changes.at(-1).value, 'the commit carries the last value');
      receipt.observations.slider_drag = { changes: changes.length, commits: commits.length, committed: commits[0].value };
    });

    await check('a track press commits once, and each arrow key commits once', async () => {
      await clearEvents();
      const control = await page.getByTestId('slider-control').boundingBox();
      await page.mouse.click(control.x + control.width * 0.8, control.y + control.height / 2);
      assert.deepEqual((await events('slider-commit')).map(event => event.reason), ['track-press']);
      await clearEvents();
      await page.getByRole('slider', { name: 'Level' }).focus();
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      assert.deepEqual((await events('slider-commit')).map(event => event.reason), ['keyboard', 'keyboard']);
    });

    const scrollLock = () => page.evaluate(() => [getComputedStyle(document.documentElement).overflow, getComputedStyle(document.body).overflow]);
    // What a modal would change on the page; a non-modal tray must leave it as
    // it was. Base UI's own focus guards (invisible aria-hidden tab stops it
    // puts beside the trigger to route Tab to and from the portal) are not page
    // content, so they are counted apart.
    const pageBlockers = () => page.evaluate(() => ({
      inert: document.querySelectorAll('[inert]').length,
      ariaHiddenInRoot: document.querySelectorAll('#root[aria-hidden="true"], #root [aria-hidden="true"]:not([data-base-ui-focus-guard])').length,
    }));
    const baselineScroll = await scrollLock(), baselineBlockers = await pageBlockers();

    await check('the non-modal tray opens from the keyboard and moves focus into itself', async () => {
      await clearEvents();
      await page.locator('#tray-trigger').focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('#tray-popup');
      await page.waitForFunction(() => document.querySelector('#tray-popup')?.contains(document.activeElement));
      assert.equal(await isOpen('#tray-popup'), true);
      assert.equal(await page.evaluate(() => window.__baseUiSpike.refs.trayPopup), 'DIV');
      assert.equal(await topLayer(), 'tray-escape', 'the open tray holds the Escape layer');
      receipt.observations.tray_initial_focus = await active();
    });

    await check('while open, the rest of the page stays usable: no inert, no aria-hidden, no scroll lock', async () => {
      assert.deepEqual(await pageBlockers(), baselineBlockers);
      assert.equal(await page.evaluate(() => !!document.getElementById('outside').closest('[inert], [aria-hidden="true"]')), false);
      assert.deepEqual(await scrollLock(), baselineScroll);
      // Base UI tags the page's existing elements with data-base-ui-inert, a
      // bookkeeping marker only (no inert, no aria-hidden): its outside-press
      // logic uses it to tell them from elements injected later.
      receipt.observations.non_modal_marker_elements = await page.evaluate(() => document.querySelectorAll('[data-base-ui-inert]').length);
      receipt.observations.focus_guards_beside_trigger = await page.evaluate(() => document.querySelectorAll('#root [data-base-ui-focus-guard]').length);
      await page.locator('#outside').click();
      assert.equal(await active(), 'outside', 'an outside control takes focus');
      assert.equal(await isOpen('#tray-popup'), true, 'an outside press does not close it');
    });

    await check('focus is not trapped: Tab from the last control leaves the tray, which stays open', async () => {
      await page.locator('#tray-close').focus();
      await page.keyboard.press('Tab');
      assert.equal(await activeInside('#tray-popup'), false);
      assert.equal(await isOpen('#tray-popup'), true);
      receipt.observations.tab_out_of_tray_lands_on = await active();
    });

    await check('Escape inside the tray closes it and returns focus to its trigger', async () => {
      await page.locator('#tray-inside').focus();
      await page.keyboard.press('Escape');
      await waitClosed('#tray-popup');
      await page.waitForFunction(() => document.activeElement?.id === 'tray-trigger');
      assert.deepEqual((await events('tray-open-change')).map(event => [event.open, event.reason]).at(-1), [false, 'escape-key']);
      assert.equal(await topLayer(), null, 'the Escape layer went with it');
    });

    await check('a pointer-opened tray closes from its Close button', async () => {
      await page.locator('#tray-trigger').click();
      await page.waitForSelector('#tray-popup');
      await page.locator('#tray-close').click();
      await page.waitForFunction(() => !document.getElementById('tray-popup'));
      receipt.observations.focus_after_pointer_close = await active();
    });

    await check('without HomeOverlay registration, Home\'s capture-phase manager takes Escape from an open Base UI tray', async () => {
      await clearEvents();
      await page.locator('#home-panel-toggle').click();
      await page.waitForFunction(() => window.HomeOverlay.topKey() === 'home-panel');
      await page.locator('#bare-trigger').focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('#bare-popup')?.contains(document.activeElement));
      await page.keyboard.press('Escape');
      assert.equal((await events('home-panel-escape')).length, 1, 'the Home panel underneath got the press');
      assert.equal(await page.locator('#home-panel').count(), 0);
      assert.equal(await isOpen('#bare-popup'), true, 'the Base UI tray on top never saw it');
      await page.keyboard.press('Escape');
      await waitClosed('#bare-popup');
    });

    await check('registered as a passive pass-through HomeOverlay layer, one Escape closes only the tray', async () => {
      await clearEvents();
      await page.locator('#home-panel-toggle').click();
      await page.waitForFunction(() => window.HomeOverlay.topKey() === 'home-panel');
      await page.locator('#tray-trigger').focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.HomeOverlay.topKey() === 'tray-escape'
        && document.querySelector('#tray-popup')?.contains(document.activeElement));
      await page.keyboard.press('Escape');
      await waitClosed('#tray-popup');
      await page.waitForFunction(() => document.activeElement?.id === 'tray-trigger');
      assert.equal((await events('home-panel-escape')).length, 0);
      assert.equal(await page.locator('#home-panel').count(), 1, 'the Home panel stays open');
      assert.equal(await topLayer(), 'home-panel');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#home-panel').count(), 0, 'the next Escape reaches the Home panel');
    });

    await check('portals: isolation on #root keeps its z-indexes under Base UI popups; body-level Home overlays still win', async () => {
      await page.locator('#tray-trigger').click();
      await page.waitForSelector('#tray-popup');
      const hit = (x, y) => page.evaluate(([px, py]) => {
        const node = document.elementFromPoint(px, py);
        return node && (node.closest('#tray-popup') ? 'tray' : node.closest('#root-overlay') ? 'root-overlay' : node.closest('#body-overlay') ? 'body-overlay' : node.id || node.tagName);
      }, [x, y]);
      const overlapRoot = [1000 - 100, 700 - 20], overlapBody = [1000 - 60, 60];
      assert.equal(await hit(...overlapRoot), 'tray', 'tray above a z-index 2147483647 layer inside isolated #root');
      await page.evaluate(() => { document.getElementById('root').style.isolation = 'auto'; });
      assert.equal(await hit(...overlapRoot), 'root-overlay', 'without isolation the #root layer covers the tray');
      await page.evaluate(() => { document.getElementById('root').style.isolation = ''; });
      await page.locator('#body-overlay-toggle').check();
      assert.equal(await hit(...overlapBody), 'body-overlay', 'a body-level z-index 1100 overlay covers the tray');
      await page.locator('#body-overlay-toggle').uncheck();
      await page.locator('#tray-close').click();
      await waitClosed('#tray-popup');
    });

    await check('Switch, Toggle Group and Tabs respond to presses', async () => {
      await clearEvents();
      // Switch.Root puts its id on its hidden checkbox (for <label for>); the
      // control people press is the role=switch element.
      const control = page.getByRole('switch');
      await control.click();
      assert.deepEqual((await events('switch')).map(event => event.checked), [true]);
      assert.equal(await control.getAttribute('aria-checked'), 'true');
      await page.locator('#toggle-b').click();
      assert.deepEqual((await events('toggle-group')).map(event => event.value), [['b']]);
      assert.equal(await page.locator('#toggle-b').getAttribute('aria-pressed'), 'true');
      await page.locator('#tab-two').click();
      assert.deepEqual((await events('tabs')).map(event => event.value), ['two']);
      // The outgoing panel may finish an exit transition before it goes.
      await page.waitForFunction(() => {
        const one = document.getElementById('panel-one'), two = document.getElementById('panel-two');
        return (!one || one.hidden) && !!two && !two.hidden;
      });
      receipt.observations.inactive_tab_panel = await page.evaluate(() => document.getElementById('panel-one') ? 'hidden' : 'unmounted');
    });

    await check('Popover opens, then Escape closes it and returns focus to its trigger', async () => {
      await page.locator('#popover-trigger').click();
      await page.waitForSelector('#popover-popup');
      await page.waitForFunction(() => document.querySelector('#popover-popup')?.contains(document.activeElement));
      await page.keyboard.press('Escape');
      await waitClosed('#popover-popup');
      await page.waitForFunction(() => document.activeElement?.id === 'popover-trigger');
    });

    await check('Menu opens from the keyboard on Home\'s own element, arrows move, Enter picks, Escape closes, focus returns', async () => {
      await clearEvents();
      assert.equal(await page.locator('#menu-trigger').getAttribute('data-home-element'), 'yes');
      await page.locator('#menu-trigger').focus();
      await page.keyboard.press('ArrowDown');
      await page.waitForSelector('#menu-popup');
      await page.waitForFunction(() => document.activeElement?.id === 'menu-first');
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(() => document.activeElement?.id === 'menu-second');
      await page.keyboard.press('Enter');
      await waitClosed('#menu-popup');
      assert.deepEqual((await events('menu-item')).map(event => event.item), ['second']);
      await page.waitForFunction(() => document.activeElement?.id === 'menu-trigger');
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(() => document.activeElement?.id === 'menu-first');
      await page.keyboard.press('Escape');
      await waitClosed('#menu-popup');
      await page.waitForFunction(() => document.activeElement?.id === 'menu-trigger');
      assert.deepEqual((await events('menu')).map(event => [event.open, event.reason]).at(-1), [false, 'escape-key']);
    });

    await check('Tooltip opens on hover and Escape closes it', async () => {
      await page.locator('#tooltip-trigger').hover();
      await page.waitForSelector('#tooltip-popup');
      await page.keyboard.press('Escape');
      await waitClosed('#tooltip-popup');
      await page.mouse.move(0, 0);
    });

    await check('Toast renders through the toast manager', async () => {
      await page.locator('#toast-add').click();
      await page.getByTestId('toast').filter({ hasText: 'Saved' }).waitFor();
    });

    await check('no page errors, console errors, foreign requests or sockets', async () => {
      assert.deepEqual(receipt.errors, []);
      assert.deepEqual(receipt.console_errors, []);
      assert.deepEqual(receipt.blocked_requests, []);
      assert.deepEqual(receipt.websocket_attempts, []);
    });
    receipt.observations.events_seen = await page.evaluate(() => [...window.__baseUiSpike.seen].sort());
    receipt.passed = true;
  } finally {
    await browser?.close();
    fs.writeFileSync(path.join(run, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
    console.log(JSON.stringify({ receipt: path.join(run, 'receipt.json'), passed: !!receipt.passed, checks: receipt.checks.length }));
  }
});
