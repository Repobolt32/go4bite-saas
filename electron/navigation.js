/**
 * Navigation decision helper for Electron windows.
 * Decides whether a requested URL should be opened in external system browser/app,
 * handled inside the Electron window, or denied.
 */

function decideExternalNavigation(targetUrl, appOrigin) {
  if (!targetUrl || typeof targetUrl !== 'string') {
    return 'deny';
  }

  const trimmed = targetUrl.trim();

  // Protocol schemes intended for external OS handlers
  if (
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('sms:')
  ) {
    return 'external';
  }

  try {
    const targetParsed = new URL(trimmed);

    // Only allow http/https protocols
    if (targetParsed.protocol !== 'http:' && targetParsed.protocol !== 'https:') {
      return 'deny';
    }

    if (appOrigin) {
      const appParsed = new URL(appOrigin);
      if (targetParsed.origin === appParsed.origin) {
        return 'allow';
      }
    }

    // External http/https links should open in system browser
    return 'external';
  } catch {
    return 'deny';
  }
}

module.exports = {
  decideExternalNavigation,
};

