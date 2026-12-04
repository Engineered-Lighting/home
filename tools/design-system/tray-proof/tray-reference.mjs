import assert from 'node:assert/strict';
import { openReference } from './authored-board.mjs';
import { geometry } from './compare-plate.mjs';

export const boardSelectors = {
  drawer: '.sf-drawer .ut-dr',
  header: '.sf-drawer .ut-head',
  tabs: '.sf-drawer [role=tablist]',
  activeTab: '.sf-drawer [role=tab][aria-selected=true]',
  close: '.sf-drawer button[aria-label="Close controls"]',
  grabberBand: '.sf-drawer .ut-band',
  place: '.sf-place button[aria-haspopup=menu]',
  menu: '.sf-place [role=menu]',
  menuItem: '.sf-place [role=menu] .nv-mi',
};

export function matchedChecks(live, keys = Object.keys(live)) {
  return keys.map(key => {
    assert.ok(boardSelectors[key] && live[key], 'Missing board or app selector for '+key);
    return {label:key,board:boardSelectors[key],live:live[key],properties:[...geometry,
      'box-sizing','background-color','color','font-size','font-weight','line-height','padding-left',
      'padding-right','border-left-width','border-top-width','border-top-left-radius']};
  });
}

export async function openScene(browser, config, scene) {
  const {width} = config;
  assert.ok([1440,1180,390].includes(width));
  assert.ok(['controls','light','placeMenu'].includes(scene));
  const closedFrame = {1440:'sf1-2',1180:'sf1-3',390:'sf1-4'}[width];
  const board = scene==='placeMenu' ? closedFrame :
    scene==='light' && width===1440 ? 'sf7-2' :
    scene==='controls' && width===390 ? 'sf8-3' :
    scene==='controls' && width===1440 ? 'sf7-1' : closedFrame;
  const reference = await openReference(browser,{...config,board});
  try {
    if(scene==='placeMenu') {
      await reference.ready(boardSelectors.place);
      await reference.page.locator(boardSelectors.place).click();
      await reference.ready(boardSelectors.menuItem);
    } else {
      if(board===closedFrame) {
        if(scene==='light') {
          await reference.ready('.sf-card[aria-label^="Light,"]');
          await reference.page.locator('.sf-card[aria-label^="Light,"]').click();
        } else {
          const trigger=reference.page.getByRole('button',{name:'Controls',exact:true});
          await trigger.click();
        }
      }
      await reference.ready(scene==='light'?'.sf-drawer .ud-row':'.sf-drawer .fr-name');
      await reference.ready(boardSelectors.tabs);
    }
    await reference.page.waitForLoadState('networkidle');
    assert.deepEqual(reference.errors, []);
    return reference;
  } catch (error) { await reference.close(); throw error; }
}
