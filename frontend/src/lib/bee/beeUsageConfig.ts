/**
 * Configuration, copy constants, types, fixtures, and pure gauge math for the
 * Bee usage meter card, PAYG tracker, and "Bee minutes & spending" window.
 */

export type BeeUsageStatus =
  | 'on_pace'
  | 'at_risk'
  | 'using_extra'
  | 'billing_per_minute'
  | 'too_early'
  | 'paused_no_minutes'
  | 'paused_cap_reached';

export type BeeUsageLevel = 1 | 2 | 3;

export interface PaygCallEntry {
  id: string;
  calledAt: string;
  customerName: string;
  agentName: string;
  durationSeconds: number;
  billedMinutes: number;
  cost: number;
  outcome: string;
}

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
    billedMinutes?: number;
    callsCount?: number;
    startedOn?: string;
    dailySpend?: Array<{ date: string; amount: number }>;
    spendByAgent?: Array<{ agentName: string; amount: number; calls: number; minutes: number }>;
    callLog?: PaygCallEntry[];
  };
  projection: {
    projectedMinutes: number;
    runsOutOn?: string;
    capReachedOn?: string;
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
  paygAlertThresholds: [50, 80, 100] as const,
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

/**
 * Only two prepaid colours on the gauge and modal bar:
 * - Plan minutes: light green (used) -> dark green (remaining)
 * - Extra minutes: light violet (used) -> dark violet (remaining)
 */
export const BEE_USAGE_COLORS = {
  planUsed: '#86EFAC',
  plan: '#16A34A',
  planBg: '#16A34A',
  extraUsed: '#C4B5FD',
  extra: '#7C3AED',
  extraBg: '#7C3AED',
  payg: '#EA580C',
  paygBg: '#FDE3CC',
  used: '#86EFAC',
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
  adminEmailsHeading: 'Notifications are sent when',
  adminEmailAlerts: [
    '80% of prepaid minutes used',
    'Per-minute billing starts',
    '50%, 80%, and 100% of spend cap reached',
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

export interface UsageCalculations {
  level: BeeUsageLevel;
  planTotal: number;
  planUsed: number;
  planRemaining: number;
  extraTotal: number;
  extraUsed: number;
  extraRemaining: number;
  prepaidTotal: number;
  prepaidLeft: number;
  daysElapsed: number;
  dailyPace: number;
  projectedUse: number;
  projectedPaygCost: number;
  isTooEarly: boolean;
  isPaused: boolean;
}

export interface GaugeMetrics {
  level: BeeUsageLevel;
  includedMinutes: number;
  planUsed: number;
  planLeft: number;
  extraTotal: number;
  extraUsed: number;
  extraLeft: number;
  prepaidTotal: number;
  prepaidLeft: number;
  totalScale: number;
  showProjectedTick: boolean;
  tickX1: number;
  tickY1: number;
  tickX2: number;
  tickY2: number;
  segments: {
    planUsed: GaugeSegment;
    planRemaining: GaugeSegment;
    extraUsed: GaugeSegment;
    extraRemaining: GaugeSegment;
  };
}

/** Rounds a connected call's duration up to the next full minute; failed/unconnected calls count as 0. */
export function computeBilledMinutes(durationSeconds: number, isFailedBeforeConnect: boolean = false): number {
  if (isFailedBeforeConnect || !durationSeconds || durationSeconds <= 0) return 0;
  return Math.ceil(durationSeconds / 60);
}

/**
 * Picks the display level in strict order:
 * 3 "PAYG on" -> 2 "Extra bought" -> 1 "Plan only".
 */
export function getBeeUsageLevel(usage: BeeUsage): BeeUsageLevel {
  if (usage.payg.enabled) return 3;
  const extraTotal = Math.max(0, usage.extra.availableMinutes + usage.extra.usedThisCycleMinutes);
  if (extraTotal > 0) return 2;
  return 1;
}

export function computeUsageCalculations(usage: BeeUsage): UsageCalculations {
  const level = getBeeUsageLevel(usage);
  const planTotal = Math.max(0, usage.plan.includedMinutes);
  const planUsed = Math.min(Math.max(0, usage.plan.usedMinutes), planTotal);
  const planRemaining = Math.max(0, planTotal - planUsed);

  const extraTotal = Math.max(0, usage.extra.availableMinutes + usage.extra.usedThisCycleMinutes);
  // Extra fills only after plan is used up
  const extraUsed = planRemaining > 0 ? 0 : Math.min(Math.max(0, usage.extra.usedThisCycleMinutes), extraTotal);
  const extraRemaining = Math.max(0, extraTotal - extraUsed);

  const prepaidTotal = planTotal + extraTotal;
  const prepaidLeft = Math.max(0, planRemaining + extraRemaining);

  const daysElapsed = Math.max(1, usage.cycle.dayOfCycle || 1);
  const rate = usage.payg.ratePerMinute || BEE_USAGE_CONFIG.paygRatePerMinute;
  const paygMinutesUsed = usage.payg.enabled ? Math.max(0, usage.payg.spentAmount / rate) : 0;
  const totalUsedThisCycle = planUsed + extraUsed + paygMinutesUsed;
  const dailyPace = totalUsedThisCycle / daysElapsed;
  const computedProjected = Math.round(dailyPace * Math.max(1, usage.cycle.daysInCycle || 30));
  const projectedUse =
    typeof usage.projection?.projectedMinutes === 'number' && usage.projection.projectedMinutes >= 0
      ? usage.projection.projectedMinutes
      : computedProjected;

  const projectedPaygCost = usage.payg.enabled
    ? Math.min(usage.payg.capAmount, Math.max(0, (projectedUse - prepaidTotal) * rate))
    : 0;

  const isTooEarly = usage.cycle.dayOfCycle < 3;
  const isPaused =
    (prepaidLeft <= 0 && !usage.payg.enabled) ||
    (usage.payg.enabled && usage.payg.capAmount > 0 && usage.payg.spentAmount >= usage.payg.capAmount) ||
    usage.status === 'paused_no_minutes' ||
    usage.status === 'paused_cap_reached';

  return {
    level,
    planTotal,
    planUsed,
    planRemaining,
    extraTotal,
    extraUsed,
    extraRemaining,
    prepaidTotal,
    prepaidLeft,
    daysElapsed,
    dailyPace,
    projectedUse,
    projectedPaygCost,
    isTooEarly,
    isPaused,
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
  const calc = computeUsageCalculations(usage);
  const totalScale = calc.prepaidTotal || 1;
  const showProjectedTick = !calc.isTooEarly && calc.prepaidTotal > 0;
  const ratio = Math.min(Math.max(calc.projectedUse / totalScale, 0), 1);
  const angle = Math.PI * (1 - ratio);

  return {
    level: calc.level,
    includedMinutes: calc.planTotal,
    planUsed: calc.planUsed,
    planLeft: calc.planRemaining,
    extraTotal: calc.extraTotal,
    extraUsed: calc.extraUsed,
    extraLeft: calc.extraRemaining,
    prepaidTotal: calc.prepaidTotal,
    prepaidLeft: calc.prepaidLeft,
    totalScale,
    showProjectedTick,
    tickX1: 100 + 66 * Math.cos(angle),
    tickY1: 100 - 66 * Math.sin(angle),
    tickX2: 100 + 94 * Math.cos(angle),
    tickY2: 100 - 94 * Math.sin(angle),
    segments: {
      planUsed: buildArcSegment(0, calc.planUsed, totalScale),
      planRemaining: buildArcSegment(calc.planUsed, calc.planTotal, totalScale),
      extraUsed:
        calc.extraTotal > 0
          ? buildArcSegment(calc.planTotal, calc.planTotal + calc.extraUsed, totalScale)
          : buildArcSegment(0, 0, totalScale),
      extraRemaining:
        calc.extraTotal > 0
          ? buildArcSegment(calc.planTotal + calc.extraUsed, calc.prepaidTotal, totalScale)
          : buildArcSegment(0, 0, totalScale),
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
  tone: 'ok' | 'warn' | 'orange' | 'red' | 'neutral';
  chipText: string;
  bannerText?: string;
  centerBig: string;
  centerLabel: string;
  projectedText?: string;
  centerSmall: string;
} {
  const calc = computeUsageCalculations(usage);
  const centerBig = formatMinutes(calc.prepaidLeft);
  const centerLabel = calc.level === 1 ? 'plan min left' : 'prepaid min left';
  const projectedText = calc.isTooEarly
    ? undefined
    : `projected use ${formatMinutes(calc.projectedUse)}`;
  const centerSmall = projectedText ? `${centerLabel} · ${projectedText}` : centerLabel;

  // 1. Paused (red)
  if (calc.isPaused) {
    const isCapReached = usage.payg.enabled && usage.payg.spentAmount >= usage.payg.capAmount;
    const since = usage.statusSince || usage.cycle.end;
    return {
      tone: 'red',
      chipText: 'Paused',
      bannerText: isCapReached
        ? `Spend cap reached on ${since}. Raise the cap or buy minutes to resume calling.`
        : `Bee is out of minutes. ${formatMinutes(usage.queuedCalls)} calls are waiting.`,
      centerBig,
      centerLabel,
      projectedText,
      centerSmall,
    };
  }

  // 2. Too early to tell (grey)
  if (calc.isTooEarly) {
    return {
      tone: 'neutral',
      chipText: 'Too early to tell',
      centerBig,
      centerLabel,
      projectedText: undefined,
      centerSmall: centerLabel,
    };
  }

  // 3. Plan runs out on {date} (orange): level 1 and projected use > plan minutes
  if (calc.level === 1 && calc.projectedUse > calc.planTotal) {
    const runsOut = usage.projection.runsOutOn || usage.cycle.end;
    return {
      tone: 'orange',
      chipText: `Plan runs out on ${runsOut}`,
      bannerText: `At this pace you'll run out of minutes around ${runsOut}. Buy minutes or turn on pay-as-you-go.`,
      centerBig,
      centerLabel,
      projectedText,
      centerSmall,
    };
  }

  // 4. Using pay-as-you-go (orange): level 3 and projected use > plan + extra (or prepaid already exhausted)
  if (calc.level === 3 && (calc.projectedUse > calc.prepaidTotal || calc.prepaidLeft <= 0)) {
    return {
      tone: 'orange',
      chipText: 'Using pay-as-you-go',
      bannerText:
        calc.prepaidLeft <= 0
          ? `Prepaid minutes ran out. Bee is billing ${formatCurrency(
              usage.payg.ratePerMinute,
              usage.currency
            )}/min up to your ${formatWholeCurrency(usage.payg.capAmount, usage.currency)} cap.`
          : `Projected use (${formatMinutes(calc.projectedUse)} min) exceeds your ${formatMinutes(
              calc.prepaidTotal
            )} prepaid minutes; pay-as-you-go will cover the rest.`,
      centerBig,
      centerLabel,
      projectedText,
      centerSmall,
    };
  }

  // 5. Using extra minutes (amber): level 2 or 3 and projected use > plan && <= plan + extra
  if ((calc.level === 2 || calc.level === 3) && calc.projectedUse > calc.planTotal && calc.projectedUse <= calc.prepaidTotal) {
    return {
      tone: 'warn',
      chipText: 'Using extra minutes',
      centerBig,
      centerLabel,
      projectedText,
      centerSmall,
    };
  }

  // 6. On pace (green)
  return {
    tone: 'ok',
    chipText: 'On pace',
    centerBig,
    centerLabel,
    projectedText,
    centerSmall,
  };
}

export function recomputeBeeUsageStatus(usage: BeeUsage): BeeUsage {
  const next = structuredClone(usage);
  const calc = computeUsageCalculations(next);
  const rate = next.payg.ratePerMinute || BEE_USAGE_CONFIG.paygRatePerMinute;

  next.payg.minutesLeftUnderCap = next.payg.enabled
    ? Math.max(0, Math.floor((next.payg.capAmount - next.payg.spentAmount) / rate))
    : 0;

  if (calc.prepaidLeft <= 0 && !next.payg.enabled) {
    next.status = 'paused_no_minutes';
  } else if (next.payg.enabled && next.payg.capAmount > 0 && next.payg.spentAmount >= next.payg.capAmount) {
    next.status = 'paused_cap_reached';
  } else if (next.cycle.dayOfCycle < 3) {
    next.status = 'too_early';
    next.queuedCalls = 0;
  } else if (calc.level === 1 && calc.projectedUse > calc.planTotal) {
    next.status = 'at_risk';
    next.queuedCalls = 0;
  } else if (calc.level === 3 && (calc.projectedUse > calc.prepaidTotal || calc.prepaidLeft <= 0)) {
    next.status = 'billing_per_minute';
    next.queuedCalls = 0;
  } else if ((calc.level === 2 || calc.level === 3) && calc.projectedUse > calc.planTotal) {
    next.status = 'using_extra';
    next.queuedCalls = 0;
  } else {
    next.status = 'on_pace';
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
      availableMinutes: 0,
      usedThisCycleMinutes: 0,
    },
    payg: {
      enabled: false,
      ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute,
      capAmount: 0,
      spentAmount: 0,
      minutesLeftUnderCap: 0,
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
    cycle: { ...base.cycle, ...overrides.cycle },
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
  // Level 1: Plan only, 297 of 600 used, day 16 of 30 -> 303 plan min left, projected 557, On pace
  on_pace: makeFixture({
    status: 'on_pace',
  }),
  // Level 1: Plan only, projected > 600 -> Plan runs out on Dec 10
  at_risk: makeFixture({
    status: 'at_risk',
    plan: { name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 520 },
    projection: { projectedMinutes: 690, runsOutOn: 'Dec 10' },
  }),
  // Level 2: Extra bought, plan fully used, 80 of 150 extra used -> 70 prepaid min left, Using extra minutes
  using_extra: makeFixture({
    status: 'using_extra',
    plan: { name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 600 },
    extra: { availableMinutes: 70, usedThisCycleMinutes: 80 },
    projection: { projectedMinutes: 710 },
  }),
  // Level 3: PAYG on, prepaid used up, $4.20 of $50 spent -> Using pay-as-you-go
  billing_per_minute: makeFixture({
    status: 'billing_per_minute',
    statusSince: 'Dec 4',
    plan: { name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 600 },
    extra: { availableMinutes: 0, usedThisCycleMinutes: 150 },
    payg: {
      enabled: true,
      ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute,
      capAmount: 50,
      spentAmount: 4.2,
      minutesLeftUnderCap: Math.floor((50 - 4.2) / BEE_USAGE_CONFIG.paygRatePerMinute),
      billedMinutes: 28,
      callsCount: 14,
      startedOn: 'Dec 4',
      dailySpend: [
        { date: 'Dec 4', amount: 1.05 },
        { date: 'Dec 5', amount: 1.2 },
        { date: 'Dec 6', amount: 0.9 },
        { date: 'Dec 7', amount: 1.05 },
      ],
      spendByAgent: [
        { agentName: 'Warranty Outbound', amount: 2.55, calls: 8, minutes: 17 },
        { agentName: 'Test', amount: 1.65, calls: 6, minutes: 11 },
      ],
      callLog: [
        {
          id: 'payg-1',
          calledAt: 'Dec 7, 2:14 PM',
          customerName: 'umer nasir1',
          agentName: 'Warranty Outbound',
          durationSeconds: 112,
          billedMinutes: 2,
          cost: 0.3,
          outcome: 'INTERESTED_WARRANTY',
        },
        {
          id: 'payg-2',
          calledAt: 'Dec 7, 11:40 AM',
          customerName: 'umer nasir1',
          agentName: 'Test',
          durationSeconds: 78,
          billedMinutes: 2,
          cost: 0.3,
          outcome: 'CALLBACK_REQUESTED',
        },
      ],
    },
    projection: { projectedMinutes: 820, capReachedOn: 'Dec 13' },
  }),
  // Day 2 of cycle -> Too early to tell
  too_early: makeFixture({
    status: 'too_early',
    cycle: { start: 'Dec 6', end: 'Jan 4', dayOfCycle: 2, daysInCycle: 30, resetsAt: 'Jan 5' },
    plan: { name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 35 },
    projection: { projectedMinutes: 525 },
  }),
  paused_no_minutes: makeFixture({
    status: 'paused_no_minutes',
    statusSince: 'Dec 6',
    plan: { name: 'Pro', tier: 3, includedMinutes: 600, usedMinutes: 600 },
    extra: { availableMinutes: 0, usedThisCycleMinutes: 150 },
    queuedCalls: 38,
    projection: { projectedMinutes: 750 },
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
      spentAmount: 50,
      minutesLeftUnderCap: 0,
      billedMinutes: 334,
      callsCount: 162,
      startedOn: 'Dec 1',
    },
    queuedCalls: 38,
    projection: { projectedMinutes: 1084, capReachedOn: 'Dec 9' },
  }),
};

export const MOCK_USAGE_HISTORY: UsageHistoryCycle[] = [
  { cycleStart: 'Sep 15', usedMinutes: 410, boughtExtraMinutes: true },
  { cycleStart: 'Oct 15', usedMinutes: 520, boughtExtraMinutes: true },
  { cycleStart: 'Nov 15', usedMinutes: 557, boughtExtraMinutes: false },
];
