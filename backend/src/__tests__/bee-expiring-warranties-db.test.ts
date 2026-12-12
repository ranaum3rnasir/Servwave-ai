/* =============================================================================
   Expiring Warranties API & Call Queue Parity — Real Database Integration Tests
   Requires TEST_DATABASE_URL (skips cleanly when unset, matching *-db.test.ts).
   ========================================================================== */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';

const { realClient } = vi.hoisted(() => {
  const dbUrl = process.env.TEST_DATABASE_URL;
  if (!dbUrl) return { realClient: undefined };
  const { PrismaClient } = require('@prisma/client') as typeof import('@prisma/client');
  return { realClient: new PrismaClient({ datasources: { db: { url: dbUrl } } }) };
});

vi.mock('../lib/prisma', () => ({ prisma: realClient }));

import { switchFixture } from './permission-switches-fixture';

const suite = realClient ? describe : describe.skip;

suite('GET /api/ai-farm/bee/expiring-warranties & Call queue parity (real DB)', () => {
  const db = realClient as PrismaClient;
  const fx = switchFixture(db, async () => (await import('../app.js')).default as never);

  let org1Token = '';
  let org1Id = '';
  let org2Id = '';

  const createdCustomerIds: string[] = [];
  const createdLocationIds: string[] = [];
  const createdJobIds: string[] = [];

  beforeAll(async () => {
    const org1 = await fx.createOrg({ name: 'Bee Expiring Org 1' });
    org1Id = org1.org.id;
    const owner1 = await fx.createUser(org1Id, 'OWNER');
    org1Token = fx.tokenFor(owner1);

    const org2 = await fx.createOrg({ name: 'Bee Expiring Org 2' });
    org2Id = org2.org.id;

    // Enable Bee entitlement on org1 (org1.features)
    await db.organization.update({
      where: { id: org1Id },
      data: {
        features: { bee: true, ai_farm: true },
        job_type_options: ['HVAC Service'],
      },
    });
    await db.organization.update({
      where: { id: org2Id },
      data: {
        features: { bee: true, ai_farm: true },
        job_type_options: ['HVAC Service'],
      },
    });

    await db.beeSetting.create({
      data: {
        organization_id: org1Id,
        is_active: true,
        timezone: 'America/New_York',
        setup_config: { warrantyTerm: { value: 30, unit: 'days' } },
        job_type_warranties: [
          { job_type: 'HVAC Service', included_warranty: '30 days', warranty_days: 30, is_active: true },
        ],
      },
    });

    await db.beeSetting.create({
      data: {
        organization_id: org2Id,
        is_active: true,
        timezone: 'America/New_York',
        setup_config: { warrantyTerm: { value: 30, unit: 'days' } },
        job_type_warranties: [
          { job_type: 'HVAC Service', included_warranty: '30 days', warranty_days: 30, is_active: true },
        ],
      },
    });

    const cust1 = await db.customer.create({
      data: {
        id: randomUUID(),
        organization_id: org1Id,
        first_name: 'Alice',
        last_name: 'Customer',
        phone: '5551112222',
      },
    });
    createdCustomerIds.push(cust1.id);

    const loc1 = await db.serviceLocation.create({
      data: {
        id: randomUUID(),
        organization_id: org1Id,
        customer_id: cust1.id,
        address_line1: '100 Main St',
        city: 'New York',
        state: 'NY',
        zip_code: '10001',
      },
    });
    createdLocationIds.push(loc1.id);

    const cust2 = await db.customer.create({
      data: {
        id: randomUUID(),
        organization_id: org2Id,
        first_name: 'Bob',
        last_name: 'Other Org',
        phone: '5553334444',
      },
    });
    createdCustomerIds.push(cust2.id);

    const loc2 = await db.serviceLocation.create({
      data: {
        id: randomUUID(),
        organization_id: org2Id,
        customer_id: cust2.id,
        address_line1: '200 Elm St',
        city: 'New York',
        state: 'NY',
        zip_code: '10002',
      },
    });
    createdLocationIds.push(loc2.id);

    // Freeze clock at 2026-12-12T15:00:00Z (2026-12-12 in America/New_York)
    // Term = 30 days -> completed_at = expDate - 30 days
    const createJobWithValue = async (opts: {
      orgId: string;
      customerId: string;
      locId: string;
      num: string;
      status?: 'DONE' | 'CANCELLED';
      completedAt: Date | null;
      valueDollars: number | null;
    }) => {
      const job = await db.job.create({
        data: {
          id: randomUUID(),
          organization_id: opts.orgId,
          customer_id: opts.customerId,
          service_location_id: opts.locId,
          job_number: opts.num,
          job_type: 'HVAC Service',
          status: opts.status ?? 'DONE',
          completed_at: opts.completedAt,
          cancelled_at: opts.status === 'CANCELLED' ? new Date('2026-12-01T10:00:00Z') : null,
        },
      });
      createdJobIds.push(job.id);
      if (opts.valueDollars !== null) {
        await db.invoice.create({
          data: {
            id: randomUUID(),
            organization_id: opts.orgId,
            job_id: job.id,
            customer_id: opts.customerId,
            invoice_number: `INV-${opts.num}`,
            status: 'SENT',
            subtotal: opts.valueDollars,
            tax_amount: 0,
            total_amount: opts.valueDollars,
            amount_due: opts.valueDollars,
          },
        });
      }
      return job;
    };

    // Window 0-30 (exp 2026-12-12 .. 2027-01-11 -> completed 2026-11-12 .. 2026-12-12):
    // jOpp: completed 2026-11-12 (exp 2026-12-12, day 0), $400, latest call INTERESTED_WARRANTY (after NOT_INTERESTED)
    const jOpp = await createJobWithValue({
      orgId: org1Id,
      customerId: cust1.id,
      locId: loc1.id,
      num: 'J-EW-1',
      completedAt: new Date('2026-11-12T15:00:00Z'),
      valueDollars: 400,
    });
    // jNull: completed 2026-12-12 (exp 2027-01-11, day 30), null value -> In queue (unqueued)
    await createJobWithValue({
      orgId: org1Id,
      customerId: cust1.id,
      locId: loc1.id,
      num: 'J-EW-2',
      completedAt: new Date('2026-12-12T15:00:00Z'),
      valueDollars: null,
    });

    // Window 31-60 (exp 2027-01-12 .. 2027-02-10 -> completed 2026-12-13 .. 2027-01-11):
    const jLost = await createJobWithValue({
      orgId: org1Id,
      customerId: cust1.id,
      locId: loc1.id,
      num: 'J-EW-3',
      completedAt: new Date('2026-12-13T15:00:00Z'),
      valueDollars: 250.5,
    });

    // Window 61-90 (exp 2027-02-11 .. 2027-03-12 -> completed 2027-01-12 .. 2027-02-10):
    const jNa = await createJobWithValue({
      orgId: org1Id,
      customerId: cust1.id,
      locId: loc1.id,
      num: 'J-EW-4',
      completedAt: new Date('2027-01-12T15:00:00Z'),
      valueDollars: 150.25,
    });

    // Excluded jobs: cancelled, no completed_at, and org2 job
    await createJobWithValue({
      orgId: org1Id,
      customerId: cust1.id,
      locId: loc1.id,
      num: 'J-EW-CANCEL',
      status: 'CANCELLED',
      completedAt: new Date('2026-11-20T15:00:00Z'),
      valueDollars: 999,
    });
    await createJobWithValue({
      orgId: org1Id,
      customerId: cust1.id,
      locId: loc1.id,
      num: 'J-EW-NOCOMP',
      completedAt: null,
      valueDollars: 888,
    });
    await createJobWithValue({
      orgId: org2Id,
      customerId: cust2.id,
      locId: loc2.id,
      num: 'J-EW-ORG2',
      completedAt: new Date('2026-11-20T15:00:00Z'),
      valueDollars: 777,
    });

    // Queue items + call logs for jOpp, jLost, jNa
    const addQueueAndCalls = async (
      job: { id: string; completed_at: Date | null },
      calls: Array<{ outcome: string; calledAt: string }>
    ) => {
      const wr = await db.beeWarrantyRecord.create({
        data: {
          id: randomUUID(),
          organization_id: org1Id,
          job_id: job.id,
          customer_id: cust1.id,
          job_type: 'HVAC Service',
          job_completed_at: job.completed_at!,
          warranty_start_date: job.completed_at!,
          warranty_end_date: new Date(job.completed_at!.getTime() + 30 * 86400000),
          status: 'active',
        },
      });
      const qi = await db.beeQueueItem.create({
        data: {
          id: randomUUID(),
          organization_id: org1Id,
          warranty_record_id: wr.id,
          customer_id: cust1.id,
          customer_name: 'Alice Customer',
          customer_phone: '5551112222',
          status: 'completed',
          scheduled_for: new Date('2026-12-10T15:00:00Z'),
        },
      });
      for (const c of calls) {
        await db.beeCallLog.create({
          data: {
            id: randomUUID(),
            organization_id: org1Id,
            queue_item_id: qi.id,
            customer_id: cust1.id,
            customer_name: 'Alice Customer',
            customer_phone: '5551112222',
            outcome: c.outcome,
            called_at: new Date(c.calledAt),
          },
        });
      }
    };

    await addQueueAndCalls(jOpp, [
      { outcome: 'NOT_INTERESTED', calledAt: '2026-12-09T10:00:00Z' },
      { outcome: 'INTERESTED_WARRANTY', calledAt: '2026-12-10T10:00:00Z' },
    ]);
    await addQueueAndCalls(jLost, [{ outcome: 'NOT_INTERESTED', calledAt: '2026-12-10T10:00:00Z' }]);
    await addQueueAndCalls(jNa, [{ outcome: 'NO_ANSWER', calledAt: '2026-12-10T10:00:00Z' }]);
  });

  afterAll(async () => {
    vi.useRealTimers();
    await fx.cleanup();
  });

  it('returns hand-calculated totals, isolates tenant, updates on settings change, and matches Call queue', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-12T15:00:00Z'), toFake: ['Date'] });
    const app = (await import('../app.js')).default as any;

    const res = await request(app)
      .get('/api/ai-farm/bee/expiring-warranties')
      .set('Authorization', `Bearer ${org1Token}`)
      .expect(200);

    expect(res.body.asOf).toBe('2026-12-12');
    expect(res.body.timezone).toBe('America/New_York');
    expect(res.body.warrantyTerm).toEqual({ value: 30, unit: 'days' });
    expect(res.body.totals).toEqual({
      count: 4,
      jobValue: 800.75,
      opportunityCount: 1,
      opportunityJobValue: 400,
    });

    const w0 = res.body.windows[0];
    expect(w0.count).toBe(2);
    expect(w0.jobValue).toBe(400);
    expect(w0.missingJobValueCount).toBe(1);
    expect(w0.unqueuedCount).toBe(1);
    expect(w0.statuses.opportunity).toEqual({ count: 1, jobValue: 400 });
    expect(w0.statuses.inQueue).toEqual({ count: 1, jobValue: 0 });

    // Verify Call queue parity for every window and non-zero status
    for (const w of res.body.windows) {
      const qAll = await request(app)
        .get(`/api/ai-farm/bee/queue?expiresFrom=${w.startDate}&expiresTo=${w.endDate}`)
        .set('Authorization', `Bearer ${org1Token}`)
        .expect(200);
      expect(qAll.body.items).toHaveLength(w.count);
      const sumVal = qAll.body.items.reduce((s: number, it: any) => s + Number(it.job_value ?? 0), 0);
      expect(Math.round(sumVal * 100) / 100).toBe(w.jobValue);

      for (const statusKey of ['opportunity', 'didntConvert', 'noAnswer', 'inQueue'] as const) {
        const qStatus = await request(app)
          .get(
            `/api/ai-farm/bee/queue?expiresFrom=${w.startDate}&expiresTo=${w.endDate}&callStatus=${statusKey}`
          )
          .set('Authorization', `Bearer ${org1Token}`)
          .expect(200);
        expect(qStatus.body.items).toHaveLength(w.statuses[statusKey].count);
      }
    }

    // Change warranty term in Bee Settings to 60 days and verify results shift
    await db.beeSetting.update({
      where: { organization_id: org1Id },
      data: {
        setup_config: { warrantyTerm: { value: 60, unit: 'days' } },
        job_type_warranties: [
          { job_type: 'HVAC Service', included_warranty: '60 days', warranty_days: 60, is_active: true },
        ],
      },
    });

    const res60 = await request(app)
      .get('/api/ai-farm/bee/expiring-warranties')
      .set('Authorization', `Bearer ${org1Token}`)
      .expect(200);

    expect(res60.body.warrantyTerm).toEqual({ value: 60, unit: 'days' });
    // Now jOpp expires 2027-01-11 (day 30 -> 0-30), jNull expires 2027-02-10 (day 60 -> 31-60),
    // jLost expires 2027-02-11 (day 61 -> 61-90), jNa expires >90 -> excluded (count = 3)
    expect(res60.body.totals.count).toBe(3);
  });
});
