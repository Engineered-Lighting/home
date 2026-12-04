import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {compileJsx, loadBabel, loadPrecompiledRuntime, APP_SRC} from '../../lib/precompiled-jsx.mjs';

export async function controlModel(name) {
  const runtime=loadPrecompiledRuntime(), babel=loadBabel(APP_SRC,runtime);
  const context=vm.createContext({window:{}, React:{createElement:()=>null}});
  for (const part of new Set(['button',name])) {
    const filename='design-system/'+part+'.jsx';
    const source=await readFile(new URL('../../../app/src/'+filename,import.meta.url),'utf8');
    vm.runInContext(compileJsx(babel,runtime,filename,source).code,context);
  }
  return context.window.HomeDS;
}
