import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withDen} from './tray-proof/app-shell.mjs';
import {boardSizes,openReference} from './tray-proof/authored-board.mjs';
import {comparePlate} from './tray-proof/compare-plate.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const handoffRoot=process.env.DEN_HANDOFF;
assert.ok(handoffRoot,'Set DEN_HANDOFF to the extracted design handoff');
const outputDir=path.join(root,'docs/design-system/phase-4/visual');
const pos=['x','y','width','height'];
const box=[...pos,'box-sizing','background-color','border-top-width','border-top-color','border-top-left-radius',
  'padding-left','padding-right','backdrop-filter'];
const type=['font-size','font-weight','line-height','letter-spacing','color'];
const check=(label,board,live,properties)=>({label,board,live,properties});
const refCard='.sf-card[aria-label^="Occupancy,"] [role=img]', card='.ds-scan-card[data-role=occupancy]';
const widths=process.argv[2]?[Number(process.argv[2])]:[1440,1180,390];
await withDen('scan-chrome-board-'+widths.join('-'),async ({page,tray,observations})=>{
    observations.set({occupied:true,activity:'reading'});
    await tray.getByRole('button',{name:'Close controls'}).click();
    await tray.waitFor({state:'hidden'});
    const browser=page.context().browser();
    for(const width of widths) {
      const height=boardSizes[width];
      await page.setViewportSize({width,height});
      await page.waitForFunction(width=>document.querySelectorAll('.ds-scan-card').length===(width===390?4:5),width);
      const ref=await openReference(browser,{width,height,board:{1440:'sf1-2',1180:'sf1-3',390:'sf1-4'}[width],
        handoffRoot,fontsDir:path.join(root,'app/src/vendor/fonts')});
      try {
        await ref.ready(refCard);await page.bringToFront();
        await page.getByRole('button',{name:'Occupancy: Occupied'}).waitFor();
        await page.mouse.move(0,0);
        const graph=await comparePlate({reference:ref,livePage:page,outputDir,name:'graph-'+width,
          referenceLabel:'ScanFirst / UiGraph',checks:[
            check('Occupancy card',refCard,card,box),
            check('Role',refCard+' > span:nth-child(2)',card+' .ds-scan-role',type),
            check('Value',refCard+' > span:nth-child(3)',card+' .ds-scan-value',type),
            check('Place corner','.sf-place button[aria-haspopup=menu]','.den-place .ds-den-place-button',pos),
            check('Controls corner','.vm-c button:has-text("Controls")','.ds-den-controls-corner button',pos),
            check('Fixture mode corner','.vm-c [aria-label=Fixtures]','.den-mode .ds-segmented',pos),
            check('View corner','.vm-c button:has-text("View")','.ds-scan-view button',pos),
            ...['Perception','Activity','Light'].map(k=>check(k+' card','.sf-card[aria-label^="'+k+',"]',
              '.ds-scan-card[data-role='+k.toLowerCase()+']',pos))
          ]});
        assert.deepEqual(graph.differences.filter(item=>item.label!=='Role' || !['font-size','letter-spacing'].includes(item.property)),[],
          'Only the owner’s 12 px graph-role type treatment may differ');
        await ref.page.getByRole('button',{name:'View',exact:true}).click();
        await ref.ready('.vm-pop[role=dialog]');
        await page.getByRole('button',{name:'View',exact:true}).click();
        const menu=page.getByRole('dialog',{name:'View',exact:true});await menu.waitFor();
        await page.mouse.move(0,0);
        assert.equal(await menu.getByRole('checkbox').count(),5);
        const viewPlate=await comparePlate({reference:ref,livePage:page,outputDir,name:'view-menu-'+width,
          referenceLabel:'ScanFirst / UiViewMenu',referenceClip:'.vm-pop[role=dialog]',liveClip:'.ds-scan-view-popup',checks:[
            check('View menu','.vm-pop[role=dialog]','.ds-scan-view-popup',box),
            check('Reset','.vm-pop button[aria-keyshortcuts=H]','.ds-scan-command[aria-keyshortcuts=H]',[...pos,...type]),
            check('Turn left','.vm-pop button[aria-label="Turn left"]','.ds-scan-view-popup button[aria-label="Turn left"]',pos),
            check('Inference graph','.vm-pop [role=checkbox]:has-text("Inference graph")',
              '.ds-scan-view-popup [role=checkbox][aria-label="Inference graph"]',[...pos,...type]),
            check('Gestures','.vm-pop button[aria-keyshortcuts="?"]','.ds-scan-command[aria-keyshortcuts="?"]',[...pos,...type])
          ]});
        assert.deepEqual(viewPlate.differences,[],'View menu measured styles and geometry must match the authored frame');
        await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
      } finally {await ref.close();}
    }
  },{width:widths[0],height:boardSizes[widths[0]],scene:true});
