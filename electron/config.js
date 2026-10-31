/**
 * Electron configuration and URL validation helpers.
 * HUNT-M13: Strict allowlisting of server URLs to prevent remote code injection / SSRF.
 */

function getValidatedServerUrl(rawUrl, isDev) {
  const defaultUrl = isDev ? 'http://localhost:3000' : (process.env.ELECTRON_SERVER_URL || 'http://localhost:3000');
  if (!rawUrl || typeof rawUrl !== 'string') return defaultUrl;

  try {
    const parsed = new URL(rawUrl);
    const isLocalhost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    let configuredHost = '';
    try {
      configuredHost = new URL(process.env.ELECTRON_SERVER_URL || '').hostname;
    } catch {
      configuredHost = '';
    }
    const isProductionApp = Boolean(configuredHost && parsed.hostname === configuredHost);
    const isDevTunnelOrLan = isDev && (parsed.hostname.startsWith('192.168.') || parsed.hostname.endsWith('.trycloudflare.com'));

    if ((isLocalhost || isProductionApp || isDevTunnelOrLan) && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
      return rawUrl.replace(/\/+$/, '');
    }
  } catch {
    // Malformed URL falls back to default
  }
  return defaultUrl;
}

function isServerReadyStatusCode(statusCode) {
  return typeof statusCode === 'number' && statusCode >= 200 && statusCode < 400;
}

module.exports = {
  getValidatedServerUrl,
  isServerReadyStatusCode,
};
