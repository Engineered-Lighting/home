import assert from 'node:assert/strict';
import { boardComparison } from './proof-helpers.mjs';

function checks(label,boardSelector,specimenSelector,properties) {
  return properties.map(property=>({label,boardSelector,specimenSelector,property}));
}
const cropSwitch = {desktop:'#sw-h-states',phone:'.sw-p >> xpath=../../..'};
const sw = '#switch [data-states] .ds-switch';
const boardSwitch = (width,suffix='') => '.sw'+(width===390?'.sw-p':':not(.sw-p)')+suffix;
const swChecks = [
  ...checks('Button target',w=>boardSwitch(w),sw,['width','height']),
  ...checks('Neutral capsule',w=>boardSwitch(w,' .sw-t'),sw+' .ds-switch-track',['width','height','border-top-width','border-radius','transition-duration']),
  ...checks('Knob inset and spring',w=>boardSwitch(w,' .sw-k'),sw+' .ds-switch-knob',['width','height','top','left','transition-duration','transition-timing-function']),
  ...checks('Stretched setting label','.sw-lab','.ds-switch-label[data-stretch="true"]',['color','font-size','font-weight','font-family','letter-spacing','line-height','column-gap']),
  ...checks('Sending glyph',w=>boardSwitch(w,' .sw-g'),sw+'[data-state=sending] .ds-switch-busy',['width','height','animation-duration']),
];
const tpl = n=>'[data-dc-tpl="'+n+'"]';
const neutral = ['rest','hover','pressed','focus','sending','disabled'], virtual = ['rest','hover','pressed','focus','disabled'];
const variants = [
  ['neutral',false,[426,434,442,450,458,469]], ['neutral',true,[479,487,495,503,511,522]],
  ['virtual',false,[535,543,551,559,574]], ['virtual',true,[584,592,600,608,623]]
];
for(const [tone,filled,nodes] of variants) {
  nodes.forEach((id,i)=>{
    const state=(tone==='neutral'?neutral:virtual)[i];
    const knob=state==='sending'?!filled:filled;
    const control=sw+'[data-tone='+tone+'][data-on="'+knob+'"]'+(state==='disabled'?':disabled':':not(:disabled)[data-state='+state+']');
    swChecks.push(...checks([tone,filled?'on':'off',state,'track'].join(' '),tpl(id),control+' .ds-switch-track',['background-color']));
    swChecks.push(...checks([tone,filled?'on':'off',state,'knob'].join(' '),tpl(id+1),control+' .ds-switch-knob',['background-color']));
  });
}
const switches = await boardComparison({name:'switch',board:'UiSwitch',boardSelector:cropSwitch,specimenSelector:'#switch [data-states]',checks:swChecks,
  prepare: async ({page,board}) => {
    // Measure the unrotated SVG box; bounding rectangles otherwise depend on the current animation frame.
    for (const tab of [page,board]) await tab.evaluate(() => {
      document.getAnimations().filter(a => a.effect.target.matches('.ds-switch-busy,.sw-g')).forEach(a => {
        a.pause(); a.currentTime=0;
      });
    });
  },
  notes:['Paint samples use the published 2× matrix; geometry and timing use native-size live controls. A coarse pointer adds a 44×44 hit to the 40×32 button without changing the capsule.']});

const live = '#slider [data-live] .ds-slider[data-kind=level]';
const range = (w,suffix='')=>'.hsl.hsl-n.hsl-'+(w===390?'p':'d')+suffix;
const sliderChecks = [
  ...checks('Row and columns',w=>range(w),live,['width','height','grid-template-columns','column-gap']),
  ...checks('Visible label',w=>range(w,' .hsl-lab'),live+' .ds-slider-label',['color','font-size','font-weight','font-family','letter-spacing','line-height']),
  ...checks('Value type',w=>range(w,' .hsl-val'),live+' .ds-slider-readout',['color','font-size','line-height','font-variant-numeric']),
  ...checks('Track',w=>range(w,' .hsl-face'),live+' .ds-slider-control',['width','height','padding-left','border-left-width','border-left-color','border-radius','background-color','transition-duration']),
  ...checks('Fill',w=>range(w,' .hsl-fill'),live+' .ds-slider-fill',['width','height','border-radius','background-color']),
  ...checks('Grip',w=>range(w,' .hsl-grip'),live+' .ds-slider-grip',['width','height','border-radius','background-color']),
  ...checks('Position spring',w=>range(w,' .hsl-fill'),live+' .ds-slider-fill',['transition-duration']),
  ...checks('Hover','.hsl-n.hsl-hover .hsl-face','[data-case="Hover"] .ds-slider-control',['background-color']),
  ...checks('Pressed','.hsl-n.hsl-drag .hsl-face','[data-case="Pressed"] .ds-slider-control',['background-color']),
  ...checks('Focus','.hsl-n.hsl-focus .hsl-face','[data-case="Keyboard focus"] .ds-slider-control',['outline-color','outline-width','outline-offset','box-shadow']),
  ...checks('Offline','.hsl-n.hsl-dis .hsl-val','[data-case="Offline"] .ds-slider-readout',['color']),
  ...checks('Requested value cap','.hsl-n.hsl-yours .hsl-band','[data-case="Raising"] .ds-slider-change',['background-color']),
  ...checks('Modeled level','.hsl-v .hsl-grip','[data-case="Modeled channel"] .ds-slider-grip',['background-color']),
  ...checks('Modeled off','.hsl-v.hsl-off .hsl-grip','[data-case="Modeled off"] .ds-slider-grip',['background-color']),
  ...checks('Lowering ghost','.hsl-n.hsl-yours .hsl-ghost','[data-case="Lowering"] .ds-slider-ghost',['background-color']),
  ...checks('Kelvin rail',w=>'.hsl-w.hsl-'+(w===390?'p':'d')+' .hsl-rail','[data-case="Warmth"] .ds-slider-rail',['width','height','border-radius','opacity'])
];
const sliders=await boardComparison({name:'slider',board:'UiSlider',boardSelector:{desktop:'h2[id$="-h-states"]',phone:'.hsl-p >> xpath=../..'},
  specimenSelector:'#slider [data-states]',checks:sliderChecks,
  prepare: async({page,board}) => {
    for (const [view,selector] of [[page,'[data-case="Raising"] .ds-slider-change'],[board,'.hsl-n.hsl-yours .hsl-band']]) {
      const bytes=await view.locator(selector).first().screenshot();
      const pixel=await view.evaluate(async encoded=>{
        const image = new Image(); image.src='data:image/png;base64,'+encoded; await image.decode();
        const canvas=document.createElement('canvas'); canvas.width=image.width; canvas.height=image.height;
        const ctx=canvas.getContext('2d'); ctx.drawImage(image,0,0);
        return Array.from(ctx.getImageData(Math.floor(image.width/4),Math.floor(image.height/2),1,1).data);
      },bytes.toString('base64'));
      assert.deepEqual(pixel,[124,124,124,255],'Opaque pending cap at one quarter width and half height');
    }
  },notes:['The matrix at native phone size uses the board’s 390px sheet. The color-mix for the requested cap uses ladder-7 alpha over the empty track, including its panel backdrop. Both sources rasterize to RGBA [124,124,124,255] in both viewport comparisons, verified from the two element screenshots.']});
console.log(JSON.stringify([switches,sliders].map(({name,measurements,differences})=>({name,measurements:measurements.length,differences:differences.map(({width,label,property,board,specimen})=>({width,label,property,board,specimen}))})),null,2));
