'use strict';
// `react/jsx-runtime` over React.createElement. React 18's UMD build ships no
// jsx-runtime, so this rebuilds its production jsx()/jsxs() contract:
// - children arrive inside props, which createElement keeps when it is given
//   no extra child arguments;
// - the key arrives as the third argument, but a key spread into props wins,
//   as in React 18's own jsx();
// - ref stays in props, where createElement extracts it, as jsx() does.
const React = require('react'); // resolves to the react.cjs shim
const createElement = React.createElement;
const hasOwn = Object.prototype.hasOwnProperty;

function jsx(type, config, maybeKey) {
  if (maybeKey === undefined || (config != null && config.key !== undefined)) {
    return createElement(type, config);
  }
  const props = {};
  for (const name in config) {
    if (hasOwn.call(config, name)) props[name] = config[name];
  }
  props.key = maybeKey;
  return createElement(type, props);
}

module.exports = { jsx, jsxs: jsx, Fragment: React.Fragment };
