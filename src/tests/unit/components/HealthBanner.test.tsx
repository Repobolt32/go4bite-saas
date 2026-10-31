import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import HealthBanner from '@/components/admin/HealthBanner';

function jsonResponse(body: unknown, ok = true) {
  return {
    ok,
    json: async () => body,
  } as unknown as Response;
}

describe('HealthBanner', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the degraded reasons from /api/health', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 'degraded',
          checks: {
            cron: { degraded: true, reason: 'CRON_SECRET is not set' },
            ipBuckets: { degraded: true, reason: 'TRUST_PROXY is unset' },
          },
        }),
      ),
    );

    render(<HealthBanner />);

    expect(await screen.findByTestId('health-banner')).toBeInTheDocument();
    expect(screen.getByText('CRON_SECRET is not set')).toBeInTheDocument();
    expect(screen.getByText('TRUST_PROXY is unset')).toBeInTheDocument();
  });

  it('stays hidden when the deployment is healthy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 'ok',
          checks: {
            cron: { degraded: false },
            ipBuckets: { degraded: false },
          },
        }),
      ),
    );

    render(<HealthBanner />);

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId('health-banner')).not.toBeInTheDocument();
  });

  it('warns when the health endpoint is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    render(<HealthBanner />);

    expect(await screen.findByTestId('health-banner')).toBeInTheDocument();
    expect(screen.getByText(/Cannot reach \/api\/health/)).toBeInTheDocument();
  });
});
