import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { BeeStripeService, PAYG_MIN_SETTLEMENT_CENTS } from './beeStripeService';

/**
 * Single source of truth for call-minute rounding:
 * Calls with duration_seconds >= MIN_BILLABLE_SECONDS are rounded UP to the next whole minute.
 * Calls with duration_seconds <= 0 (e.g. failed / no-answer 0s) are billed 0 minutes.
 */
export const MIN_BILLABLE_SECONDS = 1;
export const DEFAULT_PLAN_ID = 'scale';
export const DEFAULT_PLAN_MINUTES = 300;
export const DEFAULT_PAYG_RATE_CENTS = 20;

export function computeBillableMinutes(durationSeconds: number | null | undefined): number {
  if (durationSeconds === null || durationSeconds === undefined || !Number.isFinite(durationSeconds)) {
    return 0;
  }
  if (durationSeconds < MIN_BILLABLE_SECONDS) {
    return 0;
  }
  return Math.ceil(durationSeconds / 60);
}

export interface DebitBucketResult {
  planUsed: number;
  bulkUsed: number;
  paygMinutes: number;
  paygCents: number;
  remainingTotal: number;
  exhausted: boolean;
}

export function computeBucketDebit(params: {
  billableMinutes: number;
  planTotal: number;
  planUsed: number;
  bulkBalance: number;
  paygEnabled: boolean;
  paygRateCentsPerMin: number;
  paygCapCents: number | null;
  paygUsedCents: number;
}): DebitBucketResult {
  const {
    billableMinutes,
    planTotal,
    planUsed,
    bulkBalance,
    paygEnabled,
    paygRateCentsPerMin,
    paygCapCents,
    paygUsedCents,
  } = params;

  const planLeft = Math.max(0, planTotal - planUsed);
  const bulkLeft = Math.max(0, bulkBalance);

  if (billableMinutes <= 0) {
    return {
      planUsed: 0,
      bulkUsed: 0,
      paygMinutes: 0,
      paygCents: 0,
      remainingTotal: planLeft + bulkLeft,
      exhausted: false,
    };
  }

  let remainingToBill = billableMinutes;
  const takePlan = Math.min(planLeft, remainingToBill);
  remainingToBill -= takePlan;

  const takeBulk = Math.min(bulkLeft, remainingToBill);
  remainingToBill -= takeBulk;

  let takePayg = 0;
  let paygCents = 0;
  let exhausted = false;

  if (remainingToBill > 0) {
    if (paygEnabled && paygRateCentsPerMin > 0) {
      if (paygCapCents === null || paygCapCents === undefined) {
        takePayg = remainingToBill;
      } else {
        const headroomCents = Math.max(0, paygCapCents - paygUsedCents);
        const maxPaygMins = Math.floor(headroomCents / paygRateCentsPerMin);
        takePayg = Math.min(remainingToBill, maxPaygMins);
      }
      paygCents = Math.round(takePayg * paygRateCentsPerMin);
      remainingToBill -= takePayg;
      if (remainingToBill > 0) {
        exhausted = true;
      }
    } else {
      exhausted = true;
    }
  }

  const remainingTotal = Math.max(0, planLeft - takePlan) + Math.max(0, bulkLeft - takeBulk);
  return {
    planUsed: takePlan,
    bulkUsed: takeBulk,
    paygMinutes: takePayg,
    paygCents,
    remainingTotal,
    exhausted,
  };
}

export interface CanDialResult {
  canDial: boolean;
  reason: string;
  planLeft: number;
  bulkBalance: number;
  paygHeadroomCents: number;
}

export function evaluateCanDial(params: {
  planTotal: number;
  planUsed: number;
  bulkBalance: number;
  paygEnabled: boolean;
  paygRateCentsPerMin: number;
  paygCapCents: number | null;
  paygUsedCents: number;
}): CanDialResult {
  const planLeft = Math.max(0, params.planTotal - params.planUsed);
  const bulkBalance = Math.max(0, params.bulkBalance);

  if (planLeft > 0 || bulkBalance > 0) {
    return { canDial: true, reason: 'OK', planLeft, bulkBalance, paygHeadroomCents: 0 };
  }

  if (params.paygEnabled) {
    if (params.paygCapCents === null || params.paygCapCents === undefined) {
      return {
        canDial: true,
        reason: 'OK (PAYG uncapped)',
        planLeft: 0,
        bulkBalance: 0,
        paygHeadroomCents: 999_999_999,
      };
    }
    const headroom = Math.max(0, params.paygCapCents - params.paygUsedCents);
    if (headroom >= params.paygRateCentsPerMin) {
      return {
        canDial: true,
        reason: 'OK (PAYG)',
        planLeft: 0,
        bulkBalance: 0,
        paygHeadroomCents: headroom,
      };
    }
    return {
      canDial: false,
      reason: 'PAYG spend cap reached',
      planLeft: 0,
      bulkBalance: 0,
      paygHeadroomCents: 0,
    };
  }

  return {
    canDial: false,
    reason: 'Out of Bee minutes',
    planLeft: 0,
    bulkBalance: 0,
    paygHeadroomCents: 0,
  };
}

function getMonthPeriodBounds(ref: Date = new Date()): { start: Date; end: Date } {
  const start = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  return { start, end };
}

function formatShortDate(d: Date): string {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export class BeeMinutesService {
  /**
   * Ensures a BeeMinuteAccount exists for the org and performs a lazy period reset
   * if `now > period_end`.
   */
  static async ensureAccount(orgId: string, now: Date = new Date()) {
    const existing = await prisma.beeMinuteAccount.findUnique({
      where: { organization_id: orgId },
      include: { plan: true },
    });

    if (!existing) {
      const plan =
        (await prisma.beePlan.findUnique({ where: { id: DEFAULT_PLAN_ID } })) ||
        (await prisma.beePlan.upsert({
          where: { id: DEFAULT_PLAN_ID },
          update: {},
          create: {
            id: DEFAULT_PLAN_ID,
            name: 'Scale',
            tier: 4,
            monthly_minutes: DEFAULT_PLAN_MINUTES,
            price_label: '$249 / mo',
            active: true,
          },
        }));

      const { start, end } = getMonthPeriodBounds(now);
      return prisma.$transaction(async (tx) => {
        const acct = await tx.beeMinuteAccount.upsert({
          where: { organization_id: orgId },
          update: {},
          create: {
            organization_id: orgId,
            plan_id: plan.id,
            period_start: start,
            period_end: end,
            plan_minutes_total: plan.monthly_minutes,
            plan_minutes_used: new Prisma.Decimal(0),
            bulk_minutes_balance: new Prisma.Decimal(0),
            payg_enabled: false,
            payg_rate_cents_per_min: DEFAULT_PAYG_RATE_CENTS,
            payg_cap_cents: null,
            payg_used_cents_this_period: 0,
          },
          include: { plan: true },
        });
        await tx.beeMinuteLedger.create({
          data: {
            organization_id: orgId,
            type: 'plan_grant',
            bucket: 'plan',
            minutes_delta: new Prisma.Decimal(plan.monthly_minutes),
            cents_delta: 0,
            actor: 'system',
            reason: `Initial ${plan.name} plan grant`,
          },
        });
        return acct;
      });
    }

    if (now > existing.period_end) {
      return this.resetPeriod(orgId, 'system', 'Automatic billing period reset', now);
    }

    return existing;
  }

  static async resetPeriod(
    orgId: string,
    actor: string = 'system',
    reason: string = 'Billing period reset',
    now: Date = new Date()
  ) {
    // Settle any remaining unbilled PAYG balance (>= $0.50 Stripe minimum) before resetting counters
    await BeeStripeService.settleUnbilledPayg(orgId, {
      minChargeCents: PAYG_MIN_SETTLEMENT_CENTS,
    }).catch((err) => {
      logger.warn(`[BeeMinutesService] End-of-cycle PAYG settlement warning for org ${orgId}:`, err);
    });

    const { start, end } = getMonthPeriodBounds(now);
    return prisma.$transaction(async (tx) => {
      const acct = await tx.beeMinuteAccount.findUnique({
        where: { organization_id: orgId },
        include: { plan: true },
      });
      if (!acct) {
        throw new Error(`No bee_minute_accounts row found for org ${orgId}`);
      }
      const monthlyMinutes = acct.plan?.monthly_minutes ?? acct.plan_minutes_total;

      await tx.beeMinuteLedger.create({
        data: {
          organization_id: orgId,
          type: 'plan_reset',
          bucket: 'plan',
          minutes_delta: new Prisma.Decimal(monthlyMinutes),
          cents_delta: 0,
          actor,
          reason,
        },
      });

      return tx.beeMinuteAccount.update({
        where: { organization_id: orgId },
        data: {
          period_start: start,
          period_end: end,
          plan_minutes_total: monthlyMinutes,
          plan_minutes_used: new Prisma.Decimal(0),
          payg_used_cents_this_period: 0,
          payg_billed_cents_this_period: 0,
        },
        include: { plan: true },
      });
    });
  }

  /**
   * Atomically debits minutes for a completed call using the Postgres `bee_debit_call`
   * RPC (with `SELECT ... FOR UPDATE` + idempotent `(call_id, bucket)` unique key).
   */
  static async debitCall(
    orgId: string,
    callId: string,
    durationSeconds: number | null | undefined
  ): Promise<DebitBucketResult> {
    const safeDuration = Math.max(0, Math.round(Number(durationSeconds) || 0));
    try {
      const rows = await prisma.$queryRaw<
        Array<{
          plan_used: any;
          bulk_used: any;
          payg_minutes: any;
          payg_cents: number;
          remaining_total: any;
          exhausted: boolean;
        }>
      >`SELECT * FROM "bee_debit_call"(${orgId}::uuid, ${callId}::uuid, ${safeDuration}::integer)`;

      if (rows[0]) {
        const result: DebitBucketResult = {
          planUsed: Number(rows[0].plan_used || 0),
          bulkUsed: Number(rows[0].bulk_used || 0),
          paygMinutes: Number(rows[0].payg_minutes || 0),
          paygCents: Number(rows[0].payg_cents || 0),
          remainingTotal: Number(rows[0].remaining_total || 0),
          exhausted: Boolean(rows[0].exhausted),
        };
        if (result.paygCents > 0) {
          void BeeStripeService.settleUnbilledPayg(orgId).catch(() => {});
        }
        return result;
      }
    } catch (rpcErr: any) {
      logger.warn(
        `[BeeMinutesService] bee_debit_call RPC unavailable, falling back to Prisma transaction: ${rpcErr?.message}`
      );
    }

    // Fallback transactional path (e.g. if DB RPC hasn't been deployed yet)
    const billableMinutes = computeBillableMinutes(safeDuration);
    await this.ensureAccount(orgId);

    const res = await prisma.$transaction(async (tx) => {
      const existingLedger = await tx.beeMinuteLedger.findMany({
        where: { call_id: callId },
      });
      const acct = await tx.beeMinuteAccount.findUniqueOrThrow({
        where: { organization_id: orgId },
      });

      if (existingLedger.length > 0) {
        const planLeft = Math.max(0, acct.plan_minutes_total - Number(acct.plan_minutes_used));
        const bulkLeft = Math.max(0, Number(acct.bulk_minutes_balance));
        return {
          planUsed: existingLedger
            .filter((l) => l.bucket === 'plan')
            .reduce((s, l) => s + Math.abs(Number(l.minutes_delta)), 0),
          bulkUsed: existingLedger
            .filter((l) => l.bucket === 'bulk')
            .reduce((s, l) => s + Math.abs(Number(l.minutes_delta)), 0),
          paygMinutes: existingLedger
            .filter((l) => l.bucket === 'payg')
            .reduce((s, l) => s + Math.abs(Number(l.minutes_delta)), 0),
          paygCents: existingLedger
            .filter((l) => l.bucket === 'payg')
            .reduce((s, l) => s + Number(l.cents_delta), 0),
          remainingTotal: planLeft + bulkLeft,
          exhausted: false,
        };
      }

      const debit = computeBucketDebit({
        billableMinutes,
        planTotal: acct.plan_minutes_total,
        planUsed: Number(acct.plan_minutes_used),
        bulkBalance: Number(acct.bulk_minutes_balance),
        paygEnabled: acct.payg_enabled,
        paygRateCentsPerMin: acct.payg_rate_cents_per_min,
        paygCapCents: acct.payg_cap_cents,
        paygUsedCents: acct.payg_used_cents_this_period,
      });

      if (debit.planUsed > 0) {
        await tx.beeMinuteLedger.create({
          data: {
            organization_id: orgId,
            type: 'call_debit',
            bucket: 'plan',
            minutes_delta: new Prisma.Decimal(-debit.planUsed),
            cents_delta: 0,
            call_id: callId,
            actor: 'system',
            reason: 'Bee call debit (plan)',
          },
        });
      }
      if (debit.bulkUsed > 0) {
        await tx.beeMinuteLedger.create({
          data: {
            organization_id: orgId,
            type: 'call_debit',
            bucket: 'bulk',
            minutes_delta: new Prisma.Decimal(-debit.bulkUsed),
            cents_delta: 0,
            call_id: callId,
            actor: 'system',
            reason: 'Bee call debit (bulk)',
          },
        });
      }
      if (debit.paygMinutes > 0) {
        await tx.beeMinuteLedger.create({
          data: {
            organization_id: orgId,
            type: 'payg_charge',
            bucket: 'payg',
            minutes_delta: new Prisma.Decimal(-debit.paygMinutes),
            cents_delta: debit.paygCents,
            call_id: callId,
            actor: 'system',
            reason: 'Bee call debit (payg)',
          },
        });
      }

      await tx.beeMinuteAccount.update({
        where: { organization_id: orgId },
        data: {
          plan_minutes_used: { increment: new Prisma.Decimal(debit.planUsed) },
          bulk_minutes_balance: {
            set: Math.max(0, Number(acct.bulk_minutes_balance) - debit.bulkUsed),
          },
          payg_used_cents_this_period: { increment: debit.paygCents },
        },
      });

      return debit;
    });
    // Trigger mid-cycle PAYG settlement if unbilled balance crossed threshold
    if (res.paygCents > 0) {
      void BeeStripeService.settleUnbilledPayg(orgId).catch(() => {});
    }
    return res;
  }

  static async canDial(orgId: string): Promise<CanDialResult> {
    try {
      const rows = await prisma.$queryRaw<
        Array<{
          can_dial: boolean;
          reason: string;
          plan_left: any;
          bulk_balance: any;
          payg_headroom_cents: number;
        }>
      >`SELECT * FROM "bee_can_dial"(${orgId}::uuid)`;

      if (rows[0]) {
        return {
          canDial: Boolean(rows[0].can_dial),
          reason: String(rows[0].reason || 'OK'),
          planLeft: Number(rows[0].plan_left || 0),
          bulkBalance: Number(rows[0].bulk_balance || 0),
          paygHeadroomCents: Number(rows[0].payg_headroom_cents || 0),
        };
      }
    } catch {
      // Fallback to Prisma evaluation
    }

    const acct = await this.ensureAccount(orgId);
    if (acct.payg_payment_failed && acct.plan_minutes_total - Number(acct.plan_minutes_used) <= 0 && Number(acct.bulk_minutes_balance) <= 0) {
      return {
        canDial: false,
        reason: 'PAYG payment failed — update card',
        planLeft: 0,
        bulkBalance: 0,
        paygHeadroomCents: 0,
      };
    }
    return evaluateCanDial({
      planTotal: acct.plan_minutes_total,
      planUsed: Number(acct.plan_minutes_used),
      bulkBalance: Number(acct.bulk_minutes_balance),
      paygEnabled: acct.payg_enabled,
      paygRateCentsPerMin: acct.payg_rate_cents_per_min,
      paygCapCents: acct.payg_cap_cents,
      paygUsedCents: acct.payg_used_cents_this_period,
    });
  }

  static async getUsageSummary(orgId: string, canManage: boolean) {
    const now = new Date();
    const acct = await this.ensureAccount(orgId, now);

    const [queuedCalls, periodCalls, paygLedger, plans, orgBilling] = await Promise.all([
      prisma.beeQueueItem.count({
        where: { organization_id: orgId, status: 'scheduled' },
      }),
      prisma.beeCallLog.findMany({
        where: {
          organization_id: orgId,
          called_at: { gte: acct.period_start, lte: acct.period_end },
        },
        select: { id: true, duration_seconds: true, is_answered: true },
      }),
      prisma.beeMinuteLedger.findMany({
        where: {
          organization_id: orgId,
          bucket: 'payg',
          created_at: { gte: acct.period_start, lte: acct.period_end },
        },
        include: {
          call_log: {
            select: {
              id: true,
              called_at: true,
              customer_name: true,
              duration_seconds: true,
              outcome: true,
              agent_id: true,
            },
          },
        },
        orderBy: { created_at: 'desc' },
        take: 100,
      }),
      prisma.beePlan.findMany({
        where: { active: true },
        orderBy: { tier: 'asc' },
      }),
      prisma.organization.findUnique({
        where: { id: orgId },
        select: {
          stripe_default_payment_method_id: true,
          bee_card_brand: true,
          bee_card_last4: true,
        },
      }),
    ]);

    const planTotal = acct.plan_minutes_total;
    const planUsed = Math.max(0, Number(acct.plan_minutes_used));
    const bulkBalance = Math.max(0, Number(acct.bulk_minutes_balance));
    const paygRate = acct.payg_rate_cents_per_min / 100;
    const paygCap = acct.payg_cap_cents !== null ? acct.payg_cap_cents / 100 : 0;
    const paygSpent = acct.payg_used_cents_this_period / 100;

    const totalPeriodMs = Math.max(86_400_000, acct.period_end.getTime() - acct.period_start.getTime());
    const daysInCycle = Math.max(1, Math.round(totalPeriodMs / 86_400_000));
    const elapsedMs = Math.max(0, now.getTime() - acct.period_start.getTime());
    const daysElapsed = Math.min(daysInCycle, Math.max(1, Math.floor(elapsedMs / 86_400_000) + 1));

    const paygMinutesBilled = paygLedger.reduce((s, l) => s + Math.abs(Number(l.minutes_delta)), 0);
    const totalUsed = planUsed + paygMinutesBilled;
    const dailyPace = daysElapsed > 0 ? totalUsed / daysElapsed : 0;
    const projectedMinutes = Math.round(dailyPace * daysInCycle);

    const planLeft = Math.max(0, planTotal - planUsed);
    const prepaidLeft = planLeft + bulkBalance;
    const dialStatus = evaluateCanDial({
      planTotal,
      planUsed,
      bulkBalance,
      paygEnabled: acct.payg_enabled,
      paygRateCentsPerMin: acct.payg_rate_cents_per_min,
      paygCapCents: acct.payg_cap_cents,
      paygUsedCents: acct.payg_used_cents_this_period,
    });

    let status:
      | 'on_pace'
      | 'at_risk'
      | 'using_extra'
      | 'billing_per_minute'
      | 'too_early'
      | 'paused_no_minutes'
      | 'paused_cap_reached' = 'on_pace';

    if (!dialStatus.canDial) {
      status = acct.payg_enabled ? 'paused_cap_reached' : 'paused_no_minutes';
    } else if (daysElapsed < 3) {
      status = 'too_early';
    } else if (prepaidLeft <= 0 && acct.payg_enabled) {
      status = 'billing_per_minute';
    } else if (projectedMinutes > planTotal + bulkBalance) {
      status = acct.payg_enabled ? 'billing_per_minute' : 'at_risk';
    } else if (projectedMinutes > planTotal) {
      status = 'using_extra';
    }

    const totalDurSec = periodCalls.reduce((s, c) => s + (c.duration_seconds || 0), 0);
    const avgCallMinutes =
      periodCalls.length > 0 ? Number((totalDurSec / periodCalls.length / 60).toFixed(2)) : 0.9;

    const paygCallLog = paygLedger
      .filter((l) => l.call_log)
      .map((l) => ({
        id: l.id,
        calledAt: l.call_log!.called_at.toISOString(),
        customerName: l.call_log!.customer_name,
        agentName: 'Bee Agent',
        durationSeconds: l.call_log!.duration_seconds,
        billedMinutes: Math.abs(Number(l.minutes_delta)),
        cost: l.cents_delta / 100,
        outcome: l.call_log!.outcome,
      }));

    const resetsAtDate = new Date(acct.period_end.getTime() + 86_400_000);
    const paygMinutesLeftUnderCap =
      acct.payg_enabled && acct.payg_cap_cents !== null && acct.payg_rate_cents_per_min > 0
        ? Math.max(0, Math.floor((acct.payg_cap_cents - acct.payg_used_cents_this_period) / acct.payg_rate_cents_per_min))
        : 0;

    return {
      plan: {
        id: acct.plan_id,
        name: acct.plan?.name ?? 'Pro',
        tier: acct.plan?.tier ?? 3,
        includedMinutes: planTotal,
        usedMinutes: planUsed,
      },
      cycle: {
        start: formatShortDate(acct.period_start),
        end: formatShortDate(acct.period_end),
        dayOfCycle: daysElapsed,
        daysInCycle,
        resetsAt: formatShortDate(resetsAtDate),
      },
      minutesUsed: planUsed,
      extra: {
        availableMinutes: bulkBalance,
        boughtMinutes: bulkBalance,
        usedThisCycleMinutes: 0,
      },
      payg: {
        enabled: acct.payg_enabled,
        ratePerMinute: paygRate,
        capAmount: paygCap,
        spentAmount: paygSpent,
        minutesLeftUnderCap: paygMinutesLeftUnderCap,
        billedMinutes: paygMinutesBilled,
        callsCount: paygCallLog.length,
        callLog: paygCallLog,
      },
      projection: {
        projectedMinutes,
      },
      status,
      canDial: dialStatus.canDial,
      canDialReason: dialStatus.reason,
      queuedCalls,
      avgCallMinutes,
      canManage,
      currency: 'USD',
      paymentMethod: {
        hasCard: Boolean(orgBilling?.stripe_default_payment_method_id),
        brand: orgBilling?.bee_card_brand ?? null,
        last4: orgBilling?.bee_card_last4 ?? null,
      },
      paygPaymentFailed: Boolean(acct.payg_payment_failed),
      plans: plans.map((p) => ({
        id: p.id,
        name: p.name,
        tier: p.tier,
        includedMinutes: p.monthly_minutes,
        priceLabel: p.price_label,
        isCurrent: p.id === acct.plan_id,
      })),
    };
  }

  static async getLedger(orgId: string, limit: number = 50) {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = await prisma.beeMinuteLedger.findMany({
      where: { organization_id: orgId },
      include: {
        call_log: {
          select: {
            id: true,
            customer_name: true,
            duration_seconds: true,
            called_at: true,
            outcome: true,
          },
        },
      },
      orderBy: { created_at: 'desc' },
      take: safeLimit,
    });

    return rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at.toISOString(),
      type: r.type,
      bucket: r.bucket,
      minutesDelta: Number(r.minutes_delta),
      centsDelta: r.cents_delta,
      callId: r.call_id,
      customerName: r.call_log?.customer_name ?? null,
      durationSeconds: r.call_log?.duration_seconds ?? null,
      actor: r.actor,
      reason: r.reason,
    }));
  }

  static async updatePaygSettings(
    orgId: string,
    actor: string,
    input: { enabled: boolean; capCents: number | null; rateCents?: number }
  ) {
    const acct = await this.ensureAccount(orgId);
    if (
      input.enabled &&
      input.capCents !== null &&
      input.capCents < acct.payg_used_cents_this_period
    ) {
      throw new Error(
        `Cap can't be lower than the $${(acct.payg_used_cents_this_period / 100).toFixed(2)} already used this cycle.`
      );
    }

    return prisma.$transaction(async (tx) => {
      const updated = await tx.beeMinuteAccount.update({
        where: { organization_id: orgId },
        data: {
          payg_enabled: input.enabled,
          payg_cap_cents: input.enabled ? input.capCents : null,
          ...(input.rateCents !== undefined ? { payg_rate_cents_per_min: input.rateCents } : {}),
        },
      });

      await tx.beeMinuteLedger.create({
        data: {
          organization_id: orgId,
          type: 'adjustment',
          bucket: 'payg',
          minutes_delta: new Prisma.Decimal(0),
          cents_delta: 0,
          actor,
          reason: input.enabled
            ? `PAYG enabled (cap: ${
                input.capCents === null ? 'uncapped' : `$${(input.capCents / 100).toFixed(2)}`
              })`
            : 'PAYG disabled',
        },
      });

      return updated;
    });
  }
}
