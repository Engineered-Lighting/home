'use strict';
// `react-dom` -> Home's ReactDOM 18.3.1 UMD global. Base UI 1.9.0 calls only
// createPortal and flushSync from it; both are on the React 18 UMD global.
const ReactDOM = globalThis.ReactDOM;
if (!ReactDOM || typeof ReactDOM.createPortal !== 'function' || typeof ReactDOM.flushSync !== 'function') {
  throw new Error('BaseUI: load vendor/react-18.3.1/react-dom.production.min.js before base-ui.min.js');
}
module.exports = ReactDOM;
