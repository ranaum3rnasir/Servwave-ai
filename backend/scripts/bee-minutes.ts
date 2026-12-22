import 'dotenv/config';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { BeeMinutesService } from '../src/services/bee/beeMinutesService';

export interface ParsedCliArgs {
  command: string;
  org?: string;
  plan?: string;
  minutes?: number;
  reason?: string;
  rateCents?: number;
  capCents?: number | null;
  enablePayg?: boolean;
  disablePayg?: boolean;
  force: boolean;
  dryRun: boolean;
  limit: number;
  by: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseBeeMinutesCliArgs(argv: string[]): ParsedCliArgs {
  const command = (argv[0] || '').trim();
  const actorUser = process.env.USER || process.env.USERNAME || 'admin';
  const parsed: ParsedCliArgs = {
    command,
    force: false,
    dryRun: false,
    limit: 50,
    by: `cli:${actorUser}`,
  };

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--force') {
      parsed.force = true;
    } else if (arg === '--dry-run') {
      parsed.dryRun = true;
    } else if (arg === '--enable') {
      parsed.enablePayg = true;
    } else if (arg === '--disable') {
      parsed.disablePayg = true;
    } else if (arg === '--org' && argv[i + 1]) {
      parsed.org = argv[++i];
    } else if (arg === '--plan' && argv[i + 1]) {
      parsed.plan = argv[++i];
    } else if (arg === '--minutes' && argv[i + 1]) {
      parsed.minutes = Number(argv[++i]);
    } else if (arg === '--reason' && argv[i + 1]) {
      parsed.reason = argv[++i];
    } else if (arg === '--rate-cents' && argv[i + 1]) {
      parsed.rateCents = Number(argv[++i]);
    } else if (arg === '--cap-cents' && argv[i + 1]) {
      const val = argv[++i];
      parsed.capCents = val === 'none' || val === 'null' ? null : Number(val);
    } else if (arg === '--limit' && argv[i + 1]) {
      parsed.limit = Number(argv[++i]);
    } else if (arg === '--by' && argv[i + 1]) {
      const rawBy = argv[++i];
      parsed.by = rawBy.startsWith('cli:') ? rawBy : `cli:${rawBy}`;
    }
  }

  return parsed;
}

async function resolveOrganization(orgRef: string) {
  if (!orgRef) throw new Error('--org <org_id|name> is required');
  if (UUID_RE.test(orgRef)) {
    const org = await prisma.organization.findUnique({
      where: { id: orgRef },
      select: { id: true, name: true },
    });
    if (!org) throw new Error(`Organization not found: ${orgRef}`);
    return org;
  }
  const org = await prisma.organization.findFirst({
    where: { name: { equals: orgRef, mode: 'insensitive' } },
    select: { id: true, name: true },
  });
  if (!org) throw new Error(`Organization not found by name: ${orgRef}`);
  return org;
}

function formatSnapshot(acct: {
  plan_id: string;
  plan_minutes_total: number;
  plan_minutes_used: any;
  bulk_minutes_balance: any;
  payg_enabled: boolean;
  payg_rate_cents_per_min: number;
  payg_cap_cents: number | null;
  payg_used_cents_this_period: number;
  period_start: Date;
  period_end: Date;
}) {
  const used = Number(acct.plan_minutes_used);
  const left = Math.max(0, acct.plan_minutes_total - used);
  const bulk = Number(acct.bulk_minutes_balance);
  return {
    planId: acct.plan_id,
    planTotal: acct.plan_minutes_total,
    planUsed: used,
    planLeft: left,
    bulkBalance: bulk,
    paygEnabled: acct.payg_enabled,
    paygRateCents: acct.payg_rate_cents_per_min,
    paygCapCents: acct.payg_cap_cents,
    paygUsedCents: acct.payg_used_cents_this_period,
    periodStart: acct.period_start.toISOString().slice(0, 10),
    periodEnd: acct.period_end.toISOString().slice(0, 10),
  };
}

export async function executeBeeMinutesCommand(args: ParsedCliArgs): Promise<unknown> {
  if (!args.command) {
    throw new Error(
      'Usage: npm run bee:minutes -- <show|set-plan|add|remove|payg|ledger|reset-period> --org <org> [options]'
    );
  }
  if (!args.org) {
    throw new Error('--org <org_id|name> is required');
  }

  const org = await resolveOrganization(args.org);
  const beforeAcct = await BeeMinutesService.ensureAccount(org.id);
  const before = formatSnapshot(beforeAcct);

  switch (args.command) {
    case 'show': {
      console.log(`Organization: ${org.name} (${org.id})`);
      console.log(JSON.stringify(before, null, 2));
      return before;
    }

    case 'set-plan': {
      const targetPlan = (args.plan || 'scale').toLowerCase();
      if (targetPlan !== 'scale') {
        throw new Error('Only the "scale" plan (300 min/cycle) is supported for Bee');
      }
      const planRow = await prisma.beePlan.findFirst({
        where: {
          OR: [
            { id: targetPlan },
            { name: { equals: targetPlan, mode: 'insensitive' } },
          ],
        },
      });
      if (!planRow) throw new Error(`Unknown plan: ${targetPlan}`);
      const nextMinutes =
        args.minutes !== undefined && Number.isFinite(args.minutes) && args.minutes > 0
          ? Math.round(args.minutes)
          : planRow.monthly_minutes;

      if (args.dryRun) {
        console.log('[DRY RUN] set-plan:', { org: org.id, before, plan: planRow.id, nextMinutes });
        return { dryRun: true, before };
      }

      const afterAcct = await prisma.$transaction(async (tx) => {
        await tx.beeMinuteLedger.create({
          data: {
            organization_id: org.id,
            type: 'plan_grant',
            bucket: 'plan',
            minutes_delta: new Prisma.Decimal(nextMinutes - before.planTotal),
            cents_delta: 0,
            actor: args.by,
            reason: args.reason || `Plan set to ${planRow.name} (${nextMinutes} min)`,
          },
        });
        return tx.beeMinuteAccount.update({
          where: { organization_id: org.id },
          data: {
            plan_id: planRow.id,
            plan_minutes_total: nextMinutes,
          },
        });
      });

      const after = formatSnapshot(afterAcct);
      console.log('Before:', before);
      console.log('After: ', after);
      return { before, after };
    }

    case 'add': {
      if (!args.minutes || !Number.isFinite(args.minutes) || args.minutes <= 0) {
        throw new Error('--minutes <positive_number> is required');
      }
      if (!args.reason || !args.reason.trim()) {
        throw new Error('--reason "..." is required for add');
      }
      if (args.dryRun) {
        console.log('[DRY RUN] add:', { org: org.id, before, addMinutes: args.minutes, reason: args.reason });
        return { dryRun: true, before };
      }

      const afterAcct = await prisma.$transaction(async (tx) => {
        await tx.beeMinuteLedger.create({
          data: {
            organization_id: org.id,
            type: 'bulk_add',
            bucket: 'bulk',
            minutes_delta: new Prisma.Decimal(args.minutes!),
            cents_delta: 0,
            actor: args.by,
            reason: args.reason!.trim(),
          },
        });
        return tx.beeMinuteAccount.update({
          where: { organization_id: org.id },
          data: {
            bulk_minutes_balance: { increment: new Prisma.Decimal(args.minutes!) },
          },
        });
      });

      const after = formatSnapshot(afterAcct);
      console.log('Before:', before);
      console.log('After: ', after);
      return { before, after };
    }

    case 'remove': {
      if (!args.minutes || !Number.isFinite(args.minutes) || args.minutes <= 0) {
        throw new Error('--minutes <positive_number> is required');
      }
      if (!args.reason || !args.reason.trim()) {
        throw new Error('--reason "..." is required for remove');
      }
      const nextBulk = before.bulkBalance - args.minutes;
      if (nextBulk < 0 && !args.force) {
        throw new Error(
          `Cannot remove ${args.minutes} minutes from bulk balance (${before.bulkBalance}); pass --force to clamp to 0`
        );
      }
      const clampedBulk = Math.max(0, nextBulk);
      const actualDelta = clampedBulk - before.bulkBalance;

      if (args.dryRun) {
        console.log('[DRY RUN] remove:', { org: org.id, before, removeMinutes: args.minutes, nextBulk: clampedBulk });
        return { dryRun: true, before };
      }

      const afterAcct = await prisma.$transaction(async (tx) => {
        await tx.beeMinuteLedger.create({
          data: {
            organization_id: org.id,
            type: 'bulk_remove',
            bucket: 'bulk',
            minutes_delta: new Prisma.Decimal(actualDelta),
            cents_delta: 0,
            actor: args.by,
            reason: args.reason!.trim(),
          },
        });
        return tx.beeMinuteAccount.update({
          where: { organization_id: org.id },
          data: {
            bulk_minutes_balance: new Prisma.Decimal(clampedBulk),
          },
        });
      });

      const after = formatSnapshot(afterAcct);
      console.log('Before:', before);
      console.log('After: ', after);
      return { before, after };
    }

    case 'payg': {
      if (!args.enablePayg && !args.disablePayg) {
        throw new Error('Specify --enable or --disable');
      }
      const enabled = Boolean(args.enablePayg && !args.disablePayg);
      const capCents = args.capCents !== undefined ? args.capCents : before.paygCapCents;
      const rateCents =
        args.rateCents !== undefined && Number.isFinite(args.rateCents) && args.rateCents > 0
          ? Math.round(args.rateCents)
          : undefined;

      if (args.dryRun) {
        console.log('[DRY RUN] payg:', { org: org.id, before, enabled, capCents, rateCents });
        return { dryRun: true, before };
      }

      const afterAcct = await BeeMinutesService.updatePaygSettings(org.id, args.by, {
        enabled,
        capCents: enabled ? capCents : null,
        rateCents,
      });
      const after = formatSnapshot(afterAcct);
      console.log('Before:', before);
      console.log('After: ', after);
      return { before, after };
    }

    case 'ledger': {
      const entries = await BeeMinutesService.getLedger(org.id, args.limit);
      console.log(`Ledger for ${org.name} (${entries.length} entries):`);
      console.table(
        entries.map((e) => ({
          at: e.createdAt.slice(0, 19).replace('T', ' '),
          type: e.type,
          bucket: e.bucket,
          min: e.minutesDelta,
          cents: e.centsDelta,
          actor: e.actor,
          reason: e.reason,
        }))
      );
      return entries;
    }

    case 'reset-period': {
      if (args.dryRun) {
        console.log('[DRY RUN] reset-period:', { org: org.id, before });
        return { dryRun: true, before };
      }
      const afterAcct = await BeeMinutesService.resetPeriod(
        org.id,
        args.by,
        args.reason || 'Manual billing period reset via CLI'
      );
      const after = formatSnapshot(afterAcct);
      console.log('Before:', before);
      console.log('After: ', after);
      return { before, after };
    }

    default:
      throw new Error(`Unknown command: ${args.command}`);
  }
}

if (require.main === module) {
  const parsed = parseBeeMinutesCliArgs(process.argv.slice(2));
  executeBeeMinutesCommand(parsed)
    .then(async () => {
      await prisma.$disconnect();
    })
    .catch(async (err) => {
      console.error('Error:', err instanceof Error ? err.message : err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
