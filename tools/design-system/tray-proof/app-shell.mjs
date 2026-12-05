import { runFullUiShell } from '../../fixtures/home-full-ui-harness.mjs';
import { installReplay } from './fixture-replay.mjs';

export async function withDen(name, steps, size = {width:1440, height:900}) {
  await runFullUiShell(name, async shell => {
    const {page, openShell, homes, waitSite} = shell;
    const replay = await installReplay(page);
    await page.addInitScript(() => localStorage.setItem('home.den.scanFirst.v1','1'));
    await page.setViewportSize(size);
    await page.emulateMedia({reducedMotion:'reduce'});
    page.on('console', m => { if (m.text().startsWith('[den]') || m.type() === 'error' && /ReferenceError|TypeError/.test(m.text())) console.warn(m.text()); });
    page.on('pageerror', e => console.error(e.stack));
    await openShell();
    await homes().getByRole('button',{name:/Victoria/i}).click();
    await waitSite('victoria');
    await page.locator('.apt-home-shell[data-den-design="on"]').waitFor({timeout:30000});
    const tray = page.locator('.ds-den-tray[data-open=true]');
    await tray.getByRole('tab',{name:'Controls'}).click();
    await tray.locator('[data-fixture-id]').first().waitFor();
    await steps({...shell, tray, replay});
  });
}
