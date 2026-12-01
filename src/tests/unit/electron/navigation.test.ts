import { describe, it, expect } from 'vitest';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { decideExternalNavigation } = require('../../../../electron/navigation');

describe('decideExternalNavigation', () => {
  const appOrigin = 'http://127.0.0.1:3000';

  it('routes tel: links to external system dialer', () => {
    expect(decideExternalNavigation('tel:+15555550123', appOrigin)).toBe('external');
  });

  it('routes mailto: links to external email client', () => {
    expect(decideExternalNavigation('mailto:support@go4bite.com', appOrigin)).toBe('external');
  });

  it('allows same-origin in-app navigations', () => {
    expect(decideExternalNavigation('http://127.0.0.1:3000/admin/orders', appOrigin)).toBe('allow');
    expect(decideExternalNavigation('http://127.0.0.1:3000/admin/settings', appOrigin)).toBe('allow');
  });

  it('routes external https links to system browser', () => {
    expect(decideExternalNavigation('https://dashboard.razorpay.com', appOrigin)).toBe('external');
    expect(decideExternalNavigation('https://wa.me/919999999999', appOrigin)).toBe('external');
  });

  it('denies malformed or unrecognized protocols', () => {
    expect(decideExternalNavigation('javascript:void(0)', appOrigin)).toBe('deny');
    expect(decideExternalNavigation('file:///etc/passwd', appOrigin)).toBe('deny');
    expect(decideExternalNavigation('', appOrigin)).toBe('deny');
  });
});

