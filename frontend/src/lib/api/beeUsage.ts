import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/api';
import { supabase } from '@/lib/supabase';
import {
  BEE_USAGE_CONFIG,
  BeeUsage,
  BeeUsageLedgerEntry,
  MinutePack,
  PlanOption,
  UsageHistoryCycle,
} from '@/lib/bee/beeUsageConfig';
import { useAuthStore } from '@/stores/auth.store';
import { isBeeAdminUser } from '@/lib/useIsBeeAllowed';

export const BEE_USAGE_QUERY_KEY = ['bee', 'usage'] as const;
export const BEE_USAGE_PACKS_KEY = ['bee', 'usage', 'packs'] as const;
export const BEE_USAGE_PLANS_KEY = ['bee', 'usage', 'plans'] as const;
export const BEE_USAGE_HISTORY_KEY = ['bee', 'usage', 'history'] as const;
export const BEE_USAGE_LEDGER_KEY = ['bee', 'usage', 'ledger'] as const;

export interface LiveBeeUsageResponse extends BeeUsage {
  canDial?: boolean;
  canDialReason?: string;
  plans?: Array<{
    id: string;
    name: string;
    tier: number;
    includedMinutes: number;
    priceLabel: string;
    isCurrent: boolean;
  }>;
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

  async getPlans(): Promise<PlanOption[]> {
    const usage = await this.getUsage();
    if (Array.isArray(usage.plans) && usage.plans.length > 0) {
      return usage.plans.map((p) => ({
        name: p.name,
        tier: p.tier,
        includedMinutes: p.includedMinutes,
        priceLabel: p.priceLabel,
        isCurrent: p.isCurrent,
      }));
    }
    const currentTier = usage.plan.tier;
    return BEE_USAGE_CONFIG.planDefinitions.map((p) => ({
      name: p.name,
      tier: p.tier,
      includedMinutes: p.tier * BEE_USAGE_CONFIG.minutesPerTier,
      priceLabel: p.priceLabel,
      isCurrent: p.tier === currentTier,
    }));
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

  async requestPack(packId: string): Promise<{ requested: boolean; message: string }> {
    const pack = BEE_USAGE_CONFIG.packs.find((p) => p.id === packId);
    const resp = await api.post<{ ok: boolean; requested: boolean; message: string }>(
      '/api/ai-farm/bee/usage/request-pack',
      { packId, minutes: pack?.minutes }
    );
    return { requested: resp.data.requested, message: resp.data.message };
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

export function useBeePlansQuery() {
  return useQuery({
    queryKey: BEE_USAGE_PLANS_KEY,
    queryFn: () => beeUsageService.getPlans(),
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
