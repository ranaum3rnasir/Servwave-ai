import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import { supabase } from '@/lib/supabase';
import {
  BEE_USAGE_CONFIG,
  BeeUsage,
  BeeUsageLedgerEntry,
  MinutePack,
  UsageHistoryCycle,
} from '@/lib/bee/beeUsageConfig';
import { useAuthStore } from '@/stores/auth.store';
import { isBeeAdminUser } from '@/lib/useIsBeeAllowed';

export const BEE_USAGE_QUERY_KEY = ['bee', 'usage'] as const;
export const BEE_USAGE_PACKS_KEY = ['bee', 'usage', 'packs'] as const;
export const BEE_USAGE_HISTORY_KEY = ['bee', 'usage', 'history'] as const;
export const BEE_USAGE_LEDGER_KEY = ['bee', 'usage', 'ledger'] as const;

export interface LiveBeeUsageResponse extends BeeUsage {
  canDial?: boolean;
  canDialReason?: string;
}

function resolveCanManage(): boolean {
  const user = typeof useAuthStore.getState === 'function' ? useAuthStore.getState().user : null;
  return user ? isBeeAdminUser(user) : false;
}

export const beeUsageService = {
  async getUsage(): Promise<LiveBeeUsageResponse> {
    const resp = await api.get<{ ok: boolean; usage: LiveBeeUsageResponse }>('/api/ai-farm/bee/usage');
    const usage = resp.data?.usage;
    if (!usage || !usage.plan || !usage.cycle || !usage.payg || !usage.extra) {
      throw new Error('Invalid Bee usage response');
    }
    return {
      ...usage,
      canManage: usage.canManage ?? resolveCanManage(),
    };
  },

  async getMinutePacks(): Promise<MinutePack[]> {
    return BEE_USAGE_CONFIG.packs.map((p) => ({ ...p }));
  },

  async getLedger(limit: number = 50): Promise<BeeUsageLedgerEntry[]> {
    const resp = await api.get<{ ok: boolean; entries: BeeUsageLedgerEntry[] }>(
      '/api/ai-farm/bee/usage/ledger',
      { params: { limit } }
    );
    return resp.data.entries ?? [];
  },

  async getUsageHistory(cycles: number = 3): Promise<UsageHistoryCycle[]> {
    const entries = await this.getLedger(100);
    if (entries.length === 0) return [];
    const totalUsed = entries
      .filter((e) => e.type === 'call_debit' || e.type === 'payg_charge')
      .reduce((s, e) => s + Math.abs(e.minutesDelta), 0);
    const boughtExtra = entries.some((e) => e.type === 'bulk_add');
    return [{ cycleStart: 'Current cycle', usedMinutes: totalUsed, boughtExtraMinutes: boughtExtra }].slice(-cycles);
  },

  async requestPack(packId: string): Promise<{ checkoutUrl?: string; requested?: boolean; message?: string }> {
    const resp = await api.post<{
      ok: boolean;
      checkoutUrl?: string;
      requested?: boolean;
      message?: string;
    }>('/api/ai-farm/bee/usage/checkout-pack', { packId });
    return {
      checkoutUrl: resp.data.checkoutUrl,
      requested: resp.data.requested,
      message: resp.data.message,
    };
  },

  async setupCard(): Promise<string> {
    const resp = await api.post<{ ok: boolean; checkoutUrl: string }>(
      '/api/ai-farm/bee/usage/setup-card'
    );
    return resp.data.checkoutUrl;
  },

  async openBillingPortal(): Promise<string> {
    const resp = await api.post<{ ok: boolean; portalUrl: string }>(
      '/api/ai-farm/bee/usage/portal'
    );
    return resp.data.portalUrl;
  },

  async updatePaygSettings(input: { enabled: boolean; capAmount: number }): Promise<LiveBeeUsageResponse> {
    const resp = await api.put<{ ok: boolean; usage: LiveBeeUsageResponse }>(
      '/api/ai-farm/bee/usage/payg',
      {
        enabled: input.enabled,
        capAmount: input.enabled ? input.capAmount : null,
      }
    );
    return resp.data.usage;
  },
};

export function useBeeUsageQuery() {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.user?.organization_id);

  useEffect(() => {
    if (!orgId || typeof supabase?.channel !== 'function') return;

    try {
      const channel = supabase
        .channel(`bee-minutes-${orgId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'bee_minute_accounts',
            filter: `organization_id=eq.${orgId}`,
          },
          () => {
            void queryClient.invalidateQueries({ queryKey: BEE_USAGE_QUERY_KEY });
            void queryClient.invalidateQueries({ queryKey: BEE_USAGE_LEDGER_KEY });
          }
        )
        .subscribe();

      return () => {
        try {
          if (channel) void supabase.removeChannel(channel);
        } catch {
          // ignore cleanup errors
        }
      };
    } catch {
      return undefined;
    }
  }, [orgId, queryClient]);

  return useQuery({
    queryKey: BEE_USAGE_QUERY_KEY,
    queryFn: () => beeUsageService.getUsage(),
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
}

export function useBeeMinutePacksQuery() {
  return useQuery({
    queryKey: BEE_USAGE_PACKS_KEY,
    queryFn: () => beeUsageService.getMinutePacks(),
  });
}

export function useBeeUsageHistoryQuery(cycles: number = 3) {
  return useQuery({
    queryKey: [...BEE_USAGE_HISTORY_KEY, cycles],
    queryFn: () => beeUsageService.getUsageHistory(cycles),
  });
}

export function useBeeUsageLedgerQuery(limit: number = 50) {
  return useQuery({
    queryKey: [...BEE_USAGE_LEDGER_KEY, limit],
    queryFn: () => beeUsageService.getLedger(limit),
  });
}

export function usePurchaseBeePackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (packId: string) => beeUsageService.requestPack(packId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BEE_USAGE_QUERY_KEY });
    },
  });
}

export function useSetupBeeCardMutation() {
  return useMutation({
    mutationFn: () => beeUsageService.setupCard(),
  });
}

export function useBeeBillingPortalMutation() {
  return useMutation({
    mutationFn: () => beeUsageService.openBillingPortal(),
  });
}

export function useUpdateBeePaygMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { enabled: boolean; capAmount: number }) =>
      beeUsageService.updatePaygSettings(input),
    onSuccess: (updated) => {
      queryClient.setQueryData(BEE_USAGE_QUERY_KEY, updated);
      void queryClient.invalidateQueries({ queryKey: BEE_USAGE_LEDGER_KEY });
    },
  });
}
