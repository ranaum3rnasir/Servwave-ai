import 'dotenv/config';
import { prisma } from '../src/lib/prisma';
import { BeeMinutesService, computeBillableMinutes } from '../src/services/bee/beeMinutesService';

interface CliOptions {
  apply: boolean;
  orgId?: string;
}

export function parseBackfillArgs(argv: string[]): CliOptions {
  let apply = false;
  let orgId: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--org' && argv[i + 1]) {
      orgId = argv[++i];
    }
  }
  return { apply, orgId };
}

async function run() {
  const opts = parseBackfillArgs(process.argv.slice(2));
  console.log(`[bee-minutes-backfill] mode=${opts.apply ? 'APPLY' : 'DRY-RUN'}${opts.orgId ? ` org=${opts.orgId}` : ''}`);

  const accounts = await prisma.beeMinuteAccount.findMany({
    where: opts.orgId ? { organization_id: opts.orgId } : undefined,
    orderBy: { organization_id: 'asc' },
  });

  if (accounts.length === 0) {
    console.log('No bee_minute_accounts found.');
    return;
  }

  for (const acct of accounts) {
    const orgId = acct.organization_id;
    const calls = await prisma.beeCallLog.findMany({
      where: {
        organization_id: orgId,
        called_at: { gte: acct.period_start, lte: acct.period_end },
        duration_seconds: { gt: 0 },
      },
      orderBy: { called_at: 'asc' },
      select: {
        id: true,
        called_at: true,
        customer_name: true,
        duration_seconds: true,
        outcome: true,
      },
    });

    const callIds = calls.map((c) => c.id);
    const existingLedger = callIds.length
      ? await prisma.beeMinuteLedger.findMany({
          where: {
            organization_id: orgId,
            call_id: { in: callIds },
          },
          select: { call_id: true },
        })
      : [];

    const debitedIds = new Set(existingLedger.map((l) => l.call_id).filter(Boolean) as string[]);
    const missing = calls.filter((c) => !debitedIds.has(c.id) && computeBillableMinutes(c.duration_seconds) > 0);

    const totalMissingMinutes = missing.reduce(
      (sum, c) => sum + computeBillableMinutes(c.duration_seconds),
      0
    );

    console.log(
      `\nOrg ${orgId} | cycle ${acct.period_start.toISOString().slice(0, 10)}..${acct.period_end.toISOString().slice(0, 10)} | current plan_used=${Number(acct.plan_minutes_used)} | uncharged calls=${missing.length} | minutes to backfill=${totalMissingMinutes}`
    );

    for (const c of missing) {
      const mins = computeBillableMinutes(c.duration_seconds);
      console.log(
        `  - ${c.called_at.toISOString()} | ${c.id} | ${c.customer_name} | ${c.duration_seconds}s -> ${mins} min | ${c.outcome}`
      );
      if (opts.apply) {
        await BeeMinutesService.debitCall(orgId, c.id, c.duration_seconds);
      }
    }

    if (opts.apply && missing.length > 0) {
      const updated = await prisma.beeMinuteAccount.findUnique({
        where: { organization_id: orgId },
      });
      console.log(`  -> Applied. New plan_minutes_used=${Number(updated?.plan_minutes_used ?? 0)}`);
    }
  }
}

if (require.main === module) {
  run()
    .catch((err) => {
      console.error('[bee-minutes-backfill] Failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
