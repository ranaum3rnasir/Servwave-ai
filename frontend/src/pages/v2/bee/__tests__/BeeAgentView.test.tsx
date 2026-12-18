import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BeeAgentView } from '../BeeAgentView';
import api from '@/lib/api';

vi.mock('@/lib/api', () => ({
  default: {
    get: vi.fn().mockRejectedValue(new Error('Network error')),
    post: vi.fn().mockResolvedValue({ data: {} }),
    put: vi.fn().mockResolvedValue({ data: {} }),
  },
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
    removeChannel: vi.fn(),
  },
}));

describe('BeeAgentView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    });
  });

  it('renders without crashing when usage API fails or is loading', () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/bee']}>
          <BeeAgentView />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getAllByText('Warranty Agent').length).toBeGreaterThanOrEqual(1);
  });

  it('renders without crashing when live usage API succeeds', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/usage/ledger')) return { data: { ok: true, entries: [] } } as any;
      if (url.includes('/usage')) {
        return {
          data: {
            ok: true,
            usage: {
              plan: { id: 'pro', name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 120 },
              cycle: { start: 'Dec 1', end: 'Dec 31', dayOfCycle: 17, daysInCycle: 31, resetsAt: 'Jan 1' },
              minutesUsed: 120,
              extra: { availableMinutes: 50, boughtMinutes: 50, usedThisCycleMinutes: 0 },
              payg: { enabled: false, ratePerMinute: 0.15, capAmount: 0, spentAmount: 0, minutesLeftUnderCap: 0, callLog: [] },
              projection: { projectedMinutes: 218 },
              status: 'on_pace',
              canDial: true,
              canDialReason: 'OK',
              queuedCalls: 0,
              avgCallMinutes: 0.9,
              canManage: true,
              currency: 'USD',
              plans: [],
            },
          },
        } as any;
      }
      return { data: { ok: true } } as any;
    });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/bee']}>
          <BeeAgentView />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('480')).toBeInTheDocument();
    });
  });
});
