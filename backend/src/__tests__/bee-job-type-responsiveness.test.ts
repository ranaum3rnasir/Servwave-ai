import { describe, it, expect } from 'vitest';
import { BeeService } from '../services/bee/beeService';

describe('BeeService.computeJobTypeResponsiveness', () => {
  it('returns empty array when there is no call data', () => {
    expect(BeeService.computeJobTypeResponsiveness([], [], [])).toEqual([]);
  });

  it('handles zero answered calls without divide-by-zero and sets lowSample=true', () => {
    const calls = [
      {
        id: 'call-1',
        queue_item_id: 'q-1',
        is_answered: false,
        outcome: 'NO_ANSWER',
        queue_item: { id: 'q-1', status: 'scheduled', warranty_record: { job_type: 'HVAC' } },
      },
      {
        id: 'call-2',
        queue_item_id: 'q-2',
        is_answered: false,
        outcome: 'VOICEMAIL',
        queue_item: { id: 'q-2', status: 'scheduled', warranty_record: { job_type: 'HVAC' } },
      },
    ];

    const res = BeeService.computeJobTypeResponsiveness(calls, [], []);
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      jobType: 'HVAC',
      jobsDialed: 2,
      jobsAnswered: 0,
      answerRate: 0,
      interestedWarranty: 0,
      interestedNewWork: 0,
      callbackRequested: 0,
      alreadyCovered: 0,
      notInterested: 0,
      otherAnswered: 0,
      answeredCalls: 0,
      interestRate: 0,
      lowSample: true,
    });
  });

  it('counts distinct queue items for answerRate so retries on the same job do not dilute it', () => {
    const calls = [
      // Job 1: 2 unanswered retries + 1 answered call -> 1 dialed, 1 answered
      {
        id: 'c-1',
        queue_item_id: 'q-1',
        is_answered: false,
        outcome: 'NO_ANSWER',
        queue_item: { id: 'q-1', status: 'completed', warranty_record: { job_type: 'Plumbing' } },
      },
      {
        id: 'c-2',
        queue_item_id: 'q-1',
        is_answered: false,
        outcome: 'VOICEMAIL',
        queue_item: { id: 'q-1', status: 'completed', warranty_record: { job_type: 'Plumbing' } },
      },
      {
        id: 'c-3',
        queue_item_id: 'q-1',
        is_answered: true,
        outcome: 'INTERESTED_WARRANTY',
        queue_item: { id: 'q-1', status: 'completed', warranty_record: { job_type: 'Plumbing' } },
      },
      // Job 2: 2 unanswered retries -> 1 dialed, 0 answered
      {
        id: 'c-4',
        queue_item_id: 'q-2',
        is_answered: false,
        outcome: 'NO_ANSWER',
        queue_item: { id: 'q-2', status: 'archived', warranty_record: { job_type: 'Plumbing' } },
      },
      {
        id: 'c-5',
        queue_item_id: 'q-2',
        is_answered: false,
        outcome: 'NO_ANSWER',
        queue_item: { id: 'q-2', status: 'archived', warranty_record: { job_type: 'Plumbing' } },
      },
    ];

    const res = BeeService.computeJobTypeResponsiveness(calls, [], []);
    expect(res).toHaveLength(1);
    expect(res[0]!.jobsDialed).toBe(2);
    expect(res[0]!.jobsAnswered).toBe(1);
    expect(res[0]!.answerRate).toBe(0.5);
    expect(res[0]!.answeredCalls).toBe(1);
    expect(res[0]!.interestedWarranty).toBe(1);
    expect(res[0]!.interestRate).toBe(1);
  });

  it('counts each answered call once by primary outcome while counting either interested tag for interestRate', () => {
    const calls = [
      // Multiple tags: CALLBACK_REQUESTED primary + INTERESTED_WARRANTY secondary
      {
        id: 'c-1',
        queue_item_id: 'q-1',
        is_answered: true,
        outcome: 'CALLBACK_REQUESTED,INTERESTED_WARRANTY',
        queue_item: { id: 'q-1', status: 'completed', warranty_record: { job_type: 'Electrical' } },
      },
      // INTERESTED_BOTH expands to INTERESTED_WARRANTY + INTERESTED_NEW_WORK (primary = INTERESTED_WARRANTY)
      {
        id: 'c-2',
        queue_item_id: 'q-2',
        is_answered: true,
        outcome: 'INTERESTED_BOTH',
        queue_item: { id: 'q-2', status: 'completed', warranty_record: { job_type: 'Electrical' } },
      },
      // ALREADY_COVERED
      {
        id: 'c-3',
        queue_item_id: 'q-3',
        is_answered: true,
        outcome: 'ALREADY_COVERED',
        queue_item: { id: 'q-3', status: 'completed', warranty_record: { job_type: 'Electrical' } },
      },
      // NOT_INTERESTED
      {
        id: 'c-4',
        queue_item_id: 'q-4',
        is_answered: true,
        outcome: 'NOT_INTERESTED',
        queue_item: { id: 'q-4', status: 'completed', warranty_record: { job_type: 'Electrical' } },
      },
      // OTHER / COMPLAINT maps to otherAnswered
      {
        id: 'c-5',
        queue_item_id: 'q-5',
        is_answered: true,
        outcome: 'COMPLAINT',
        queue_item: { id: 'q-5', status: 'completed', warranty_record: { job_type: 'Electrical' } },
      },
    ];

    const res = BeeService.computeJobTypeResponsiveness(calls, [], []);
    expect(res).toHaveLength(1);
    const row = res[0]!;
    expect(row.answeredCalls).toBe(5);
    expect(row.callbackRequested).toBe(1);
    expect(row.interestedWarranty).toBe(1);
    expect(row.interestedNewWork).toBe(0);
    expect(row.alreadyCovered).toBe(1);
    expect(row.notInterested).toBe(1);
    expect(row.otherAnswered).toBe(1);
    // Sum of outcome buckets equals answeredCalls
    expect(
      row.interestedWarranty +
        row.interestedNewWork +
        row.callbackRequested +
        row.alreadyCovered +
        row.notInterested +
        row.otherAnswered
    ).toBe(row.answeredCalls);
    // 2 of 5 answered calls had an interested tag
    expect(row.interestRate).toBeCloseTo(2 / 5, 5);
  });

  it('excludes skipped and cancelled queue items and sets lowSample=false when answeredCalls >= 20', () => {
    const calls = [
      {
        id: 'skip-1',
        queue_item_id: 'q-skip',
        is_answered: true,
        outcome: 'INTERESTED_WARRANTY',
        queue_item: { id: 'q-skip', status: 'skipped', warranty_record: { job_type: 'Roofing' } },
      },
      {
        id: 'cancel-1',
        queue_item_id: 'q-cancel',
        is_answered: false,
        outcome: 'NO_ANSWER',
        queue_item: { id: 'q-cancel', status: 'cancelled', warranty_record: { job_type: 'Roofing' } },
      },
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `c-${i}`,
        queue_item_id: `q-${i}`,
        is_answered: true,
        outcome: i < 5 ? 'INTERESTED_NEW_WORK' : 'NOT_INTERESTED',
        queue_item: { id: `q-${i}`, status: 'completed', warranty_record: { job_type: 'Garage Door' } },
      })),
    ];

    const res = BeeService.computeJobTypeResponsiveness(calls, [], []);
    expect(res).toHaveLength(1);
    expect(res[0]!.jobType).toBe('Garage Door');
    expect(res[0]!.answeredCalls).toBe(20);
    expect(res[0]!.interestedNewWork).toBe(5);
    expect(res[0]!.notInterested).toBe(15);
    expect(res[0]!.interestRate).toBe(0.25);
    expect(res[0]!.lowSample).toBe(false);
  });

  it('preserves per-call job types when a customer has multiple job types and a customer-level warranty exists', () => {
    const calls = [
      {
        id: 'c-1',
        customer_id: 'cust-1',
        is_answered: true,
        outcome: 'INTERESTED_WARRANTY',
        jev_metadata: { jobTypeRef: 'Plumbing' },
      },
      {
        id: 'c-2',
        customer_id: 'cust-1',
        is_answered: true,
        outcome: 'NOT_INTERESTED',
        job_type: 'Electrical',
      },
      {
        id: 'c-3',
        customer_id: 'cust-1',
        is_answered: false,
        outcome: 'NO_ANSWER',
        queue_item: { id: 'q-3', status: 'completed', warranty_record: { job_type: 'Roofing' } },
      },
      {
        id: 'c-4',
        customer_id: 'cust-1',
        is_answered: true,
        outcome: 'INTERESTED_NEW_WORK',
      },
    ];
    const warranties = [{ id: 'w-1', customer_id: 'cust-1', job_type: 'HVAC Service' }];

    const res = BeeService.computeJobTypeResponsiveness(calls, [], warranties);
    const jobTypes = res.map((r) => r.jobType).sort();
    expect(jobTypes).toEqual(['Electrical', 'HVAC Service', 'Plumbing', 'Roofing']);
  });
});
