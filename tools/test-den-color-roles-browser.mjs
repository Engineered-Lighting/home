import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

test('the Den uses its colour roles in both themes, and other homes keep their badge colours', async () => {
    const browser = await chromium.launch({ channel: 'chromium', headless: true });
    try {
        const context = await browser.newContext({ offline: true });
        const page = await context.newPage();
        await page.setContent(`
          <main class="apt-home-shell" data-den-workspace="1">
            <div class="apt-home-stage">
              <div class="home-den-pipeline-card" data-node="coordinator" data-state="live"><span class="home-den-pipeline-value"></span></div>
              <div class="home-den-pipeline-simulation"><span></span></div>
            </div>
            <span class="apt-ui-badge" data-state="stale"></span>
            <span class="apt-ui-badge" data-state="held"></span>
            <button class="home-den-live-coordinator-button" data-den-coordinator-stop></button>
            <div data-victoria-virtual-fixtures><i class="apt-ui-lamp is-on"></i></div>
            <div class="apt-dock-frame is-stale"></div>
          </main>
          <section class="apt-home-shell"><span class="apt-ui-badge" data-state="saved"></span></section>
        `);
        await page.addStyleTag({ path: fileURLToPath(new URL('../app/src/home-tokens.css', import.meta.url)) });
        for (const theme of ['dark', 'light']) {
            const comparisons = await page.evaluate(themeName => {
                document.documentElement.dataset.theme = themeName;
                const compare = (selector, property, token) => {
                    const el = document.querySelector(selector);
                    const reference = document.createElement('i');
                    reference.style.color = `var(${token})`;
                    el.parentElement.append(reference);
                    const row = { actual: getComputedStyle(el)[property], expected: getComputedStyle(reference).color };
                    reference.remove();
                    return row;
                };
                return {
                    light: compare('.home-den-pipeline-value', 'color', '--apt-warm'),
                    branch: compare('.home-den-pipeline-simulation span', 'color', '--hg-ice'),
                    simulation: compare('.apt-ui-lamp', 'backgroundColor', '--hg-ice'),
                    manual: compare('[data-state="held"]', 'color', '--apt-attn'),
                    stop: compare('[data-den-coordinator-stop]', 'color', '--apt-blocked'),
                    stale: compare('[data-state="stale"]', 'color', '--hg-fg-2'),
                    frame: compare('.apt-dock-frame', 'borderTopColor', '--hg-fg-3'),
                    otherHome: compare('[data-state="saved"]', 'color', '--apt-ok'),
                };
            }, theme);
            for (const [role, colours] of Object.entries(comparisons)) {
                assert.equal(colours.actual, colours.expected, `${theme} · ${role}`);
            }
        }
    } finally { await browser.close(); }
});
