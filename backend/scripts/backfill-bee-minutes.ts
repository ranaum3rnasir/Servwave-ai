import 'dotenv/config';
import { prisma } from '../src/lib/prisma';
import { BeeMinutesService } from '../src/services/bee/beeMinutesService';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const orgIdx = args.indexOf('--org');
  const targetOrgId = orgIdx >= 0 ? args[orgIdx + 1] : undefined;

  const orgs = targetOrgId
    ? await prisma.organization.findMany({ where: { id: targetOrgId }, select: { id: true, name: true } })
    : await prisma.organization.findMany({ select: { id: true, name: true } });

  let debitedCalls = 0;
  let skippedCalls = 0;

  for (const org of orgs) {
    const acct = await BeeMinutesService.ensureAccount(org.id);
    const calls = await prisma.beeCallLog.findMany({
      where: {
        organization_id: org.id,
        called_at: { gte: acct.period_start, lte: acct.period_end },
        duration_seconds: { gt: 0 },
      },
      orderBy: { called_at: 'asc' },
      select: { id: true, duration_seconds: true },
    });

    for (const call of calls) {
      const existing = await prisma.beeMinuteLedger.count({
        where: { call_id: call.id },
      });
      if (existing > 0) {
        skippedCalls++;
        continue;
      }
      if (!dryRun) {
        await BeeMinutesService.debitCall(org.id, call.id, call.duration_seconds);
      }
      debitedCalls++;
    }
  }

  console.log(
    `[backfill-bee-minutes]${dryRun ? ' [DRY RUN]' : ''} orgs=${orgs.length} debited=${debitedCalls} already_debited=${skippedCalls}`
  );
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
