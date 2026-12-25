import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BeeMinutesService,
  computeBillableMinutes,
  computeBucketDebit,
  evaluateCanDial,
} from '../services/bee/beeMinutesService';
import { parseBeeMinutesCliArgs } from '../../scripts/bee-minutes';
import { prisma } from '../lib/prisma';

describe('Bee Minutes — rounding, bucket debit & dial gate', () => {
  it('rounds billable duration UP to nearest minute and treats <= 0s as 0', () => {
    expect(computeBillableMinutes(0)).toBe(0);   // 0:00 -> 0
    expect(computeBillableMinutes(-5)).toBe(0);
    expect(computeBillableMinutes(null)).toBe(0);
    expect(computeBillableMinutes(1)).toBe(1);   // 0:01 -> 1
    expect(computeBillableMinutes(60)).toBe(1);  // 1:00 -> 1
    expect(computeBillableMinutes(61)).toBe(2);  // 1:01 -> 2
    expect(computeBillableMinutes(145)).toBe(3); // 2:25 -> 3
    // Round per call, never the total: two 1:01 calls = 2 + 2 = 4 (not ceil(122/60) = 3)
    expect(computeBillableMinutes(61) + computeBillableMinutes(61)).toBe(4);
  });

  it('charges duplicate call events for the same call_id only once', async () => {
    const ledgerRows: Array<{
      organization_id: string;
      type: string;
      bucket: string;
      minutes_delta: any;
      cents_delta: number;
      call_id: string;
    }> = [];
    let planUsed = 0;

    const queryRawSpy = vi
      .spyOn(prisma, '$queryRaw')
      .mockRejectedValue(new Error('RPC unavailable in unit test'));
    const findAcctSpy = vi.spyOn(prisma.beeMinuteAccount, 'findUnique').mockResolvedValue({
      organization_id: 'org-dup',
      plan_id: 'scale',
      period_start: new Date('2026-12-01T00:00:00Z'),
      period_end: new Date('2026-12-31T23:59:59Z'),
      plan_minutes_total: 300,
      plan_minutes_used: 0 as any,
      bulk_minutes_balance: 0 as any,
      payg_enabled: false,
      payg_rate_cents_per_min: 20,
      payg_cap_cents: null,
      payg_used_cents_this_period: 0,
      payg_billed_cents_this_period: 0,
      payg_payment_failed: false,
      updated_at: new Date(),
      plan: { id: 'scale', name: 'Scale', tier: 4, monthly_minutes: 300, price_label: '$249 / mo', active: true },
    } as any);

    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation(async (fn: any) => {
      const tx = {
        beeMinuteLedger: {
          findMany: async ({ where }: any) =>
            ledgerRows.filter((r) => r.call_id === where.call_id),
          create: async ({ data }: any) => {
            ledgerRows.push(data);
            return data;
          },
        },
        beeMinuteAccount: {
          findUniqueOrThrow: async () => ({
            organization_id: 'org-dup',
            plan_minutes_total: 300,
            plan_minutes_used: planUsed,
            bulk_minutes_balance: 0,
            payg_enabled: false,
            payg_rate_cents_per_min: 20,
            payg_cap_cents: null,
            payg_used_cents_this_period: 0,
          }),
          update: async ({ data }: any) => {
            planUsed += Number(data.plan_minutes_used?.increment ?? 0);
            return {};
          },
        },
      };
      return fn(tx);
    });

    try {
      const first = await BeeMinutesService.debitCall('org-dup', 'call-145', 145);
      const second = await BeeMinutesService.debitCall('org-dup', 'call-145', 145);

      expect(first.planUsed).toBe(3);
      expect(second.planUsed).toBe(3);
      expect(planUsed).toBe(3);
      expect(ledgerRows).toHaveLength(1);
    } finally {
      queryRawSpy.mockRestore();
      findAcctSpy.mockRestore();
      txSpy.mockRestore();
    }
  });

  it('debits plan-only when plan has sufficient minutes', () => {
    const res = computeBucketDebit({
      billableMinutes: 3,
      planTotal: 600,
      planUsed: 297,
      bulkBalance: 100,
      paygEnabled: false,
      paygRateCentsPerMin: 15,
      paygCapCents: null,
      paygUsedCents: 0,
    });
    expect(res).toEqual({
      planUsed: 3,
      bulkUsed: 0,
      paygMinutes: 0,
      paygCents: 0,
      remainingTotal: 400, // (600 - 300) + 100
      exhausted: false,
    });
  });

  it('spills from plan into bulk minutes', () => {
    const res = computeBucketDebit({
      billableMinutes: 5,
      planTotal: 600,
      planUsed: 598,
      bulkBalance: 50,
      paygEnabled: false,
      paygRateCentsPerMin: 15,
      paygCapCents: null,
      paygUsedCents: 0,
    });
    expect(res).toEqual({
      planUsed: 2,
      bulkUsed: 3,
      paygMinutes: 0,
      paygCents: 0,
      remainingTotal: 47,
      exhausted: false,
    });
  });

  it('spills from bulk into PAYG up to cap', () => {
    const res = computeBucketDebit({
      billableMinutes: 6,
      planTotal: 600,
      planUsed: 600,
      bulkBalance: 2,
      paygEnabled: true,
      paygRateCentsPerMin: 15,
      paygCapCents: 100, // $1.00 cap
      paygUsedCents: 55, // $0.45 left -> max 3 mins @ $0.15/min
    });
    expect(res).toEqual({
      planUsed: 0,
      bulkUsed: 2,
      paygMinutes: 3,
      paygCents: 45,
      remainingTotal: 0,
      exhausted: true, // 1 minute short due to cap
    });
  });

  it('flags exhausted when prepaid is 0 and PAYG is off', () => {
    const res = computeBucketDebit({
      billableMinutes: 2,
      planTotal: 600,
      planUsed: 600,
      bulkBalance: 0,
      paygEnabled: false,
      paygRateCentsPerMin: 15,
      paygCapCents: null,
      paygUsedCents: 0,
    });
    expect(res).toEqual({
      planUsed: 0,
      bulkUsed: 0,
      paygMinutes: 0,
      paygCents: 0,
      remainingTotal: 0,
      exhausted: true,
    });
  });

  it('evaluates bee_can_dial across plan, bulk, PAYG headroom, and exhausted states', () => {
    expect(
      evaluateCanDial({
        planTotal: 600,
        planUsed: 600,
        bulkBalance: 0,
        paygEnabled: false,
        paygRateCentsPerMin: 15,
        paygCapCents: null,
        paygUsedCents: 0,
      })
    ).toMatchObject({ canDial: false, reason: 'Out of Bee minutes' });

    expect(
      evaluateCanDial({
        planTotal: 600,
        planUsed: 600,
        bulkBalance: 10,
        paygEnabled: false,
        paygRateCentsPerMin: 15,
        paygCapCents: null,
        paygUsedCents: 0,
      })
    ).toMatchObject({ canDial: true, bulkBalance: 10 });

    expect(
      evaluateCanDial({
        planTotal: 600,
        planUsed: 600,
        bulkBalance: 0,
        paygEnabled: true,
        paygRateCentsPerMin: 15,
        paygCapCents: 500,
        paygUsedCents: 490,
      })
    ).toMatchObject({ canDial: false, reason: 'PAYG spend cap reached' });

    expect(
      evaluateCanDial({
        planTotal: 600,
        planUsed: 600,
        bulkBalance: 0,
        paygEnabled: true,
        paygRateCentsPerMin: 15,
        paygCapCents: 500,
        paygUsedCents: 450,
      })
    ).toMatchObject({ canDial: true, paygHeadroomCents: 50 });
  });
});

describe('Bee Minutes Admin CLI argument parser', () => {
  it('parses add, remove, payg, and dry-run flags accurately', () => {
    const addArgs = parseBeeMinutesCliArgs([
      'add',
      '--org',
      'org-123',
      '--minutes',
      '500',
      '--reason',
      'Bought 500 pack',
      '--by',
      'umer',
      '--dry-run',
    ]);
    expect(addArgs).toMatchObject({
      command: 'add',
      org: 'org-123',
      minutes: 500,
      reason: 'Bought 500 pack',
      by: 'cli:umer',
      dryRun: true,
    });

    const paygArgs = parseBeeMinutesCliArgs([
      'payg',
      '--org',
      'org-123',
      '--enable',
      '--rate-cents',
      '12',
      '--cap-cents',
      '5000',
    ]);
    expect(paygArgs).toMatchObject({
      command: 'payg',
      org: 'org-123',
      enablePayg: true,
      rateCents: 12,
      capCents: 5000,
    });
  });
});
