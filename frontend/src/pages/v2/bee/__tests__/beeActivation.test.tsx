import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/lib/axios', () => ({
  default: {
    get: apiMocks.get,
    put: apiMocks.put,
  },
}));

vi.mock('@/ui-kit/components/ui/sonner', () => ({
  toast: {
    error: apiMocks.toastError,
  },
}));

import { useAuthStore } from '@/stores/auth.store';
import { isBeeAllowedUser, clearRetiredBeeStorage } from '@/lib/useIsBeeAllowed';
import { useAgentStatus, useAgentDeactivateControl } from '@/lib/ai-center/agentStatus';
import { BEE_STATUS_KEY, useActivateBee } from '@/lib/api/bee';

function createWrapper() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return {
    qc,
    wrapper: ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: qc }, children),
  };
}

function signIn(user: Record<string, unknown>) {
  vi.mocked(useAuthStore).mockImplementation(((selector: (s: Record<string, unknown>) => unknown) =>
    selector({ user, isAuthenticated: true })) as never);
}

describe('Bee activation & deactivation frontend parity with Spider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    });
    signIn({
      id: 'u1',
      email: 'admin@acme.com',
      first_name: 'Jane',
      last_name: 'Doe',
      role: 'ADMIN',
      is_admin: true,
      organization_id: 'org-1',
      org_is_demo: true,
    });
  });

  it('non-admin sees status chip but cannot manage or deactivate Bee', async () => {
    signIn({
      id: 'u2',
      email: 'sales@acme.com',
      first_name: 'Sam',
      last_name: 'Sales',
      role: 'ADMIN', // even if role is ADMIN, is_admin=false governs canManage
      is_admin: false,
      organization_id: 'org-1',
      org_is_demo: true,
    });
    apiMocks.get.mockResolvedValue({ data: { isActive: true, isSetUp: true } });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => ({
        status: useAgentStatus('bee'),
        control: useAgentDeactivateControl('bee'),
      }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.status.status).toBe('active'));
    expect(result.current.status.canManage).toBe(false);
    expect(result.current.status.managePath).toBeUndefined();
    expect(result.current.control.setActive).toBeUndefined();
  });

  it('optimistically deactivates and rolls back with toast on server failure', async () => {
    apiMocks.get.mockResolvedValue({ data: { isActive: true, isSetUp: true } });
    apiMocks.put.mockRejectedValue({ response: { data: { error: 'Deactivate failed on server' } } });

    const { qc, wrapper } = createWrapper();
    const { result } = renderHook(
      () => ({
        status: useAgentStatus('bee'),
        control: useAgentDeactivateControl('bee'),
      }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.status.status).toBe('active'));

    act(() => {
      result.current.control.setActive?.(false);
    });

    await waitFor(() => expect(apiMocks.toastError).toHaveBeenCalledWith('Deactivate failed on server'));
    expect(qc.getQueryData(BEE_STATUS_KEY)).toEqual({ isActive: true, isSetUp: true });
  });

  it('useActivateBee surfaces 409 message in toast and keeps Bee Not active', async () => {
    apiMocks.put.mockRejectedValue({
      response: { status: 409, data: { error: 'Settings changed since review' } },
    });

    const { qc, wrapper } = createWrapper();
    qc.setQueryData(BEE_STATUS_KEY, { isActive: false, isSetUp: true });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    const { result } = renderHook(() => useActivateBee(), { wrapper });

    act(() => {
      result.current.mutate({ backlog: 'call', settingsVersion: 'v1' });
    });

    await waitFor(() => expect(apiMocks.toastError).toHaveBeenCalledWith('Settings changed since review'));
    expect(qc.getQueryData(BEE_STATUS_KEY)).toEqual({ isActive: false, isSetUp: true });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: BEE_STATUS_KEY });
  });

  it('clearRetiredBeeStorage strips stale metrics/settings/setupDone from localStorage', () => {
    window.localStorage.setItem(
      'servwave_bee_store',
      JSON.stringify({
        state: {
          activeTab: 'home',
          metrics: { isActive: true },
          settings: { is_active: true },
          setupDone: [1, 1, 1, 1, 1, 1, 0],
        },
        version: 0,
      })
    );

    clearRetiredBeeStorage();
    const stored = JSON.parse(window.localStorage.getItem('servwave_bee_store') || '{}');
    expect(stored.state.activeTab).toBe('home');
    expect(stored.state.metrics).toBeUndefined();
    expect(stored.state.settings).toBeUndefined();
    expect(stored.state.setupDone).toBeUndefined();
  });

  it('isBeeAllowedUser fails closed when unauthenticated or lacking access', () => {
    expect(isBeeAllowedUser(null)).toBe(false);
    expect(isBeeAllowedUser({ organization_id: 'org-x', org_is_demo: false, org_features: [] })).toBe(false);
    expect(isBeeAllowedUser({ organization_id: 'org-x', org_is_bee_allowed: true })).toBe(true);
  });
});
