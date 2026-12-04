
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {withSpecimen,evidenceDir} from './proof-helpers.mjs';

// Exercise the stock pinned Autocomplete without adding it to the app's vendor subset.
const vendor=fileURLToPath(new URL('../vendor-base-ui/',import.meta.url));
const vendorRequire=createRequire(path.join(vendor,'package.json'));
const {build}=vendorRequire('esbuild');
const version=JSON.parse(await readFile(path.join(vendor,'node_modules/@base-ui/react/package.json'))).version;
const {outputFiles}=await build({
  absWorkingDir:vendor,bundle:true,format:'iife',write:false,minify:true,
  define:{'process.env.NODE_ENV':'"production"'},
  alias:{react:path.join(vendor,'shims/react.cjs'),'react-dom':path.join(vendor,'shims/react-dom.cjs'),'react/jsx-runtime':path.join(vendor,'shims/react-jsx-runtime.cjs')},
  stdin:{resolveDir:vendor,loader:'jsx',contents:`
    import {Autocomplete} from '@base-ui/react/autocomplete';
    import {Field} from '@base-ui/react/field';
    const probe=document.createElement('div'); probe.id='stock-pinned-autocomplete';document.body.appendChild(probe);
    ReactDOM.createRoot(probe).render(<Field.Root><Field.Label>Stock message</Field.Label>
      <Autocomplete.Root items={['/help']} open>
        <Autocomplete.Input render={<textarea rows={1}/>}/>
        <Autocomplete.List><Autocomplete.Item value="/help">/help</Autocomplete.Item></Autocomplete.List>
      </Autocomplete.Root></Field.Root>);
  `}
});
await withSpecimen(async({page})=>{
  await page.addScriptTag({content:outputFiles[0].text});
  const stock=page.locator('#stock-pinned-autocomplete textarea');
  await stock.waitFor();
  assert.equal(await stock.getAttribute('role'),'combobox');
  const actual=page.locator('[data-live] textarea');
  await actual.fill('/');
  const list=page.locator('[data-live]').getByRole('listbox',{name:'Commands'});await list.waitFor();
  const role=await actual.getAttribute('role');
  assert.equal(role,null);
  assert.equal(await page.locator('[data-live]').getByRole('textbox',{name:'Message'}).count(),1);
  const evidence={
    package:'@base-ui/react',version,
    stock:{element:'textarea',openRole:await stock.getAttribute('role')},
    phase2:{element:'textarea',explicitRole:role,accessibleName:'Message',accessibleRole:'textbox',options:await list.getByRole('option').count(),
      positioner:'BaseUI.Popover.Positioner',activeOption:await actual.evaluate(el=>document.getElementById(el.getAttribute('aria-activedescendant')).textContent)},
    manualScreenReader:'VoiceOver and NVDA listening sessions were not run.'
  };
  console.log(JSON.stringify(evidence,null,2));
  if(process.env.DS_RECORD==='1') {
    await mkdir(evidenceDir,{recursive:true});
    await writeFile(path.join(evidenceDir,'text-field-autocomplete.json'),JSON.stringify(evidence,null,2)+'\n');
  }
},{name:'text-field'});
