import {boardComparison} from './proof-helpers.mjs';

const both=(desktop,phone)=>({desktop,phone});
const css=(label,boardSelector,specimenSelector,properties)=>properties.split(' ').map(property=>({label,boardSelector,specimenSelector,property}));
const body='font-family font-size line-height letter-spacing font-weight';
const box='height border-radius border-top-width border-top-color background-color color padding-left padding-right';
const scope=(selector,suffix)=> typeof selector==='string' ? selector+suffix : both(selector.desktop+suffix,selector.phone+suffix);
const boardButton=both('.hb-sec:not(.is-phone):text-is("All on")','.hb-sec.is-phone:not(.hb-fill):text-is("All on")');
const button='[data-states] .ds-button[data-kind=secondary][aria-label="All on"]';
const glass=both('.hb-gls.pr-c:not(.is-phone)','.hb-gls.is-phone.pr-c');
const picker='[data-states] .ds-button[data-glass][data-chevron=down]';
const glasses=both('.sg-glass.sg-d','.sg-glass.sg-p');
const segment='[data-states] .ds-segmented[data-surface=glass]';
const chip=both('.hc-chip:not(.is-phone):has-text("Not reading")','.hc-chip.is-phone:has-text("Not reading")');
const ch='[data-states] .ds-choice-chip[data-value="Not reading"]';
const checkbox=both('.hc-ck:not(.is-phone)','.hc-ck.is-phone');
const checked='[data-states] .ds-choice-check[aria-checked=true]';
const select=both(':nth-match(.hc-sel:not(.is-phone),2)','.hc-sel.is-phone');

const records=[
  {name:'button',board:'UiButton',boardSelector:both('#hb-h-kinds','.hb-gls.is-phone.pr-c'),checks:[
    ...css('Secondary box',boardButton,button,box+' width '+body+' transition-duration transition-timing-function'),
    ...css('Primary',both('.hb-pri:not(.is-phone)','.hb-pri.is-phone'),'[data-states] .ds-button[data-kind=primary]:not([data-square])',box),
    ...css('Red','.hb-red','[data-states] .ds-button[data-kind=red][data-size=box]','color background-color border-top-color'),
    ...css('Ghost icon',both('.hb-gho.hb-sq:not(.is-phone)','.hb-gho.hb-sq.is-phone'),'[data-states] .ds-button[data-kind=ghost][data-square]','width height border-radius border-top-color'),
    ...css('Glass home picker',glass,picker,box+' width backdrop-filter'),
    ...css('Picker title',scope(glass,'.pr-c .hb-hn'),picker+' .ds-button-words > span:first-child','font-weight color'),
    ...css('Picker room',scope(glass,' .hb-sub'),picker+' .ds-button-meta','font-weight color'),
    ...css('Link row','.hb-row','[data-states] .ds-button[data-size=row]','height border-top-width border-top-color padding-top padding-bottom'),
    ...css('Inline ghost','.hb-t.hb-ig','[data-states] .ds-button[data-kind=ghost][data-size=inline]','height color '+body),
    ...css('Inline red','.hb-t.hb-ir','[data-states] .ds-button[data-kind=red][data-size=inline]','color'),
  ]},
  {name:'segmented',board:'UiSegmented',boardSelector:glasses,checks:[
    ...css('Glass fixture group',glasses,segment,box+' width gap backdrop-filter'),
    ...css('Selected option',scope(glasses,' .sg-o[aria-pressed=true]'),segment+' .ds-segment-option[aria-pressed=true]',box+' width '+body+' transition-duration'),
    ...css('Other option',scope(glasses,' .sg-o[aria-pressed=false]'),segment+' .ds-segment-option[aria-pressed=false]','color'),
    ...css('Single sliding pill',scope(glasses,' .sg-pill'),segment+' .ds-segment-pill',box+' width'),
    ...css('Text motion',scope(glasses,' .sg-oc'),segment+' .ds-value-content','transition-duration transition-timing-function'),
    ...css('Virtual selected','.sg-v .sg-o[aria-pressed=true]','[data-states] .ds-segmented[data-role=virtual] [aria-pressed=true]','color'),
    ...css('Focus inset','.sg-o.sg-ff','[data-states] .ds-segment-option[data-state=focus]','outline-width outline-offset outline-color'),
    ...css('Disabled pill','.sg-pill-dis','[data-states] .ds-segment-pill[data-disabled]','background-color border-top-color'),
  ]},
  {name:'choices',board:'UiChoices',boardSelector:both('.hc-strip:not(.is-phone)','.hc-strip.is-phone'),checks:[
    ...css('Correction chip',chip,ch,box+' width '+body+' transition-duration transition-timing-function'),
    ...css('Chosen chip','.hc-chip.is-pic.is-sel:not(.is-dis)','[data-states] .ds-choice-strip:has(.ds-status[data-tone=you]) .ds-choice-chip[aria-pressed=true]','color background-color border-top-color'),
    ...css('Offline chosen chip','.hc-chip.is-sel.is-dis','[data-states] .ds-choice-chip[aria-pressed=true][aria-disabled=true]','color background-color border-top-color'),
    ...css('Receipt words','.hc-you','[data-states] .ds-status[data-tone=you] .ds-status-words','color'),
    ...css('Failure words','.hc-wrong','[data-states] .ds-status[data-tone=wrong] .ds-status-words','color'),
    ...css('Chip group and strip gaps','.hc-chips','[data-states] .ds-choice-chips','column-gap'),
    ...css('Status clearance',both('.hc-strip:not(.is-phone)','.hc-strip.is-phone'),'[data-states] .ds-choice-strip','row-gap padding-left padding-right'),
    ...css('Layer checkbox',checkbox,checked,box+' column-gap '+body),
    ...css('Checked box',scope(checkbox,' .hc-box'),checked+' .ds-choice-box','width height border-radius border-top-width'),
    ...css('Home trigger',select,'[data-states] .ds-choice-trigger',box+' '+body+' column-gap'),
  ]},
];
for(const record of records) {
  if (process.argv[2] && process.argv[2]!==record.name) continue;
  const r=await boardComparison({...record,specimenSelector:'[data-states]'});
  console.log(record.name,r.measurements.length,'measured properties,',r.differences.length,'differences');
}
