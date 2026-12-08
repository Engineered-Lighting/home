(() => {
  const key = 'home.den.scanFirst.v1';
  const defaultEnabled = true;
  function read() {
    try {
      const value = localStorage.getItem(key);
      if (value === '0') return false;
      if (value === '1') return true;
      return defaultEnabled;
    } catch { return defaultEnabled; }
  }
  function set(enabled) {
    localStorage.setItem(key, enabled ? '1' : '0');
    window.dispatchEvent(new Event('den-layout-setting'));
  }
  window.HomeDenLayout = { key, read, set };
})();
