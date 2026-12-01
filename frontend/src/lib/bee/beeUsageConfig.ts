/**
 * Configuration, copy constants, types, fixtures, and pure gauge math for the
 * Bee usage meter card and "Bee minutes & spending" window.
 */

export type BeeUsageStatus =
  | 'on_pace'
  | 'at_risk'
  | 'billing_per_minute'
  | 'paused_no_minutes'
  | 'paused_cap_reached';

export interface BeeUsage {
  cycle: {
    start: string;
    end: string;
    dayOfCycle: number;
    daysInCycle: number;
    resetsAt: string;
  };
  plan: {
    name: string;
    tier: number;
    includedMinutes: number;
    usedMinutes: number;
  };
  extra: {
    availableMinutes: number;
    usedThisCycleMinutes: number;
  };
  payg: {
    enabled: boolean;
    ratePerMinute: number;
    capAmount: number;
    spentAmount: number;
    minutesLeftUnderCap: number;
  };
  projection: {
    projectedMinutes: number;
    runsOutOn?: string;
  };
  status: BeeUsageStatus;
  statusSince?: string;
  queuedCalls: number;
  avgCallMinutes: number;
  canManage: boolean;
  currency: string;
  paymentMethodLabel?: string;
}

export interface MinutePack {
  id: string;
  minutes: number;
  price: number;
  label?: 'Most popular' | 'Best value';
}

export interface PlanOption {
  name: string;
  tier: number;
  includedMinutes: number;
  priceLabel: string;
  isCurrent: boolean;
}

export interface UsageHistoryCycle {
  cycleStart: string;
  usedMinutes: number;
  boughtExtraMinutes?: boolean;
}

export const BEE_USAGE_CONFIG = {
  minutesPerTier: 200,
  paygRatePerMinute: 0.15,
  capOptions: [25, 50, 100, 250] as const,
  minCustomCap: 5,
  packs: [
    { id: 'p250', minutes: 250, price: 30 },
    { id: 'p500', minutes: 500, price: 55, label: 'Most popular' },
    { id: 'p1000', minutes: 1000, price: 100, label: 'Best value' },
  ] as MinutePack[],
  planDefinitions: [
    { name: 'Starter', tier: 1, priceLabel: '$49 / mo' },
    { name: 'Growth', tier: 2, priceLabel: '$99 / mo' },
    { name: 'Pro', tier: 3, priceLabel: '$149 / mo' },
    { name: 'Scale', tier: 4, priceLabel: '$249 / mo' },
  ] as const,
} as const;

export const BEE_USAGE_COLORS = {
  plan: '#0F766E',
  planBg: '#DDEFEE',
  extra: '#3E9C93',
  extraBg: '#C3E4E0',
  payg: '#EA580C',
  paygBg: '#FDE3CC',
  used: '#9CA3AF',
} as const;

export const BEE_USAGE_COPY = {
  cardTitle: 'Bee usage',
  windowTitle: 'Bee minutes & spending',
  loadingError: "Couldn't load usage",
  retry: 'Retry',
  pausedCallNowTooltip: 'Bee is paused: out of minutes',
  balanceLabel: 'Minutes available now',
  balanceHint:
    'Bee uses plan minutes first, then extra minutes. Extra minutes never expire while your plan is active.',
  orderHeading: 'When prepaid minutes run out',
  orderSubheading: 'Bee uses minutes in this order, and stops at the cap.',
  paygSwitchLabel: 'Keep calling, billed per minute',
  paygOffText:
    'Bee pauses as soon as prepaid minutes are gone. Queued calls wait until minutes reset or you buy more.',
  paygCapNote: 'At the cap, Bee finishes the call in progress, then pauses.',
  adminEmailsHeading: 'Admins get an email when',
  adminEmailAlerts: [
    '80% of prepaid minutes used',
    'Per-minute billing starts',
    '80% of cap used',
    'Bee pauses',
  ],
  planHeading: 'Bee minutes included in your plan',
  planSubheading:
    'Every plan includes 200 more minutes than the one below it. Change plans on the plan & billing page.',
  repeatExtraHint:
    'The next plan up is usually cheaper than buying extra minutes every month.',
  nonAdminFooter: 'Only admins can buy minutes or change spending settings.',
  resumedToast: 'Bee is calling again.',
} as const;

export const ARC_RADIUS = 80;
export const ARC_LENGTH = Math.PI * ARC_RADIUS;

export interface GaugeSegment {
  dasharray: string;
  dashoffset: string;
  length: number;
}

export interface GaugeMetrics {
  includedMinutes: number;
  planLeft: number;
  extraTotal: number;
  prepaidLeft: number;
  paygMinutesCap: number;
  paygMinutesUsed: number;
  totalScale: number;
  showProjectedTick: boolean;
  tickX1: number;
  tickY1: number;
  tickX2: number;
  tickY2: number;
  zones: {
    plan: GaugeSegment;
    extra: GaugeSegment;
    payg: GaugeSegment;
  };
  fills: {
    plan: GaugeSegment;
    extra: GaugeSegment;
    payg: GaugeSegment;
  };
}

export function buildArcSegment(start: number, end: number, total: number): GaugeSegment {
  const safeTotal = total > 0 ? total : 1;
  const len = (Math.max(end - start, 0) / safeTotal) * ARC_LENGTH;
  return {
    length: len,
    dasharray: `${len.toFixed(2)} ${(2 * ARC_LENGTH).toFixed(1)}`,
    dashoffset: ((-start / safeTotal) * ARC_LENGTH).toFixed(2),
  };
}

export function computeGaugeMetrics(usage: BeeUsage): GaugeMetrics {
  const includedMinutes = usage.plan.includedMinutes;
  const planLeft = Math.max(includedMinutes - usage.plan.usedMinutes, 0);
  const extraTotal = usage.extra.availableMinutes + usage.extra.usedThisCycleMinutes;
  const prepaidLeft = planLeft + usage.extra.availableMinutes;
  const rate = usage.payg.ratePerMinute || BEE_USAGE_CONFIG.paygRatePerMinute;
  const paygMinutesCap = usage.payg.enabled ? Math.floor(usage.payg.capAmount / rate) : 0;
  const paygMinutesUsed = usage.payg.enabled ? usage.payg.spentAmount / rate : 0;
  const totalScale = includedMinutes + extraTotal + paygMinutesCap || 1;

  const showProjectedTick = usage.status === 'on_pace' || usage.status === 'at_risk';
  const ratio = Math.min(Math.max(usage.projection.projectedMinutes / totalScale, 0), 1);
  const angle = Math.PI * (1 - ratio);

  return {
    includedMinutes,
    planLeft,
    extraTotal,
    prepaidLeft,
    paygMinutesCap,
    paygMinutesUsed,
    totalScale,
    showProjectedTick,
    tickX1: 100 + 66 * Math.cos(angle),
    tickY1: 100 - 66 * Math.sin(angle),
    tickX2: 100 + 94 * Math.cos(angle),
    tickY2: 100 - 94 * Math.sin(angle),
    zones: {
      plan: buildArcSegment(0, includedMinutes, totalScale),
      extra: buildArcSegment(includedMinutes, includedMinutes + extraTotal, totalScale),
      payg: buildArcSegment(includedMinutes + extraTotal, totalScale, totalScale),
    },
    fills: {
      plan: buildArcSegment(0, Math.min(usage.plan.usedMinutes, includedMinutes), totalScale),
      extra: buildArcSegment(
        includedMinutes,
        includedMinutes + Math.min(usage.extra.usedThisCycleMinutes, extraTotal),
        totalScale
      ),
      payg: buildArcSegment(
        includedMinutes + extraTotal,
        includedMinutes + extraTotal + Math.min(paygMinutesUsed, paygMinutesCap),
        totalScale
      ),
    },
  };
}

export function formatMinutes(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function formatCurrency(amount: number, currency: string = 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatWholeCurrency(amount: number, currency: string = 'USD'): string {
  const isWhole = Math.abs(amount - Math.round(amount)) < 0.005;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  }).format(amount);
}

export function isBeeUsagePaused(status: BeeUsageStatus): boolean {
  return status === 'paused_no_minutes' || status === 'paused_cap_reached';
}

export function getStatusPresentation(usage: BeeUsage): {
  tone: 'ok' | 'warn' | 'orange' | 'red';
  chipText: string;
  bannerText?: string;
  centerBig: string;
  centerSmall: string;
} {
  const paused = isBeeUsagePaused(usage.status);
  const planLeft = Math.max(usage.plan.includedMinutes - usage.plan.usedMinutes, 0);
  const prepaidLeft = planLeft + usage.extra.availableMinutes;

  switch (usage.status) {
    case 'on_pace':
      return {
        tone: 'ok',
        chipText: 'On pace',
        centerBig: formatMinutes(prepaidLeft),
        centerSmall: `prepaid min left · projected use ${formatMinutes(usage.projection.projectedMinutes)}`,
      };
    case 'at_risk': {
      const runsOut = usage.projection.runsOutOn || usage.cycle.end;
      return {
        tone: 'warn',
        chipText: `May run out by ${runsOut}`,
        bannerText: `At this pace you'll run out of minutes around ${runsOut}. Buy minutes or turn on pay-as-you-go.`,
        centerBig: formatMinutes(prepaidLeft),
        centerSmall: `prepaid min left · projected use ${formatMinutes(usage.projection.projectedMinutes)}`,
      };
    }
    case 'billing_per_minute': {
      const since = usage.statusSince || usage.cycle.start;
      return {
        tone: 'orange',
        chipText: 'Billing per minute',
        bannerText: `Prepaid minutes ran out on ${since}. Bee is now billing ${formatCurrency(usage.payg.ratePerMinute, usage.currency)} per minute.`,
        centerBig: formatCurrency(usage.payg.spentAmount, usage.currency),
        centerSmall: `of ${formatWholeCurrency(usage.payg.capAmount, usage.currency)} cap · ~${formatMinutes(usage.payg.minutesLeftUnderCap)} min left`,
      };
    }
    case 'paused_no_minutes':
      return {
        tone: 'red',
        chipText: 'Bee paused',
        bannerText: `Bee is out of minutes. ${formatMinutes(usage.queuedCalls)} calls are waiting.`,
        centerBig: 'Paused',
        centerSmall: `${formatMinutes(usage.queuedCalls)} calls waiting`,
      };
    case 'paused_cap_reached': {
      const since = usage.statusSince || usage.cycle.end;
      return {
        tone: 'red',
        chipText: 'Bee paused',
        bannerText: `Spend cap reached on ${since}. Raise the cap or buy minutes to resume calling.`,
        centerBig: 'Paused',
        centerSmall: `${formatMinutes(usage.queuedCalls)} calls waiting`,
      };
    }
    default: {
      if (paused) {
        return {
          tone: 'red',
          chipText: 'Bee paused',
          centerBig: 'Paused',
          centerSmall: `${formatMinutes(usage.queuedCalls)} calls waiting`,
        };
      }
      return {
        tone: 'ok',
        chipText: 'On pace',
        centerBig: formatMinutes(prepaidLeft),
        centerSmall: `prepaid min left · projected use ${formatMinutes(usage.projection.projectedMinutes)}`,
      };
    }
  }
}

export function recomputeBeeUsageStatus(usage: BeeUsage): BeeUsage {
  const next = structuredClone(usage);
  const planLeft = Math.max(next.plan.includedMinutes - next.plan.usedMinutes, 0);
  const prepaidLeft = planLeft + next.extra.availableMinutes;
  const totalPrepaidCapacity =
    next.plan.includedMinutes + next.extra.availableMinutes + next.extra.usedThisCycleMinutes;
  const rate = next.payg.ratePerMinute || BEE_USAGE_CONFIG.paygRatePerMinute;

  next.payg.minutesLeftUnderCap = next.payg.enabled
    ? Math.max(0, Math.floor((next.payg.capAmount - next.payg.spentAmount) / rate))
    : 0;

  if (prepaidLeft > 0) {
    next.status =
      next.projection.projectedMinutes > totalPrepaidCapacity && !next.payg.enabled
        ? 'at_risk'
        : 'on_pace';
    next.queuedCalls = 0;
  } else if (!next.payg.enabled) {
    next.status = 'paused_no_minutes';
  } else if (next.payg.spentAmount >= next.payg.capAmount - rate * next.avgCallMinutes) {
    next.status = 'paused_cap_reached';
  } else {
    next.status = 'billing_per_minute';
    next.queuedCalls = 0;
  }

  return next;
}

function makeFixture(overrides: Partial<BeeUsage> & { status: BeeUsageStatus }): BeeUsage {
  const tier = overrides.plan?.tier ?? 3;
  const includedMinutes = tier * BEE_USAGE_CONFIG.minutesPerTier;
  const base: BeeUsage = {
    cycle: {
      start: 'Nov 15',
      end: 'Dec 14',
      dayOfCycle: 16,
      daysInCycle: 30,
      resetsAt: 'Dec 15',
    },
    plan: {
      name: 'Pro',
      tier,
      includedMinutes,
      usedMinutes: 297,
    },
    extra: {
      availableMinutes: 150,
      usedThisCycleMinutes: 0,
    },
    payg: {
      enabled: true,
      ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute,
      capAmount: 50,
      spentAmount: 0,
      minutesLeftUnderCap: Math.floor(50 / BEE_USAGE_CONFIG.paygRatePerMinute),
    },
    projection: {
      projectedMinutes: 557,
    },
    queuedCalls: 0,
    avgCallMinutes: 0.9,
    canManage: true,
    currency: 'USD',
    paymentMethodLabel: 'Visa •••• 4242',
    ...overrides,
  };
  return {
    ...base,
    plan: { ...base.plan, ...overrides.plan, includedMinutes },
    extra: { ...base.extra, ...overrides.extra },
    payg: {
      ...base.payg,
      ...overrides.payg,
      minutesLeftUnderCap: (overrides.payg?.enabled ?? base.payg.enabled)
        ? Math.max(
            0,
            Math.floor(
              ((overrides.payg?.capAmount ?? base.payg.capAmount) -
                (overrides.payg?.spentAmount ?? base.payg.spentAmount)) /
                (overrides.payg?.ratePerMinute ?? base.payg.ratePerMinute)
            )
          )
        : 0,
    },
    projection: { ...base.projection, ...overrides.projection },
  };
}

export const BEE_USAGE_FIXTURES: Record<BeeUsageStatus, BeeUsage> = {
  on_pace: makeFixture({
    status: 'on_pace',
  }),
  at_risk: makeFixture({
    status: 'at_risk',
    plan: { name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 520 },
    extra: { availableMinutes: 0, usedThisCycleMinutes: 0 },
    payg: {
      enabled: false,
      ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute,
      capAmount: 0,
      spentAmount: 0,
      minutesLeftUnderCap: 0,
    },
    projection: { projectedMinutes: 690, runsOutOn: 'Dec 10' },
  }),
  billing_per_minute: makeFixture({
    status: 'billing_per_minute',
    statusSince: 'Dec 4',
    plan: { name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 600 },
    extra: { availableMinutes: 0, usedThisCycleMinutes: 150 },
    payg: {
      enabled: true,
      ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute,
      capAmount: 50,
      spentAmount: 12.45,
      minutesLeftUnderCap: Math.floor((50 - 12.45) / BEE_USAGE_CONFIG.paygRatePerMinute),
    },
  }),
  paused_no_minutes: makeFixture({
    status: 'paused_no_minutes',
    statusSince: 'Dec 6',
    plan: { name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 600 },
    extra: { availableMinutes: 0, usedThisCycleMinutes: 150 },
    payg: {
      enabled: false,
      ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute,
      capAmount: 0,
      spentAmount: 0,
      minutesLeftUnderCap: 0,
    },
    queuedCalls: 38,
  }),
  paused_cap_reached: makeFixture({
    status: 'paused_cap_reached',
    statusSince: 'Dec 9',
    plan: { name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 600 },
    extra: { availableMinutes: 0, usedThisCycleMinutes: 150 },
    payg: {
      enabled: true,
      ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute,
      capAmount: 50,
      spentAmount: 49.95,
      minutesLeftUnderCap: 0,
    },
    queuedCalls: 38,
  }),
};

export const MOCK_USAGE_HISTORY: UsageHistoryCycle[] = [
  { cycleStart: 'Sep 15', usedMinutes: 410, boughtExtraMinutes: true },
  { cycleStart: 'Oct 15', usedMinutes: 520, boughtExtraMinutes: true },
  { cycleStart: 'Nov 15', usedMinutes: 557, boughtExtraMinutes: false },
];
