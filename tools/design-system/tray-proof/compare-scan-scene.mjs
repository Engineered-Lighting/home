import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withDen} from './app-shell.mjs';
import {openReference,boardSizes} from './authored-board.mjs';
import {comparePlate} from './compare-plate.mjs';
import {sceneSelectors} from './scene-replay.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const outputDir=path.join(root,'docs/design-system/phase-4/visual');
const handoffRoot=process.env.DEN_HANDOFF;
assert.ok(handoffRoot,'DEN_HANDOFF is the extracted returned handoff');
for(const width of process.argv[2]?[Number(process.argv[2])]:[1440,1180,390]) {
  const height=boardSizes[width], phone=width===390;
  await withDen('scan-scene-plates-'+width,async({page,tray})=>{
    await tray.getByRole('button',{name:'Close controls'}).click();
    async function compare(part,scene,wideFrame,phoneFrame,boardSelector,liveSelector) {
      const config={width,height,handoffRoot,fontsDir:path.join(root,'app/src/vendor/fonts')};
      const name=width===1440?wideFrame:phone && phoneFrame ? phoneFrame:null;
      const ref=await openReference(page.context().browser(),name?{...config,board:name}:{...config,board:'ScanFirst',
        probe:{width,props:{scene,device:phone?'phone':'desktop',size:phone?'phone':'narrow',animate:'false'}}});
      try {
        await ref.ready(boardSelector);
        await page.locator(liveSelector).waitFor({state:'visible'});
        await comparePlate({reference:ref,livePage:page,outputDir,name:part+'-'+width,
          checks:[{label:part+' target',board:boardSelector,live:liveSelector,
            properties:['width','height','x','y','border-radius','background-color','visibility']}],
          liveLabel:'Home · authored 4 m room, '+width+' px'});
      } finally {await ref.close();}
    }
    const pro=page.locator(sceneSelectors.pro);
    await pro.focus();await page.keyboard.press('Enter');
    await pro.locator('small').filter({hasText:'Illustrative pulse'}).waitFor();
    await compare('scan-sensing','radar-pro','sf5-3',null,'[data-sf-device="pro"]',sceneSelectors.pro);
    await page.keyboard.press('Escape');
    await page.locator(sceneSelectors.lens).focus();
    await compare('scan-camera','oak-hover','sf6-1',null,'[data-sf-device="oak"]',sceneSelectors.lens);
    await page.locator('.den-mode [data-value="virtual"]').click();
    const spot='[data-scan-id="victoria-den-mount-03-virtual-fixture"] [data-den-scan-device]';
    const actual=page.locator(spot);
    await actual.waitFor({state:'visible'});await actual.focus();
    await compare('scan-aim','virtual','sf3-1',null,'[data-sf-device="03"]',spot);
  },{width,height,scene:true});
}
