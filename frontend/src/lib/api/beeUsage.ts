import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BEE_USAGE_CONFIG,
  BEE_USAGE_FIXTURES,
  BeeUsage,
  BeeUsageStatus,
  MOCK_USAGE_HISTORY,
  MinutePack,
  PlanOption,
  UsageHistoryCycle,
  recomputeBeeUsageStatus,
} from '@/lib/bee/beeUsageConfig';
import { useAuthStore } from '@/stores/auth.store';
import { isBeeAdminUser } from '@/lib/useIsBeeAllowed';

export const BEE_USAGE_QUERY_KEY = ['bee', 'usage'] as const;
export const BEE_USAGE_PACKS_KEY = ['bee', 'usage', 'packs'] as const;
export const BEE_USAGE_PLANS_KEY = ['bee', 'usage', 'plans'] as const;
export const BEE_USAGE_HISTORY_KEY = ['bee', 'usage', 'history'] as const;

const VALID_STATUSES = new Set<BeeUsageStatus>([
  'on_pace',
  'at_risk',
  'using_extra',
  'billing_per_minute',
  'too_early',
  'paused_no_minutes',
  'paused_cap_reached',
]);

let activeFixtureKey: BeeUsageStatus = 'on_pace';
let inMemoryUsage: BeeUsage = structuredClone(BEE_USAGE_FIXTURES.on_pace);

function syncFixtureFromLocation(): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  const param = params.get('beeUsage') as BeeUsageStatus | null;
  if (param && VALID_STATUSES.has(param) && param !== activeFixtureKey) {
    activeFixtureKey = param;
    inMemoryUsage = structuredClone(BEE_USAGE_FIXTURES[param]);
  }
}

function resolveCanManage(): boolean {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const adminOverride = params.get('beeAdmin');
    if (adminOverride === 'false' || adminOverride === '0') return false;
    if (adminOverride === 'true' || adminOverride === '1') return true;
  }
  const user = typeof useAuthStore.getState === 'function' ? useAuthStore.getState().user : null;
  return user ? isBeeAdminUser(user) : true;
}

/** Dev-only helper to switch fixtures programmatically (used in tests and dev tools). */
export function setMockBeeUsageFixture(status: BeeUsageStatus): BeeUsage {
  activeFixtureKey = status;
  inMemoryUsage = structuredClone(BEE_USAGE_FIXTURES[status]);
  return structuredClone(inMemoryUsage);
}

/**
 * Service layer for Bee usage, minute packs, and PAYG spend caps.
 * Currently backed by in-memory fixtures; swap implementation to real API calls later
 * without touching UI components.
 */
export const beeUsageService = {
  async getUsage(): Promise<BeeUsage> {
    syncFixtureFromLocation();
    return {
      ...structuredClone(inMemoryUsage),
      canManage: resolveCanManage(),
    };
  },

  async getMinutePacks(): Promise<MinutePack[]> {
    return BEE_USAGE_CONFIG.packs.map((p) => ({ ...p }));
  },

  async getPlans(): Promise<PlanOption[]> {
    syncFixtureFromLocation();
    const currentTier = inMemoryUsage.plan.tier;
    return BEE_USAGE_CONFIG.planDefinitions.map((p) => ({
      name: p.name,
      tier: p.tier,
      includedMinutes: p.tier * BEE_USAGE_CONFIG.minutesPerTier,
      priceLabel: p.priceLabel,
      isCurrent: p.tier === currentTier,
    }));
  },

  async getUsageHistory(cycles: number = 3): Promise<UsageHistoryCycle[]> {
    return MOCK_USAGE_HISTORY.slice(-cycles).map((h) => ({ ...h }));
  },

  async purchasePack(packId: string): Promise<BeeUsage> {
    const pack = BEE_USAGE_CONFIG.packs.find((p) => p.id === packId);
    if (!pack) {
      throw new Error('Selected minute pack was not found.');
    }
    inMemoryUsage = recomputeBeeUsageStatus({
      ...inMemoryUsage,
      extra: {
        ...inMemoryUsage.extra,
        availableMinutes: inMemoryUsage.extra.availableMinutes + pack.minutes,
      },
    });
    return {
      ...structuredClone(inMemoryUsage),
      canManage: resolveCanManage(),
    };
  },

  async updatePaygSettings(input: { enabled: boolean; capAmount: number }): Promise<BeeUsage> {
    if (input.enabled && input.capAmount < inMemoryUsage.payg.spentAmount) {
      throw new Error(
        `Cap can't be lower than the $${inMemoryUsage.payg.spentAmount.toFixed(2)} already used this cycle.`
      );
    }
    inMemoryUsage = recomputeBeeUsageStatus({
      ...inMemoryUsage,
      payg: {
        ...inMemoryUsage.payg,
        enabled: input.enabled,
        capAmount: input.enabled ? input.capAmount : 0,
      },
    });
    return {
      ...structuredClone(inMemoryUsage),
      canManage: resolveCanManage(),
    };
  },
};

export function useBeeUsageQuery() {
  return useQuery({
    queryKey: BEE_USAGE_QUERY_KEY,
    queryFn: () => beeUsageService.getUsage(),
    refetchInterval: 60_000,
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

export function usePurchaseBeePackMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (packId: string) => beeUsageService.purchasePack(packId),
    onSuccess: (updated) => {
      qc.setQueryData(BEE_USAGE_QUERY_KEY, updated);
      qc.invalidateQueries({ queryKey: BEE_USAGE_QUERY_KEY });
    },
  });
}

export function useUpdateBeePaygMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { enabled: boolean; capAmount: number }) =>
      beeUsageService.updatePaygSettings(input),
    onSuccess: (updated) => {
      qc.setQueryData(BEE_USAGE_QUERY_KEY, updated);
      qc.invalidateQueries({ queryKey: BEE_USAGE_QUERY_KEY });
    },
  });
}
