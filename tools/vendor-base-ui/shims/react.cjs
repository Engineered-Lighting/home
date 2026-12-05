'use strict';
// `react` -> Home's React 18.3.1 UMD global (app/src/vendor/react-18.3.1/).
// The bundle never contains its own React: one React per page, or hooks break.
const React = globalThis.React;
if (!React || typeof React.createElement !== 'function') {
  throw new Error('BaseUI: load vendor/react-18.3.1/react.production.min.js before base-ui.min.js');
}
module.exports = React;
