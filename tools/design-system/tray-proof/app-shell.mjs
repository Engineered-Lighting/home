import { runFullUiShell } from '../../fixtures/home-full-ui-harness.mjs';
import { installReplay } from './fixture-replay.mjs';
import { createChatReplay } from './chat-replay.mjs';

export async function withDen(name, steps, size = {width:1440, height:900}) {
  const chatReplay=size.chat?createChatReplay():null;
  await runFullUiShell(name, async shell => {
    const {page, openShell, homes, waitSite} = shell;
    const replay = await installReplay(page, {
      ...(size.scene ? {stream:'/api/den-live/v1/homes/den/stream',body:size.body,coordinatorPlayback:size.coordinatorPlayback} : {}),
      relativeDim:size.relativeDim
    });
    const observations = size.scene ? await (await import('./people-replay.mjs')).installPeopleReplay(page,shell.victoria.revision,replay.runtime.stream) : null;
    const scene = size.scene ? await (await import('./scene-replay.mjs')).installSceneReplay(page,size.scene) : null;
    await size.beforeOpen?.({page,replay,scene});
    await page.addInitScript(() => localStorage.setItem('home.den.scanFirst.v1','1'));
    if(size.coldLooks) {
      await page.addInitScript(()=>localStorage.setItem('apartment3d.modePrewarm','off'));
      // Even a prefetch outside the mode loader must meet the same fault.
      for(const asset of ['apartment.mobile.ply','apartment.ply','apartment.spz'])
        shell.faults.set(shell.assetPath(shell.victoria,asset),'stall');
    }
    await page.setViewportSize({width:size.width,height:size.height});
    await page.emulateMedia({reducedMotion:'reduce'});
    page.on('console', m => { if (m.text().startsWith('[den]') || m.type() === 'error' && /ReferenceError|TypeError/.test(m.text())) console.warn(m.text()); });
    page.on('pageerror', e => console.error(e.stack));
    await openShell();
    if (!(await page.locator('.apt-home-shell[data-den-design="on"]').isVisible()))
      await homes().getByRole('button',{name:/Victoria/i}).click({timeout:45000});
    await waitSite('victoria');
    await page.locator('.apt-home-shell[data-den-design="on"]').waitFor({timeout:30000});
    const tray = page.locator('.ds-den-tray[data-open=true]');
    if (!(await tray.isVisible())) await page.getByRole('button',{name:'Controls',exact:true}).click();
    await tray.getByRole('tab',{name:'Controls'}).click();
    await tray.locator('[data-fixture-id]').first().waitFor();
    await steps({...shell, tray, replay,scene,observations,chatReplay});
  },{chatReplay});
}
