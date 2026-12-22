import { Request, Response } from 'express';
import { z } from 'zod';
import { fromZonedTime, formatInTimeZone } from 'date-fns-tz';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { formatPhoneDisplay } from '../lib/phone-format';
import { getRequestOrgTimezone } from '../lib/timezone';
import { BeeService } from '../services/bee/beeService';
import { BeeMinutesService } from '../services/bee/beeMinutesService';
import { BeeStripeService, type BeePackId } from '../services/bee/beeStripeService';
import { BeeVoiceAdapter, BEE_MASTER_PROMPT_TEMPLATE } from '../services/bee/beeVoiceAdapter';
import { synthesizeElevenLabsPreview } from '../services/bee/toneVoiceConfig';

// ─── 1. Home / Metrics ────────────────────────────────────────────────────────

export async function getBeeMetrics(req: Request, res: Response) {
  const user = req.user!;
  const range = (req.query.range as string) || '7d';
  const tz = typeof req.query.tz === 'string' && req.query.tz.trim() ? req.query.tz.trim() : undefined;
  try {
    await BeeService.seedDemoDataIfEmpty(user.organization_id);
    const metrics = await BeeService.getMetrics(user.organization_id, range, tz);
    res.json({ ok: true, ...metrics });
  } catch (err: any) {
    logger.error('Failed to get Bee metrics:', err);
    res.status(500).json({ error: 'Failed to retrieve Bee agent metrics' });
  }
}

export async function getExpiringWarranties(req: Request, res: Response) {
  const user = req.user!;
  try {
    const data = await BeeService.getExpiringWarranties(user.organization_id, new Date());
    res.json({ ok: true, ...data });
  } catch (err: any) {
    logger.error('Failed to get expiring warranties:', err);
    res.status(500).json({ error: 'Failed to retrieve expiring warranties' });
  }
}

export async function getBeeStatus(req: Request, res: Response) {
  const user = req.user!;
  try {
    const setting = await prisma.beeSetting.findUnique({
      where: { organization_id: user.organization_id },
    });
    const isSetUp = await BeeService.isBeeSetUp(user.organization_id, setting);
    res.json({ isActive: setting?.is_active === true, isSetUp });
  } catch (err: any) {
    logger.error('Failed to get Bee status:', err);
    res.status(500).json({ error: 'Could not load Bee status' });
  }
}

export async function getBeeActivationPreview(req: Request, res: Response) {
  const user = req.user!;
  try {
    const preview = await BeeService.getActivationPreview(user.organization_id);
    res.json(preview);
  } catch (err: any) {
    logger.error('Failed to get Bee activation preview:', err);
    res.status(500).json({ error: 'Could not load the Bee activation review' });
  }
}

export const setBeeActiveSchema = z.union([
  z.object({
    isActive: z.literal(false),
  }),
  z.object({
    isActive: z.literal(true),
    backlog: z.enum(['call', 'skip']).default('call'),
    settingsVersion: z.string().optional(),
  }),
]);

export async function setBeeActive(req: Request, res: Response) {
  const user = req.user!;
  const orgId = user.organization_id;
  const body = req.body as z.infer<typeof setBeeActiveSchema>;

  try {
    const existing = await prisma.beeSetting.findUnique({
      where: { organization_id: orgId },
    });

    if (!body.isActive) {
      if (!existing || existing.is_active === false) {
        await BeeService.cancelScheduledOnDeactivate(orgId);
        const isSetUp = await BeeService.isBeeSetUp(orgId, existing);
        return res.json({ isActive: false, isSetUp });
      }

      const existingCfg = ((existing.setup_config as Record<string, any> | null) || {});
      const nextCfg: Record<string, any> = {
        ...existingCfg,
        ...(existingCfg.launchMode === 'Schedule a start date'
          ? { launchMode: 'Start now', scheduledStartDateTime: '' }
          : {}),
        lastDeactivatedAt: new Date().toISOString(),
        lastDeactivatedBy: user.id,
      };

      const { count } = await prisma.beeSetting.updateMany({
        where: { organization_id: orgId, is_active: true },
        data: { is_active: false, setup_config: nextCfg },
      });

      const cancelledCount = await BeeService.cancelScheduledOnDeactivate(orgId);
      if (count === 1) {
        logger.info(`[BeeController] Bee deactivated for org ${orgId} by ${user.id}; cancelled ${cancelledCount} scheduled calls`);
      }

      const isSetUp = await BeeService.isBeeSetUp(orgId, existing);
      return res.json({ isActive: false, isSetUp });
    }

    // Activate (isActive === true)
    const isSetUp = await BeeService.isBeeSetUp(orgId, existing);
    if (!existing || !isSetUp) {
      return res.status(409).json({
        error: 'Complete Bee setup (active agent, outbound phone number, and warranty terms) before activating.',
      });
    }

    if (body.settingsVersion && existing.updated_at.toISOString() !== body.settingsVersion) {
      return res.status(409).json({
        error: 'Settings changed since the review opened. Please review the updated numbers and try again.',
      });
    }

    if (existing.is_active === true) {
      return res.json({ isActive: true, isSetUp: true });
    }

    const now = new Date();
    const existingCfg = ((existing.setup_config as Record<string, any> | null) || {});
    const { count } = await prisma.beeSetting.updateMany({
      where: {
        organization_id: orgId,
        is_active: false,
        updated_at: existing.updated_at,
      },
      data: {
        is_active: true,
        setup_config: {
          ...existingCfg,
          activatedAt: now.toISOString(),
          activatedBy: user.id,
          backlogMode: body.backlog,
        },
      },
    });

    if (count === 0) {
      const after = await prisma.beeSetting.findUnique({ where: { organization_id: orgId } });
      if (after?.is_active === true) {
        return res.json({ isActive: true, isSetUp: await BeeService.isBeeSetUp(orgId, after) });
      }
      return res.status(409).json({
        error: 'Bee settings changed while activating. Please review and try again.',
      });
    }

    await BeeService.applyBacklogOnActivate(orgId, body.backlog, now);
    logger.info(`[BeeController] Bee activated for org ${orgId} by ${user.id} (backlog=${body.backlog})`);
    return res.json({ isActive: true, isSetUp: true });
  } catch (err: any) {
    logger.error('Failed to set Bee status:', err);
    return res.status(500).json({
      error: body.isActive
        ? 'Could not activate Bee. Try again later.'
        : 'Could not deactivate Bee. Try again later.',
    });
  }
}

export const toggleStatusSchema = z.object({
  isActive: z.boolean(),
});

/** Legacy endpoint kept only until all callers use PUT /status. */
export async function toggleBeeStatus(req: Request, res: Response) {
  req.body = req.body.isActive
    ? { isActive: true, backlog: 'call' }
    : { isActive: false };
  return setBeeActive(req, res);
}

// ─── 2. Call Logs ─────────────────────────────────────────────────────────────

export async function getBeeCallLogs(req: Request, res: Response) {
  const user = req.user!;
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit as string) || 25));
  const outcome = req.query.outcome as string | undefined;
  const agent = req.query.agent as string | undefined;
  const attempt = req.query.attempt as string | undefined;
  const sentiment = req.query.sentiment as string | undefined;
  const search = req.query.search as string | undefined;

  try {
    // Seed demo data if database has no agents/plans yet
    await BeeService.seedDemoDataIfEmpty(user.organization_id);

    // Reconcile pending/completed Voice Engine calls asynchronously in the background
    // so reading call logs returns instantaneously (<20ms) without blocking on external Vapi HTTP queries
    void BeeService.reconcilePendingCallLogs(user.organization_id).catch((e) => {
      logger.warn('[BeeController] Background reconcilePendingCallLogs error:', e);
    });

    const where: any = { organization_id: user.organization_id };

    const fromDate = (req.query.from || req.query.startDate) as string | undefined;
    const toDate = (req.query.to || req.query.endDate) as string | undefined;
    if (fromDate || toDate) {
      where.called_at = {};
      if (fromDate) where.called_at.gte = new Date(fromDate);
      if (toDate) {
        const toD = toDate.includes('T') ? new Date(toDate) : new Date(`${toDate}T23:59:59.999Z`);
        where.called_at.lte = toD;
      }
    }
    const andClauses: any[] = [];
    if (outcome && outcome !== 'all') {
      const outcomeTokens = outcome
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s !== 'all');
      const outcomeOr: any[] = [];
      for (const tok of outcomeTokens) {
        if (tok === 'answered' || tok === 'ANSWERED') {
          outcomeOr.push({ is_answered: true });
        } else if (tok === 'other' || tok === 'OTHER') {
          outcomeOr.push({ outcome: { contains: 'OTHER', mode: 'insensitive' } });
        } else if (tok === 'no_answer' || tok === 'NO_ANSWER') {
          outcomeOr.push(
            { outcome: { in: ['NO_ANSWER', 'VOICEMAIL', 'NO_ANSWER,VOICEMAIL', 'no_answer', 'voicemail', 'No answer/Machine'] } },
            { outcome: { contains: 'NO_ANSWER', mode: 'insensitive' } },
            { outcome: { contains: 'VOICEMAIL', mode: 'insensitive' } }
          );
        } else if (tok === 'failed' || tok === 'FAILED') {
          outcomeOr.push({ outcome: { contains: 'FAILED', mode: 'insensitive' } });
        } else if (tok === 'wrong_number' || tok === 'WRONG_NUMBER') {
          outcomeOr.push({ outcome: { contains: 'WRONG', mode: 'insensitive' } });
        } else if (tok === 'needs_review' || tok === 'NEEDS_REVIEW') {
          outcomeOr.push({ outcome: { contains: 'NEEDS_REVIEW', mode: 'insensitive' } });
        } else if (tok === 'lead') {
          outcomeOr.push(
            { outcome: { in: ['LEAD_CREATED', 'warranty_lead', 'new_work_lead', 'both_leads'] } },
            { outcome: { contains: 'INTERESTED_', mode: 'insensitive' } }
          );
        } else if (tok === 'wlead' || tok === 'INTERESTED_WARRANTY') {
          outcomeOr.push(
            { outcome: { in: ['LEAD_CREATED', 'warranty_lead', 'INTERESTED_WARRANTY'] } },
            { outcome: { contains: 'INTERESTED_WARRANTY', mode: 'insensitive' } },
            { outcome: { contains: 'both_leads', mode: 'insensitive' } },
            { outcome: { contains: 'INTERESTED_BOTH', mode: 'insensitive' } }
          );
        } else if (tok === 'nlead' || tok === 'INTERESTED_NEW_WORK' || tok === 'INTERESTED_NEW_JOB') {
          outcomeOr.push(
            { outcome: { in: ['LEAD_CREATED', 'new_work_lead', 'new_job_lead', 'INTERESTED_NEW_WORK', 'INTERESTED_NEW_JOB'] } },
            { outcome: { contains: 'INTERESTED_NEW_WORK', mode: 'insensitive' } },
            { outcome: { contains: 'INTERESTED_NEW_JOB', mode: 'insensitive' } },
            { outcome: { contains: 'both_leads', mode: 'insensitive' } },
            { outcome: { contains: 'INTERESTED_BOTH', mode: 'insensitive' } }
          );
        } else if (tok === 'INTERESTED_BOTH') {
          outcomeOr.push(
            { outcome: { in: ['both_leads', 'INTERESTED_BOTH'] } },
            { outcome: { contains: 'INTERESTED_BOTH', mode: 'insensitive' } },
            { outcome: { contains: 'INTERESTED_WARRANTY', mode: 'insensitive' } }
          );
        } else if (tok === 'human') {
          outcomeOr.push(
            { outcome: { in: ['HANDOFF_HUMAN', 'COMPLAINT', 'CALLBACK_REQUESTED', 'needs_human'] } },
            { outcome: { contains: 'HANDOFF_HUMAN', mode: 'insensitive' } },
            { outcome: { contains: 'COMPLAINT', mode: 'insensitive' } },
            { outcome: { contains: 'CALLBACK_REQUESTED', mode: 'insensitive' } },
            { needs_human_alert: true }
          );
        } else if (tok === 'none') {
          outcomeOr.push(
            {
              outcome: {
                in: [
                  'NO_ANSWER',
                  'VOICEMAIL',
                  'NO_ANSWER,VOICEMAIL',
                  'NOT_INTERESTED',
                  'DNC_REQUESTED',
                  'WRONG_NUMBER',
                  'ALREADY_COVERED',
                  'no_answer',
                  'not_interested',
                  'opt_out_dnc',
                ],
              },
            },
            { outcome: { contains: 'NO_ANSWER', mode: 'insensitive' } },
            { outcome: { contains: 'NOT_INTERESTED', mode: 'insensitive' } }
          );
        } else {
          outcomeOr.push({ outcome: { contains: tok, mode: 'insensitive' } });
        }
      }
      if (outcomeOr.length > 0) {
        andClauses.push({ OR: outcomeOr });
      }
    }

    if (agent && agent !== 'all') {
      const agentTokens = agent
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s !== 'all');
      if (agentTokens.length > 0) {
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const uuidTokens = agentTokens.filter((t) => uuidRegex.test(t));
        const nameTokens = agentTokens.filter((t) => !uuidRegex.test(t) && t !== 'unassigned');
        const hasUnassigned = agentTokens.includes('unassigned');

        const agentOr: any[] = [];
        if (uuidTokens.length > 0) {
          agentOr.push({ agent_id: { in: uuidTokens } });
        }
        if (hasUnassigned) {
          agentOr.push({ agent_id: null });
        }
        if (nameTokens.length > 0) {
          const matchingAgents = await prisma.beeVoiceAgent.findMany({
            where: {
              organization_id: user.organization_id,
              OR: nameTokens.map((t) => ({ name: { contains: t, mode: 'insensitive' as const } })),
            },
            select: { id: true },
          });
          if (matchingAgents.length > 0) {
            agentOr.push({ agent_id: { in: matchingAgents.map((a) => a.id) } });
          } else if (uuidTokens.length === 0 && !hasUnassigned) {
            // Force empty result when agent name filter matches no org agents
            agentOr.push({ id: '00000000-0000-0000-0000-000000000000' });
          }
        }
        if (agentOr.length > 0) {
          andClauses.push({ OR: agentOr });
        }
      }
    }

    if (search && search.trim()) {
      const searchClean = search.trim();
      const searchDigits = searchClean.replace(/\D/g, '');
      andClauses.push({
        OR: [
          { customer_name: { contains: searchClean, mode: 'insensitive' } },
          { customer_phone: { contains: searchClean } },
          ...(searchDigits.length >= 3 ? [{ customer_phone: { contains: searchDigits } }] : []),
          { ai_summary: { contains: searchClean, mode: 'insensitive' } },
        ],
      });
    }

    if (andClauses.length > 0) {
      where.AND = andClauses;
    }

    const skip = (page - 1) * limit;
    const [rawRecords, total, customers, jobs, warrantyRecords, voiceAgents, relatedTasks, jobRules] = await Promise.all([
      prisma.beeCallLog.findMany({
        where,
        orderBy: { called_at: 'desc' },
        skip,
        take: limit,
        include: {
          queue_item: {
            include: {
              warranty_record: true,
            },
          },
        },
      }),
      prisma.beeCallLog.count({ where }),
      prisma.customer.findMany({
        where: { organization_id: user.organization_id },
        select: { id: true, first_name: true, last_name: true, company_name: true, phone: true },
        take: 100,
      }),
      prisma.job.findMany({
        where: { organization_id: user.organization_id },
        include: {
          customer: {
            select: { id: true, first_name: true, last_name: true, company_name: true, phone: true },
          },
          estimate: {
            select: { job_type: true },
          },
          lead: {
            select: { job_type: true },
          },
          invoices: {
            select: { status: true },
          },
        },
        orderBy: { created_at: 'desc' },
        take: 100,
      }),
      prisma.beeWarrantyRecord.findMany({
        where: { organization_id: user.organization_id },
        orderBy: { warranty_end_date: 'asc' },
        take: 100,
      }),
      prisma.beeVoiceAgent.findMany({
        where: { organization_id: user.organization_id },
        select: { id: true, name: true, persona_name: true },
      }),
      prisma.task.findMany({
        where: {
          organization_id: user.organization_id,
          description: { contains: 'Bee Call Log ID:' },
        },
        select: {
          id: true,
          task_number: true,
          title: true,
          status: true,
          description: true,
        },
        orderBy: { created_at: 'desc' },
        take: 200,
      }),
      BeeService.getJobTypeWarranties(user.organization_id),
    ]);

    const validJobTypes = new Set<string>((jobRules as any[]).map((rule: any) => rule.job_type));

    const records = rawRecords.map((r, idx) => {
      // Prefer the direct task_id link; fall back to description text-search for legacy records
      const matchedTask = (r as any).task_id
        ? relatedTasks.find((t: any) => t.id === (r as any).task_id) ||
          relatedTasks.find((t: any) => t.description && t.description.includes(r.id))
        : relatedTasks.find((t: any) => t.description && t.description.includes(r.id));
      const lowerName = (r.customer_name || '').toLowerCase().trim();
      const matchedCust =
        customers.find((c) => c.id === r.customer_id) ||
        customers.find((c) => {
          const fullName = `${c.first_name || ''} ${c.last_name || ''}`.toLowerCase().trim();
          const compName = (c.company_name || '').toLowerCase().trim();
          return (fullName && fullName === lowerName) || (compName && compName === lowerName);
        }) ||
        (r.customer_phone ? customers.find((c) => c.phone && c.phone === r.customer_phone) : undefined);

      const isTestCall = Boolean((r as any).is_test_call) || lowerName === 'test call' || lowerName.includes('test call');

      const resolvedCustId = matchedCust?.id || r.customer_id;

      let matchedWarranty = !isTestCall
        ? r.queue_item?.warranty_record ||
          warrantyRecords.find((w) => w.customer_id === resolvedCustId)
        : undefined;

      let matchedJob: any = undefined;
      let jobId: string | undefined = undefined;

      if (!isTestCall) {
        const candidateJobId = matchedWarranty?.job_id;
        if (candidateJobId) {
          matchedJob = jobs.find((j) => j.id === candidateJobId);
        }
        if (!matchedJob && resolvedCustId) {
          matchedJob = jobs.find((j) => j.customer_id === resolvedCustId);
        }
        if (!matchedJob && lowerName) {
          matchedJob = jobs.find((j) => {
            const c = j.customer;
            if (!c) return false;
            const fullName = `${c.first_name || ''} ${c.last_name || ''}`.toLowerCase().trim();
            const compName = (c.company_name || '').toLowerCase().trim();
            return (fullName && fullName === lowerName) || (compName && compName === lowerName);
          });
        }

        // Validate matchedJob against system job types and Bee criteria
        if (matchedJob) {
          const rawJobType = (
            matchedJob.job_type ||
            matchedJob.estimate?.job_type ||
            matchedJob.lead?.job_type ||
            ''
          ).trim();
          const isCompleted =
            matchedJob.status === 'DONE' ||
            matchedJob.status === 'COMPLETED' ||
            Boolean(matchedJob.closed_at) ||
            Boolean(matchedJob.completed_at);
          const hasSentOrPaidInvoice = Array.isArray(matchedJob.invoices) && matchedJob.invoices.some(
            (inv: any) => inv.status === 'SENT' || inv.status === 'PAID' || Boolean(inv.sent_at) || Boolean(inv.paid_at)
          );

          // If matched job does not have a valid system job type or fulfill criteria, discard it
          if (!validJobTypes.has(rawJobType) || (!isCompleted && !hasSentOrPaidInvoice)) {
            matchedJob = undefined;
          }
        }

        if (matchedJob) {
          jobId = matchedJob.id;
          if (!matchedWarranty || matchedWarranty.job_id !== jobId) {
            matchedWarranty = warrantyRecords.find((w) => w.job_id === jobId) || matchedWarranty;
          }
        } else {
          // If no verified job matches, do not attach an unverified warranty record
          matchedWarranty = r.queue_item?.warranty_record;
        }
      }

      const customerId = matchedJob?.customer_id || resolvedCustId;

      const rawJobNumber = matchedJob?.job_number ? String(matchedJob.job_number).trim() : '';
      const jobNum = rawJobNumber
        ? rawJobNumber.startsWith('#')
          ? rawJobNumber
          : `#${rawJobNumber}`
        : jobId
        ? `#${jobId.slice(0, 8)}`
        : '—';

      const meta = (r.jev_metadata as any) || {};
      const metaJobType =
        (typeof meta.jobTypeRef === 'string' && meta.jobTypeRef.trim()) ||
        (typeof meta.job_type === 'string' && meta.job_type.trim()) ||
        null;

      const jobDesc = isTestCall
        ? 'Test Call'
        : metaJobType ||
          matchedJob?.job_type ||
          matchedJob?.estimate?.job_type ||
          matchedJob?.lead?.job_type ||
          (matchedWarranty?.job_type && validJobTypes.has(matchedWarranty.job_type) ? matchedWarranty.job_type : undefined) ||
          '—';

      const formattedJob = isTestCall
        ? 'Test Call'
        : jobNum !== '—'
        ? `${jobNum} · ${jobDesc}`
        : jobDesc;

      // Map outcome to multi-tag outcomes + backward-compatible primary code
      const parsedOutcome = BeeService.parseOutcomeTags(r.outcome, null, r.needs_human_alert);
      const outCode = parsedOutcome.primaryLegacyCode;
      const outcomeTags = parsedOutcome.tags;
      const lf = parsedOutcome.leadFormat;
      const totalCostNum = (r as any).total_cost !== null && (r as any).total_cost !== undefined
        ? Number((r as any).total_cost)
        : ((r as any).vapi_cost !== null && (r as any).vapi_cost !== undefined
          ? Number((r as any).vapi_cost)
          : (r.cost_estimate ? Number(r.cost_estimate) : null));
      const val = totalCostNum !== null ? `$${totalCostNum.toFixed(4)}` : '—';
      const bk = r.lead_id
        ? `Lead #${r.lead_id.slice(-6)}`
        : parsedOutcome.needsHumanAlert
        ? 'Alert → Office'
        : '—';
      const sent = (r as any).jev_sentiment || parsedOutcome.sentiment;

      const agentObj = voiceAgents.find((a) => a.id === r.agent_id);
      const agentName = agentObj?.name || 'Bee Outbound Agent';
      const attemptStr = r.queue_item?.attempt_count ? `${r.queue_item.attempt_count} of 3` : '1 of 3';
      const dateFormatted = new Date(r.called_at).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });

      const durM = Math.floor(r.duration_seconds / 60);
      const durS = (r.duration_seconds % 60).toString().padStart(2, '0');
      const durFormatted = `${durM}:${durS}`;

      const warrantyEnds = !isTestCall && matchedWarranty?.warranty_end_date
        ? new Date(matchedWarranty.warranty_end_date).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })
        : '—';

      const got = r.lead_id ? [`Lead #${r.lead_id.slice(-6)}`] : [];
      const miss: string[] = [];
      const obj: string[] = [];

      return {
        id: r.id,
        customer_id: customerId,
        customer_name: r.customer_name,
        customer_phone: r.customer_phone,
        job_id: jobId,
        job_number: jobNum,
        job_type: jobDesc,
        job_title: formattedJob,
        warranty_ends: warrantyEnds,
        agent_id: r.agent_id,
        agent_name: agentName,
        agent_version: 'v3',
        attempt: attemptStr,
        duration_seconds: r.duration_seconds,
        duration_formatted: durFormatted,
        outcome: outCode,
        outcomes: outcomeTags,
        is_answered: parsedOutcome.isAnswered,
        outcome_label: outCode,
        lead_format: lf,
        lead_id: r.lead_id,
        lead_label: bk,
        value: val,
        sentiment: sent,
        vapi_cost: (r as any).vapi_cost,
        jev_cost: (r as any).jev_cost,
        total_cost: (r as any).total_cost ?? r.cost_estimate,
        jev_status: (r as any).jev_status,
        jev_primary_outcome: (r as any).jev_primary_outcome,
        jev_applicable_outcomes: (r as any).jev_applicable_outcomes,
        jev_sentiment: (r as any).jev_sentiment,
        jev_confidence: (r as any).jev_confidence,
        jev_latency_ms: (r as any).jev_latency_ms,
        cost_breakdown: {
          vapi: (r as any).vapi_cost ?? r.cost_estimate,
          jev: (r as any).jev_cost,
          total: (r as any).total_cost ?? r.cost_estimate,
        },
        needs_human_alert: r.needs_human_alert || parsedOutcome.needsHumanAlert,
        ai_summary: r.ai_summary,
        transcript: r.transcript,
        audio_url: r.audio_url || undefined,
        called_at: r.called_at,
        t: dateFormatted,
        c: r.customer_name,
        p: formatPhoneDisplay(r.customer_phone),
        j: jobNum,
        jt: jobDesc,
        we: warrantyEnds,
        ag: agentName,
        at: attemptStr,
        d: durFormatted,
        o: outCode,
        lf: lf,
        bk: bk,
        v: val,
        sent: sent,
        ver: 'v3',
        sum: r.ai_summary || 'Call attempt recorded.',
        got,
        miss,
        obj,
        task: matchedTask
          ? {
              id: matchedTask.id,
              task_number: matchedTask.task_number,
              title: matchedTask.title,
              status: matchedTask.status,
            }
          : null,
        task_id: matchedTask?.id || null,
        task_number: matchedTask?.task_number || null,
        task_title: matchedTask?.title || null,
        task_status: matchedTask?.status || null,
      };
    });

    res.json({
      ok: true,
      records,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (err: any) {
    logger.error('Failed to get Bee call logs:', err);
    res.status(500).json({ error: 'Failed to retrieve call logs' });
  }
}

export async function getBeeCallDetail(req: Request, res: Response) {
  const user = req.user!;
  const id = req.params.id as string;

  try {
    let call = await prisma.beeCallLog.findFirst({
      where: { id, organization_id: user.organization_id },
      include: {
        queue_item: {
          include: {
            warranty_record: true,
          },
        },
      },
    });

    if (!call) {
      return res.status(404).json({ error: 'Call log not found' });
    }

    // If the call is still in CALL_INITIATED state, ingest its finished result from the Voice Engine.
    // If already completed but the recording URL is missing/expired, refresh only the audio_url if changed.
    if (call.outcome === 'CALL_INITIATED' || call.outcome === 'IN_PROGRESS') {
      const details = await BeeVoiceAdapter.getCallDetails(user.organization_id, call.id);
      if (details && (details.status === 'ended' || details.status === 'failed')) {
        await BeeService.ingestCallResultStageOne(user.organization_id, details);
        call = await prisma.beeCallLog.findFirst({
          where: { id, organization_id: user.organization_id },
          include: {
            queue_item: {
              include: {
                warranty_record: true,
              },
            },
          },
        });
      }
    } else if (BeeService.isAudioUrlUnsignedOrExpired(call.audio_url)) {
      const details = await BeeVoiceAdapter.getCallDetails(user.organization_id, call.id);
      const freshAudioUrl = details?.recordingUrl || details?.stereoRecordingUrl || null;
      if (freshAudioUrl && freshAudioUrl !== call.audio_url) {
        call = await prisma.beeCallLog.update({
          where: { id: call.id },
          data: { audio_url: freshAudioUrl },
          include: {
            queue_item: {
              include: {
                warranty_record: true,
              },
            },
          },
        });
      }
    }

    if (!call) {
      return res.status(404).json({ error: 'Call log not found' });
    }

    const targetCallId: string = call.id;
    // Prefer the direct task_id link (set when Bee auto-creates the task);
    // fall back to description text-search for older records that predate the column.
    const directTaskId = (call as any).task_id as string | null | undefined;
    const linkedTask = await (directTaskId
      ? prisma.task.findFirst({
          where: {
            id: directTaskId,
            organization_id: user.organization_id,
          },
          select: {
            id: true,
            task_number: true,
            title: true,
            status: true,
            priority: true,
          },
        })
      : null) ?? await prisma.task.findFirst({
      where: {
        organization_id: user.organization_id,
        description: { contains: targetCallId },
      },
      select: {
        id: true,
        task_number: true,
        title: true,
        status: true,
        priority: true,
      },
      orderBy: { created_at: 'desc' },
    });

    const totalCostNum = (call as any).total_cost !== null && (call as any).total_cost !== undefined
      ? Number((call as any).total_cost)
      : ((call as any).vapi_cost !== null && (call as any).vapi_cost !== undefined
        ? Number((call as any).vapi_cost)
        : (call.cost_estimate ? Number(call.cost_estimate) : null));
    const val = totalCostNum !== null ? `$${totalCostNum.toFixed(4)}` : '—';

    res.json({
      ok: true,
      call: {
        ...call,
        customer_phone: formatPhoneDisplay(call.customer_phone),
        p: formatPhoneDisplay(call.customer_phone),
        value: val,
        v: val,
        total_cost: (call as any).total_cost ?? call.cost_estimate,
        cost_breakdown: {
          vapi: (call as any).vapi_cost ?? call.cost_estimate,
          jev: (call as any).jev_cost,
          total: (call as any).total_cost ?? call.cost_estimate,
        },
        task: linkedTask
          ? {
              id: linkedTask.id,
              task_number: linkedTask.task_number,
              title: linkedTask.title,
              status: linkedTask.status,
            }
          : null,
        task_id: linkedTask?.id || null,
        task_number: linkedTask?.task_number || null,
        task_title: linkedTask?.title || null,
        task_status: linkedTask?.status || null,
      },
    });
  } catch (err: any) {
    logger.error('Failed to get Bee call detail:', err);
    res.status(500).json({ error: 'Failed to retrieve call detail' });
  }
}

/**
 * Triggers or retries Stage 2 Jev Outcome Classification on demand for a given call.
 */
export async function classifyBeeCallStageTwo(req: Request, res: Response) {
  const user = req.user!;
  const id = req.params.id as string;
  try {
    const updated = await BeeService.classifyCallStageTwo(id, user.organization_id, { forceRetry: true });
    if (!updated) {
      return res.status(404).json({ error: 'Call log not found' });
    }
    return res.json({
      ok: true,
      message: 'Stage 2 classification complete',
      call: updated,
    });
  } catch (err: any) {
    logger.error('Failed to trigger Stage 2 classification:', err);
    return res.status(500).json({ error: 'Failed to trigger Stage 2 classification' });
  }
}

export async function updateBeeCallOutcome(req: Request, res: Response) {
  const user = req.user!;
  const id = req.params.id as string;
  const { outcome } = req.body;

  if (!outcome) {
    return res.status(400).json({ error: 'Outcome is required' });
  }

  try {
    const parsed = BeeService.parseOutcomeTags(outcome);
    const storedOutcome = parsed.tags.join(',');

    const updated = await prisma.beeCallLog.updateMany({
      where: { id, organization_id: user.organization_id },
      data: {
        outcome: storedOutcome,
        is_answered: parsed.isAnswered,
        needs_human_alert: parsed.needsHumanAlert,
      },
    });

    res.json({
      ok: true,
      count: updated.count,
      outcome: storedOutcome,
      outcomes: parsed.tags,
      is_answered: parsed.isAnswered,
    });
  } catch (err: any) {
    logger.error('Failed to update Bee call outcome:', err);
    res.status(500).json({ error: 'Failed to update outcome' });
  }
}

/**
 * PATCH /api/bee/calls/:id/task
 * Links a follow-up task to a call log record (e.g. after a user manually creates one).
 * Body: { task_id: string }
 */
export async function linkBeeCallTask(req: Request, res: Response) {
  const user = req.user!;
  const callId = req.params.id as string;
  const { task_id } = req.body;

  if (!task_id || typeof task_id !== 'string') {
    return res.status(400).json({ error: 'task_id is required' });
  }

  try {
    // Verify the task belongs to this org
    const task = await prisma.task.findFirst({
      where: { id: task_id, organization_id: user.organization_id },
      select: {
        id: true,
        task_number: true,
        title: true,
        status: true,
        priority: true,
        assignee_ids: true,
        watcher_ids: true,
      },
    });
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }

    // Update the call log
    const updated = await prisma.beeCallLog.updateMany({
      where: { id: callId, organization_id: user.organization_id },
      data: { task_id: task.id },
    });

    if (updated.count === 0) {
      return res.status(404).json({ error: 'Call log not found' });
    }

    // Fire Bee alert notifications asynchronously on configured channels (In-app, SMS, Email) in background
    void (async () => {
      try {
        const [callLog, setting] = await Promise.all([
          prisma.beeCallLog.findFirst({
            where: { id: callId, organization_id: user.organization_id },
          }),
          prisma.beeSetting.findUnique({
            where: { organization_id: user.organization_id },
          }),
        ]);
        const cfg = (setting?.setup_config as any) || {};

        await BeeService.dispatchFollowUpTaskNotifications({
          orgId: user.organization_id,
          task: {
            id: task.id,
            title: task.title,
            task_number: task.task_number,
            priority: task.priority || 'MEDIUM',
          },
          assignees: task.assignee_ids || [],
          watchers: task.watcher_ids || [],
          customerName: callLog?.customer_name || 'Customer',
          customerPhone: callLog?.customer_phone || undefined,
          outcomeLabel: callLog?.outcome || 'Customer Inquiry',
          summary: callLog?.ai_summary || '',
          jobNumber: (callLog as any)?.job_number || undefined,
          alertChannels: cfg.alertChannels,
        });
      } catch (notifErr) {
        logger.warn('[BeeService] Background follow-up task notification error:', notifErr);
      }
    })();

    res.json({
      ok: true,
      task: {
        id: task.id,
        task_number: task.task_number,
        title: task.title,
        status: task.status,
      },
    });
  } catch (err: any) {
    logger.error('Failed to link task to Bee call log:', err);
    res.status(500).json({ error: 'Failed to link task' });
  }
}

// ─── 3. Queue ─────────────────────────────────────────────────────────────────

export async function getBeeQueue(req: Request, res: Response) {
  const user = req.user!;
  const status = (req.query.status as string) || 'scheduled';
  const expiresFrom = typeof req.query.expiresFrom === 'string' && req.query.expiresFrom.trim() ? req.query.expiresFrom.trim() : undefined;
  const expiresTo = typeof req.query.expiresTo === 'string' && req.query.expiresTo.trim() ? req.query.expiresTo.trim() : undefined;
  const callStatus = typeof req.query.callStatus === 'string' && req.query.callStatus.trim() ? req.query.callStatus.trim() : undefined;

  try {
    if (expiresFrom || expiresTo || callStatus) {
      const items = await BeeService.getExpiringQueueItems(user.organization_id, {
        expiresFrom,
        expiresTo,
        callStatus,
      });
      return res.json({ ok: true, items });
    }
    const statusWhere =
      status === 'all'
        ? {}
        : status === 'archived'
          ? {
              OR: [
                { status: 'archived' },
                { status: 'failed' },
                { attempt_count: { gte: 1 } },
              ],
            }
          : status === 'scheduled' || status === 'skipped'
            ? { status: { in: ['scheduled', 'skipped', 'in_progress'] } }
            : { status };

    const [rawItems, jobRules] = await Promise.all([
      prisma.beeQueueItem.findMany({
        where: {
          organization_id: user.organization_id,
          ...statusWhere,
        },
        include: {
          warranty_record: true,
        },
        orderBy: { scheduled_for: 'asc' },
      }),
      BeeService.getJobTypeWarranties(user.organization_id),
    ]);

    const validJobTypes = new Set<string>((jobRules as any[]).map((rule: any) => rule.job_type));

    const enriched = await BeeService.enrichQueueItemsWithJobContext(user.organization_id, rawItems);

    // Screen out items that do not fulfill Bee criteria:
    // 1. Must have a linked job_id
    // 2. Job type must exist in system job types
    // 3. Fulfills either: Job completed (status === 'COMPLETED' or completed_at) OR Invoice sent/paid
    const screenedEnriched = enriched.filter((item: any) => {
      const jobInfo = item.job_info;
      if (!jobInfo || !jobInfo.job_id) return false;
      const jobType = (jobInfo.job_type || item.warranty_record?.job_type || '').trim();
      if (!jobType || !validJobTypes.has(jobType)) return false;

      const isCompleted =
        jobInfo.status === 'DONE' ||
        jobInfo.status === 'COMPLETED' ||
        Boolean(jobInfo.closed_at) ||
        Boolean(jobInfo.completed_at);
      const hasSentOrPaidInvoice = Array.isArray(jobInfo.invoices) && jobInfo.invoices.some(
        (inv: any) => inv.status === 'SENT' || inv.status === 'PAID' || Boolean(inv.sent_at) || Boolean(inv.paid_at)
      );
      return isCompleted || hasSentOrPaidInvoice;
    });

    const items =
      status === 'all'
        ? screenedEnriched
        : status === 'scheduled'
          ? screenedEnriched.filter((item: any) => item.status === 'scheduled' || item.status === 'in_progress')
          : status === 'archived'
            ? screenedEnriched.filter((item: any) => item.status === 'archived')
            : screenedEnriched.filter((item: any) => item.status === status);

    const dialGate = await BeeMinutesService.canDial(user.organization_id);
    res.json({ ok: true, items, canDial: dialGate.canDial, canDialReason: dialGate.reason });
  } catch (err: any) {
    logger.error('Failed to get Bee queue items:', err);
    res.status(500).json({ error: 'Failed to retrieve queue items' });
  }
}

export async function triggerCallNow(req: Request, res: Response) {
  const user = req.user!;
  const { queueItemId } = req.body;

  try {
    const rawQueueItem = await prisma.beeQueueItem.findFirst({
      where: { id: queueItemId, organization_id: user.organization_id },
      include: {
        warranty_record: true,
      },
    });

    if (!rawQueueItem) {
      return res.status(404).json({ error: 'Queue item not found' });
    }

    const dialGate = await BeeMinutesService.canDial(user.organization_id);
    if (!dialGate.canDial) {
      await prisma.beeQueueItem
        .update({
          where: { id: queueItemId },
          data: { skip_reason: dialGate.reason },
        })
        .catch(() => {});
      return res.status(402).json({ ok: false, error: dialGate.reason });
    }

    // Run independent lookups in parallel: job context enrichment, DNC check, warranty plans
    const [enrichedItems, isDnc, activePlans] = await Promise.all([
      BeeService.enrichQueueItemsWithJobContext(user.organization_id, [rawQueueItem]),
      BeeService.isDnc(user.organization_id, rawQueueItem.customer_phone),
      prisma.beeWarrantyPlan.findMany({
        where: { organization_id: user.organization_id, is_active: true },
        orderBy: { price: 'asc' },
      }),
    ]);
    const [queueItem] = enrichedItems;

    // Check DNC (re-check only if enrichment resolved a different customer phone)
    const phoneChanged = queueItem.customer_phone !== rawQueueItem.customer_phone;
    if (
      isDnc ||
      (phoneChanged && (await BeeService.isDnc(user.organization_id, queueItem.customer_phone)))
    ) {
      await prisma.beeQueueItem.update({
        where: { id: queueItemId },
        data: { status: 'skipped', skip_reason: 'Do Not Call list match' },
      });
      return res.status(400).json({ error: 'Cannot call: number is registered on Do Not Call list' });
    }

    // Resolve voice agent and outbound phone number assigned to that agent according to job type
    const itemJobType = queueItem.job_type || queueItem.warranty_record?.job_type || 'General Service';
    const { agent, fromPhoneNumber, fromPhoneNumberId } =
      await BeeService.resolveAgentAndPhoneNumberForJob(user.organization_id, itemJobType, {
        preferredAgentId: queueItem.agent_id || rawQueueItem.agent_id,
        preferredPhone: queueItem.from_phone_number,
      });

    const callResult = await BeeVoiceAdapter.initiateCall(user.organization_id, {
      to: queueItem.customer_phone,
      from: fromPhoneNumber,
      phoneNumberId: fromPhoneNumberId,
      agentId: agent?.id,
      agentName: agent?.name,
      voiceId: agent?.voice_id,
      externalAgentId: agent?.vapi_assistant_id || undefined,
      customerId: queueItem.customer_id,
      customerName: queueItem.customer_name,
      agentPersona: agent?.persona_name || 'Emma',
      agentTone: agent?.tone,
      agentLanguage: agent?.language,
      tradeFocus: agent?.trade_focus || itemJobType,
      jobId: queueItem.job_id,
      jobNumber: queueItem.job_number,
      jobType: itemJobType,
      queueItemId,
      isTestCall: false,
      serviceRequest: queueItem.service_request,
      scopeNotes: queueItem.scope_notes,
      completionNotes: queueItem.completion_notes,
      serviceAddress: queueItem.service_address,
      completedAt: queueItem.completed_at ? new Date(queueItem.completed_at).toISOString() : undefined,
      warrantyStartDate: queueItem.warranty_record?.warranty_start_date
        ? new Date(queueItem.warranty_record.warranty_start_date).toISOString()
        : undefined,
      warrantyEndDate: queueItem.warranty_record?.warranty_end_date
        ? new Date(queueItem.warranty_record.warranty_end_date).toISOString()
        : undefined,
      warrantyStatus: queueItem.warranty_record?.status,
      lineItemsSummary: queueItem.job_info?.line_items_summary,
      warrantyOfferPitch: agent?.warranty_offer_pitch || undefined,
      newWorkPitch: agent?.new_work_pitch || undefined,
      flow: agent?.flow,
      conversationFlow: agent?.conversation_flow,
      selectedJobContextFields: agent?.job_context_fields,
      jobContextVariables: queueItem.job_context_variables,
      availablePlans: activePlans.map((p) => ({
        name: p.name,
        price: Number(p.price),
        durationMonths: p.duration_months,
        description: p.description || undefined,
      })),
    });

    if (agent?.id && !agent?.vapi_assistant_id && callResult.assistantId) {
      const packedWithAssistant = BeeService.packAgentMetadata(
        { vapi_assistant_id: callResult.assistantId, voice_engine: callResult.engineType || 'vapi' },
        agent
      );
      await prisma.beeVoiceAgent
        .update({
          where: { id: agent.id },
          data: { eligible_job_types: packedWithAssistant.packedJson as any },
        })
        .catch(() => {});
    }

    if (callResult.status === 'failed') {
      await prisma.beeQueueItem.update({
        where: { id: queueItemId },
        data: {
          customer_id: queueItem.customer_id,
          customer_name: queueItem.customer_name,
          customer_phone: queueItem.customer_phone,
          status: 'failed',
          last_attempted_at: new Date(),
          attempt_count: { increment: 1 },
          skip_reason: callResult.error,
        },
      });

      const failedLog = await BeeService.createInitialCallLog(user.organization_id, {
        callId: callResult.callId,
        status: 'failed',
        provider: callResult.provider,
        customerId: queueItem.customer_id,
        customerName: queueItem.customer_name,
        customerPhone: queueItem.customer_phone,
        agentId: agent?.id || queueItem.agent_id,
        queueItemId,
        jobNumber: queueItem.job_number,
        jobType: queueItem.job_type,
        error: callResult.error,
      });

      return res.status(400).json({ ok: false, error: callResult.error, callResult, callLogId: failedLog.id });
    }

    await prisma.beeQueueItem.update({
      where: { id: queueItemId },
      data: {
        customer_id: queueItem.customer_id,
        customer_name: queueItem.customer_name,
        customer_phone: queueItem.customer_phone,
        status: 'in_progress',
        last_attempted_at: new Date(),
        attempt_count: { increment: 1 },
      },
    });

    const initialLog = await BeeService.createInitialCallLog(user.organization_id, {
      callId: callResult.callId,
      status: 'initiated',
      provider: callResult.provider,
      customerId: queueItem.customer_id,
      customerName: queueItem.customer_name,
      customerPhone: queueItem.customer_phone,
      agentId: agent?.id || queueItem.agent_id,
      queueItemId,
      jobNumber: queueItem.job_number,
      jobType: queueItem.job_type,
    });

    res.json({ ok: true, callResult, callLogId: initialLog.id, jobInfo: queueItem.job_info });
  } catch (err: any) {
    logger.error('Failed to trigger call now:', err);
    res.status(500).json({ error: 'Failed to trigger call' });
  }
}

export async function skipQueueItem(req: Request, res: Response) {
  const user = req.user!;
  const { queueItemId, reason } = req.body;

  try {
    const updated = await prisma.beeQueueItem.updateMany({
      where: { id: queueItemId, organization_id: user.organization_id },
      data: {
        status: 'skipped',
        skip_reason: reason || 'Manually skipped by admin',
      },
    });

    res.json({ ok: true, count: updated.count });
  } catch (err: any) {
    logger.error('Failed to skip queue item:', err);
    res.status(500).json({ error: 'Failed to update queue item' });
  }
}

export async function rescheduleBeeQueueItem(req: Request, res: Response) {
  const user = req.user!;
  const queueItemId = (req.params.id || req.body.queueItemId || req.body.id) as string;
  const { scheduledFor } = req.body;

  if (!queueItemId) {
    return res.status(400).json({ error: 'queueItemId is required' });
  }

  if (!scheduledFor) {
    return res.status(400).json({ error: 'scheduledFor is required' });
  }

  try {
    const updated = await BeeService.rescheduleQueueItem(
      user.organization_id,
      queueItemId,
      scheduledFor
    );
    res.json({ ok: true, item: updated });
  } catch (err: any) {
    logger.error('Failed to reschedule Bee queue item:', err);
    res.status(400).json({ error: err.message || 'Failed to reschedule queue item' });
  }
}

// ─── 4. Agents ────────────────────────────────────────────────────────────────

export async function getBeeAgents(req: Request, res: Response) {
  const user = req.user!;
  try {
    await BeeService.seedDemoDataIfEmpty(user.organization_id);

    // Calculate start of today anchored to the organization's timezone
    const tz = await getRequestOrgTimezone(req);
    const todayStr = formatInTimeZone(new Date(), tz, 'yyyy-MM-dd');
    const startOfToday = fromZonedTime(`${todayStr}T00:00:00`, tz);

    const [rawAgents, availableNumbers, sampleJobsRes, org, todayCounts] = await Promise.all([
      prisma.beeVoiceAgent.findMany({
        where: { organization_id: user.organization_id },
        orderBy: { created_at: 'asc' },
      }),
      BeeService.getAvailablePhoneNumbers(user.organization_id),
      BeeService.getSampleJobsForAgentContext(user.organization_id, 10),
      prisma.organization.findUnique({
        where: { id: user.organization_id },
        select: { name: true, bee_agent_limit: true },
      }),
      prisma.beeCallLog.groupBy({
        by: ['agent_id'],
        where: {
          organization_id: user.organization_id,
          called_at: { gte: startOfToday },
          agent_id: { not: null },
        },
        _count: {
          id: true,
        },
      }),
    ]);

    const countMap = new Map<string, number>();
    for (const tc of todayCounts) {
      if (tc.agent_id) {
        countMap.set(tc.agent_id, tc._count.id);
      }
    }

    const agents = rawAgents.map((a) => {
      const norm = BeeService.normalizeAgentRecord(a);
      return {
        ...norm,
        calls_today: countMap.get(a.id) || 0,
      };
    });

    res.json({
      ok: true,
      agents,
      availableNumbers,
      sampleJobs: sampleJobsRes.jobs,
      companyName: org?.name || 'Our Service Team',
      agentLimit: org?.bee_agent_limit ?? DEFAULT_BEE_AGENT_LIMIT,
      masterPromptTemplate: BEE_MASTER_PROMPT_TEMPLATE,
    });
  } catch (err: any) {
    logger.error('Failed to get Bee agents:', err);
    res.status(500).json({ error: 'Failed to retrieve agent personas' });
  }
}

export const createBeeAgentSchema = z.object({
  name: z.string().min(1),
  persona_name: z.string().default('Emma'),
  voice_id: z.string().default('bxiObU1YDrf7lrFAyV99'),
  trade_focus: z.string().default('General'),
  trigger_days_before: z.number().int().default(30),
  eligible_job_types: z.array(z.string()).optional().default([]),
  job_context_fields: z.array(z.string()).optional(),
  conversation_flow: z
    .object({
      greeting_pitch: z.string().optional(),
      checkin_flow: z.string().optional(),
      warranty_offer_pitch: z.string().optional(),
      new_work_pitch: z.string().optional(),
      objection_handling: z.string().optional(),
      custom_instructions: z.string().optional(),
    })
    .optional(),
  default_from_number: z.string().optional(),
  default_from_number_id: z.string().optional(),
  vapi_assistant_id: z.string().optional(),
  voice_engine: z.string().optional(),
  language: z.string().optional(),
  tone: z.string().optional(),
  warranty_offer_pitch: z.string().optional(),
  new_work_pitch: z.string().optional(),
  is_active: z.boolean().default(true),
});

export const DEFAULT_BEE_AGENT_LIMIT = 5;

export async function createBeeAgent(req: Request, res: Response) {
  const user = req.user!;
  const body = req.body;

  try {
    const [existingCount, org] = await Promise.all([
      prisma.beeVoiceAgent.count({
        where: { organization_id: user.organization_id },
      }),
      prisma.organization.findUnique({
        where: { id: user.organization_id },
        select: { bee_agent_limit: true },
      }),
    ]);
    const agentLimit = org?.bee_agent_limit ?? DEFAULT_BEE_AGENT_LIMIT;
    if (existingCount >= agentLimit) {
      res.status(403).json({
        ok: false,
        code: 'BEE_AGENT_LIMIT_EXCEEDED',
        limit: agentLimit,
        error: `Agent limit exceeded. Your organization can create up to ${agentLimit} Bee agents. Please contact support to add more agents.`,
      });
      return;
    }

    const packed = BeeService.packAgentMetadata(body);

    let created = await prisma.beeVoiceAgent.create({
      data: {
        organization_id: user.organization_id,
        name: body.name,
        persona_name: body.persona_name || 'Emma',
        voice_id: body.voice_id || 'bxiObU1YDrf7lrFAyV99',
        trade_focus: body.trade_focus || 'General',
        trigger_days_before: body.trigger_days_before || 30,
        eligible_job_types: packed.packedJson as any,
        warranty_offer_pitch: packed.warranty_offer_pitch,
        new_work_pitch: packed.new_work_pitch,
        is_active: body.is_active ?? true,
      },
    });

    const normalizedCreated = BeeService.normalizeAgentRecord(created);
    if (body.flow && typeof body.flow === 'object') {
      normalizedCreated.flow = body.flow;
    }

    // Sync agent creation to the active Voice Calling Engine (e.g. Vapi POST /assistant)
    const engineSync = await BeeVoiceAdapter.syncAgentCreate(
      user.organization_id,
      normalizedCreated
    );

    if (engineSync.externalAgentId) {
      const packedWithEngineId = BeeService.packAgentMetadata(
        {
          ...body,
          vapi_assistant_id: engineSync.externalAgentId,
          voice_engine: engineSync.engineType,
        },
        created
      );
      created = await prisma.beeVoiceAgent.update({
        where: { id: created.id, organization_id: user.organization_id },
        data: {
          eligible_job_types: packedWithEngineId.packedJson as any,
        },
      });
    }

    res.json({
      ok: true,
      agent: BeeService.normalizeAgentRecord(created),
      engineSync,
    });
  } catch (err: any) {
    logger.error('Failed to create Bee agent:', err);
    res.status(500).json({ error: 'Failed to create agent persona' });
  }
}

export async function updateBeeAgent(req: Request, res: Response) {
  const user = req.user!;
  const id = req.params.id as string;
  const body = req.body;

  try {
    const existing = await prisma.beeVoiceAgent.findFirst({
      where: { id, organization_id: user.organization_id },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Agent persona not found' });
    }

    const packed = BeeService.packAgentMetadata(body, existing);

    let updated = await prisma.beeVoiceAgent.update({
      where: { id, organization_id: user.organization_id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.persona_name !== undefined ? { persona_name: body.persona_name } : {}),
        ...(body.voice_id !== undefined ? { voice_id: body.voice_id } : {}),
        ...(body.trade_focus !== undefined ? { trade_focus: body.trade_focus } : {}),
        ...(body.trigger_days_before !== undefined ? { trigger_days_before: body.trigger_days_before } : {}),
        eligible_job_types: packed.packedJson as any,
        warranty_offer_pitch: packed.warranty_offer_pitch,
        new_work_pitch: packed.new_work_pitch,
        ...(body.is_active !== undefined ? { is_active: body.is_active } : {}),
      },
    });

    const normalizedUpdated = BeeService.normalizeAgentRecord(updated);
    if (body.flow && typeof body.flow === 'object') {
      normalizedUpdated.flow = body.flow;
    }

    // Sync agent update (name, persona, voice, conversation flow, and master prompt) to Vapi (PATCH /assistant/:id)
    const engineSync = await BeeVoiceAdapter.syncAgentUpdate(
      user.organization_id,
      normalizedUpdated,
      normalizedUpdated?.vapi_assistant_id
    );

    if (
      engineSync.externalAgentId &&
      engineSync.externalAgentId !== normalizedUpdated?.vapi_assistant_id
    ) {
      const packedWithEngineId = BeeService.packAgentMetadata(
        {
          ...body,
          vapi_assistant_id: engineSync.externalAgentId,
          voice_engine: engineSync.engineType,
        },
        updated
      );
      updated = await prisma.beeVoiceAgent.update({
        where: { id: updated.id, organization_id: user.organization_id },
        data: {
          eligible_job_types: packedWithEngineId.packedJson as any,
        },
      });
    }

    res.json({
      ok: true,
      agent: BeeService.normalizeAgentRecord(updated),
      engineSync,
    });
  } catch (err: any) {
    logger.error('Failed to update Bee agent:', err);
    res.status(500).json({ error: 'Failed to update agent persona' });
  }
}

export async function deleteBeeAgent(req: Request, res: Response) {
  const user = req.user!;
  const id = req.params.id as string;

  try {
    const existing = await prisma.beeVoiceAgent.findFirst({
      where: { id, organization_id: user.organization_id },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    const normalizedExisting = BeeService.normalizeAgentRecord(existing);

    // Delete assistant from active Voice Calling Engine (e.g. Vapi DELETE /assistant/:id)
    const engineDelete = await BeeVoiceAdapter.syncAgentDelete(
      user.organization_id,
      normalizedExisting?.vapi_assistant_id,
      normalizedExisting?.voice_engine
    );

    // Reassign any queued calls from the deleted agent to the organization's default agent
    const [beeSetting, remainingAgents] = await Promise.all([
      prisma.beeSetting.findUnique({
        where: { organization_id: user.organization_id },
        select: { setup_config: true },
      }),
      prisma.beeVoiceAgent.findMany({
        where: { organization_id: user.organization_id, id: { not: id } },
        select: { id: true },
        orderBy: [{ is_active: 'desc' }, { created_at: 'asc' }],
      }),
    ]);

    const setupCfg = (beeSetting?.setup_config as Record<string, any> | null) || null;
    const configuredDefaultId =
      typeof setupCfg?.defaultAgentId === 'string' ? setupCfg.defaultAgentId : null;
    const fallbackAgentId =
      (configuredDefaultId &&
      configuredDefaultId !== id &&
      remainingAgents.some((a) => a.id === configuredDefaultId)
        ? configuredDefaultId
        : remainingAgents[0]?.id) ?? null;

    await prisma.beeQueueItem.updateMany({
      where: { organization_id: user.organization_id, agent_id: id },
      data: { agent_id: fallbackAgentId },
    });

    if (beeSetting && configuredDefaultId === id) {
      await prisma.beeSetting.update({
        where: { organization_id: user.organization_id },
        data: {
          setup_config: {
            ...setupCfg,
            defaultAgentId: fallbackAgentId,
          },
        },
      });
    }

    await prisma.beeVoiceAgent.delete({
      where: { id, organization_id: user.organization_id },
    });

    res.json({ ok: true, deletedId: id, reassignedToAgentId: fallbackAgentId, engineDelete });
  } catch (err: any) {
    logger.error('Failed to delete Bee agent:', err);
    res.status(500).json({ error: 'Failed to delete agent persona' });
  }
}

export async function triggerTestCall(req: Request, res: Response) {
  const user = req.user!;
  const {
    phoneNumber,
    toNumber,
    fromNumber,
    phoneNumberId,
    agentId,
    conversationFlow,
    selectedJobContextFields,
    flow,
  } = req.body;

  const targetTo = (toNumber || phoneNumber || '').trim();
  if (!targetTo) {
    return res.status(400).json({ error: 'Destination phone number (to_number) is required for test call' });
  }

  try {
    let rawAgent = null;
    if (agentId) {
      rawAgent = await prisma.beeVoiceAgent.findFirst({
        where: { id: agentId, organization_id: user.organization_id },
      });
    }
    if (!rawAgent) {
      rawAgent = await prisma.beeVoiceAgent.findFirst({
        where: { organization_id: user.organization_id, is_active: true },
      });
    }
    const agent = BeeService.normalizeAgentRecord(rawAgent);

    // Lightweight test call: Only fetch active plans and available numbers (no heavy jobs/customers queries)
    const [activePlans, availableNumbers] = await Promise.all([
      prisma.beeWarrantyPlan.findMany({
        where: { organization_id: user.organization_id, is_active: true },
        select: { name: true, price: true, duration_months: true, description: true },
        orderBy: { price: 'asc' },
      }),
      BeeService.getAvailablePhoneNumbers(user.organization_id),
    ]);

    const resolvedFrom = (fromNumber || agent?.default_from_number || '').trim() || undefined;
    const matchedPhoneObj = availableNumbers.find(
      (n) =>
        (phoneNumberId && (n.id === phoneNumberId || n.vapiPhoneNumberId === phoneNumberId)) ||
        (resolvedFrom && (n.e164 === resolvedFrom || n.phoneNumber === resolvedFrom || n.id === resolvedFrom))
    );
    const resolvedPhoneNumberId =
      phoneNumberId ||
      matchedPhoneObj?.vapiPhoneNumberId ||
      agent?.default_from_number_id ||
      availableNumbers.find((n) => n.vapiPhoneNumberId)?.vapiPhoneNumberId ||
      undefined;

    const resolvedFlow = conversationFlow || agent?.conversation_flow;
    const resolvedAgentFlow = flow || agent?.flow;
    const resolvedFields =
      Array.isArray(selectedJobContextFields) && selectedJobContextFields.length > 0
        ? selectedJobContextFields
        : agent?.job_context_fields;

    if (!availableNumbers || availableNumbers.length === 0 || !resolvedPhoneNumberId) {
      return res.status(400).json({
        ok: false,
        error:
          'Bee Phone System is not configured. Please go to Setup -> Phone system and configure or buy at least one phone number before launching test calls.',
      });
    }

    const callResult = await BeeVoiceAdapter.initiateCall(user.organization_id, {
      to: targetTo,
      from: matchedPhoneObj?.e164 || resolvedFrom,
      phoneNumberId: resolvedPhoneNumberId,
      agentId: agent?.id,
      agentName: agent?.name,
      voiceId: agent?.voice_id,
      externalAgentId: agent?.vapi_assistant_id || undefined,
      customerName: 'Valued Customer',
      agentPersona: agent?.persona_name || 'Emma',
      agentTone: agent?.tone,
      agentLanguage: agent?.language,
      tradeFocus: agent?.trade_focus || 'General Service',
      jobType: agent?.trade_focus || 'General Service',
      isTestCall: true,
      flow: resolvedAgentFlow,
      conversationFlow: resolvedFlow,
      selectedJobContextFields: resolvedFields,
      availablePlans: activePlans.map((p) => ({
        name: p.name,
        price: Number(p.price),
        durationMonths: p.duration_months,
        description: p.description || undefined,
      })),
    });

    if (agent?.id && !agent?.vapi_assistant_id && callResult.assistantId) {
      const packedWithAssistant = BeeService.packAgentMetadata(
        { vapi_assistant_id: callResult.assistantId, voice_engine: callResult.engineType || 'vapi' },
        agent
      );
      await prisma.beeVoiceAgent
        .update({
          where: { id: agent.id },
          data: { eligible_job_types: packedWithAssistant.packedJson as any },
        })
        .catch(() => {});
    }

    if (callResult.status === 'failed') {
      return res.status(400).json({
        ok: false,
        error: callResult.error || 'Failed to initiate test call',
      });
    }

    // Create minimal initial BeeCallLog record for webhook tracking without heavy job data
    const initialLog = await BeeService.createInitialCallLog(user.organization_id, {
      callId: callResult.callId,
      status: 'initiated',
      provider: callResult.provider,
      customerName: 'Test Call',
      customerPhone: callResult.toNumber || targetTo,
      agentId: agent?.id,
      isTestCall: true,
    });

    res.json({
      ok: true,
      message: 'Call initiated',
      callId: callResult.callId,
      callLogId: initialLog.id,
    });
  } catch (err: any) {
    logger.error('Failed to trigger test call:', err);
    res.status(500).json({ error: 'Failed to initiate test call' });
  }
}

export async function getBeeSampleJobs(req: Request, res: Response) {
  const user = req.user!;
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 10));
  const offset = Math.max(0, parseInt(req.query.offset as string) || 0);
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const jobId = typeof req.query.jobId === 'string' ? req.query.jobId : undefined;

  try {
    const result = await BeeService.getSampleJobsForAgentContext(
      user.organization_id,
      limit,
      offset,
      search,
      jobId
    );

    res.json({
      ok: true,
      jobs: result.jobs,
      total: result.total,
      hasMore: result.hasMore,
      offset: result.offset,
      limit: result.limit,
    });
  } catch (err: any) {
    logger.error('[BeeController] Failed to search sample jobs:', err);
    res.status(500).json({ error: 'Failed to retrieve sample jobs' });
  }
}

export async function getBeePreviewJobs(req: Request, res: Response) {
  const user = req.user!;
  try {
    const result = await BeeService.getPreviewJobsGrouped(user.organization_id);
    res.json({ ok: true, ...result });
  } catch (err: any) {
    logger.error('[BeeController] Failed to retrieve preview jobs:', err);
    res.status(500).json({ error: 'Failed to retrieve preview jobs' });
  }
}

export async function searchBeeJobs(req: Request, res: Response) {
  const user = req.user!;
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 20));
  try {
    const jobs = await BeeService.searchPreviewJobs(user.organization_id, q, limit);
    res.json({ ok: true, jobs });
  } catch (err: any) {
    logger.error('[BeeController] Failed to search preview jobs:', err);
    res.status(500).json({ error: 'Failed to search preview jobs' });
  }
}

// ─── 5. Warranty Plans ────────────────────────────────────────────────────────

export async function getBeePlans(req: Request, res: Response) {
  const user = req.user!;
  try {
    const plans = await prisma.beeWarrantyPlan.findMany({
      where: { organization_id: user.organization_id },
      orderBy: { created_at: 'asc' },
    });

    const enrichedPlans = plans.map((p) => {
      const inc = (p.inclusions && typeof p.inclusions === 'object' && !Array.isArray(p.inclusions))
        ? (p.inclusions as Record<string, any>)
        : {};
      return {
        ...p,
        per: inc.per || 'job',
        len: inc.len || `${p.duration_months} months`,
        covered: inc.covered || p.description || '',
        files: Array.isArray(inc.files) ? inc.files : [],
        for: inc.for || (Array.isArray(p.eligible_job_types) && p.eligible_job_types.length > 0 ? p.eligible_job_types[0] : 'All job types'),
      };
    });

    res.json({ ok: true, plans: enrichedPlans });
  } catch (err: any) {
    logger.error('Failed to get Bee plans:', err);
    res.status(500).json({ error: 'Failed to retrieve warranty plans' });
  }
}

export const createBeePlanSchema = z.object({
  name: z.string().min(1),
  duration_months: z.number().int().min(1).optional().default(12),
  price: z.number().min(0),
  billing_interval: z.string().default('one_time'),
  description: z.string().optional(),
  inclusions: z.any().optional().default([]),
  eligible_job_types: z.array(z.string()).default([]),
  is_active: z.boolean().default(true),
});

export async function createBeePlan(req: Request, res: Response) {
  const user = req.user!;
  const body = req.body;

  try {
    // Determine duration_months if passed as len string
    let durationMonths = body.duration_months || 12;
    if (body.len) {
      durationMonths = Math.max(1, Math.round(BeeService.parseWarrantyDurationToDays(body.len) / 30));
    }

    // Build inclusions payload
    let inclusionsPayload: any = body.inclusions;
    if (body.per || body.len || body.covered || body.files || body.for) {
      inclusionsPayload = {
        per: body.per || 'job',
        len: body.len || `${durationMonths} months`,
        covered: body.covered || body.description || '',
        files: Array.isArray(body.files) ? body.files : [],
        for: body.for || 'All job types',
        items: Array.isArray(body.inclusions) ? body.inclusions : [body.covered || body.description || ''],
      };
    }

    const plan = await prisma.beeWarrantyPlan.create({
      data: {
        organization_id: user.organization_id,
        name: body.name,
        duration_months: durationMonths,
        price: body.price,
        billing_interval: body.billing_interval || (body.billing?.toLowerCase() === 'yearly' ? 'yearly' : body.billing?.toLowerCase() === 'monthly' ? 'monthly' : 'one_time'),
        description: body.covered || body.description,
        inclusions: inclusionsPayload || [],
        eligible_job_types: body.eligible_job_types || (body.for ? [body.for] : ['All job types']),
        is_active: body.is_active ?? true,
      },
    });

    res.json({ ok: true, plan });
  } catch (err: any) {
    logger.error('Failed to create Bee plan:', err);
    res.status(500).json({ error: 'Failed to create warranty plan' });
  }
}

export async function updateBeePlan(req: Request, res: Response) {
  const user = req.user!;
  const id = req.params.id as string;
  const body = req.body;

  try {
    let durationMonths = body.duration_months;
    if (body.len && !durationMonths) {
      durationMonths = Math.max(1, Math.round(BeeService.parseWarrantyDurationToDays(body.len) / 30));
    }

    let inclusionsPayload: any = body.inclusions;
    if (body.per || body.len || body.covered || body.files || body.for) {
      inclusionsPayload = {
        per: body.per || 'job',
        len: body.len || (durationMonths ? `${durationMonths} months` : '12 months'),
        covered: body.covered || body.description || '',
        files: Array.isArray(body.files) ? body.files : [],
        for: body.for || 'All job types',
        items: Array.isArray(body.inclusions) ? body.inclusions : [body.covered || body.description || ''],
      };
    }

    const plan = await prisma.beeWarrantyPlan.update({
      where: { id, organization_id: user.organization_id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(durationMonths !== undefined ? { duration_months: durationMonths } : {}),
        ...(body.price !== undefined ? { price: body.price } : {}),
        ...(body.billing_interval !== undefined ? { billing_interval: body.billing_interval } : body.billing ? { billing_interval: body.billing.toLowerCase() === 'yearly' ? 'yearly' : body.billing.toLowerCase() === 'monthly' ? 'monthly' : 'one_time' } : {}),
        ...(body.covered !== undefined || body.description !== undefined ? { description: body.covered || body.description } : {}),
        ...(inclusionsPayload !== undefined ? { inclusions: inclusionsPayload } : {}),
        ...(body.eligible_job_types !== undefined ? { eligible_job_types: body.eligible_job_types } : body.for ? { eligible_job_types: [body.for] } : {}),
        ...(body.is_active !== undefined ? { is_active: body.is_active } : {}),
      },
    });

    res.json({ ok: true, plan });
  } catch (err: any) {
    logger.error('Failed to update Bee plan:', err);
    res.status(500).json({ error: 'Failed to update warranty plan' });
  }
}

export async function deleteBeePlan(req: Request, res: Response) {
  const user = req.user!;
  const id = req.params.id as string;

  try {
    await prisma.beeWarrantyPlan.deleteMany({
      where: { id, organization_id: user.organization_id },
    });
    res.json({ ok: true });
  } catch (err: any) {
    logger.error('Failed to delete Bee plan:', err);
    res.status(500).json({ error: 'Failed to delete warranty plan' });
  }
}

export async function getJobTypeWarranties(req: Request, res: Response) {
  const user = req.user!;
  try {
    await BeeService.seedDemoDataIfEmpty(user.organization_id);
    const jobTypeWarranties = await BeeService.getJobTypeWarranties(user.organization_id);
    res.json({ ok: true, jobTypeWarranties });
  } catch (err: any) {
    logger.error('Failed to get job type warranties:', err);
    res.status(500).json({ error: 'Failed to retrieve job type warranties' });
  }
}

export async function updateJobTypeWarranties(req: Request, res: Response) {
  const user = req.user!;
  const { jobTypeWarranties } = req.body;
  try {
    const updated = await BeeService.updateJobTypeWarranties(user.organization_id, jobTypeWarranties);
    res.json({ ok: true, jobTypeWarranties: updated });
  } catch (err: any) {
    logger.error('Failed to update job type warranties:', err);
    res.status(500).json({ error: 'Failed to update job type warranties' });
  }
}

export async function syncBeeWarranties(req: Request, res: Response) {
  const user = req.user!;
  try {
    const result = await BeeService.syncWarrantyRecordsAndQueue(user.organization_id);
    res.json({ ok: true, result });
  } catch (err: any) {
    logger.error('Failed to sync warranties:', err);
    res.status(500).json({ error: 'Failed to sync warranties and queue' });
  }
}

// ─── 6. Do Not Call (DNC) ─────────────────────────────────────────────────────

export async function getBeeDnc(req: Request, res: Response) {
  const user = req.user!;
  try {
    const dncList = await prisma.beeDncEntry.findMany({
      where: { organization_id: user.organization_id },
      orderBy: { created_at: 'desc' },
    });
    res.json({ ok: true, dncList });
  } catch (err: any) {
    logger.error('Failed to get Bee DNC list:', err);
    res.status(500).json({ error: 'Failed to retrieve Do Not Call list' });
  }
}

export const createBeeDncSchema = z.object({
  phone_number: z.string().min(5),
  reason: z.string().optional(),
});

export async function createBeeDnc(req: Request, res: Response) {
  const user = req.user!;
  const { phone_number, reason } = req.body;

  try {
    const entry = await prisma.beeDncEntry.upsert({
      where: {
        organization_id_phone_number: {
          organization_id: user.organization_id,
          phone_number: phone_number.trim(),
        },
      },
      create: {
        organization_id: user.organization_id,
        phone_number: phone_number.trim(),
        reason: reason || 'Manual Admin Entry',
        source: 'manual',
      },
      update: {
        reason: reason || 'Manual Admin Entry',
      },
    });

    res.json({ ok: true, entry });
  } catch (err: any) {
    logger.error('Failed to create DNC entry:', err);
    res.status(500).json({ error: 'Failed to add number to Do Not Call registry' });
  }
}

export async function deleteBeeDnc(req: Request, res: Response) {
  const user = req.user!;
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = (typeof rawId === 'string' ? rawId : '').trim();

  if (!id) {
    res.status(400).json({ error: 'Missing entry id or phone number' });
    return;
  }

  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  const orgIds = [user.organization_id];
  if (user.org_is_demo && user.organization_id !== '00000000-0000-0000-0000-000000000001') {
    orgIds.push('00000000-0000-0000-0000-000000000001');
  }

  try {
    let deletedCount = 0;

    // 1. Try deleting by UUID primary key if valid UUID
    if (isUuid) {
      const result = await prisma.beeDncEntry.deleteMany({
        where: {
          id,
          organization_id: { in: orgIds },
        },
      });
      deletedCount = result.count;
    }

    // 2. If not a UUID or UUID matched 0 rows, try deleting by phone number
    if (deletedCount === 0) {
      const digits = id.replace(/\D/g, '');
      const phoneCandidates = [
        id,
        ...(digits ? [digits, `+${digits}`] : []),
        ...(digits.length === 10 ? [`+1${digits}`, `1${digits}`] : []),
        ...(digits.length === 11 && digits.startsWith('1') ? [digits.slice(1), `+${digits}`] : []),
      ];

      // Try exact matches across candidates
      let result = await prisma.beeDncEntry.deleteMany({
        where: {
          organization_id: { in: orgIds },
          phone_number: { in: phoneCandidates },
        },
      });
      deletedCount = result.count;

      // If still 0 and digits has at least 7 numbers, match by last 10 digits
      if (deletedCount === 0 && digits.length >= 7) {
        const last10 = digits.slice(-10);
        result = await prisma.beeDncEntry.deleteMany({
          where: {
            organization_id: { in: orgIds },
            phone_number: { contains: last10 },
          },
        });
        deletedCount = result.count;
      }
    }

    if (deletedCount === 0) {
      res.status(404).json({ error: 'DNC entry not found or already removed' });
      return;
    }

    res.json({ ok: true, deletedCount });
  } catch (err: any) {
    logger.error('Failed to delete DNC entry:', err);
    res.status(500).json({ error: 'Failed to remove number from Do Not Call registry' });
  }
}

// ─── 7. Setup & Settings ──────────────────────────────────────────────────────

export async function getBeeSettings(req: Request, res: Response) {
  const user = req.user!;
  try {
    await BeeService.seedDemoDataIfEmpty(user.organization_id);
    let settings = await prisma.beeSetting.findUnique({
      where: { organization_id: user.organization_id },
    });

    if (!settings) {
      settings = await prisma.beeSetting.create({
        data: {
          organization_id: user.organization_id,
          is_active: false,
          call_window_start: '10:00',
          call_window_end: '19:00',
          timezone: 'America/New_York',
          max_retries: 2,
          retry_interval_hours: 48,
          voice_provider: 'vapi',
        },
      });
    }

    res.json({ ok: true, settings });
  } catch (err: any) {
    logger.error('Failed to get Bee settings:', err);
    res.status(500).json({ error: 'Failed to retrieve Bee configuration' });
  }
}

export async function updateBeeSettings(req: Request, res: Response) {
  const user = req.user!;
  const body = req.body;

  try {
    const normalizedJobRules =
      body.job_type_warranties !== undefined
        ? BeeService.normalizeJobTypeWarrantyItems(body.job_type_warranties)
        : undefined;

    const updated = await prisma.beeSetting.upsert({
      where: { organization_id: user.organization_id },
      create: {
        organization_id: user.organization_id,
        is_active: false,
        call_window_start: body.call_window_start || '10:00',
        call_window_end: body.call_window_end || '19:00',
        timezone: body.timezone || 'America/New_York',
        max_retries: body.max_retries ?? 2,
        retry_interval_hours: body.retry_interval_hours ?? 48,
        default_lead_owner_id: body.default_lead_owner_id || null,
        alert_email: body.alert_email || null,
        alert_phone: body.alert_phone || null,
        voice_provider: body.voice_provider || 'vapi',
        voice_provider_api_key: body.voice_provider_api_key || null,
        job_type_warranties: normalizedJobRules || [],
        setup_config: body.setup_config || {},
      } as any,
      update: {
        ...(body.call_window_start !== undefined ? { call_window_start: body.call_window_start } : {}),
        ...(body.call_window_end !== undefined ? { call_window_end: body.call_window_end } : {}),
        ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
        ...(body.max_retries !== undefined ? { max_retries: body.max_retries } : {}),
        ...(body.retry_interval_hours !== undefined ? { retry_interval_hours: body.retry_interval_hours } : {}),
        ...(body.default_lead_owner_id !== undefined ? { default_lead_owner_id: body.default_lead_owner_id } : {}),
        ...(body.alert_email !== undefined ? { alert_email: body.alert_email } : {}),
        ...(body.alert_phone !== undefined ? { alert_phone: body.alert_phone } : {}),
        ...(body.voice_provider !== undefined ? { voice_provider: body.voice_provider } : {}),
        ...(body.voice_provider_api_key !== undefined
          ? { voice_provider_api_key: body.voice_provider_api_key }
          : {}),
        ...(normalizedJobRules !== undefined ? { job_type_warranties: normalizedJobRules } : {}),
        ...(body.setup_config !== undefined ? { setup_config: body.setup_config } : {}),
      } as any,
    });

    res.json({ ok: true, settings: updated });
  } catch (err: any) {
    logger.error('Failed to update Bee settings:', err);
    res.status(500).json({ error: 'Failed to update Bee configuration' });
  }
}

// ─── 8. Inbound Webhook ───────────────────────────────────────────────────────

export const beeWebhookSchema = z
  .object({
    callId: z.string().optional(),
    call_id: z.string().optional(),
    transcript: z.union([
      z.string().min(1, 'Transcript cannot be empty'),
      z
        .array(
          z.object({
            speaker: z.string(),
            text: z.string(),
            timestamp: z.number().optional(),
          })
        )
        .min(1, 'Transcript turns cannot be empty'),
    ]),
    recordingUrl: z.string().url('Recording URL must be a valid URL').optional(),
    recording_url: z.string().url('Recording URL must be a valid URL').optional(),
    audio_url: z.string().url('Audio URL must be a valid URL').optional(),
    status: z.string().optional(),
    outcome: z.string().optional(),
    duration_seconds: z.number().int().nonnegative().optional(),
    duration: z.number().int().nonnegative().optional(),
    ai_summary: z.string().optional(),
    summary: z.string().optional(),
    customer_id: z.string().optional(),
    customerId: z.string().optional(),
    customer_name: z.string().optional(),
    customerName: z.string().optional(),
    customer_phone: z.string().optional(),
    customerPhone: z.string().optional(),
    agent_id: z.string().optional(),
    agentId: z.string().optional(),
    queue_item_id: z.string().optional(),
    queueItemId: z.string().optional(),
    needs_human_alert: z.boolean().optional(),
    cost_estimate: z.number().optional(),
  })
  .refine(
    (data) => Boolean(data.recordingUrl || data.recording_url || data.audio_url),
    {
      message: 'A valid recording URL (recordingUrl, recording_url, or audio_url) is required',
      path: ['recordingUrl'],
    }
  );

export async function receiveBeeWebhook(req: Request, res: Response) {
  const user = req.user!;
  try {
    const result = await BeeService.processInboundCall(user.organization_id, req.body);
    const statusCode = result.isNew ? 201 : 200;
    res.status(statusCode).json({
      ok: true,
      message: result.isNew
        ? 'Bee call webhook processed successfully'
        : 'Call log updated (idempotent)',
      callId: result.callLog.id,
      idempotent: result.idempotent,
      leadId: result.leadId || result.callLog.lead_id || null,
      call: result.callLog,
    });
  } catch (err: any) {
    logger.error('Failed to process Bee webhook:', err);
    res.status(500).json({ error: 'Failed to process inbound call webhook' });
  }
}

/**
 * Receives native Voice Calling Engine webhook payloads (Way 1: e.g. Vapi `end-of-call-report`)
 * and runs Stage 1 Call Result Ingestion (`BeeService.ingestCallResultStageOne`) to update
 * the existing `bee_call_logs` row with the recording URL and timestamped transcript.
 */
export async function receiveVoiceEngineWebhook(req: Request, res: Response) {
  const user = req.user!;
  try {
    const parsed = await BeeVoiceAdapter.parseEngineWebhook(user.organization_id, req.body);
    if (!parsed) {
      // Non-end-of-call lifecycle event (e.g. assistant-request, speech-update, hang); acknowledge 200 OK
      return res.status(200).json({
        ok: true,
        ignored: true,
        message: 'Lifecycle event acknowledged (awaiting end-of-call-report)',
      });
    }

    const targetOrgId = parsed.metadata?.organizationId || user.organization_id;
    const result = await BeeService.ingestCallResultStageOne(targetOrgId, parsed);
    const statusCode = result.isNew ? 201 : 200;

    return res.status(statusCode).json({
      ok: true,
      stage: 'stage_1_ingested',
      message: result.isNew
        ? 'Voice engine call result logged (Stage 1)'
        : 'Existing call log updated with recording and timestamped transcript (Stage 1)',
      callId: result.callLog.id,
      idempotent: result.idempotent,
      call: result.callLog,
    });
  } catch (err: any) {
    logger.error('Failed to process Voice Engine webhook:', err);
    return res.status(500).json({ error: 'Failed to process voice engine webhook' });
  }
}

/**
 * Synchronizes any pending/recent completed calls from the active Voice Calling Engine into `bee_call_logs`.
 */
export async function syncBeeCallLogs(req: Request, res: Response) {
  const user = req.user!;
  try {
    await BeeService.reconcilePendingCallLogs(user.organization_id);
    res.json({ ok: true, message: 'Call logs synchronized with Voice Calling Engine' });
  } catch (err: any) {
    logger.error('Failed to sync Bee call logs:', err);
    res.status(500).json({ error: 'Failed to sync call logs' });
  }
}

/**
 * 8. Bee Dedicated Phone System endpoints
 */
export async function getBeePhoneNumbers(req: Request, res: Response) {
  const user = req.user!;
  try {
    const phoneNumbers = await BeeService.getAvailablePhoneNumbers(user.organization_id);
    res.json({ ok: true, phoneNumbers });
  } catch (err: any) {
    logger.error('Failed to get Bee phone numbers:', err);
    res.status(500).json({ ok: false, error: err?.message || 'Failed to fetch phone numbers' });
  }
}

export async function buyBeePhoneNumber(req: Request, res: Response) {
  const user = req.user!;
  try {
    const { areaCode, name, provider, number } = req.body || {};
    const org = await prisma.organization.findUnique({
      where: { id: user.organization_id },
      select: { name: true },
    });
    const friendlyLabel = name ? String(name).trim() : 'Bee Outbound Line';
    const rawTagged = org?.name ? `${friendlyLabel} (${org.name})` : friendlyLabel;
    const taggedName = rawTagged.slice(0, 40);

    const phoneNumber = await BeeVoiceAdapter.buyPhoneNumber(user.organization_id, {
      areaCode: areaCode ? String(areaCode).trim() : undefined,
      name: taggedName,
      provider: provider || 'vapi',
      number: number ? String(number).trim() : undefined,
    });

    // 1. Persist ownership in PhoneNumber table for this tenant
    await prisma.phoneNumber.upsert({
      where: {
        organization_id_e164: {
          organization_id: user.organization_id,
          e164: phoneNumber.e164,
        },
      },
      update: {
        formatted: phoneNumber.formatted,
        label: friendlyLabel,
        source: 'vapi',
        ctm_number_id: phoneNumber.id,
        status: 'active',
      },
      create: {
        organization_id: user.organization_id,
        e164: phoneNumber.e164,
        formatted: phoneNumber.formatted,
        label: friendlyLabel,
        source: 'vapi',
        ctm_number_id: phoneNumber.id,
        status: 'active',
      },
    });

    // 2. Set as default Caller ID in BeeSetting if none is set yet
    const beeSettings = await prisma.beeSetting.findUnique({
      where: { organization_id: user.organization_id },
    });
    if (beeSettings) {
      const setupCfg = (beeSettings.setup_config as any) || {};
      if (!setupCfg.callerId) {
        await prisma.beeSetting.update({
          where: { organization_id: user.organization_id },
          data: {
            setup_config: {
              ...setupCfg,
              callerId: phoneNumber.e164,
              defaultPhoneNumber: phoneNumber.e164,
            },
          },
        });
      }
    }

    res.json({ ok: true, phoneNumber });
  } catch (err: any) {
    logger.error('Failed to buy Bee phone number:', err);
    res.status(500).json({ ok: false, error: err?.message || 'Failed to provision phone number' });
  }
}

export async function releaseBeePhoneNumber(req: Request, res: Response) {
  const user = req.user!;
  try {
    const idParam = String(req.params.id || '').trim();
    if (!idParam) {
      return res.status(400).json({ ok: false, error: 'Phone number ID is required' });
    }

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idParam);

    // Multitenancy Guard: Verify that this phone number is owned by this organization
    const ownedRecord = await prisma.phoneNumber.findFirst({
      where: {
        organization_id: user.organization_id,
        OR: [
          ...(isUuid ? [{ id: idParam }] : []),
          { ctm_number_id: idParam },
          { e164: idParam },
        ],
      },
    });

    const beeSettings = await prisma.beeSetting.findUnique({
      where: { organization_id: user.organization_id },
    });
    const setupCfg = (beeSettings?.setup_config as any) || {};
    const isConfiguredCallerId =
      setupCfg.callerId === idParam || setupCfg.defaultPhoneNumber === idParam;

    if (!ownedRecord && !isConfiguredCallerId) {
      return res.status(403).json({
        ok: false,
        error: 'You do not have permission to release this phone number or it does not belong to your organization',
      });
    }

    const vapiId = ownedRecord?.ctm_number_id || idParam;
    const result = await BeeVoiceAdapter.releasePhoneNumber(user.organization_id, vapiId);
    if (!result.success) {
      return res.status(400).json({ ok: false, error: result.error || 'Failed to release phone number' });
    }

    // Clean up local ownership
    if (ownedRecord) {
      await prisma.phoneNumber.delete({ where: { id: ownedRecord.id } }).catch(() => {});
    }
    if (isConfiguredCallerId) {
      await prisma.beeSetting.update({
        where: { organization_id: user.organization_id },
        data: {
          setup_config: {
            ...setupCfg,
            callerId: '',
            defaultPhoneNumber: '',
          },
        },
      }).catch(() => {});
    }

    res.json({ ok: true, released: true });
  } catch (err: any) {
    logger.error('Failed to release Bee phone number:', err);
    res.status(500).json({ ok: false, error: err?.message || 'Failed to release phone number' });
  }
}

export async function resolveNeedsHumanCall(req: Request, res: Response) {
  const user = req.user!;
  try {
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ ok: false, error: 'Call log ID is required' });
    }
    const resolved = await BeeService.resolveNeedsHumanCall(user.organization_id, id, user.id);
    if (!resolved) {
      return res.status(404).json({ ok: false, error: 'Needs a human item not found' });
    }
    res.json({ ok: true, resolved: true });
  } catch (err: any) {
    logger.error('Failed to resolve needs-human item:', err);
    res.status(500).json({ ok: false, error: err?.message || 'Failed to resolve needs-human item' });
  }
}

const previewVoiceSchema = z.object({
  voiceId: z.string().trim().min(1).max(120),
  tone: z.string().trim().max(200).optional(),
  personaName: z.string().trim().max(120).optional(),
  companyName: z.string().trim().max(200).optional(),
});

export async function previewBeeVoice(req: Request, res: Response) {
  const user = req.user!;
  try {
    const parsed = previewVoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'voiceId is required' });
    }

    let companyName = parsed.data.companyName;
    if (!companyName) {
      const org = await prisma.organization.findUnique({
        where: { id: user.organization_id },
        select: { name: true },
      });
      companyName = org?.name || 'our team';
    }

    const result = await synthesizeElevenLabsPreview({
      voiceId: parsed.data.voiceId,
      tone: parsed.data.tone,
      personaName: parsed.data.personaName,
      companyName,
    });

    if (result.ok) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'private, max-age=300');
      return res.send(result.audio);
    }

    return res.json({
      ok: false,
      fallback: true,
      previewText: result.previewText,
      voiceSettings: result.voiceSettings,
      reason: result.reason,
    });
  } catch (err: any) {
    logger.error('Failed to preview Bee voice:', err);
    res.status(500).json({ ok: false, error: err?.message || 'Failed to preview voice' });
  }
}

export async function getBeeUsage(req: Request, res: Response) {
  const user = req.user!;
  try {
    const canManage = ['ADMIN', 'OWNER'].includes(String(user.role || '').toUpperCase());
    const usage = await BeeMinutesService.getUsageSummary(user.organization_id, canManage);
    res.json({ ok: true, usage });
  } catch (err: any) {
    logger.error('Failed to get Bee usage:', err);
    res.status(500).json({ ok: false, error: 'Failed to retrieve Bee usage' });
  }
}

export async function getBeeUsageLedger(req: Request, res: Response) {
  const user = req.user!;
  try {
    const limit = Number(req.query.limit || 50);
    const entries = await BeeMinutesService.getLedger(user.organization_id, Number.isFinite(limit) ? limit : 50);
    res.json({ ok: true, entries });
  } catch (err: any) {
    logger.error('Failed to get Bee usage ledger:', err);
    res.status(500).json({ ok: false, error: 'Failed to retrieve Bee usage ledger' });
  }
}

const updatePaygSchema = z.object({
  enabled: z.boolean(),
  capAmount: z.number().min(0).nullable().optional(),
  ratePerMinute: z.number().positive().optional(),
});

export async function updateBeePayg(req: Request, res: Response) {
  const user = req.user!;
  try {
    const parsed = updatePaygSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'Invalid PAYG settings' });
    }
    if (parsed.data.enabled) {
      const org = await prisma.organization.findUnique({
        where: { id: user.organization_id },
        select: { stripe_default_payment_method_id: true },
      });
      if (!org?.stripe_default_payment_method_id) {
        return res.status(400).json({
          ok: false,
          error: 'Add a payment method before enabling Pay-as-you-go.',
        });
      }
    }

    const capCents =
      parsed.data.enabled && parsed.data.capAmount !== null && parsed.data.capAmount !== undefined
        ? Math.round(parsed.data.capAmount * 100)
        : null;
    const rateCents =
      parsed.data.ratePerMinute !== undefined ? Math.round(parsed.data.ratePerMinute * 100) : undefined;

    await BeeMinutesService.updatePaygSettings(
      user.organization_id,
      `user:${user.email || user.id}`,
      { enabled: parsed.data.enabled, capCents, rateCents }
    );
    const usage = await BeeMinutesService.getUsageSummary(user.organization_id, true);
    res.json({ ok: true, usage });
  } catch (err: any) {
    logger.error('Failed to update Bee PAYG settings:', err);
    res.status(400).json({ ok: false, error: err?.message || 'Failed to update PAYG settings' });
  }
}

const requestPackSchema = z.object({
  packId: z.string().trim().min(1).max(64),
  minutes: z.number().int().positive().optional(),
});

export async function requestBeeMinutePack(req: Request, res: Response) {
  const user = req.user!;
  try {
    const parsed = requestPackSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'packId is required' });
    }
    logger.info(
      `[BeeMinutes] Org ${user.organization_id} user ${user.email || user.id} requested minute pack ${parsed.data.packId}`
    );
    res.json({
      ok: true,
      requested: true,
      message: 'Minute pack request recorded. An administrator will apply the minutes via CLI.',
    });
  } catch (err: any) {
    logger.error('Failed to request Bee minute pack:', err);
    res.status(500).json({ ok: false, error: 'Failed to submit minute pack request' });
  }
}

const checkoutPackSchema = z.object({
  packId: z.enum(['p250', 'p500', 'p1000']),
});

export async function checkoutBeeMinutePack(req: Request, res: Response) {
  const user = req.user!;
  try {
    const parsed = checkoutPackSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, error: 'Invalid packId (expected p250, p500, or p1000)' });
    }
    const checkoutUrl = await BeeStripeService.createBulkPackCheckoutSession(
      user.organization_id,
      parsed.data.packId as BeePackId
    );
    res.json({ ok: true, checkoutUrl });
  } catch (err: any) {
    logger.error('Failed to create Bee minute pack checkout session:', err);
    res.status(500).json({ ok: false, error: err?.message || 'Failed to start Stripe Checkout' });
  }
}

export async function setupBeeCard(req: Request, res: Response) {
  const user = req.user!;
  try {
    const checkoutUrl = await BeeStripeService.createCardSetupCheckoutSession(user.organization_id);
    res.json({ ok: true, checkoutUrl });
  } catch (err: any) {
    logger.error('Failed to create Bee card setup session:', err);
    res.status(500).json({ ok: false, error: err?.message || 'Failed to start card setup' });
  }
}

export async function openBeeBillingPortal(req: Request, res: Response) {
  const user = req.user!;
  try {
    const portalUrl = await BeeStripeService.createBillingPortalSession(user.organization_id);
    res.json({ ok: true, portalUrl });
  } catch (err: any) {
    logger.error('Failed to create Bee billing portal session:', err);
    res.status(500).json({ ok: false, error: err?.message || 'Failed to open billing portal' });
  }
}


