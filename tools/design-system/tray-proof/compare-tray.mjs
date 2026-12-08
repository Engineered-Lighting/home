import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withDen} from './app-shell.mjs';
import {openReference,boardSizes} from './authored-board.mjs';
import {openScene,matchedChecks} from './tray-reference.mjs';
import {comparePlate,geometry} from './compare-plate.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const outputDir=path.join(root,'docs/design-system/phase-3/visual');
const handoffRoot=process.env.DEN_HANDOFF;
assert.ok(handoffRoot,'Set DEN_HANDOFF to the returned, extracted design folder');
const properties=['width','height','color','background-color','font-family','font-size','font-weight','line-height','letter-spacing',
  'padding-top','padding-bottom','padding-left','padding-right','border-top-width','border-top-color','border-radius'];
const sizeChecks=(label,board,live,props=properties)=>({label,board,live,properties:props});
const drawer='.ds-den-tray[data-open=true]';
const fixture='[data-fixture-id="victoria-den-mount-01"]';
const boardRow=':nth-match(.sf-list .fr-row,1)';
const boardCamera='.sf-drawer button[aria-label^="Den camera"]';
const snapshots = [];
await mkdir(outputDir,{recursive:true});
for(const width of (process.argv[2]?[Number(process.argv[2])]:[1440,1180,390])) {
  const height=boardSizes[width], phone=width===390;
  await withDen('den-board-gate-'+width, async ({page,tray,replay})=>{
    const browser=page.context().browser();
    if(phone) {
      const cdp=await page.context().newCDPSession(page);
      await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
    }
    const config={width,height,handoffRoot,fontsDir:path.join(root,'app/src/vendor/fonts')};
    const rules=[];
    async function rule(name,selector,property,expected) {
      const actual=await page.locator(selector).evaluate((el,key)=>{
        const rect=el.getBoundingClientRect();
        return ['x','y','width','height'].includes(key)?rect[key]:getComputedStyle(el).getPropertyValue(key).trim();
      },property);
      rules.push({name,selector,property,expected,actual,pass:actual===expected});
    }
    async function compare(ref,kind,checks,refClip,liveClip,samples=[]) {
      await page.evaluate(()=>document.fonts.ready);
      const report=await comparePlate({reference:ref,livePage:page,outputDir,name:kind+'-'+width,
        referenceClip:refClip,liveClip,checks,samples,liveLabel:'Home · '+width+' px · synthetic Victoria'});
      snapshots.push({width,component:kind,differences:report.differences.length,changedPixels:report.pixels.changedPixels});
    }
    const controls=await openScene(browser,config,'controls');
    try {
      // The complete viewport is preserved here so the drawer is judged in its real screen position.
      await compare(controls,'tray',matchedChecks({drawer,header:drawer+' [data-den-header]',
        tabs:drawer+' [role=tablist]',activeTab:drawer+' [role=tab][aria-selected=true]',close:drawer+' button[aria-label="Close controls"]',
        ...(phone?{grabberBand:drawer+' .ds-den-grab'}:{})}),null,null,[{label:'panel edge',x:phone?195:width-(width===1440?380:340),y:phone?363:101}]);
      for(const [key,value] of Object.entries({width:phone?390:width===1440?380:340,height:phone?481:height,
        x:phone?0:width===1440?1060:840,y:phone?363:0})) await rule('Tray 3.1 and 6.3',drawer,key,value);
      await rule('D47 scrolling foot',drawer+' [role=tabpanel]:visible > [data-den-panel-body]','padding-bottom','24px');
      await rule('D48 fixture inset',fixture,'padding-left',phone?'16px':'15px');
      if(phone) {
        await rule('D50 grabber band',drawer+' .ds-den-grab','height',20);
        await rule('D50 grabber ink',drawer+' .ds-den-grab span','background-color','rgba(255, 255, 255, 0.45)');
      }
      await compare(controls,'fixture-row',[sizeChecks('fixture row',boardRow,fixture),sizeChecks('socket name',
        ':nth-match(.sf-list .fr-name,1)',fixture+' .ds-den-fixture-name'),
        sizeChecks('power switch',':nth-match(.sf-list [role=switch],1)',fixture+' [role=switch]')],
        boardRow,fixture,[{label:'row surface',x:3,y:3}]);
      const liveCamera=':nth-match('+drawer+' button:visible:has-text("Den camera"),1)';
      const type=['font-family','font-size','font-weight','line-height','letter-spacing','color'];
      await compare(controls,'rows',[sizeChecks('Camera link',boardCamera,liveCamera),
        sizeChecks('Camera label',boardCamera+' .hb-rt',liveCamera+' .ds-button-words > span:first-child',type),
        sizeChecks('Camera metadata',boardCamera+' .hb-rm',liveCamera+' .ds-button-meta',type)],boardCamera,liveCamera,
        [{label:'row edge',x:4,y:0}]);
    } finally {await controls.close();}
    await page.locator('.ds-scan-card[data-role="light"]').click();
    const refLight=await openScene(browser,config,'light');
    const liveDetail='.ds-den-detail[data-page=light]';
    try {
      await compare(refLight,'detail',[sizeChecks('heading container','.sf-drawer .ud-head',liveDetail+' .ds-den-detail-head'),
        sizeChecks('eyebrow','.sf-drawer .ud-role',liveDetail+' .ds-den-eyebrow > span'),
        sizeChecks('title','.sf-drawer .ud-ti',liveDetail+' h2'),
        sizeChecks('Why link',':nth-match(.sf-drawer .ud-row,1)',liveDetail+' button:has-text("Why")')],
        '.sf-drawer .ut-dr',drawer,[{label:'drawer background',x:3,y:4}]);
      await rule('D44 one host Back row',drawer+' .ds-den-back','height',phone?44:40);
      await rule('D48 detail inset',liveDetail+' .ds-den-detail-head','padding-left',phone?'16px':'15px');
    } finally {await refLight.close();}
    await tray.getByRole('button',{name:/^Controls.*back|^Back|back to Controls/i}).first().click();

    await tray.getByRole('button',{name:/04 Rear left, details/i}).click();
    await tray.getByRole('button',{name:'Copy Entity',exact:true}).waitFor();
    const inner=phone?390:width===1440?379:339;
    const device=await openReference(browser,{...config,board:'UiDeviceBlocks',probe:{width:inner,props:{
      block:'device', layout:phone?'phone':width===1180?'narrow':'desktop','socket-id':'04','socket-name':'Rear left',
      'inset-start':phone?'16':'15',entities:'light.den_rear_left'}}});
    const liveDevice='.ds-den-detail[data-page=fixture] .ds-den-device-block[aria-label=Device]';
    try {
      await device.ready('.db-kvr');
      await compare(device,'device-blocks',[sizeChecks('device region','.db-blk',liveDevice),
        sizeChecks('facts list','.db-kv',liveDevice+' dl'),
        sizeChecks('entity label','.db-kvr dt:has-text("Entity")',liveDevice+' dt:has-text("Entity")'),
        sizeChecks('entity value',':nth-match(.db-v:has-text("light.den_rear_left"),1)',liveDevice+' dd:has-text("light.den_rear_left")')],
        '.db-blk',liveDevice);
    } finally {await device.close();}
    await tray.getByRole('button',{name:'Close controls'}).click();
    const place=page.locator('.ds-den-place-button');
    await place.click();
    const menu=await openScene(browser,config,'placeMenu');
    try {
      await compare(menu,'navigation',matchedChecks({place:'.ds-den-place-button',menu:'.ds-den-menu',
        menuItem:'.ds-den-menu [role=menuitemradio]:has-text("Victoria")'}),'.nv-one-menu','.ds-den-menu',
        [{label:'menu surface',x:6,y:8}]);
    } finally {await menu.close();}
    await page.keyboard.press('Escape');
    await page.locator('.ds-den-controls-corner button').click();
    replay.setOffline(true);
    const notice=page.locator('.ds-den-notice');
    await notice.waitFor({timeout:14000});
    const refNotice=await openReference(browser,{...config,board:'UiNotice',probe:{width:inner,props:{
      part:'notice',tone:'wrong',glyph:'offline',text:'Can’t reach Victoria',action:'Try again'}}});
    try {
      await refNotice.ready('.un-nl button');
      await compare(refNotice,'notices',[sizeChecks('offline words','.un-nl-t','.ds-den-notice-text',
          ['color','font-size','font-weight','line-height','letter-spacing']),
        sizeChecks('offline glyph','.un-nl-g > svg','.ds-den-notice [data-icon=offline]',['width','height','color']),
        sizeChecks('retry','.un-nl button','.ds-den-notice button',['font-size','font-weight','line-height','color'])],
        '.un-nl','.ds-den-notice');
      await rule('D57 notice slot','.ds-den-notice','height',41);
    } finally {await refNotice.close();}
    await writeFile(path.join(outputDir,'rules-'+width+'.json'),JSON.stringify(rules,null,2)+'\n');
    assert.deepEqual(rules.filter(rule=>!rule.pass),[], 'Owner geometry at '+width+'px');
    console.log('Completed seven production comparisons',width);
  },{width,height});
}
console.log(JSON.stringify(snapshots));
