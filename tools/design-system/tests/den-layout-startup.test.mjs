import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFullUiShell } from '../../fixtures/home-full-ui-harness.mjs';
import { installReplay } from '../tray-proof/fixture-replay.mjs';

const key = 'home.den.scanFirst.v1';
const settingsFile = fileURLToPath(new URL('../../../app/src/den-layout.html', import.meta.url));

for (const [width, height, band] of [[1440, 900, 'desktop'], [390, 844, 'phone']]) {
  test('Victoria Den starts scan-first and retains the owner\'s opt-out at ' + width, async () => {
    await runFullUiShell('den-layout-startup-' + width, async ({ page, origin, waitSite, tab, selectedHome, checks }) => {
      const replay = await installReplay(page);
      const stored = () => page.evaluate(key => localStorage.getItem(key), key);
      const settings = origin + '/den-layout.html';
      // The full-shell fixture serves only its index HTML. Add the actual settings
      // document at its production URL so the owner can use the real checkbox.
      await page.route(settings, route => {
        assert.equal(route.request().method(), 'GET');
        return route.fulfill({ path: settingsFile, contentType: 'text/html' });
      });
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(settings);
      const checkbox = page.getByRole('checkbox', { name: 'Use the scan-first Den layout' });
      assert.equal(await stored(), null);
      assert.equal(await checkbox.isChecked(), true);
      // Reopen the owner's home on a fresh profile, with no layout preference or query.
      await page.evaluate(() => localStorage.setItem('apartment3d.site', 'victoria'));
      const home = page.getByRole('link', { name: 'Return to Home' });
      const returnToVictoria = async () => {
        await home.click();
        // Just as in openShell(), allow a cold JSX boot before starting the room readiness check.
        const startupTimeout = process.platform === 'win32' && process.env.M2_SWIFTSHADER === '1' ? 90000 : 45000;
        await page.locator('.apt-home-shell[data-home-layout="unified"]').waitFor({ timeout: startupTimeout });
        try { await waitSite('victoria'); } catch (error) {
          console.error('Den startup at readiness failure', await page.evaluate(() => ({ url: location.href,
            storedSite: localStorage.getItem('apartment3d.site'), site: window.__HOME_APARTMENT_SITE_API?.readback(),
            engine: window.__APT_ENGINE?.siteId, shown: document.body.innerText.slice(0,450) })));
          throw error;
        }
      };
      await returnToVictoria();
      const scan = page.locator('.apt-home-shell[data-den-design="on"]');
      await scan.waitFor();
      assert.equal(page.url(), origin + '/');
      assert.equal(await stored(), null);
      const tray = page.getByRole('dialog', { name: 'Controls', exact: true });
      if (!(await tray.isVisible())) await page.getByRole('button', { name: 'Controls', exact: true }).click();
      await tray.locator('[data-fixture-id]').first().waitFor();
      assert.equal(await tray.getAttribute('data-band'), band);
      assert.equal(await tray.getByRole('slider', { name: 'Sheet height' }).count(), band === 'phone' ? 1 : 0);
      checks.push({ stage: 'fresh_den_layout', width, height, band, stored: await stored() });

      await tray.getByRole('button', { name: 'Close controls' }).click();
      await page.getByRole('button', { name: 'Victoria Den', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Den layout', exact: true }).click();
      await checkbox.uncheck();
      await page.getByRole('status').filter({ hasText: 'Layout saved.' }).waitFor();
      assert.equal(await stored(), '0');
      await returnToVictoria();
      assert.equal(page.url(), origin + '/');
      assert.equal(await selectedHome(), 'Victoria');
      await tab('Controls');
      await page.getByRole('button', { name: 'All off', exact: true }).waitFor();
      assert.equal(await scan.count(), 0);
      assert.equal(await page.locator('.ds-den-tray').count(), 0);
      assert.equal(await stored(), '0');
      assert.deepEqual(replay.commands, []);
      checks.push({ stage: 'persisted_legacy_layout', width, height, stored: await stored() });
    });
  });
}
