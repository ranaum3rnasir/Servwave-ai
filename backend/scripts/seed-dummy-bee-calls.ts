import 'dotenv/config';
import { prisma } from '../src/lib/prisma';
import { BeeService } from '../src/services/bee/beeService';

const DUMMY_PREFIX = '[DUMMY_GRAPH_TEST]';

const OUTCOME_PROFILES = [
  { outcome: 'INTERESTED_WARRANTY', is_answered: true, needs_human_alert: false, sentiment: 'POSITIVE', dur: [95, 240], costEst: 299 },
  { outcome: 'INTERESTED_NEW_WORK', is_answered: true, needs_human_alert: false, sentiment: 'POSITIVE', dur: [110, 260], costEst: 1450 },
  { outcome: 'INTERESTED_WARRANTY,INTERESTED_NEW_WORK', is_answered: true, needs_human_alert: false, sentiment: 'POSITIVE', dur: [140, 300], costEst: 1750 },
  { outcome: 'CALLBACK_REQUESTED', is_answered: true, needs_human_alert: true, sentiment: 'NEUTRAL', dur: [55, 130], costEst: 0 },
  { outcome: 'ALREADY_COVERED', is_answered: true, needs_human_alert: false, sentiment: 'NEUTRAL', dur: [45, 110], costEst: 0 },
  { outcome: 'NOT_INTERESTED', is_answered: true, needs_human_alert: false, sentiment: 'HESITANT', dur: [35, 95], costEst: 0 },
  { outcome: 'HANDOFF_HUMAN', is_answered: true, needs_human_alert: true, sentiment: 'HESITANT', dur: [65, 150], costEst: 0 },
  { outcome: 'COMPLAINT', is_answered: true, needs_human_alert: true, sentiment: 'ANGRY_OR_FRUSTRATED', dur: [80, 180], costEst: 0 },
  { outcome: 'DNC_REQUESTED', is_answered: true, needs_human_alert: false, sentiment: 'ANGRY_OR_FRUSTRATED', dur: [25, 60], costEst: 0 },
  { outcome: 'OTHER', is_answered: true, needs_human_alert: false, sentiment: 'NEUTRAL', dur: [40, 90], costEst: 0 },
  { outcome: 'NO_ANSWER', is_answered: false, needs_human_alert: false, sentiment: null, dur: [0, 0], costEst: 0 },
  { outcome: 'NO_ANSWER,VOICEMAIL', is_answered: false, needs_human_alert: false, sentiment: null, dur: [18, 32], costEst: 0 },
  { outcome: 'WRONG_NUMBER', is_answered: false, needs_human_alert: true, sentiment: null, dur: [12, 24], costEst: 0 },
  { outcome: 'FAILED', is_answered: false, needs_human_alert: false, sentiment: null, dur: [0, 0], costEst: 0 },
] as const;

// Per-job-type outcome mix so each job type lands in a distinct responsiveness quadrant
const HIGH_WARM_OUTCOMES = [0, 0, 1, 2, 0, 1, 3, 4, 5, 10, 11, 0, 1, 0, 2, 3, 0, 1, 5, 10];
const WARM_LOW_ANSWER_OUTCOMES = [10, 11, 10, 11, 10, 0, 1, 2, 0, 11, 10, 12, 0, 1, 11, 10, 13, 0, 1, 10];
const REACHABLE_COLD_OUTCOMES = [4, 5, 5, 4, 5, 6, 7, 8, 9, 5, 4, 3, 10, 5, 4, 9, 5, 11, 4, 0];
const DEPRIORITIZE_OUTCOMES = [10, 11, 10, 5, 10, 11, 13, 4, 12, 10, 11, 5, 8, 10, 11, 7, 10, 11, 13, 6];
const BALANCED_OUTCOMES = [0, 1, 3, 4, 5, 10, 11, 0, 2, 6, 7, 8, 9, 12, 13, 0, 1, 5, 10, 11];

const BUCKET_MIXES = [
  HIGH_WARM_OUTCOMES,
  WARM_LOW_ANSWER_OUTCOMES,
  REACHABLE_COLD_OUTCOMES,
  DEPRIORITIZE_OUTCOMES,
  BALANCED_OUTCOMES,
];

async function main() {
  const isCleanup = process.argv.includes('--cleanup');
  const isVerify = process.argv.includes('--verify');

  if (isVerify) {
    const org = '00000000-0000-0000-0000-000000000001';
    const { getBeeCallLogs } = await import('../src/controllers/bee.controller');
    let ctrlJson: any = null;
    await getBeeCallLogs(
      { user: { organization_id: org, id: 'verify', role: 'ADMIN' }, query: { page: '1', limit: '25' } } as any,
      { json: (d: any) => { ctrlJson = d; }, status: () => ({ json: (d: any) => { ctrlJson = d; } }) } as any
    );
    console.log('CTRL CALLS (first 10):', JSON.stringify((ctrlJson?.records || []).slice(0, 10).map((r: any) => ({ t: r.t, jt: r.job_type, o: r.outcome }))));
    return;
  }

  if (isCleanup) {
    const res = await prisma.beeCallLog.deleteMany({
      where: {
        ai_summary: { startsWith: DUMMY_PREFIX },
      },
    });
    console.log(`Deleted ${res.count} dummy BeeCallLog records.`);
    return;
  }

  const existingDummyCount = await prisma.beeCallLog.count({
    where: { ai_summary: { startsWith: DUMMY_PREFIX } },
  });
  if (existingDummyCount > 0) {
    console.log(`Already found ${existingDummyCount} dummy BeeCallLog records. Run with --cleanup first to re-seed.`);
    return;
  }

  // Locate job J00186 and customer Umer Nasir1 without modifying them
  const anchorJob = await prisma.job.findFirst({
    where: { job_number: 'J00186' },
    include: { customer: true },
  });

  const anchorCustomer =
    anchorJob?.customer ||
    (await prisma.customer.findFirst({
      where: {
        OR: [
          { first_name: { contains: 'Umer', mode: 'insensitive' }, last_name: { contains: 'Nasir', mode: 'insensitive' } },
          { company_name: { contains: 'Umer Nasir1', mode: 'insensitive' } },
        ],
      },
    }));

  if (!anchorCustomer) {
    throw new Error('Could not find job J00186 or customer Umer Nasir1 in the database.');
  }

  const orgId = anchorJob?.organization_id || anchorCustomer.organization_id;
  const customerName =
    [anchorCustomer.first_name, anchorCustomer.last_name].filter(Boolean).join(' ').trim() ||
    anchorCustomer.company_name ||
    'umer nasir1';
  const customerPhone = anchorCustomer.phone || '+15550100186';

  // Fetch all available job types from Bee warranty rules and existing org jobs
  const [jobWarrantyRules, distinctJobs, agents] = await Promise.all([
    BeeService.getJobTypeWarranties(orgId),
    prisma.job.findMany({
      where: { organization_id: orgId, job_type: { not: null } },
      distinct: ['job_type'],
      select: { job_type: true },
    }),
    prisma.beeVoiceAgent.findMany({
      where: { organization_id: orgId },
      select: { id: true, name: true },
      orderBy: { created_at: 'asc' },
    }),
  ]);

  const jobTypeSet = new Set<string>();
  for (const r of jobWarrantyRules) {
    if (r?.job_type && String(r.job_type).trim()) {
      jobTypeSet.add(String(r.job_type).trim());
    }
  }
  for (const j of distinctJobs) {
    if (j?.job_type && String(j.job_type).trim()) {
      jobTypeSet.add(String(j.job_type).trim());
    }
  }
  const availableJobTypes = Array.from(jobTypeSet);
  if (availableJobTypes.length === 0) {
    availableJobTypes.push('General Service');
  }

  const now = new Date();
  const rows = Array.from({ length: 100 }, (_, idx) => {
    const jtIdx = idx % availableJobTypes.length;
    const jobType = availableJobTypes[jtIdx]!;
    const mix = BUCKET_MIXES[jtIdx % BUCKET_MIXES.length]!;
    const profileIdx = mix[Math.floor(idx / availableJobTypes.length) % mix.length]!;
    const profile = OUTCOME_PROFILES[profileIdx]!;
    const agent = agents.length > 0 ? agents[idx % agents.length] : null;

    // Spread across the last 85 days (with higher density in last 30 days)
    const daysAgo = idx < 28 ? idx % 7 : idx < 70 ? 7 + ((idx - 28) % 23) : 30 + ((idx - 70) % 55);
    const hour = 8 + ((idx * 3) % 12); // 8:00 AM .. 7:00 PM
    const minute = (idx * 17) % 60;
    const calledAt = new Date(now);
    calledAt.setDate(calledAt.getDate() - daysAgo);
    calledAt.setHours(hour, minute, (idx * 7) % 60, 0);

    const [minDur, maxDur] = profile.dur;
    const duration = minDur === maxDur ? minDur : minDur + ((idx * 29) % (maxDur - minDur + 1));
    const vapiCost = duration > 0 ? Number(((duration / 60) * 0.14).toFixed(6)) : 0;
    const jevCost = profile.is_answered ? 0.00025 : 0;
    const totalCost = Number((vapiCost + jevCost).toFixed(6));

    return {
      organization_id: orgId,
      agent_id: agent?.id ?? null,
      queue_item_id: null,
      customer_id: anchorCustomer.id,
      customer_name: customerName,
      customer_phone: customerPhone,
      duration_seconds: duration,
      outcome: profile.outcome,
      is_answered: profile.is_answered,
      needs_human_alert: profile.needs_human_alert,
      cost_estimate: profile.costEst > 0 ? profile.costEst : null,
      vapi_cost: vapiCost,
      jev_cost: jevCost,
      total_cost: totalCost,
      jev_primary_outcome: profile.outcome.split(',')[0]!,
      jev_applicable_outcomes: profile.outcome.split(','),
      jev_sentiment: profile.sentiment,
      jev_confidence: profile.is_answered ? 0.92 : null,
      jev_status: profile.is_answered ? 'SUCCESS' : 'NOT_REQUIRED',
      jev_classified_at: profile.is_answered ? calledAt : null,
      jev_metadata: {
        dummyGraphTest: true,
        seedIndex: idx + 1,
        jobNumberRef: anchorJob?.job_number || 'J00186',
        jobTypeRef: jobType,
      },
      ai_summary: `${DUMMY_PREFIX} #${idx + 1} (${profile.outcome}) for ${anchorJob?.job_number || 'J00186'} [${jobType}]`,
      transcript: [
        { speaker: 'bee', text: `Hi ${customerName}, this is Bee calling regarding your ${jobType} service.`, timestamp: 0 },
        { speaker: 'customer', text: `Sample response for ${profile.outcome}.`, timestamp: 6 },
      ],
      called_at: calledAt,
    };
  });

  const created = await prisma.beeCallLog.createMany({ data: rows });
  console.log(`Inserted ${created.count} dummy BeeCallLog records for org=${orgId}, customer=${customerName} (${anchorCustomer.id}), jobRef=${anchorJob?.job_number || 'J00186'}.`);
  console.log(`Available job types (${availableJobTypes.length}): ${availableJobTypes.join(', ')}`);
  console.log(`Agents (${agents.length}): ${agents.map((a) => a.name).join(', ') || 'none'}`);
  console.log(`To delete ONLY these dummy records later, run: npx tsx scripts/seed-dummy-bee-calls.ts --cleanup`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
