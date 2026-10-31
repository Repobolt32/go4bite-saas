const fs = require('fs');

const logPath = process.env.FETCH_TAP_LOG;

if (logPath) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function tappedFetch(...args) {
    try {
      const input = args[0];
      const url =
        typeof input === 'string' ? input : input && input.url ? input.url : String(input);
      fs.appendFileSync(logPath, `${Date.now()} ${url}\n`);
    } catch {
      // never let logging break the request
    }
    return originalFetch.apply(this, args);
  };
}
