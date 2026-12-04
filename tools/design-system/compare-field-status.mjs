
import {boardComparison} from './proof-helpers.mjs';

const checks = [];
function compare(label,boardSelector,specimenSelector,properties,extra={}) {
  for (const property of properties.split(' ')) checks.push({label,boardSelector,specimenSelector,property,...extra});
}
const sizes = query => ({desktop:'.tf-comp:not(.tf-p) '+query,phone:'.tf-comp.tf-p '+query});
const sample = (name,part) => '[data-case="'+name+'"] '+part;
const text = (name,cls='box') => sample(name,'.ds-field-'+cls);
compare('Composer',sizes('.tf-box'),text('Rest'),'height padding-top padding-left column-gap background-color border-top-width border-top-color border-top-left-radius background-clip transition-duration');
compare('Draft',sizes('.tf-in'),text('Rest','area'),'height padding-left padding-top color font-size font-weight line-height letter-spacing caret-color transition-duration transition-timing-function');
compare('Placeholder',sizes('.tf-in'),text('Rest','area'),'color',{pseudo:'::placeholder'});
compare('Voice',sizes('.tf-btn.tf-gh'),text('Rest','tool'),'width height color border-radius transition-duration transition-timing-function');
compare('Empty Send',sizes('.tf-sd'),text('Rest','send'),'width height color background-color border-top-color border-top-left-radius');
compare('Hover','.tf-box.is-hover',text('Hovered'),'background-color');
compare('Focus','.tf-box.is-ring',text('Focused'),'outline-width outline-color outline-offset box-shadow');
compare('Disabled','.tf-box.is-dis',text('Disabled'),'border-top-color background-color');
compare('Keycap','.tf-kbd',text('Focused','key')+' kbd','height min-width font-size line-height border-top-color border-radius');
compare('Field',{desktop:'.tf-f:not(.tf-f-p) .tf-f-in.is-ring:not(.is-bad)',phone:'.tf-f-p .tf-f-in'},text('Name','input'),'height padding-left border-top-color background-color border-radius font-weight line-height transition-duration');
compare('Label','.tf-f-lab',text('Name','label'),'font-size font-weight line-height color');
compare('Invalid','.tf-f-in.is-bad',text('Invalid','input'),'border-top-color');
compare('List','.tf-menu.is-static',text('Commands','popup'),'border-top-color padding-top border-top-left-radius background-color');
compare('Option',{desktop:'.tf-comp:not(.tf-p) .tf-opt.is-sel',phone:'.tf-p .tf-opt.is-sel'},text('Commands','list')+' [aria-selected="true"]','height padding-left border-top-color background-color border-radius');
compare('Command label','.tf-opt.is-sel .tf-opt-c',text('Commands','list')+' [aria-selected="true"] span:first-child','font-size font-weight line-height color');
compare('Description','.tf-opt-d',text('Commands','list')+' [role="option"] span:last-child','font-size font-weight line-height color');
await boardComparison({
  name:'text-field',board:'UiTextField', boardSelector:{desktop:'h4:has-text("States · 1:1"),h3:has-text("States · 1:1")',phone:'.tf-p .tf-box'},
  specimenSelector:'[data-states]',checks,
  async prepare({page}){await page.locator(text('Commands','area')).focus(); await page.waitForTimeout(300);}
});
checks.length=0;
const receipt = {desktop:'.st-line:has(.st-t.st-ig)',phone:'.st-line:has(.st-t.st-p)'};
const ours = '[data-states] [aria-label="Brightness and Warmth"] .ds-status:has([data-action="undo"])';
compare('Receipt',receipt,ours,'height column-gap color font-size font-weight line-height letter-spacing font-variant-numeric');
compare('Glyph slot','.st-g',ours+' .ds-status-slot','width height');
compare('Check','.st-g svg',ours+' .ds-status-glyph svg','width height stroke-width');
compare('Action', {desktop:'.st-t.st-ig:not(.st-p)',phone:'.st-t.st-ig.st-p'},ours+' .ds-status-action','height color font-size font-weight line-height margin-left border-radius transition-duration');
compare('Undo underline','.st-t.st-ig .st-tx',ours+' .ds-status-action','text-decoration-color text-underline-offset');
compare('Failure','.st-line:has(.st-t.st-ir) .st-w','[data-states] .ds-status[data-tone="wrong"] .ds-status-words','color');
compare('Try again','.st-t.st-ir .st-tx','[data-states] .ds-status-action[data-action="retry"]','color text-decoration-color text-underline-offset');
compare('Stale','.st-line:has-text("Updated 12 min ago") .st-w','[data-states] .ds-status[data-tone="muted"] .ds-status-words','color');
compare('Scan','.st-line.st-scan .st-w','[data-states] .ds-status[data-surface="scan"] .ds-status-words','text-shadow');
compare('Scan glyph','.st-line.st-scan .st-g svg','[data-states] .ds-status[data-surface="scan"] .ds-status-glyph .ds-control-icon:not(.ds-status-understroke)','filter');
compare('Busy glyph','.st-g svg.st-sp:not(.is-static)','[data-states] .ds-status-glyph[data-glyph=busy] svg','width height animation-duration animation-timing-function');
await boardComparison({name:'status',board:'UiStatus',boardSelector:{desktop:'h3:has-text("In a switch row")',phone:'.st-line:has(.st-t.st-p)'},specimenSelector:'[data-states]',checks,
  async prepare({page,board}) {
    // Compare the 12px glyph at the same angle; a rotated square's bounding box grows.
    for (const surface of [board,page]) await surface.evaluate(()=>{
      for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime=0; }
    });
  },
  notes:['The scan words use the phase 1 black.outline token. Its eight opaque black strokes and five halo layers are the same as the board. The two negative-X diagonal terms appear in a different order.']});
