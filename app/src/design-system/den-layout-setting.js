(() => {
  const key = 'home.den.scanFirst.v1';
  const defaultEnabled = false;
  function read() {
    try {
      const value = localStorage.getItem(key);
      return value === null ? defaultEnabled : value === '1';
    } catch { return defaultEnabled; }
  }
  function set(enabled) {
    localStorage.setItem(key, enabled ? '1' : '0');
    window.dispatchEvent(new Event('den-layout-setting'));
  }
  window.HomeDenLayout = { key, read, set };
})();
