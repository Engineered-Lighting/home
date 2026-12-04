// The room and drawer are siblings in Home. The bridge carries the selected
// layout's controls into the existing renderer; it never owns a lighting writer.
(function (global) {
  const inactive = Object.freeze({active:false,mode:'installed',view:Object.freeze({}),fixtures:null});
  let current = inactive;
  const listeners = new Set();
  const subscribe = (set, fn) => {set.add(fn);return () => set.delete(fn);};
  function publish(next) {
    if (current===next) return;
    current=next;
    for(const notify of listeners) notify();
  }
  (global.HomeDS ||= {}).DenScanBus = Object.freeze({
    get:()=>current, subscribe:fn=>subscribe(listeners,fn), publish,
    clear:()=>publish(inactive),
  });
})(window);
