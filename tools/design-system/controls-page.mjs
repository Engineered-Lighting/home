import { readFile } from 'node:fs/promises';
import { compileJsx, loadBabel, loadPrecompiledRuntime, APP_SRC } from '../lib/precompiled-jsx.mjs';
export const names = ['button', 'switch', 'slider', 'segmented', 'choices', 'text-field', 'status'];
const root = new URL('../../', import.meta.url);
const assets = new Map();
const register = (url, file, type) => assets.set(url, { file, type });
for (const name of names) {
  register('/controls/lib/' + name + '.js', 'app/src/design-system/' + name + '.jsx', 'jsx');
  register('/controls/' + name + '.css', 'app/src/design-system/' + name + '.css', 'text/css');
  register('/controls/examples/' + name + '.js', 'tools/design-system/controls/' + name + '.jsx', 'jsx');
}
for (const name of ['delivery', 'power-range-model']) register('/controls/lib/' + name + '.js', 'app/src/design-system/' + name + '.js', 'text/javascript');
register('/controls/host.js', 'tools/design-system/controls-host.jsx', 'jsx');
register('/controls/command-demo.js', 'tools/design-system/controls/command-demo.jsx', 'jsx');
register('/controls/power-range-status.js', 'tools/design-system/controls/power-range-status.jsx', 'jsx');
register('/controls/command-demo.css', 'tools/design-system/controls/command-demo.css', 'text/css');
register('/controls/power-range.css', 'tools/design-system/controls/power-range.css', 'text/css');
register('/controls/page.css', 'tools/design-system/controls-page.css', 'text/css');
register('/controls/library.css', 'app/src/design-system/controls.css', 'text/css');
for (const [name, file] of Object.entries({ react: 'react-18.3.1/react.production.min.js', 'react-dom': 'react-18.3.1/react-dom.production.min.js', 'base-ui': 'base-ui-1.9.0/base-ui.min.js' })) {
  register('/controls/' + name + '.js', 'app/src/vendor/' + file, 'text/javascript');
}
let runtime, babel;
const compiled = new Map();
export async function serveControls(url) {
  if (url.pathname === '/controls' || url.pathname === '/controls/') {
    const only = url.searchParams.get('only');
    if (only && !names.includes(only)) return null;
    const css = ['/tokens.css', '/controls/library.css', '/controls/page.css', '/controls/command-demo.css', '/controls/power-range.css', ...names.map(n => '/controls/' + n + '.css')];
    const js = ['react','react-dom','base-ui','lib/delivery','lib/power-range-model',...['button','status','switch','slider','segmented','choices','text-field'].map(n=>'lib/'+n),
      'command-demo', 'power-range-status', ...(only ? [only] : names).map(n=>'examples/'+n), 'host'];
    return { type:'text/html', body:'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Core controls · Home</title>'
      +css.map(p=>'<link rel="stylesheet" href="'+p+'">').join('')+'</head><body><main id="controls-root"></main><script>window.HomeDSExamples={};</script>'
      +js.map(p=>'<script src="/controls/'+p+'.js"></script>').join('')+'</body></html>' };
  }
  const route = assets.get(url.pathname);
  if (!route) return null;
  const source = await readFile(new URL(route.file, root), 'utf8');
  if (route.type !== 'jsx') return {type:route.type,body:source};
  if (compiled.get(route.file)?.source !== source) {
    runtime ??= loadPrecompiledRuntime(); babel ??= loadBabel(APP_SRC, runtime);
    const name = route.file.startsWith('app/src/') ? route.file.slice(8) : route.file;
    compiled.set(route.file, {source, code:compileJsx(babel,runtime,name,source).code.split('\n//# sourceMappingURL=')[0]});
  }
  return {type:'text/javascript',body:compiled.get(route.file).code};
}
