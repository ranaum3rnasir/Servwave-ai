import { describe, it, expect } from 'vitest';
import { computeJobBilling } from '../lib/jobBilling';
import {
  addWarrantyTermToYmd,
  calculateExpiringWarranties,
  classifyQueueCallStatus,
  computeJobValueCents,
  diffYmdDays,
  getCalendarDateInTz,
  type BeeSettingTermInput,
  type ExpiringWarrantyJobInput,
  type ExpiringWarrantyQueueInput,
} from '../services/bee/expiringWarranties';

describe('expiringWarranties pure calculations', () => {
  describe('A. Expiration date', () => {
    it('calculates day-based term (365 days)', () => {
      expect(addWarrantyTermToYmd('2026-01-01', { value: 365, unit: 'days' })).toBe('2027-01-01');
      expect(addWarrantyTermToYmd('2024-01-01', { value: 365, unit: 'days' })).toBe('2024-12-31');
    });

    it('calculates month-based term (12 months)', () => {
      expect(addWarrantyTermToYmd('2026-03-15', { value: 12, unit: 'months' })).toBe('2027-03-15');
    });

    it('clamps month-end dates on shorter target months (Jan 31 + 1 month)', () => {
      expect(addWarrantyTermToYmd('2025-01-31', { value: 1, unit: 'months' })).toBe('2025-02-28');
      expect(addWarrantyTermToYmd('2024-01-31', { value: 1, unit: 'months' })).toBe('2024-02-29');
    });

    it('clamps year-based term on Feb 29 to Feb 28 the next year', () => {
      expect(addWarrantyTermToYmd('2024-02-29', { value: 1, unit: 'years' })).toBe('2025-02-28');
    });

    it('excludes jobs with no completion date and cancelled/void jobs', () => {
      const setting: BeeSettingTermInput = {
        timezone: 'America/New_York',
        setup_config: { warrantyTerm: { value: 12, unit: 'months' } },
      };
      const jobs: ExpiringWarrantyJobInput[] = [
        { id: 'no-comp', status: 'COMPLETED', completed_at: null, estimate: { total_amount: 100 } },
        { id: 'cancelled-status', status: 'CANCELLED', completed_at: '2025-12-20T15:00:00Z', estimate: { total_amount: 100 } },
        { id: 'cancelled-stamp', status: 'DONE', completed_at: '2025-12-20T15:00:00Z', cancelled_at: '2025-12-21T00:00:00Z', estimate: { total_amount: 100 } },
        { id: 'valid', status: 'DONE', completed_at: '2025-12-20T15:00:00Z', estimate: { total_amount: 250 } },
      ];
      const res = calculateExpiringWarranties({
        now: new Date('2026-12-12T15:00:00Z'),
        timeZone: 'America/New_York',
        setting,
        jobs,
        queueByJobId: new Map(),
      });
      expect(res.totals.count).toBe(1);
      expect(res.totals.jobValue).toBe(250);
    });

    it('reflects changes to the warranty term in settings immediately (no hardcoded term)', () => {
      const jobs: ExpiringWarrantyJobInput[] = [
        { id: 'j1', status: 'DONE', completed_at: '2026-06-20T15:00:00Z', estimate: { total_amount: 500 } },
      ];
      const now = new Date('2026-12-12T15:00:00Z');

      const res6m = calculateExpiringWarranties({
        now,
        timeZone: 'America/New_York',
        setting: { setup_config: { warrantyTerm: { value: 6, unit: 'months' } } },
        jobs,
        queueByJobId: new Map(),
      });
      expect(res6m.totals.count).toBe(1);
      expect(res6m.windows[0]!.count).toBe(1); // 2026-12-20 is 8 days from 2026-12-12

      const res12m = calculateExpiringWarranties({
        now,
        timeZone: 'America/New_York',
        setting: { setup_config: { warrantyTerm: { value: 12, unit: 'months' } } },
        jobs,
        queueByJobId: new Map(),
      });
      expect(res12m.totals.count).toBe(0); // 2027-06-20 is > 90 days away
    });
  });

  describe('B. Assigning windows and timezone boundaries', () => {
    const setting: BeeSettingTermInput = {
      timezone: 'America/New_York',
      setup_config: { warrantyTerm: { value: 30, unit: 'days' } },
    };
    const now = new Date('2026-12-12T15:00:00Z'); // 2026-12-12 in America/New_York

    it('assigns boundary days to the exact expected windows and excludes <0 or >90', () => {
      // With term = 30 days: completed_at = expDate - 30 days
      const makeJob = (id: string, expYmd: string): ExpiringWarrantyJobInput => {
        const [y, m, d] = expYmd.split('-').map(Number);
        const comp = new Date(Date.UTC(y!, m! - 1, d! - 30, 15, 0, 0));
        return { id, status: 'DONE', completed_at: comp, estimate: { total_amount: 100 } };
      };

      const jobs: ExpiringWarrantyJobInput[] = [
        makeJob('yesterday', '2026-12-11'), // -1 -> excluded
        makeJob('today', '2026-12-12'),     // 0 -> 0-30
        makeJob('day30', '2027-01-11'),     // 30 -> 0-30
        makeJob('day31', '2027-01-12'),     // 31 -> 31-60
        makeJob('day60', '2027-02-10'),     // 60 -> 31-60
        makeJob('day61', '2027-02-11'),     // 61 -> 61-90
        makeJob('day90', '2027-03-12'),     // 90 -> 61-90
        makeJob('day91', '2027-03-13'),     // 91 -> excluded
      ];

      const res = calculateExpiringWarranties({
        now,
        timeZone: 'America/New_York',
        setting,
        jobs,
        queueByJobId: new Map(),
      });

      expect(res.windows[0]!.count).toBe(2); // today, day30
      expect(res.windows[1]!.count).toBe(2); // day31, day60
      expect(res.windows[2]!.count).toBe(2); // day61, day90
      expect(res.totals.count).toBe(6);
    });

    it('handles midnight UTC boundary differently in Asia/Karachi (+05) vs America/New_York (-05)', () => {
      // 2026-11-12T01:00:00Z is:
      // - 2026-11-12 06:00 in Asia/Karachi -> +30 days = 2026-12-12 (day 0 on 2026-12-12 -> included in 0-30)
      // - 2026-11-11 20:00 in America/New_York -> +30 days = 2026-12-11 (yesterday on 2026-12-12 -> excluded!)
      const completedAt = new Date('2026-11-12T01:00:00Z');
      const testNow = new Date('2026-12-12T12:00:00Z');
      const jobs: ExpiringWarrantyJobInput[] = [
        { id: 'tz-job', status: 'DONE', completed_at: completedAt, estimate: { total_amount: 100 } },
      ];

      const resKarachi = calculateExpiringWarranties({
        now: testNow,
        timeZone: 'Asia/Karachi',
        setting: { setup_config: { warrantyTerm: { value: 30, unit: 'days' } } },
        jobs,
        queueByJobId: new Map(),
      });
      expect(resKarachi.windows[0]!.count).toBe(1);

      const resNy = calculateExpiringWarranties({
        now: testNow,
        timeZone: 'America/New_York',
        setting: { setup_config: { warrantyTerm: { value: 30, unit: 'days' } } },
        jobs,
        queueByJobId: new Map(),
      });
      expect(resNy.totals.count).toBe(0);
    });

    it('places every warranty into at most one window (property check across 120 days)', () => {
      const jobs: ExpiringWarrantyJobInput[] = Array.from({ length: 120 }, (_, i) => {
        const dt = new Date(Date.UTC(2026, 10, 1 + i, 15, 0, 0));
        return { id: `p-${i}`, status: 'DONE', completed_at: dt, estimate: { total_amount: 10 } };
      });
      const res = calculateExpiringWarranties({
        now,
        timeZone: 'America/New_York',
        setting,
        jobs,
        queueByJobId: new Map(),
      });
      const sumWindows = res.windows.reduce((s, w) => s + w.count, 0);
      expect(sumWindows).toBe(res.totals.count);
      expect(res.totals.count).toBe(91); // days 0..90 inclusive
    });
  });

  describe('C. Job value', () => {
    it('sums decimal values in integer cents with no float rounding errors (0.10 + 0.20 = 0.30)', () => {
      const jobs: ExpiringWarrantyJobInput[] = [
        { id: 'a', status: 'DONE', completed_at: '2026-12-01T15:00:00Z', invoices: [{ total_amount: 0.10, voided_at: null }] },
        { id: 'b', status: 'DONE', completed_at: '2026-12-02T15:00:00Z', invoices: [{ total_amount: 0.20, voided_at: null }] },
        { id: 'c', status: 'DONE', completed_at: '2026-12-03T15:00:00Z', invoices: [{ total_amount: 19.99, voided_at: null }] },
      ];
      const res = calculateExpiringWarranties({
        now: new Date('2026-12-12T15:00:00Z'),
        timeZone: 'America/New_York',
        setting: { setup_config: { warrantyTerm: { value: 30, unit: 'days' } } },
        jobs,
        queueByJobId: new Map(),
      });
      expect(res.totals.jobValue).toBe(20.29);
      expect(res.totals.jobValue).toBe(res.windows.reduce((s, w) => s + w.jobValue, 0));
    });

    it('counts null/missing job value as 0 and increments missingJobValueCount', () => {
      const jobs: ExpiringWarrantyJobInput[] = [
        { id: 'missing', status: 'DONE', completed_at: '2026-12-01T15:00:00Z' },
        { id: 'present', status: 'DONE', completed_at: '2026-12-02T15:00:00Z', estimate: { total_amount: 150 } },
      ];
      const res = calculateExpiringWarranties({
        now: new Date('2026-12-12T15:00:00Z'),
        timeZone: 'America/New_York',
        setting: { setup_config: { warrantyTerm: { value: 30, unit: 'days' } } },
        jobs,
        queueByJobId: new Map(),
      });
      expect(res.windows[0]!.missingJobValueCount).toBe(1);
      expect(res.windows[0]!.jobValue).toBe(150);
    });

    it('uses the same job total as computeJobBilling for multi-line jobs with tax and discount', () => {
      const job: ExpiringWarrantyJobInput = {
        id: 'multi-line',
        status: 'DONE',
        completed_at: '2026-12-01T15:00:00Z',
        tax_rate: 0.0825,
        discount_amount: 25,
        customer: { tax_exempt: false },
        job_line_items: [
          { quantity: 2, unit_price: 120.5, is_taxable: true },
          { quantity: 1, unit_price: 75, is_taxable: false },
        ],
        invoices: [],
      };
      const expected = computeJobBilling({
        lines: job.job_line_items!.map((l) => ({
          quantity: Number(l.quantity),
          unit_price: Number(l.unit_price),
          is_taxable: l.is_taxable,
        })),
        scopes: [],
        taxRate: 0.0825,
        taxExempt: false,
        discountAmount: 25,
        invoices: [],
      });
      const { cents } = computeJobValueCents(job);
      expect(cents / 100).toBe(expected.total);
    });
  });

  describe('D. Call status classification', () => {
    it('classifies each outcome and queue state accurately', () => {
      expect(classifyQueueCallStatus(null)).toBe('inQueue');
      expect(classifyQueueCallStatus({ id: 'q1', call_logs: [] })).toBe('inQueue');
      expect(classifyQueueCallStatus({ id: 'q2', call_logs: [{ outcome: 'CALLBACK_REQUESTED', called_at: '2026-12-01T10:00:00Z' }] })).toBe('inQueue');
      expect(classifyQueueCallStatus({ id: 'q3', call_logs: [{ outcome: 'HANDOFF_HUMAN', called_at: '2026-12-01T10:00:00Z' }] })).toBe('inQueue');
      expect(classifyQueueCallStatus({ id: 'q4', call_logs: [{ outcome: 'INTERESTED_WARRANTY', called_at: '2026-12-01T10:00:00Z' }] })).toBe('opportunity');
      expect(classifyQueueCallStatus({ id: 'q5', call_logs: [{ outcome: 'NOT_INTERESTED', called_at: '2026-12-01T10:00:00Z' }] })).toBe('didntConvert');
      expect(classifyQueueCallStatus({ id: 'q6', call_logs: [{ outcome: 'ALREADY_COVERED', called_at: '2026-12-01T10:00:00Z' }] })).toBe('didntConvert');
      expect(classifyQueueCallStatus({ id: 'q7', call_logs: [{ outcome: 'DNC_REQUESTED', called_at: '2026-12-01T10:00:00Z' }] })).toBe('didntConvert');
      expect(classifyQueueCallStatus({ id: 'q8', call_logs: [{ outcome: 'WRONG_NUMBER', called_at: '2026-12-01T10:00:00Z' }] })).toBe('didntConvert');
      expect(classifyQueueCallStatus({ id: 'q9', call_logs: [{ outcome: 'NO_ANSWER', called_at: '2026-12-01T10:00:00Z' }] })).toBe('noAnswer');
      expect(classifyQueueCallStatus({ id: 'q10', call_logs: [{ outcome: 'INTERESTED_NEW_WORK', called_at: '2026-12-01T10:00:00Z' }] })).toBe('noAnswer');
      expect(classifyQueueCallStatus({ id: 'q11', call_logs: [{ outcome: 'OTHER', called_at: '2026-12-01T10:00:00Z' }] })).toBe('noAnswer');
    });

    it('uses the latest call outcome when multiple calls exist', () => {
      const oppThenLost: ExpiringWarrantyQueueInput = {
        id: 'q-multi-1',
        call_logs: [
          { outcome: 'INTERESTED_WARRANTY', called_at: '2026-12-01T10:00:00Z' },
          { outcome: 'NOT_INTERESTED', called_at: '2026-12-02T10:00:00Z' },
        ],
      };
      expect(classifyQueueCallStatus(oppThenLost)).toBe('didntConvert');

      const lostThenOpp: ExpiringWarrantyQueueInput = {
        id: 'q-multi-2',
        call_logs: [
          { outcome: 'NOT_INTERESTED', called_at: '2026-12-01T10:00:00Z' },
          { outcome: 'INTERESTED_WARRANTY', called_at: '2026-12-02T10:00:00Z' },
        ],
      };
      expect(classifyQueueCallStatus(lostThenOpp)).toBe('opportunity');
    });

    it('tracks unqueuedCount and ensures 4 status counts and values sum to window totals', () => {
      const jobs: ExpiringWarrantyJobInput[] = [
        { id: 'j-opp', status: 'DONE', completed_at: '2026-12-01T15:00:00Z', estimate: { total_amount: 400 } },
        { id: 'j-lost', status: 'DONE', completed_at: '2026-12-02T15:00:00Z', estimate: { total_amount: 200 } },
        { id: 'j-na', status: 'DONE', completed_at: '2026-12-03T15:00:00Z', estimate: { total_amount: 100 } },
        { id: 'j-unqueued', status: 'DONE', completed_at: '2026-12-04T15:00:00Z', estimate: { total_amount: 300 } },
      ];
      const queueByJobId = new Map<string, ExpiringWarrantyQueueInput>([
        ['j-opp', { id: 'q1', call_logs: [{ outcome: 'INTERESTED_WARRANTY', called_at: '2026-12-05T10:00:00Z' }] }],
        ['j-lost', { id: 'q2', call_logs: [{ outcome: 'NOT_INTERESTED', called_at: '2026-12-05T10:00:00Z' }] }],
        ['j-na', { id: 'q3', call_logs: [{ outcome: 'NO_ANSWER', called_at: '2026-12-05T10:00:00Z' }] }],
      ]);

      const res = calculateExpiringWarranties({
        now: new Date('2026-12-12T15:00:00Z'),
        timeZone: 'America/New_York',
        setting: { setup_config: { warrantyTerm: { value: 30, unit: 'days' } } },
        jobs,
        queueByJobId,
      });

      const w0 = res.windows[0]!;
      expect(w0.unqueuedCount).toBe(1);
      expect(w0.count).toBe(
        w0.statuses.opportunity.count +
          w0.statuses.didntConvert.count +
          w0.statuses.noAnswer.count +
          w0.statuses.inQueue.count
      );
      expect(w0.jobValue).toBe(
        w0.statuses.opportunity.jobValue +
          w0.statuses.didntConvert.jobValue +
          w0.statuses.noAnswer.jobValue +
          w0.statuses.inQueue.jobValue
      );
      expect(res.totals.opportunityCount).toBe(1);
      expect(res.totals.opportunityJobValue).toBe(400);
    });
  });

  it('resolves warranty start anchor dates for Invoice Sent, Payment Received, and Done', () => {
    const now = new Date('2026-12-12T15:00:00Z');
    const jobs: ExpiringWarrantyJobInput[] = [
      {
        id: 'inv-sent-only',
        status: 'UNSCHEDULED',
        completed_at: null,
        invoices: [
          {
            total_amount: 350,
            voided_at: null,
            status: 'SENT',
            sent_at: '2026-11-20T15:00:00Z',
            paid_at: null,
          },
        ],
      },
      {
        id: 'inv-paid',
        status: 'DONE',
        completed_at: '2026-11-10T15:00:00Z',
        invoices: [
          {
            total_amount: 500,
            voided_at: null,
            status: 'PAID',
            sent_at: '2026-11-15T15:00:00Z',
            paid_at: '2026-11-25T15:00:00Z',
          },
        ],
      },
    ];

    const resInvoiceSent = calculateExpiringWarranties({
      now,
      timeZone: 'America/New_York',
      setting: {
        setup_config: {
          warrantyStartsOn: 'Invoice Sent',
          warrantyTerm: { value: 30, unit: 'days' },
        },
      },
      jobs,
      queueByJobId: new Map(),
    });
    expect(resInvoiceSent.totals.count).toBe(2);
    expect(resInvoiceSent.totals.jobValue).toBe(850);

    const resPaymentReceived = calculateExpiringWarranties({
      now,
      timeZone: 'America/New_York',
      setting: {
        setup_config: {
          warrantyStartsOn: 'Payment Received',
          warrantyTerm: { value: 30, unit: 'days' },
        },
      },
      jobs,
      queueByJobId: new Map(),
    });
    expect(resPaymentReceived.totals.count).toBe(1);
    expect(resPaymentReceived.totals.jobValue).toBe(500);

    const resDone = calculateExpiringWarranties({
      now,
      timeZone: 'America/New_York',
      setting: {
        setup_config: {
          warrantyStartsOn: 'Done',
          warrantyTerm: { value: 30, unit: 'days' },
        },
      },
      jobs,
      queueByJobId: new Map(),
    });
    // inv-sent-only has completed_at=null -> excluded; inv-paid completed 2026-11-10 + 30d = 2026-12-10 -> expired
    expect(resDone.totals.count).toBe(0);
  });

  it('exposes getCalendarDateInTz and diffYmdDays consistently', () => {
    const ymd = getCalendarDateInTz(new Date('2026-12-12T23:30:00Z'), 'Asia/Karachi');
    expect(ymd).toBe('2026-12-13');
    expect(diffYmdDays('2026-12-12', '2026-12-13')).toBe(1);
  });
});
