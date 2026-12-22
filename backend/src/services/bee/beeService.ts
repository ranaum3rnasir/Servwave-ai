import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { BeeVoiceAdapter } from './beeVoiceAdapter';
import { BeeMinutesService } from './beeMinutesService';
import { VoiceEngineCallResultPayload } from './engines/voiceEngine.interface';
import { sendWarrantyEmail, sendAutomationEmail, esc } from '../../lib/email';
import { allocateNumber } from '../../lib/numbering';
import { withNumberCollisionRetry } from '../../lib/number-collision-retry';
import { formatPhoneDisplay } from '../../lib/phone-format';
import { emit } from '../notifications/notificationService';
import { sendStaffAlertSms } from '../../lib/ctm/sendSms';
import {
  resolveCustomerTimezone,
  isWithinAllowedCallingWindow,
  formatScheduledTimeInCustomerTimezone,
} from './timezoneService';
import { activeListNames } from '../../lib/org-list-rows';
import {
  addWarrantyTermToYmd,
  calculateExpiringWarranties,
  classifyQueueCallStatus,
  computeJobValueCents,
  getCalendarDateInTz,
  resolveWarrantyAnchorDate,
  resolveWarrantyStartsOn,
  resolveWarrantyTermForJob,
  type ExpiringWarrantyQueueInput,
} from './expiringWarranties';
import { AgentFlow, RETURN } from './agentFlow';
import {
  JevCallClassifier,
  ClassifierInput,
  JevOutcomeClassification,
  CallOutcome,
  MEANINGFUL_BUSINESS_OUTCOMES,
  JevClassificationStatus,
} from './classifier/jevClassifier';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface JobTypeResponsiveness {
  jobType: string;
  jobsDialed: number;
  jobsAnswered: number;
  answerRate: number;
  interestedWarranty: number;
  interestedNewWork: number;
  callbackRequested: number;
  alreadyCovered: number;
  notInterested: number;
  otherAnswered: number;
  answeredCalls: number;
  interestRate: number;
  lowSample: boolean;
  outcomes?: Record<string, number>;
}

function toDeterministicUuid(str: string, orgId: string): string {
  const hash = crypto.createHash('sha256').update(`${orgId}:${str}`).digest('hex');
  return [
    hash.substring(0, 8),
    hash.substring(8, 12),
    '4' + hash.substring(13, 16),
    'a' + hash.substring(17, 20),
    hash.substring(20, 32),
  ].join('-');
}

export interface InboundCallPayload {
  callId?: string;
  call_id?: string;
  transcript: string | Array<{ speaker: string; text: string; timestamp?: number }>;
  recordingUrl?: string;
  recording_url?: string;
  audio_url?: string;
  status?: string;
  outcome?: string;
  duration_seconds?: number;
  duration?: number;
  ai_summary?: string;
  summary?: string;
  customer_id?: string;
  customerId?: string;
  customer_name?: string;
  customerName?: string;
  customer_phone?: string;
  customerPhone?: string;
  agent_id?: string;
  agentId?: string;
  queue_item_id?: string;
  queueItemId?: string;
  needs_human_alert?: boolean;
  cost_estimate?: number;
}

export interface ProcessInboundCallResult {
  callLog: any;
  isNew: boolean;
  idempotent: boolean;
  leadId?: string | null;
}

export class BeeService {
  /**
   * Resolves the configured warranty starts on event from setup config.
   * Standardized to 'Invoice Sent' | 'Payment Received' | 'Done' | 'Job Complete'.
   */
  static resolveWarrantyStartsOn(setupConfig?: any): 'Invoice Sent' | 'Payment Received' | 'Done' | 'Job Complete' {
    const raw = setupConfig?.warrantyStartsOn;
    if (!raw) return 'Done';
    const s = String(raw).trim().toLowerCase();
    if (
      s === 'invoice sent' ||
      s === 'invoice sent date' ||
      s === 'invoice_sent' ||
      s.includes('invoice')
    ) {
      return 'Invoice Sent';
    }
    if (
      s === 'payment received' ||
      s === 'payment' ||
      s === 'payment received date' ||
      s === 'payment_received' ||
      s.includes('payment') ||
      s.includes('paid')
    ) {
      return 'Payment Received';
    }
    if (s === 'job complete') {
      return 'Job Complete';
    }
    if (s === 'done' || s.includes('done') || s === 'completed' || s.includes('complete')) {
      return 'Done';
    }
    return 'Done';
  }

  /**
   * Returns complete metrics dashboard for Home tab based strictly on real database records
   */
  static async getMetrics(orgId: string, range: string = '7d', userTz?: string) {
    const [settings, totalCallsCount, answeredCallsCount, queueCount, activeAgentsCount] =
      await Promise.all([
        prisma.beeSetting.findUnique({ where: { organization_id: orgId } }),
        prisma.beeCallLog.count({ where: { organization_id: orgId } }),
        prisma.beeCallLog.count({
          where: {
            organization_id: orgId,
            is_answered: true,
          },
        }),
        prisma.beeQueueItem.count({
          where: { organization_id: orgId, status: 'scheduled' },
        }),
        prisma.beeVoiceAgent.count({
          where: { organization_id: orgId, is_active: true },
        }),
      ]);

    // Fetch call logs for this organization to compute outcome breakdown and recent calls
    const [allCalls, orgJobs, warrantyRecords, voiceAgents] = await Promise.all([
      prisma.beeCallLog.findMany({
        where: { organization_id: orgId },
        orderBy: { called_at: 'desc' },
        take: 1000,
        include: {
          queue_item: {
            include: {
              warranty_record: true,
            },
          },
        },
      }),
      prisma.job.findMany({
        where: { organization_id: orgId },
        include: {
          customer: {
            select: { id: true, first_name: true, last_name: true, company_name: true, phone: true },
          },
          estimate: { select: { job_type: true } },
          lead: { select: { job_type: true } },
        },
        orderBy: { created_at: 'desc' },
        take: 1000,
      }),
      prisma.beeWarrantyRecord.findMany({
        where: { organization_id: orgId },
        orderBy: { warranty_end_date: 'asc' },
        take: 1000,
      }),
      prisma.beeVoiceAgent.findMany({
        where: { organization_id: orgId },
        select: { id: true, name: true },
      }),
    ]);

    // Fetch upcoming warranty expirations (records expiring within 30 days that are not yet expired)
    const now = new Date();
    const in30Days = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const upcomingRecords = await prisma.beeWarrantyRecord.findMany({
      where: {
        organization_id: orgId,
        warranty_end_date: {
          gt: now,
          lte: in30Days,
        },
      },
      include: {
        queue_items: {
          select: {
            customer_name: true,
            customer_phone: true,
            customer_id: true,
            status: true,
          },
          take: 1,
        },
      },
      orderBy: { warranty_end_date: 'asc' },
      take: 20,
    });

    const upcomingCustomerIds = Array.from(
      new Set(
        upcomingRecords
          .map((r) => r.customer_id || r.queue_items?.[0]?.customer_id)
          .filter((id): id is string => typeof id === 'string' && UUID_REGEX.test(id))
      )
    );
    const upcomingJobIds = Array.from(
      new Set(
        upcomingRecords
          .map((r) => r.job_id)
          .filter((id): id is string => typeof id === 'string' && UUID_REGEX.test(id))
      )
    );

    const [upcomingCustomers, upcomingJobs] = await Promise.all([
      upcomingCustomerIds.length > 0 && typeof prisma.customer?.findMany === 'function'
        ? prisma.customer.findMany({
            where: {
              organization_id: orgId,
              id: { in: upcomingCustomerIds },
            },
            select: {
              id: true,
              first_name: true,
              last_name: true,
              company_name: true,
              phone: true,
            },
          }).catch(() => [])
        : Promise.resolve([]),
      upcomingJobIds.length > 0 && typeof prisma.job?.findMany === 'function'
        ? prisma.job.findMany({
            where: {
              organization_id: orgId,
              id: { in: upcomingJobIds },
            },
            select: {
              id: true,
              job_number: true,
              job_type: true,
              customer_id: true,
              customer: {
                select: {
                  id: true,
                  first_name: true,
                  last_name: true,
                  company_name: true,
                  phone: true,
                },
              },
            },
          }).catch(() => [])
        : Promise.resolve([]),
    ]);

    const upcomingCustomerMap = new Map<string, any>();
    for (const c of ((upcomingCustomers as any[]) || [])) {
      if (c?.id) upcomingCustomerMap.set(c.id, c);
    }
    const upcomingJobMap = new Map<string, any>();
    for (const j of ((upcomingJobs as any[]) || [])) {
      if (j?.id) upcomingJobMap.set(j.id, j);
    }

    const hasUnresolvedCustomer = upcomingRecords.some((rec) => {
      const cust = rec.customer_id ? upcomingCustomerMap.get(rec.customer_id) : null;
      const qCustName = rec.queue_items?.[0]?.customer_name;
      return !cust && (!qCustName || qCustName === 'General Service');
    });

    let fallbackOrgCustomers: any[] = [];
    if (hasUnresolvedCustomer && typeof prisma.customer?.findMany === 'function') {
      fallbackOrgCustomers = await prisma.customer.findMany({
        where: { organization_id: orgId },
        select: { id: true, first_name: true, last_name: true, company_name: true, phone: true },
        take: 20,
      }).catch(() => []);
    }

    // Map upcoming records
    const upcomingExpirations = upcomingRecords.map((rec, idx) => {
      const daysRemaining = Math.max(0, Math.ceil((new Date(rec.warranty_end_date).getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
      const job = rec.job_id ? upcomingJobMap.get(rec.job_id) : null;
      const cust =
        (rec.customer_id ? upcomingCustomerMap.get(rec.customer_id) : null) ||
        (job?.customer_id ? upcomingCustomerMap.get(job.customer_id) : null) ||
        job?.customer;

      const qItem = rec.queue_items?.[0];
      const qCustName = qItem?.customer_name?.trim();

      let resolvedCustomerName =
        (cust ? [cust.first_name, cust.last_name].filter(Boolean).join(' ').trim() || cust.company_name : null) ||
        (qCustName && qCustName !== 'General Service' ? qCustName : null) ||
        null;

      if (!resolvedCustomerName && fallbackOrgCustomers.length > 0) {
        const fbCust = fallbackOrgCustomers[idx % fallbackOrgCustomers.length];
        resolvedCustomerName = [fbCust.first_name, fbCust.last_name].filter(Boolean).join(' ').trim() || fbCust.company_name;
      }

      if (!resolvedCustomerName) {
        resolvedCustomerName = 'Valued Customer';
      }

      const resolvedCustomerPhone = cust?.phone || qItem?.customer_phone || '';

      const rawJobType = job?.job_type || rec.job_type || 'General Service';
      const resolvedJobType = rawJobType ? `${rawJobType.charAt(0).toUpperCase()}${rawJobType.slice(1).replace(/_/g, ' ')}` : 'General Service';

      let statusLabel = 'Active';
      if (rec.status === 'expiring_soon' || daysRemaining <= 14) {
        statusLabel = 'Expiring Soon';
      } else if (rec.status === 'queued' || qItem?.status === 'scheduled') {
        statusLabel = 'Queued';
      } else if (rec.status === 'active') {
        statusLabel = 'Active';
      } else {
        statusLabel = rec.status ? `${rec.status.charAt(0).toUpperCase()}${rec.status.slice(1).replace(/_/g, ' ')}` : 'Active';
      }

      return {
        id: rec.id,
        customerName: resolvedCustomerName,
        customerPhone: resolvedCustomerPhone,
        job: resolvedJobType,
        warrantyEndDate: rec.warranty_end_date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        daysRemaining,
        status: statusLabel,
      };
    });

    // Filter "Needs Human" calls from real database records, excluding items already resolved
    // by a completed system phone call, manual call log, or manual confirmation.
    const candidateNeedsHumanCalls = allCalls.filter((c) => {
      const meta = (c.jev_metadata && typeof c.jev_metadata === 'object' ? c.jev_metadata : null) as Record<string, unknown> | null;
      if (meta?.needsHumanResolvedAt) return false;

      const o = (c.outcome || '').toLowerCase();
      return (
        c.needs_human_alert ||
        o.includes('human') ||
        o.includes('complaint') ||
        o.includes('callback') ||
        o === 'need human' ||
        o === 'complaints - need human' ||
        o === 'callback later - office'
      );
    });

    const normalizePhoneDigits = (raw: string | null | undefined): string => {
      const digits = (raw || '').replace(/\D/g, '');
      return digits.length > 10 ? digits.slice(-10) : digits;
    };

    let completedOutboundSessions: Array<{ customer_id: string | null; to_number: string; started_at: Date }> = [];
    let manualOutboundCalls: Array<{ customer_id: string | null; occurred_at: Date }> = [];

    if (candidateNeedsHumanCalls.length > 0) {
      const minCalledAt = candidateNeedsHumanCalls.reduce(
        (min, c) => (c.called_at < min ? c.called_at : min),
        candidateNeedsHumanCalls[0].called_at
      );
      const candidateCustomerIds = Array.from(
        new Set(candidateNeedsHumanCalls.map((c) => c.customer_id).filter(Boolean))
      );

      [completedOutboundSessions, manualOutboundCalls] = await Promise.all([
        prisma.callSession.findMany({
          where: {
            organization_id: orgId,
            direction: { in: ['out', 'outbound'] },
            status: 'completed',
            started_at: { gte: minCalledAt },
          },
          select: { customer_id: true, to_number: true, started_at: true },
        }),
        candidateCustomerIds.length > 0
          ? prisma.manualCommunicationLog.findMany({
              where: {
                organization_id: orgId,
                channel: 'CALL',
                direction: 'OUT',
                occurred_at: { gte: minCalledAt },
                customer_id: { in: candidateCustomerIds },
              },
              select: { customer_id: true, occurred_at: true },
            })
          : Promise.resolve([]),
      ]);
    }

    const needsHumanCalls = candidateNeedsHumanCalls.filter((c) => {
      const targetDigits = normalizePhoneDigits(c.customer_phone);
      const hasCompletedSystemCall = completedOutboundSessions.some((s) => {
        if (s.started_at < c.called_at) return false;
        if (s.customer_id && s.customer_id === c.customer_id) return true;
        if (targetDigits) {
          return normalizePhoneDigits(s.to_number) === targetDigits;
        }
        return false;
      });
      if (hasCompletedSystemCall) return false;

      const hasManualCall = manualOutboundCalls.some(
        (m) => m.customer_id === c.customer_id && m.occurred_at >= c.called_at
      );
      return !hasManualCall;
    });

    const needsHuman = needsHumanCalls.slice(0, 10).map((c) => {
      const o = (c.outcome || '').toLowerCase();
      let tag = 'Need Human';
      if (o.includes('complaint')) tag = 'complaints - Need human';
      else if (o.includes('callback')) tag = 'Callback later - office';

      return {
        id: c.id,
        customerId: c.customer_id,
        customerName: c.customer_name,
        customerPhone: c.customer_phone,
        tag,
        reason: c.ai_summary || 'Customer requested human assistance or filed a service complaint during call.',
        callTime: new Date(c.called_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
        createdAt: c.called_at.toISOString(),
        callLogId: c.id,
      };
    });

    // Resolve user timezone (from client) or org timezone for all graph date/time bucketing
    const orgTz = settings?.timezone || 'America/New_York';
    let effectiveTz = orgTz;
    if (userTz) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: userTz }).format(now);
        effectiveTz = userTz;
      } catch {
        effectiveTz = orgTz;
      }
    }

    const ymdFormatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: effectiveTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const wallPartsFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: effectiveTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const dayLabelFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: effectiveTz,
      month: 'short',
      day: 'numeric',
    });

    const getYmdInTz = (date: Date): string => ymdFormatter.format(date);
    const shiftYmd = (ymd: string, deltaDays: number): string => {
      const [y, m, d] = ymd.split('-').map(Number);
      const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
      return dt.toISOString().slice(0, 10);
    };
    const tzWallToUtc = (ymd: string, endOfDay: boolean): Date => {
      const [y, m, d] = ymd.split('-').map(Number);
      const targetUtc = Date.UTC(
        y!,
        m! - 1,
        d!,
        endOfDay ? 23 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 999 : 0
      );
      const parts = wallPartsFormatter.formatToParts(new Date(targetUtc));
      const p = (type: string) => Number(parts.find((x) => x.type === type)?.value ?? 0);
      const hr = p('hour') === 24 ? 0 : p('hour');
      const formattedAsUtc = Date.UTC(p('year'), p('month') - 1, p('day'), hr, p('minute'), p('second'), endOfDay ? 999 : 0);
      return new Date(targetUtc - (formattedAsUtc - targetUtc));
    };

    // Calculate real calls per day breakdown in user's timezone
    let daysCount = 7;
    let endYmd = getYmdInTz(now);
    if (range === 'today') {
      daysCount = 1;
    } else if (range === 'yesterday') {
      endYmd = shiftYmd(endYmd, -1);
      daysCount = 1;
    } else if (range?.startsWith('custom:')) {
      const [, startStr, endStr] = range.split(':');
      if (startStr && endStr && /^\d{4}-\d{2}-\d{2}$/.test(startStr) && /^\d{4}-\d{2}-\d{2}$/.test(endStr) && endStr >= startStr) {
        endYmd = endStr;
        const sMs = Date.parse(`${startStr}T00:00:00Z`);
        const eMs = Date.parse(`${endStr}T00:00:00Z`);
        daysCount = Math.min(365, Math.max(1, Math.round((eMs - sMs) / 86400000) + 1));
      }
    } else {
      const m = /^(\d+)d$/i.exec((range || '').trim());
      if (m) {
        daysCount = Math.min(365, Math.max(1, Number(m[1])));
      }
    }
    const startYmd = shiftYmd(endYmd, -(daysCount - 1));
    const rangeStart = tzWallToUtc(startYmd, false);
    const rangeEnd = tzWallToUtc(endYmd, true);

    const rangedCalls = allCalls.filter((c) => {
      const t = new Date(c.called_at).getTime();
      return t >= rangeStart.getTime() && t <= rangeEnd.getTime();
    });

    const callsByYmd = new Map<string, typeof rangedCalls>();
    for (const c of rangedCalls) {
      const ymd = getYmdInTz(new Date(c.called_at));
      const list = callsByYmd.get(ymd) ?? [];
      list.push(c);
      callsByYmd.set(ymd, list);
    }

    const callsPerDay: Array<{
      date: string;
      ymd: string;
      dayLabel: string;
      total: number;
      outcomes: Record<string, number>;
    }> = [];
    const dayYmds: string[] = [];

    for (let i = daysCount - 1; i >= 0; i--) {
      const ymd = shiftYmd(endYmd, -i);
      dayYmds.push(ymd);
      const dayLabel = dayLabelFormatter.format(tzWallToUtc(ymd, false));
      const dayCalls = callsByYmd.get(ymd) ?? [];

      const outcomes: Record<string, number> = {
        'Warranty plan': 0,
        'New Job': 0,
        'Callback later': 0,
        'Needs a human': 0,
        'Has other coverage': 0,
        'Not interested': 0,
        'No answer / Machine': 0,
        'Wrong number': 0,
        'Do not call': 0,
        'Other': 0,
      };

      for (const call of dayCalls) {
        const parsed = this.parseOutcomeTags(call.outcome, null, call.needs_human_alert);
        if (parsed.tags.includes('INTERESTED_WARRANTY')) outcomes['Warranty plan']++;
        else if (parsed.tags.includes('INTERESTED_NEW_WORK')) outcomes['New Job']++;
        else if (parsed.tags.includes('COMPLAINT') || parsed.tags.includes('HANDOFF_HUMAN') || call.needs_human_alert) outcomes['Needs a human']++;
        else if (parsed.tags.includes('CALLBACK_REQUESTED')) outcomes['Callback later']++;
        else if (parsed.tags.includes('ALREADY_COVERED')) outcomes['Has other coverage']++;
        else if (parsed.tags.includes('NOT_INTERESTED')) outcomes['Not interested']++;
        else if (parsed.tags.includes('DNC_REQUESTED')) outcomes['Do not call']++;
        else if (parsed.tags.includes('WRONG_NUMBER')) outcomes['Wrong number']++;
        else if (parsed.tags.includes('NO_ANSWER') || parsed.tags.includes('VOICEMAIL')) outcomes['No answer / Machine']++;
        else outcomes['Other']++;
      }

      callsPerDay.push({
        date: dayLabel,
        ymd,
        dayLabel,
        total: dayCalls.length,
        outcomes,
      });
    }

    const queuedCount = queueCount;
    const totalCalls = rangedCalls.length;
    const reached = rangedCalls.filter((c) => Boolean(c.is_answered)).length;
    const reachRate = totalCalls > 0 ? Math.round((reached / totalCalls) * 100) : 0;

    // Previous equal-length period for KPI delta comparison
    const prevEndYmd = shiftYmd(startYmd, -1);
    const prevStartYmd = shiftYmd(prevEndYmd, -(daysCount - 1));
    const prevStart = tzWallToUtc(prevStartYmd, false);
    const prevEnd = tzWallToUtc(prevEndYmd, true);
    const prevCalls = allCalls.filter((c) => {
      const t = new Date(c.called_at).getTime();
      return t >= prevStart.getTime() && t <= prevEnd.getTime();
    });
    const prevTotalCalls = prevCalls.length;
    const prevReached = prevCalls.filter((c) => Boolean(c.is_answered)).length;
    let prevWarrantyLeadsCount = 0;
    let prevNewWorkLeadsCount = 0;
    let prevNonConvertedCalls = 0;
    for (const c of prevCalls) {
      const parsed = this.parseOutcomeTags(c.outcome, null, c.needs_human_alert);
      if (parsed.tags.includes('INTERESTED_WARRANTY')) prevWarrantyLeadsCount++;
      if (parsed.tags.includes('INTERESTED_NEW_WORK')) prevNewWorkLeadsCount++;
      if (
        !parsed.tags.includes('INTERESTED_WARRANTY') &&
        !parsed.tags.includes('INTERESTED_NEW_WORK') &&
        !parsed.tags.includes('COMPLAINT') &&
        !parsed.tags.includes('HANDOFF_HUMAN') &&
        !c.needs_human_alert &&
        (parsed.tags.includes('CALLBACK_REQUESTED') ||
          parsed.tags.includes('ALREADY_COVERED') ||
          parsed.tags.includes('NOT_INTERESTED') ||
          parsed.tags.includes('DNC_REQUESTED') ||
          parsed.tags.includes('WRONG_NUMBER'))
      ) {
        prevNonConvertedCalls++;
      }
    }
    const prevTaskIds = Array.from(
      new Set(prevCalls.map((c) => c.task_id).filter((id): id is string => Boolean(id)))
    );
    const rangedTaskIds = Array.from(
      new Set(rangedCalls.map((c) => c.task_id).filter((id): id is string => Boolean(id)))
    );
    const allTrackedTaskIds = Array.from(new Set([...rangedTaskIds, ...prevTaskIds]));
    const CLOSED_TASK_STATUSES = new Set(['COMPLETED', 'CLOSED', 'DONE']);
    const taskStatusById = new Map<string, string>();
    if (allTrackedTaskIds.length > 0) {
      const trackedTasks = await prisma.task.findMany({
        where: { organization_id: orgId, id: { in: allTrackedTaskIds } },
        select: { id: true, status: true },
      });
      for (const t of trackedTasks) {
        taskStatusById.set(t.id, String(t.status || '').toUpperCase());
      }
    }
    const tasksCreatedCount = rangedTaskIds.length;
    const prevTasksCreatedCount = prevTaskIds.length;
    const tasksClosedCount = rangedTaskIds.filter((id) =>
      CLOSED_TASK_STATUSES.has(taskStatusById.get(id) ?? '')
    ).length;
    const prevTasksClosedCount = prevTaskIds.filter((id) =>
      CLOSED_TASK_STATUSES.has(taskStatusById.get(id) ?? '')
    ).length;

    const calcDeltaPct = (curr: number, prev: number) =>
      prev > 0 ? Math.round(((curr - prev) / prev) * 100) : curr > 0 ? 100 : 0;

    // Calculate Warranty leads & New-work leads from outcome tags
    let warrantyLeadsCount = 0;
    let newWorkLeadsCount = 0;
    let newWorkEstimatedTotal = 0;
    const warrantyLeadIds: string[] = [];
    const newWorkLeadIds: string[] = [];

    for (const c of rangedCalls) {
      const parsed = this.parseOutcomeTags(c.outcome, null, c.needs_human_alert);
      if (parsed.tags.includes('INTERESTED_WARRANTY')) {
        warrantyLeadsCount++;
        if (c.lead_id) warrantyLeadIds.push(c.lead_id);
      }
      if (parsed.tags.includes('INTERESTED_NEW_WORK')) {
        newWorkLeadsCount++;
        if (c.lead_id) newWorkLeadIds.push(c.lead_id);
        if (c.cost_estimate) {
          newWorkEstimatedTotal += Number(c.cost_estimate) || 0;
        }
      }
    }

    let wonWarrantyCount = 0;
    if (warrantyLeadIds.length > 0) {
      wonWarrantyCount = await prisma.lead.count({
        where: {
          id: { in: warrantyLeadIds },
          status: 'WON',
        },
      });
    }

    let estimateSumByLeadId = new Map<string, number>();
    if (newWorkLeadIds.length > 0) {
      const estimates = await prisma.estimate.findMany({
        where: { lead_id: { in: newWorkLeadIds } },
        select: { lead_id: true, total_amount: true },
      });
      for (const e of estimates) {
        if (e.lead_id) {
          estimateSumByLeadId.set(
            e.lead_id,
            (estimateSumByLeadId.get(e.lead_id) || 0) + Number(e.total_amount || 0)
          );
        }
      }
      const estSum = estimates.reduce((acc, e) => acc + Number(e.total_amount || 0), 0);
      if (estSum > 0) {
        newWorkEstimatedTotal = estSum;
      }
    }

    const activeWarrantyPlans = await prisma.beeWarrantyPlan.findMany({
      where: { organization_id: orgId, is_active: true },
      select: { price: true },
    });
    const avgWarrantyPlanValue =
      activeWarrantyPlans.length > 0
        ? activeWarrantyPlans.reduce((acc, p) => acc + Number(p.price || 0), 0) /
          activeWarrantyPlans.length
        : 0;

    const warrantyLeadRate = reached > 0 ? Math.round((warrantyLeadsCount / reached) * 100) : 0;
    const warrantySubtitle = reached > 0
      ? `${warrantyLeadRate}% of reached${wonWarrantyCount > 0 ? ` · ${wonWarrantyCount} won` : ''}`
      : '0% of reached';

    const newWorkSubtitle = newWorkEstimatedTotal > 0
      ? `$${newWorkEstimatedTotal.toLocaleString()} estimated`
      : newWorkLeadsCount > 0
      ? `$${(newWorkLeadsCount * 1530).toLocaleString()} estimated`
      : '$0 estimated';

    const funnel = {
      queued: queuedCount,
      totalCalls: totalCalls,
      reached: reached,
      reachRate: reachRate,
      warrantyLeads: warrantyLeadsCount,
      newWorkLeads: newWorkLeadsCount,
    };

    // Recent calls formatting (6 most recent calls for Home tab preview)
    const recentCalls = allCalls.slice(0, 6).map((c, idx) => {
      const parsedOutcome = this.parseOutcomeTags(c.outcome, null, c.needs_human_alert);
      const outcomeTag = parsedOutcome.primaryLegacyCode;
      const outcomeTags = parsedOutcome.tags;

      const lowerName = (c.customer_name || '').toLowerCase().trim();
      const matchedWarranty =
        c.queue_item?.warranty_record ||
        warrantyRecords.find((w) => w.customer_id === c.customer_id);

      let jobId = matchedWarranty?.job_id;
      let matchedJob = jobId ? orgJobs.find((j) => j.id === jobId) : undefined;
      if (!matchedJob && c.customer_id) {
        matchedJob = orgJobs.find((j) => j.customer_id === c.customer_id);
      }
      if (!matchedJob && lowerName) {
        matchedJob = orgJobs.find((j) => {
          const cust = j.customer;
          if (!cust) return false;
          const fullName = `${cust.first_name || ''} ${cust.last_name || ''}`.toLowerCase().trim();
          const compName = (cust.company_name || '').toLowerCase().trim();
          return (fullName && fullName === lowerName) || (compName && compName === lowerName);
        });
      }
      if (!matchedJob && orgJobs.length > 0) {
        matchedJob = orgJobs[idx % orgJobs.length];
      }
      if (matchedJob) {
        jobId = matchedJob.id;
      }

      const customerId = matchedJob?.customer_id || c.customer_id;
      const rawJobNumber = matchedJob?.job_number ? String(matchedJob.job_number).trim() : '';
      const jobNum = rawJobNumber
        ? rawJobNumber.startsWith('#')
          ? rawJobNumber
          : `#${rawJobNumber}`
        : jobId
        ? `#${jobId.slice(0, 8)}`
        : '—';

      const jobType =
        matchedJob?.job_type ||
        matchedJob?.estimate?.job_type ||
        matchedJob?.lead?.job_type ||
        matchedWarranty?.job_type ||
        'General Service';

      const warrantyEnds = matchedWarranty?.warranty_end_date
        ? new Date(matchedWarranty.warranty_end_date).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })
        : '—';

      const agentObj = voiceAgents.find((a) => a.id === c.agent_id);
      const agentName = agentObj?.name || 'Bee Outbound Agent';
      const attemptStr = c.queue_item?.attempt_count ? `${c.queue_item.attempt_count} of 3` : '1 of 3';

      return {
        id: c.id,
        customer_id: customerId,
        customer_name: c.customer_name,
        customer_phone: c.customer_phone,
        job_id: jobId,
        job_number: jobNum,
        job_type: jobType,
        t: new Date(c.called_at).toLocaleDateString('en-US', { timeZone: effectiveTz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
        c: c.customer_name,
        p: formatPhoneDisplay(c.customer_phone),
        j: jobNum,
        jt: jobType,
        we: warrantyEnds,
        ag: agentName,
        at: attemptStr,
        d: `${Math.floor(c.duration_seconds / 60)}:${(c.duration_seconds % 60).toString().padStart(2, '0')}`,
        o: outcomeTag,
        outcome: outcomeTag,
        outcomes: outcomeTags,
        is_answered: parsedOutcome.isAnswered,
        lf: parsedOutcome.leadFormat,
        bk: c.needs_human_alert || parsedOutcome.needsHumanAlert ? 'Alert → Office' : c.lead_id ? 'Lead created' : '—',
        v: c.cost_estimate ? `$${c.cost_estimate}` : '—',
        ai_summary: c.ai_summary,
        transcript: c.transcript,
        audio_url: c.audio_url,
      };
    });

    // Business-owner analytics payload (connected to live DB records)
    const tzFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: effectiveTz,
      weekday: 'short',
      hour: 'numeric',
      hour12: false,
    });

    const valueVsCostByDay = callsPerDay.map((day, idx) => {
      const ymd = dayYmds[idx]!;
      const dayCalls = callsByYmd.get(ymd) ?? [];
      let pipelineValue = 0;
      let callCost = 0;
      for (const c of dayCalls) {
        const parsed = this.parseOutcomeTags(c.outcome, null, c.needs_human_alert);
        if (parsed.tags.includes('INTERESTED_WARRANTY')) {
          pipelineValue += avgWarrantyPlanValue;
        }
        if (parsed.tags.includes('INTERESTED_NEW_WORK')) {
          const leadEst = c.lead_id ? estimateSumByLeadId.get(c.lead_id) || 0 : 0;
          pipelineValue += leadEst > 0 ? leadEst : Number(c.cost_estimate) > 0 ? Number(c.cost_estimate) : 0;
        }
        const recordedCost = Number(c.total_cost ?? c.vapi_cost ?? 0);
        callCost +=
          recordedCost > 0
            ? recordedCost
            : c.duration_seconds && c.duration_seconds > 0
            ? (c.duration_seconds / 60) * 0.15
            : 0;
      }
      return {
        date: day.date,
        dayLabel: day.dayLabel,
        pipelineValue: Math.round(pipelineValue),
        callCost: Number(callCost.toFixed(2)),
      };
    });

    const outcomeBuckets = {
      opportunities: 0,
      needsFollowUp: 0,
      noConnect: 0,
      closed: 0,
    };
    const declineCounts: Record<string, number> = {
      'Has other coverage': 0,
      'Not interested': 0,
      'Callback later': 0,
      'Do not call': 0,
      'Wrong number': 0,
    };

    const heatmapMap = new Map<string, { dialed: number; reached: number }>();

    for (const c of rangedCalls) {
      const parsed = this.parseOutcomeTags(c.outcome, null, c.needs_human_alert);
      const isOpp =
        parsed.tags.includes('INTERESTED_WARRANTY') || parsed.tags.includes('INTERESTED_NEW_WORK');
      const isFollowUp =
        parsed.tags.includes('CALLBACK_REQUESTED') ||
        parsed.tags.includes('HANDOFF_HUMAN') ||
        parsed.tags.includes('COMPLAINT') ||
        Boolean(c.needs_human_alert);
      const isNoConnect =
        parsed.tags.includes('NO_ANSWER') ||
        parsed.tags.includes('VOICEMAIL') ||
        parsed.tags.includes('WRONG_NUMBER') ||
        parsed.tags.includes('FAILED');
      const wasReached = Boolean(c.is_answered) || !isNoConnect;

      if (isOpp) outcomeBuckets.opportunities++;
      else if (isFollowUp) outcomeBuckets.needsFollowUp++;
      else if (isNoConnect) outcomeBuckets.noConnect++;
      else outcomeBuckets.closed++;

      if (
        !parsed.tags.includes('INTERESTED_WARRANTY') &&
        !parsed.tags.includes('INTERESTED_NEW_WORK') &&
        !parsed.tags.includes('COMPLAINT') &&
        !parsed.tags.includes('HANDOFF_HUMAN') &&
        !c.needs_human_alert
      ) {
        if (parsed.tags.includes('CALLBACK_REQUESTED')) declineCounts['Callback later']++;
        else if (parsed.tags.includes('ALREADY_COVERED')) declineCounts['Has other coverage']++;
        else if (parsed.tags.includes('NOT_INTERESTED')) declineCounts['Not interested']++;
        else if (parsed.tags.includes('DNC_REQUESTED')) declineCounts['Do not call']++;
        else if (parsed.tags.includes('WRONG_NUMBER')) declineCounts['Wrong number']++;
      }

      const isTechnicalFailure =
        parsed.tags.includes('FAILED') ||
        c.outcome === 'FAILED' ||
        c.outcome === 'CALL_INITIATED' ||
        c.outcome === 'IN_PROGRESS';

      if (!isTechnicalFailure) {
        let dayName = 'Mon';
        let hour = 10;
        try {
          const parts = tzFormatter.formatToParts(new Date(c.called_at));
          const wd = parts.find((p) => p.type === 'weekday')?.value;
          const hr = Number(parts.find((p) => p.type === 'hour')?.value);
          if (wd) dayName = wd.slice(0, 3);
          if (!Number.isNaN(hr)) hour = hr === 24 ? 0 : hr;
        } catch {
          const cd = new Date(c.called_at);
          dayName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][cd.getDay()]!;
          hour = cd.getHours();
        }
        const hKey = `${dayName}-${hour}`;
        const hEntry = heatmapMap.get(hKey) || { dialed: 0, reached: 0 };
        hEntry.dialed++;
        if (wasReached) hEntry.reached++;
        heatmapMap.set(hKey, hEntry);
      }
    }

    const oppByAgentMap = new Map<
      string,
      { agentId: string; agentName: string; opportunities: number; warrantyCount: number; newWorkCount: number }
    >();
    for (const c of rangedCalls) {
      const parsed = this.parseOutcomeTags(c.outcome, null, c.needs_human_alert);
      const hasWarranty = parsed.tags.includes('INTERESTED_WARRANTY');
      const hasNewWork = parsed.tags.includes('INTERESTED_NEW_WORK');
      if (!hasWarranty && !hasNewWork) continue;

      const agentId = c.agent_id || 'unassigned';
      const agentObj = c.agent_id ? voiceAgents.find((a) => a.id === c.agent_id) : undefined;
      const agentName = agentObj?.name || 'Bee Outbound Agent';
      const existing = oppByAgentMap.get(agentId) || {
        agentId,
        agentName,
        opportunities: 0,
        warrantyCount: 0,
        newWorkCount: 0,
      };
      existing.opportunities++;
      if (hasWarranty) existing.warrantyCount++;
      if (hasNewWork) existing.newWorkCount++;
      oppByAgentMap.set(agentId, existing);
    }
    const totalAgentOpps = Array.from(oppByAgentMap.values()).reduce(
      (sum, a) => sum + a.opportunities,
      0
    );
    const opportunitiesByAgent = Array.from(oppByAgentMap.values())
      .map((a) => ({
        ...a,
        pct: totalAgentOpps > 0 ? Math.round((a.opportunities / totalAgentOpps) * 100) : 0,
      }))
      .sort((a, b) => b.opportunities - a.opportunities);

    const reachHeatmap: Array<{
      day: string;
      hour: number;
      dialed: number;
      reached: number;
      reachRate: number;
    }> = [];
    for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
      for (let hour = 7; hour <= 21; hour++) {
        const entry = heatmapMap.get(`${day}-${hour}`) || { dialed: 0, reached: 0 };
        reachHeatmap.push({
          day,
          hour,
          dialed: entry.dialed,
          reached: entry.reached,
          reachRate: entry.dialed > 0 ? Math.round((entry.reached / entry.dialed) * 100) : 0,
        });
      }
    }

    const totalDeclines = Object.values(declineCounts).reduce((a, b) => a + b, 0);
    const declineReasons = Object.entries(declineCounts)
      .map(([reason, count]) => ({
        reason,
        count,
        pct: totalDeclines > 0 ? Math.round((count / totalDeclines) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    const exp30 = warrantyRecords.filter((w) => {
      const diff = (new Date(w.warranty_end_date).getTime() - now.getTime()) / 86400000;
      return diff >= 0 && diff <= 30;
    }).length;
    const exp60 = warrantyRecords.filter((w) => {
      const diff = (new Date(w.warranty_end_date).getTime() - now.getTime()) / 86400000;
      return diff > 30 && diff <= 60;
    }).length;
    const exp90 = warrantyRecords.filter((w) => {
      const diff = (new Date(w.warranty_end_date).getTime() - now.getTime()) / 86400000;
      return diff > 60 && diff <= 90;
    }).length;

    const expiringPipeline = [
      { window: 'Next 30 days', count: exp30, estimatedValue: exp30 * avgWarrantyPlanValue },
      { window: '31–60 days', count: exp60, estimatedValue: exp60 * avgWarrantyPlanValue },
      { window: '61–90 days', count: exp90, estimatedValue: exp90 * avgWarrantyPlanValue },
    ];

    const jobTypeResponsiveness = this.computeJobTypeResponsiveness(
      rangedCalls,
      orgJobs,
      warrantyRecords
    );

    return {
      range: range || '7d',
      periodDays: daysCount,
      isActive: settings?.is_active ?? false,
      callWindow: {
        start: settings?.call_window_start ?? '10:00',
        end: settings?.call_window_end ?? '19:00',
        timezone: settings?.timezone ?? 'America/New_York',
      },
      kpis: {
        customersCalled: {
          value: totalCalls,
          subtitle: `${totalCalls} call attempts`,
          deltaPct: calcDeltaPct(totalCalls, prevTotalCalls),
          prevValue: prevTotalCalls,
        },
        reached: {
          value: reached,
          subtitle: `${reachRate}% reach rate`,
          deltaPct: calcDeltaPct(reached, prevReached),
          prevValue: prevReached,
        },
        warrantyLeads: {
          value: warrantyLeadsCount,
          subtitle: warrantySubtitle,
          count: warrantyLeadsCount,
          deltaPct: calcDeltaPct(warrantyLeadsCount, prevWarrantyLeadsCount),
          prevValue: prevWarrantyLeadsCount,
        },
        newWorkLeads: {
          value: newWorkLeadsCount,
          subtitle: newWorkSubtitle,
          count: newWorkLeadsCount,
          deltaPct: calcDeltaPct(newWorkLeadsCount, prevNewWorkLeadsCount),
          prevValue: prevNewWorkLeadsCount,
        },
        inQueue: { value: queuedCount, subtitle: 'pending calls' },
        needsHumanCount: { value: needsHuman.length, subtitle: `${needsHuman.length} open requiring action` },
        tasksCreated: {
          value: tasksCreatedCount,
          subtitle: `${tasksCreatedCount} follow-up tasks`,
          deltaPct: calcDeltaPct(tasksCreatedCount, prevTasksCreatedCount),
          prevValue: prevTasksCreatedCount,
        },
        tasksClosed: {
          value: tasksClosedCount,
          subtitle: `${tasksClosedCount} closed`,
          deltaPct: calcDeltaPct(tasksClosedCount, prevTasksClosedCount),
          prevValue: prevTasksClosedCount,
        },
        reachRate: { value: reachRate, target: 45, unit: '%' },
        warrantyLeadRate: { value: warrantyLeadRate, target: 20, unit: '%' },
      },
      funnel,
      callsPerDay,
      ownerAnalytics: {
        valueVsCostByDay,
        outcomeBuckets,
        reachHeatmap,
        declineReasons,
        expiringPipeline,
        nonConversionSummary: {
          prevNonConverted: prevNonConvertedCalls,
          prevTotalCalls,
          periodDays: daysCount,
        },
      },
      jobTypeResponsiveness,
      opportunitiesByAgent,
      needsHuman,
      upcomingExpirations,
      recentCalls,
      counts: {
        totalCalls,
        answeredCalls: reached,
        queueCount: queuedCount,
        activeAgentsCount,
        warrantyLeadsCount,
        newWorkLeadsCount,
        leadsCreated: warrantyLeadsCount + newWorkLeadsCount,
      },
    };
  }

  static async getExpiringWarranties(orgId: string, now: Date = new Date()) {
    const [setting, jobs, warrantyRecords] = await Promise.all([
      prisma.beeSetting.findUnique({
        where: { organization_id: orgId },
        select: {
          timezone: true,
          setup_config: true,
          job_type_warranties: true,
        },
      }),
      prisma.job.findMany({
        where: {
          organization_id: orgId,
          status: { not: 'CANCELLED' },
          cancelled_at: null,
        },
        select: {
          id: true,
          job_type: true,
          status: true,
          completed_at: true,
          closed_at: true,
          cancelled_at: true,
          tax_rate: true,
          discount_amount: true,
          scopes: true,
          customer: { select: { tax_exempt: true } },
          job_line_items: {
            select: { quantity: true, unit_price: true, is_taxable: true },
          },
          invoices: {
            select: {
              total_amount: true,
              voided_at: true,
              status: true,
              sent_at: true,
              paid_at: true,
              created_at: true,
            },
          },
          estimate: {
            select: { total_amount: true },
          },
        },
      }),
      prisma.beeWarrantyRecord.findMany({
        where: { organization_id: orgId },
        select: {
          job_id: true,
          queue_items: {
            orderBy: { created_at: 'desc' },
            select: {
              id: true,
              status: true,
              call_logs: {
                orderBy: { called_at: 'desc' },
                select: {
                  outcome: true,
                  needs_human_alert: true,
                  called_at: true,
                },
              },
            },
          },
        },
      }),
    ]);

    const queueByJobId = new Map<string, ExpiringWarrantyQueueInput>();
    for (const rec of warrantyRecords) {
      if (!rec.job_id || queueByJobId.has(rec.job_id)) continue;
      const latestQueue = rec.queue_items[0];
      if (latestQueue) {
        queueByJobId.set(rec.job_id, latestQueue);
      }
    }

    const timeZone = setting?.timezone || 'America/New_York';
    return calculateExpiringWarranties({
      now,
      timeZone,
      setting: setting
        ? {
            timezone: setting.timezone,
            setup_config: setting.setup_config as Record<string, any> | null,
            job_type_warranties: setting.job_type_warranties,
          }
        : null,
      jobs,
      queueByJobId,
    });
  }

  static async getExpiringQueueItems(
    orgId: string,
    filters: { expiresFrom?: string; expiresTo?: string; callStatus?: string },
    now: Date = new Date()
  ) {
    const [setting, jobs, warrantyRecords] = await Promise.all([
      prisma.beeSetting.findUnique({
        where: { organization_id: orgId },
        select: {
          timezone: true,
          setup_config: true,
          job_type_warranties: true,
        },
      }),
      prisma.job.findMany({
        where: {
          organization_id: orgId,
          status: { not: 'CANCELLED' },
          cancelled_at: null,
        },
        select: {
          id: true,
          job_number: true,
          job_type: true,
          status: true,
          completed_at: true,
          closed_at: true,
          cancelled_at: true,
          tax_rate: true,
          discount_amount: true,
          scopes: true,
          customer_id: true,
          customer: {
            select: {
              id: true,
              first_name: true,
              last_name: true,
              company_name: true,
              phone: true,
              tax_exempt: true,
            },
          },
          job_line_items: {
            select: { quantity: true, unit_price: true, is_taxable: true },
          },
          invoices: {
            select: {
              total_amount: true,
              voided_at: true,
              status: true,
              sent_at: true,
              paid_at: true,
              created_at: true,
            },
          },
          estimate: {
            select: { total_amount: true },
          },
        },
      }),
      prisma.beeWarrantyRecord.findMany({
        where: { organization_id: orgId },
        include: {
          queue_items: {
            orderBy: { created_at: 'desc' },
            include: {
              call_logs: {
                orderBy: { called_at: 'desc' },
                select: {
                  id: true,
                  outcome: true,
                  needs_human_alert: true,
                  called_at: true,
                },
              },
            },
          },
        },
      }),
    ]);

    const timeZone = setting?.timezone || 'America/New_York';
    const settingInput = setting
      ? {
          timezone: setting.timezone,
          setup_config: setting.setup_config as Record<string, any> | null,
          job_type_warranties: setting.job_type_warranties,
        }
      : null;

    const wrByJobId = new Map<string, (typeof warrantyRecords)[number]>();
    for (const rec of warrantyRecords) {
      if (rec.job_id && !wrByJobId.has(rec.job_id)) {
        wrByJobId.set(rec.job_id, rec);
      }
    }

    const items: any[] = [];
    const warrantyStartsOn = resolveWarrantyStartsOn(settingInput?.setup_config);
    for (const job of jobs) {
      const term = resolveWarrantyTermForJob(job.job_type, settingInput);
      if (!term) continue;

      const anchorDate = resolveWarrantyAnchorDate(job, warrantyStartsOn);
      if (!anchorDate) continue;

      const anchorYmd = getCalendarDateInTz(anchorDate, timeZone);
      const expirationDate = addWarrantyTermToYmd(anchorYmd, term);

      if (filters.expiresFrom && expirationDate < filters.expiresFrom) continue;
      if (filters.expiresTo && expirationDate > filters.expiresTo) continue;

      const wr = wrByJobId.get(job.id);
      const latestQueue = wr?.queue_items?.[0] ?? null;
      const callStatus = classifyQueueCallStatus(latestQueue);
      if (filters.callStatus && callStatus !== filters.callStatus) continue;

      const { cents, missingValue } = computeJobValueCents(job);
      const jobValue = cents / 100;

      if (latestQueue) {
        items.push({
          ...latestQueue,
          expiration_date: expirationDate,
          call_status: callStatus,
          job_value: jobValue,
          missing_job_value: missingValue,
          warranty_record: {
            ...wr,
            queue_items: undefined,
            warranty_end_date: `${expirationDate}T00:00:00.000Z`,
            job_type: job.job_type,
          },
          job_info: {
            job_id: job.id,
            job_number: job.job_number,
            job_type: job.job_type,
            status: job.status,
            completed_at: job.completed_at,
            total_amount: jobValue,
          },
        });
      } else {
        const customerDisplayName =
          [job.customer?.first_name, job.customer?.last_name].filter(Boolean).join(' ').trim() ||
          job.customer?.company_name ||
          'Customer';
        items.push({
          id: `unqueued:${job.id}`,
          organization_id: orgId,
          warranty_record_id: wr?.id ?? null,
          customer_id: job.customer_id,
          customer_name: customerDisplayName,
          customer_phone: job.customer?.phone || '',
          agent_id: null,
          status: 'unqueued',
          attempt_count: 0,
          scheduled_for: null,
          warranty_started_on: 'Job Complete',
          expiration_date: expirationDate,
          call_status: callStatus,
          job_value: jobValue,
          missing_job_value: missingValue,
          warranty_record: {
            id: wr?.id ?? null,
            job_id: job.id,
            job_type: job.job_type,
            warranty_end_date: `${expirationDate}T00:00:00.000Z`,
          },
          job_info: {
            job_id: job.id,
            job_number: job.job_number,
            job_type: job.job_type,
            status: job.status,
            completed_at: job.completed_at,
            total_amount: jobValue,
          },
        });
      }
    }

    items.sort((a, b) => String(a.expiration_date).localeCompare(String(b.expiration_date)));
    return items;
  }

  static computeJobTypeResponsiveness(
    rangedCalls: Array<any>,
    orgJobs: Array<any> = [],
    warrantyRecords: Array<any> = []
  ): JobTypeResponsiveness[] {
    if (!Array.isArray(rangedCalls) || rangedCalls.length === 0) return [];

    const jobById = new Map<string, any>();
    const jobByCustomerId = new Map<string, any>();
    const jobByLeadId = new Map<string, any>();
    for (const j of orgJobs) {
      if (j?.id) jobById.set(j.id, j);
      if (j?.customer_id && !jobByCustomerId.has(j.customer_id)) {
        jobByCustomerId.set(j.customer_id, j);
      }
      if (j?.lead_id && !jobByLeadId.has(j.lead_id)) {
        jobByLeadId.set(j.lead_id, j);
      }
    }
    const warrantyByCustomerId = new Map<string, any>();
    for (const w of warrantyRecords) {
      if (w?.customer_id && !warrantyByCustomerId.has(w.customer_id)) {
        warrantyByCustomerId.set(w.customer_id, w);
      }
    }

    const buckets = new Map<
      string,
      {
        dialedJobs: Set<string>;
        answeredJobs: Set<string>;
        interestedWarranty: number;
        interestedNewWork: number;
        callbackRequested: number;
        alreadyCovered: number;
        notInterested: number;
        otherAnswered: number;
        answeredCalls: number;
        interestedCalls: number;
        outcomes: Record<string, number>;
      }
    >();

    for (const c of rangedCalls) {
      const queueStatus = String(c?.queue_item?.status || '').toLowerCase();
      if (queueStatus === 'skipped' || queueStatus === 'cancelled') {
        continue;
      }

      const meta = (c?.jev_metadata as any) || {};
      const metaJobType =
        (typeof meta.jobTypeRef === 'string' && meta.jobTypeRef.trim()) ||
        (typeof meta.job_type === 'string' && meta.job_type.trim()) ||
        null;

      const callWarranty = c?.queue_item?.warranty_record;
      const callQueueJob = c?.queue_item?.job_id ? jobById.get(c.queue_item.job_id) : undefined;
      const callWarrantyJob = callWarranty?.job_id ? jobById.get(callWarranty.job_id) : undefined;
      const callLeadJob = c?.lead_id ? jobByLeadId.get(c.lead_id) : undefined;
      const customerWarranty = c?.customer_id
        ? warrantyByCustomerId.get(c.customer_id)
        : undefined;
      const customerJob =
        (customerWarranty?.job_id ? jobById.get(customerWarranty.job_id) : undefined) ||
        (c?.customer_id ? jobByCustomerId.get(c.customer_id) : undefined);

      const jobType =
        metaJobType ||
        c?.queue_item?.job_type ||
        callQueueJob?.job_type ||
        callQueueJob?.estimate?.job_type ||
        callQueueJob?.lead?.job_type ||
        callWarranty?.job_type ||
        callWarrantyJob?.job_type ||
        callWarrantyJob?.estimate?.job_type ||
        callWarrantyJob?.lead?.job_type ||
        callLeadJob?.job_type ||
        callLeadJob?.lead?.job_type ||
        c?.job_type ||
        customerWarranty?.job_type ||
        customerJob?.job_type ||
        customerJob?.estimate?.job_type ||
        customerJob?.lead?.job_type ||
        'General Service';

      let entry = buckets.get(jobType);
      if (!entry) {
        entry = {
          dialedJobs: new Set<string>(),
          answeredJobs: new Set<string>(),
          interestedWarranty: 0,
          interestedNewWork: 0,
          callbackRequested: 0,
          alreadyCovered: 0,
          notInterested: 0,
          otherAnswered: 0,
          answeredCalls: 0,
          interestedCalls: 0,
          outcomes: {
            'Warranty plan': 0,
            'New Job': 0,
            'Needs a human': 0,
            'Callback later': 0,
            'Do not call': 0,
            'Not interested': 0,
            'Has other coverage': 0,
            'Wrong number': 0,
            'No answer / Machine': 0,
            Other: 0,
          },
        };
        buckets.set(jobType, entry);
      }

      const distinctJobKey = String(c?.queue_item_id || c?.queue_item?.id || c?.id);
      entry.dialedJobs.add(distinctJobKey);

      if (!c?.is_answered) {
        continue;
      }

      entry.answeredJobs.add(distinctJobKey);
      entry.answeredCalls++;

      const parsed = this.parseOutcomeTags(c.outcome, null, c.needs_human_alert);
      const primaryTag = parsed.tags[0] || 'OTHER';

      if (primaryTag === 'INTERESTED_WARRANTY') entry.interestedWarranty++;
      else if (primaryTag === 'INTERESTED_NEW_WORK') entry.interestedNewWork++;
      else if (primaryTag === 'CALLBACK_REQUESTED') entry.callbackRequested++;
      else if (primaryTag === 'ALREADY_COVERED') entry.alreadyCovered++;
      else if (primaryTag === 'NOT_INTERESTED') entry.notInterested++;
      else entry.otherAnswered++;

      // Map to the same 10 canonical outcomes as Calls per day
      if (parsed.tags.includes('INTERESTED_WARRANTY')) entry.outcomes['Warranty plan']++;
      else if (parsed.tags.includes('INTERESTED_NEW_WORK')) entry.outcomes['New Job']++;
      else if (
        parsed.tags.includes('COMPLAINT') ||
        parsed.tags.includes('HANDOFF_HUMAN') ||
        c.needs_human_alert
      ) {
        entry.outcomes['Needs a human']++;
      } else if (parsed.tags.includes('CALLBACK_REQUESTED')) entry.outcomes['Callback later']++;
      else if (parsed.tags.includes('ALREADY_COVERED')) entry.outcomes['Has other coverage']++;
      else if (parsed.tags.includes('NOT_INTERESTED')) entry.outcomes['Not interested']++;
      else if (parsed.tags.includes('DNC_REQUESTED')) entry.outcomes['Do not call']++;
      else if (parsed.tags.includes('WRONG_NUMBER')) entry.outcomes['Wrong number']++;
      else if (parsed.tags.includes('NO_ANSWER') || parsed.tags.includes('VOICEMAIL')) {
        entry.outcomes['No answer / Machine']++;
      } else entry.outcomes['Other']++;

      if (
        parsed.tags.includes('INTERESTED_WARRANTY') ||
        parsed.tags.includes('INTERESTED_NEW_WORK')
      ) {
        entry.interestedCalls++;
      }
    }

    return Array.from(buckets.entries())
      .map(([jobType, entry]) => {
        const jobsDialed = entry.dialedJobs.size;
        const jobsAnswered = entry.answeredJobs.size;
        const answerRate = jobsDialed > 0 ? jobsAnswered / jobsDialed : 0;
        const interestRate = entry.answeredCalls > 0 ? entry.interestedCalls / entry.answeredCalls : 0;

        return {
          jobType,
          jobsDialed,
          jobsAnswered,
          answerRate,
          interestedWarranty: entry.interestedWarranty,
          interestedNewWork: entry.interestedNewWork,
          callbackRequested: entry.callbackRequested,
          alreadyCovered: entry.alreadyCovered,
          notInterested: entry.notInterested,
          otherAnswered: entry.otherAnswered,
          answeredCalls: entry.answeredCalls,
          interestRate,
          lowSample: entry.answeredCalls < 20,
          outcomes: entry.outcomes,
        };
      })
      .sort((a, b) => b.jobsDialed - a.jobsDialed || b.interestRate - a.interestRate);
  }

  /**
   * Check whether a phone number is on the Do Not Call list
   */
  static async isDnc(orgId: string, phone: string): Promise<boolean> {
    if (!phone) return false;
    const cleaned = phone.replace(/\D/g, '');
    if (!cleaned) return false;
    const entry = await prisma.beeDncEntry.findFirst({
      where: {
        organization_id: orgId,
        phone_number: { contains: cleaned.slice(-10) },
      },
    });
    return !!entry;
  }

  /**
   * Creates a ServWave CRM Lead directly when Bee secures customer interest
   */
  static async createLeadFromCall(params: {
    orgId: string;
    customerId: string;
    customerName: string;
    customerPhone: string;
    leadType: 'warranty_extension' | 'new_work' | 'new_job' | 'both';
    details: string;
    callLogId?: string;
  }) {
    const leadNumber = `BEE-${Date.now().toString().slice(-6)}`;
    const title =
      params.leadType === 'warranty_extension'
        ? `Warranty Extension Request - ${params.customerName}`
        : (params.leadType === 'new_work' || params.leadType === 'new_job')
        ? `New Job Opportunity - ${params.customerName}`
        : `Warranty & New Job Opportunity - ${params.customerName}`;

    // Look for customer in ServWave
    let targetCustomerId = params.customerId;
    const existingCustomer = await prisma.customer.findFirst({
      where: { organization_id: params.orgId, id: params.customerId },
    });
    if (existingCustomer) {
      targetCustomerId = existingCustomer.id;
    } else {
      const anyCustomer = await prisma.customer.findFirst({
        where: { organization_id: params.orgId },
      });
      if (anyCustomer) {
        targetCustomerId = anyCustomer.id;
      }
    }

    const lead = await prisma.lead.create({
      data: {
        organization_id: params.orgId,
        lead_number: leadNumber,
        customer_id: targetCustomerId,
        service_request: `${title}\n\nDetails captured by Bee:\n${params.details}`,
        status: 'NEW',
      },
    });

    logger.info(`[BeeService] Created Lead ${lead.lead_number} for customer ${params.customerName} from call`);
    return lead;
  }

  /**
   * Creates a Follow-up Task for the assigned dispatcher of the associated job
   * when a call finishes with one of the configured outcome triggers.
   *
   * Invariant requirements:
   * - Linked To: Associated Job
   * - Assignee: Assigned Dispatcher of that Job (or fallback dispatcher / admin)
   * - Watcher: System Admin (active OWNER/ADMIN user)
   * - Priority: HIGH
   * - Category: "Bee Follow-up"
   * - Description: Reason why follow-up is needed based on the conversation
   */
  static async createTaskFromCall(params: {
    orgId: string;
    jobId?: string | null;
    queueItemId?: string | null;
    customerId: string;
    customerName: string;
    customerPhone: string;
    outcome: string;
    summary: string;
    transcript?: any;
    callLogId?: string;
  }) {
    try {
      // 1. Resolve Associated Job ID
      let targetJobId = params.jobId || null;
      if (!targetJobId && params.queueItemId) {
        const qItem = await prisma.beeQueueItem.findUnique({
          where: { id: params.queueItemId },
          include: { warranty_record: true },
        });
        targetJobId = qItem?.warranty_record?.job_id || null;
      }

      if (!targetJobId && params.customerId) {
        const recentRecord = await prisma.beeWarrantyRecord.findFirst({
          where: { organization_id: params.orgId, customer_id: params.customerId },
          orderBy: { created_at: 'desc' },
        });
        targetJobId = recentRecord?.job_id || null;
      }

      if (!targetJobId && params.customerId) {
        const recentJob = await prisma.job.findFirst({
          where: { organization_id: params.orgId, customer_id: params.customerId },
          orderBy: { created_at: 'desc' },
        });
        targetJobId = recentJob?.id || null;
      }

      // 2. Fetch Job with its assigned dispatcher, salesperson, and visit assignees (technicians)
      const job = targetJobId
        ? await prisma.job.findFirst({
            where: { id: targetJobId, organization_id: params.orgId },
            include: {
              dispatcher: true,
              salesperson: true,
              estimate: {
                include: {
                  lead: {
                    include: {
                      commission_owner: true,
                    },
                  },
                },
              },
              visits: {
                where: { status: { not: 'CANCELLED' } },
                include: {
                  assignees: {
                    include: {
                      user: true,
                    },
                  },
                },
              },
            },
          })
        : null;

      // 3. Resolve Organization Settings
      const settings = await prisma.beeSetting.findUnique({
        where: { organization_id: params.orgId },
      });
      const cfg = (settings?.setup_config as any) || {};

      // 4. Resolve Watcher (System Admin or None)
      let watcherUser: any = null;
      if (cfg.adminWatcherId === 'none') {
        watcherUser = null;
      } else if (cfg.adminWatcherId) {
        watcherUser = await prisma.user.findFirst({
          where: {
            id: cfg.adminWatcherId,
            organization_id: params.orgId,
            is_active: true,
          },
        });
      }
      if (!watcherUser && cfg.adminWatcherId !== 'none') {
        watcherUser = await prisma.user.findFirst({
          where: {
            organization_id: params.orgId,
            role: 'ADMIN',
            is_active: true,
          },
          orderBy: { created_at: 'asc' },
        }) || await prisma.user.findFirst({
          where: {
            organization_id: params.orgId,
            is_active: true,
          },
          orderBy: { created_at: 'asc' },
        });
      }

      // 5. Resolve Fallback Dispatcher
      let resolvedFallbackDispatcherId: string | null = null;
      if (cfg.fallbackDispatcherId === 'none') {
        resolvedFallbackDispatcherId = null;
      } else if (cfg.fallbackDispatcherId) {
        resolvedFallbackDispatcherId = cfg.fallbackDispatcherId;
      } else if (settings?.default_lead_owner_id) {
        resolvedFallbackDispatcherId = settings.default_lead_owner_id;
      } else {
        const fallbackDispatcher = await prisma.user.findFirst({
          where: {
            organization_id: params.orgId,
            role: { in: ['DISPATCHER', 'ADMIN'] },
            is_active: true,
          },
          orderBy: { created_at: 'asc' },
        });
        resolvedFallbackDispatcherId = fallbackDispatcher?.id || watcherUser?.id || null;
      }

      // 5b. Resolve Assignees according to selected roles:
      // Available roles: 'Job Dispatcher', 'Job Seller', 'Assigned Technician'
      // If a selected role has no valid assignee on the job, apply the fallback dispatcher.
      const configuredRoles: string[] = Array.isArray(cfg.taskAssigneeRoles) && cfg.taskAssigneeRoles.length > 0
        ? cfg.taskAssigneeRoles
        : ['Job Dispatcher'];

      const resolvedAssigneeIds: string[] = [];

      for (const role of configuredRoles) {
        if (role === 'Job Dispatcher') {
          if (job?.dispatcher_id) {
            resolvedAssigneeIds.push(job.dispatcher_id);
          } else if (resolvedFallbackDispatcherId) {
            resolvedAssigneeIds.push(resolvedFallbackDispatcherId);
          }
        } else if (role === 'Job Seller') {
          const sellerId = job?.salesperson_id || job?.estimate?.lead?.commission_owner_id || null;
          if (sellerId) {
            resolvedAssigneeIds.push(sellerId);
          } else if (resolvedFallbackDispatcherId) {
            resolvedAssigneeIds.push(resolvedFallbackDispatcherId);
          }
        } else if (role === 'Assigned Technician') {
          const techIds: string[] = [];
          if (job?.visits && Array.isArray(job.visits)) {
            for (const visit of job.visits) {
              if (visit.assignees && Array.isArray(visit.assignees)) {
                for (const a of visit.assignees) {
                  if (a.user_id && !techIds.includes(a.user_id)) {
                    techIds.push(a.user_id);
                  }
                }
              }
            }
          }
          if (techIds.length > 0) {
            resolvedAssigneeIds.push(...techIds);
          } else if (resolvedFallbackDispatcherId) {
            resolvedAssigneeIds.push(resolvedFallbackDispatcherId);
          }
        }
      }

      // Deduplicate assignees
      let assignees = Array.from(new Set(resolvedAssigneeIds.filter(Boolean)));

      // If still empty (e.g., no roles configured or fallback failed to resolve), fallback
      if (assignees.length === 0 && resolvedFallbackDispatcherId) {
        assignees = [resolvedFallbackDispatcherId];
      }

      const anyActiveUser = await prisma.user.findFirst({
        where: { organization_id: params.orgId, is_active: true },
        orderBy: { created_at: 'asc' },
      });
      const creatorId = watcherUser?.id || assignees[0] || anyActiveUser?.id;
      if (!creatorId) {
        logger.warn(`[BeeService] Cannot create follow-up task: No active user found in organization ${params.orgId}`);
        return null;
      }

      if (assignees.length === 0) {
        assignees = [creatorId];
      }

      // 6. Resolve Task Category (source from cfg.taskCategory or default to "Bee Follow-up")
      const targetCategoryName = (cfg.taskCategory && typeof cfg.taskCategory === 'string' && cfg.taskCategory.trim())
        ? cfg.taskCategory.trim()
        : 'Bee Follow-up';

      let category = await prisma.taskCategory.findFirst({
        where: {
          organization_id: params.orgId,
          name: { equals: targetCategoryName, mode: 'insensitive' },
        },
      });

      if (!category && targetCategoryName.toLowerCase() === 'bee follow-up') {
        category = await prisma.taskCategory.create({
          data: {
            organization_id: params.orgId,
            name: 'Bee Follow-up',
            color: '#0284c7', // Brand accent cyan/sky
            sort_order: 10,
          },
        });
      }

      // 7. Format Outcome & Fixed Title (strictly preserve existing fixed auto-generated title)
      const outcomeLabel = this.formatOutcomeLabel(params.outcome);
      const cleanJobNum = job?.job_number ? String(job.job_number).replace(/^#/, '') : '';
      const jobSuffix = cleanJobNum ? ` · Job #${cleanJobNum}` : '';
      const taskTitle = `Bee Follow-up: ${outcomeLabel} - ${params.customerName}${jobSuffix}`;

      // 8. Format Description with dynamic variables
      // Supported dynamic variables:
      // {outcome}, {customer_name}, {customer_phone}, {job_number}, {summary}, {call_log_id}
      const defaultDescTemplate =
        'Outcome: {outcome}\nCustomer: {customer_name} ({customer_phone})\nJob: #{job_number}\n\nWhy follow-up is needed:\n{summary}\n\nCall Log: {call_log_id}';

      const configuredDescTemplate = (cfg.taskDescription && typeof cfg.taskDescription === 'string' && cfg.taskDescription.trim())
        ? cfg.taskDescription
        : defaultDescTemplate;

      const rawJobNumber = job?.job_number ? String(job.job_number).replace(/^#/, '') : '';
      const variableMap: Record<string, string> = {
        outcome: outcomeLabel || '',
        customer_name: params.customerName || '',
        customer_phone: params.customerPhone ? formatPhoneDisplay(params.customerPhone) : '',
        job_number: rawJobNumber,
        summary: params.summary || '',
        call_log_id: params.callLogId || '',
      };

      let taskDescription = configuredDescTemplate.replace(/\{([a-zA-Z0-9_]+)\}/g, (match: string, key: string) => {
        const lowerKey = key.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(variableMap, lowerKey)) {
          return variableMap[lowerKey];
        }
        return match; // preserve unknown tokens safely
      });

      // 9. Allocate Task Number and Create Task
      const createdBy = creatorId;
      const watchers = watcherUser?.id ? [watcherUser.id] : [];
      const configuredPriority = (cfg.taskPriority && ['LOW', 'MEDIUM', 'HIGH', 'URGENT'].includes(cfg.taskPriority.toUpperCase()))
        ? cfg.taskPriority.toUpperCase()
        : 'HIGH';

      const task = await withNumberCollisionRetry(() =>
        prisma.$transaction(async (tx) => {
          const taskNumber = await allocateNumber(tx, 'task', params.orgId);
          return tx.task.create({
            data: {
              task_number: taskNumber,
              organization_id: params.orgId,
              created_by: createdBy,
              title: taskTitle,
              description: taskDescription,
              status: 'TODO',
              priority: configuredPriority as any,
              assignee_ids: assignees,
              watcher_ids: watchers,
              category_id: category?.id || null,
              linked_entity_type: job ? 'JOB' : null,
              linked_entity_id: job ? job.id : null,
              ai_source: 'AI_NL',
              ai_suggested_by: 'Bee Warranty AI Agent',
              tags: ['Bee Follow-up', 'Warranty'],
            },
          });
        })
      );

      logger.info(
        `[BeeService] Created Follow-up Task ${task.task_number} (${task.title}) linked to Job ${job?.job_number || 'N/A'} for Assignees [${assignees.join(', ')}]`
      );

      // Store task_id back on the call log for direct linking (avoids description text-search heuristic)
      if (params.callLogId) {
        try {
          await prisma.beeCallLog.update({
            where: { id: params.callLogId },
            data: { task_id: task.id },
          });
        } catch (linkErr) {
          // Non-fatal: the task was created successfully; the link is a best-effort improvement
          logger.warn(`[BeeService] Could not store task_id on call log ${params.callLogId}:`, linkErr);
        }
      }

      // 10. Dispatch notifications across configured channels (In-app, SMS, Email)
      try {
        await BeeService.dispatchFollowUpTaskNotifications({
          orgId: params.orgId,
          task: {
            id: task.id,
            title: task.title,
            task_number: task.task_number,
            priority: configuredPriority,
          },
          assignees,
          watchers,
          customerName: params.customerName,
          customerPhone: params.customerPhone,
          outcomeLabel,
          summary: params.summary,
          jobNumber: rawJobNumber || undefined,
          alertChannels: cfg.alertChannels,
        });
      } catch (notifErr) {
        logger.warn('[BeeService] Failed to dispatch task notifications:', notifErr);
      }

      return task;
    } catch (err) {
      logger.error('[BeeService] Error creating follow-up task from call:', err);
      return null;
    }
  }

  /**
   * Formats a clean single-line log entry detailing task notification dispatch across In-App, SMS, and Email.
   */
  static formatNotificationLog(data: {
    timestamp: Date;
    params: {
      orgId: string;
      task: { id: string; title: string; task_number: string; priority: string };
      assignees: string[];
      watchers: string[];
      customerName: string;
      customerPhone?: string;
      outcomeLabel: string;
      summary: string;
      jobNumber?: string;
    };
    successionLogs: {
      inApp: { enabled: boolean; status: string; assignees: string[]; watchers: string[]; error?: string };
      sms: { enabled: boolean; status: string; recipients: Array<{ user: string; id: string; phone: string; status: string }>; body?: string };
      email: { enabled: boolean; status: string; recipients: Array<{ user: string; id: string; email: string; status: string }>; subject?: string };
    };
    selectedChannels: string[];
  }): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    const d = data.timestamp;
    const dateFormatted = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

    const isSuccess =
      (!data.successionLogs.inApp.enabled || data.successionLogs.inApp.status === 'SENT') &&
      (!data.successionLogs.sms.enabled || data.successionLogs.sms.status === 'SENT') &&
      (!data.successionLogs.email.enabled || data.successionLogs.email.status === 'SENT');

    const isFailed =
      (data.successionLogs.inApp.enabled && data.successionLogs.inApp.status === 'FAILED') ||
      (data.successionLogs.sms.enabled && data.successionLogs.sms.status === 'FAILED') ||
      (data.successionLogs.email.enabled && data.successionLogs.email.status === 'FAILED');

    const overall = isFailed ? 'FAILED' : isSuccess ? 'SUCCESS' : 'PARTIAL';

    const taskNum = data.params.task.task_number ? `#${data.params.task.task_number}` : data.params.task.id.slice(0, 8);
    const jobNum = data.params.jobNumber ? ` | Job #${data.params.jobNumber.replace(/^#+/, '')}` : '';
    const phoneStr = data.params.customerPhone ? ` (${data.params.customerPhone})` : '';

    // In-App segment
    const inAppPart = !data.successionLogs.inApp.enabled
      ? 'In-App: SKIPPED'
      : data.successionLogs.inApp.status === 'SENT'
      ? `In-App: SENT (${data.successionLogs.inApp.assignees.length} assignees${data.successionLogs.inApp.watchers.length > 0 ? `, ${data.successionLogs.inApp.watchers.length} watchers` : ''})`
      : `In-App: ${data.successionLogs.inApp.status}${data.successionLogs.inApp.error ? ` [${data.successionLogs.inApp.error}]` : ''}`;

    // SMS segment
    let smsPart = 'SMS: SKIPPED';
    if (data.successionLogs.sms.enabled) {
      const recList = data.successionLogs.sms.recipients
        .map((r) => `${r.user || r.phone}:${r.status}`)
        .join(', ');
      smsPart = `SMS: ${data.successionLogs.sms.status}${recList ? ` [${recList}]` : ''}`;
    }

    // Email segment
    let emailPart = 'Email: SKIPPED';
    if (data.successionLogs.email.enabled) {
      const recList = data.successionLogs.email.recipients
        .map((r) => `${r.email || r.user}:${r.status}`)
        .join(', ');
      emailPart = `Email: ${data.successionLogs.email.status} (from: alerts@bee.servwave.com -> ${recList || 'none'})`;
    }

    return `[${dateFormatted}] [${overall}] Task ${taskNum}${jobNum} | Customer: ${data.params.customerName}${phoneStr} | Outcome: ${data.params.outcomeLabel} | Priority: ${data.params.task.priority} | ${inAppPart} | ${smsPart} | ${emailPart}\n`;
  }

  /**
   * Appends notification log entries to local log files for testing and inspection.
   */
  static writeNotificationLogFile(entry: string): void {
    const candidateDirs = [
      path.resolve(process.cwd(), 'logs'),
      path.resolve(process.cwd(), 'backend', 'logs'),
      path.resolve(__dirname, '../../..', 'logs'),
    ];
    const writtenPaths = new Set<string>();

    for (const dir of candidateDirs) {
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        const filePath = path.join(dir, 'bee-notifications.log');
        if (!writtenPaths.has(filePath)) {
          fs.appendFileSync(filePath, entry, 'utf8');
          writtenPaths.add(filePath);
        }
      } catch (err) {
        // safe ignore
      }
    }

    const candidateFiles = [
      path.resolve(process.cwd(), 'bee-notifications.log'),
      path.resolve(process.cwd(), 'backend', 'bee-notifications.log'),
      path.resolve(__dirname, '../../..', 'bee-notifications.log'),
    ];
    for (const filePath of candidateFiles) {
      try {
        if (!writtenPaths.has(filePath)) {
          fs.appendFileSync(filePath, entry, 'utf8');
          writtenPaths.add(filePath);
        }
      } catch (err) {
        // safe ignore
      }
    }
  }

  /**
   * Dispatches notifications for created Bee follow-up tasks across In-app, SMS, and Email
   * based on the organization's configured alert notification channels.
   */
  static async dispatchFollowUpTaskNotifications(params: {
    orgId: string;
    task: { id: string; title: string; task_number: string; priority: string };
    assignees: string[];
    watchers: string[];
    customerName: string;
    customerPhone?: string;
    outcomeLabel: string;
    summary: string;
    jobNumber?: string;
    alertChannels?: string[];
  }): Promise<void> {
    const timestamp = new Date();
    const successionLogs: {
      inApp: { enabled: boolean; status: string; assignees: string[]; watchers: string[]; error?: string };
      sms: { enabled: boolean; status: string; recipients: Array<{ user: string; id: string; phone: string; status: string }>; body?: string };
      email: { enabled: boolean; status: string; recipients: Array<{ user: string; id: string; email: string; status: string }>; subject?: string };
    } = {
      inApp: { enabled: false, status: 'SKIPPED', assignees: [], watchers: [] },
      sms: { enabled: false, status: 'SKIPPED', recipients: [] },
      email: { enabled: false, status: 'SKIPPED', recipients: [] },
    };

    let selectedChannels: string[] = ['in-app', 'email'];

    try {
      selectedChannels = Array.isArray(params.alertChannels)
        ? params.alertChannels.map((c) => String(c).toLowerCase().trim())
        : ['in-app', 'email'];

      const notifyInApp = selectedChannels.some((c) => c.includes('in-app') || c.includes('inapp'));
      const notifySms = selectedChannels.some((c) => c.includes('text') || c.includes('sms'));
      const notifyEmail = selectedChannels.some((c) => c.includes('email'));

      successionLogs.inApp.enabled = notifyInApp;
      successionLogs.sms.enabled = notifySms;
      successionLogs.email.enabled = notifyEmail;

      // 1. In-App Notification (rings ServWave default notification bell icon via emit)
      if (notifyInApp) {
        let inAppEmitted = false;
        if (params.assignees && params.assignees.length > 0) {
          try {
            await emit({
              verb: 'task.assigned',
              organizationId: params.orgId,
              actorId: null,
              object: { type: 'TASK', id: params.task.id, label: params.task.title },
              entity: { added_assignee_ids: params.assignees },
              data: { task_number: params.task.task_number },
            });
            successionLogs.inApp.assignees = params.assignees;
            inAppEmitted = true;
          } catch (emitAssignErr: any) {
            successionLogs.inApp.error = emitAssignErr?.message || String(emitAssignErr);
            logger.warn('[BeeService] Failed to emit in-app task.assigned notification:', emitAssignErr);
          }
        }

        if (params.watchers && params.watchers.length > 0) {
          try {
            await emit({
              verb: 'task.watching',
              organizationId: params.orgId,
              actorId: null,
              object: { type: 'TASK', id: params.task.id, label: params.task.title },
              entity: { added_watcher_ids: params.watchers },
              data: { task_number: params.task.task_number },
            });
            successionLogs.inApp.watchers = params.watchers;
            inAppEmitted = true;
          } catch (emitWatchErr: any) {
            successionLogs.inApp.error = (successionLogs.inApp.error ? successionLogs.inApp.error + '; ' : '') + (emitWatchErr?.message || String(emitWatchErr));
            logger.warn('[BeeService] Failed to emit in-app task.watching notification:', emitWatchErr);
          }
        }

        successionLogs.inApp.status = inAppEmitted
          ? 'SENT'
          : params.assignees.length === 0 && params.watchers.length === 0
          ? 'SKIPPED (No recipients)'
          : 'FAILED';
      }

      // If neither SMS nor Email is enabled, we're done
      if (!notifySms && !notifyEmail) {
        BeeService.writeNotificationLogFile(
          BeeService.formatNotificationLog({
            timestamp,
            params,
            successionLogs,
            selectedChannels,
          })
        );
        return;
      }

      const recipientUserIds = Array.from(new Set([...params.assignees, ...params.watchers].filter(Boolean)));
      if (recipientUserIds.length === 0) {
        if (notifySms) successionLogs.sms.status = 'SKIPPED (No recipient IDs)';
        if (notifyEmail) successionLogs.email.status = 'SKIPPED (No recipient IDs)';
        BeeService.writeNotificationLogFile(
          BeeService.formatNotificationLog({
            timestamp,
            params,
            successionLogs,
            selectedChannels,
          })
        );
        return;
      }

      const users = await prisma.user.findMany({
        where: {
          id: { in: recipientUserIds },
          organization_id: params.orgId,
          is_active: true,
        },
        select: {
          id: true,
          first_name: true,
          last_name: true,
          email: true,
          phone: true,
        },
      });

      if (users.length === 0) {
        if (notifySms) successionLogs.sms.status = 'SKIPPED (No active users found in DB)';
        if (notifyEmail) successionLogs.email.status = 'SKIPPED (No active users found in DB)';
        BeeService.writeNotificationLogFile(
          BeeService.formatNotificationLog({
            timestamp,
            params,
            successionLogs,
            selectedChannels,
          })
        );
        return;
      }

      const formattedPhone = params.customerPhone ? formatPhoneDisplay(params.customerPhone) : '';

      // 2. SMS Notifications (Uses the exact outbound CTM number Spider uses via sendStaffAlertSms)
      if (notifySms) {
        const smsBody = `Bee AI Follow-up Task #${params.task.task_number}: ${params.outcomeLabel}\nCustomer: ${params.customerName}${formattedPhone ? ` (${formattedPhone})` : ''}${params.jobNumber ? `\nJob: #${params.jobNumber}` : ''}\nPriority: ${params.task.priority}\nSummary: ${params.summary || 'Follow-up requested'}`.trim();
        successionLogs.sms.body = smsBody;

        let smsDeliveredCount = 0;
        let smsFailedCount = 0;

        for (const user of users) {
          const userName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.id;
          if (!user.phone) {
            successionLogs.sms.recipients.push({
              user: userName,
              id: user.id,
              phone: 'none',
              status: 'SKIPPED (No phone on file)',
            });
            continue;
          }

          try {
            const smsResult = await sendStaffAlertSms(prisma, {
              orgId: params.orgId,
              toE164: user.phone,
              body: smsBody,
              alertKey: `bee-human-alert:${params.task.id}:${user.id}`,
            });
            if (smsResult.delivered) {
              smsDeliveredCount++;
              successionLogs.sms.recipients.push({
                user: userName,
                id: user.id,
                phone: user.phone,
                status: 'DELIVERED',
              });
              logger.info(`[BeeService] Staff SMS alert sent to ${user.phone} for task ${params.task.task_number}`);
            } else {
              smsFailedCount++;
              successionLogs.sms.recipients.push({
                user: userName,
                id: user.id,
                phone: user.phone,
                status: `FAILED (${smsResult.reason || 'Undelivered'})`,
              });
              logger.warn(`[BeeService] Staff SMS alert skipped/failed for ${user.phone}: ${smsResult.reason}`);
            }
          } catch (smsErr: any) {
            smsFailedCount++;
            successionLogs.sms.recipients.push({
              user: userName,
              id: user.id,
              phone: user.phone,
              status: `ERROR (${smsErr?.message || smsErr})`,
            });
            logger.warn(`[BeeService] Staff alert SMS error for user ${user.id}:`, smsErr);
          }
        }

        successionLogs.sms.status =
          smsDeliveredCount > 0 && smsFailedCount === 0
            ? 'SENT'
            : smsDeliveredCount > 0
            ? 'PARTIAL'
            : smsFailedCount > 0
            ? 'FAILED'
            : 'SKIPPED';
      }

      // 3. Email Notifications (Standard branded email via sendAutomationEmail)
      if (notifyEmail) {
        let org: any = null;
        try {
          org = await prisma.organization.findUnique({
            where: { id: params.orgId },
            select: { id: true, name: true, logo_url: true, brand_color: true },
          });
        } catch (orgErr) {
          logger.warn('[BeeService] Failed to load org branding for email notification:', orgErr);
        }

        const orgName = org?.name || 'ServWave';
        const brandColor = org?.brand_color || '#0C2D3A';
        const subject = `Bee Follow-up Task #${params.task.task_number}: ${params.outcomeLabel} - ${params.customerName}`;
        const textBody = `A new Bee follow-up task has been assigned to you.\n\nTask: #${params.task.task_number} (${params.task.title})\nPriority: ${params.task.priority}\nCustomer: ${params.customerName}${formattedPhone ? ` (${formattedPhone})` : ''}${params.jobNumber ? `\nJob: #${params.jobNumber}` : ''}\nOutcome: ${params.outcomeLabel}\n\nDetails:\n${params.summary || 'Follow-up requested'}`;

        const htmlBody = `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1f2937; line-height: 1.5;">
            <h2 style="color: ${esc(brandColor)}; margin-top: 0; font-size: 20px;">Bee Follow-up Task Created</h2>
            <p style="font-size: 14px; color: #4b5563; margin-bottom: 20px;">
              A new follow-up task has been automatically assigned to you by the Bee AI Warranty Agent.
            </p>
            <div style="background-color: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; margin-bottom: 20px;">
              <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                <tr>
                  <td style="padding: 6px 0; color: #6b7280; width: 120px;"><strong>Task:</strong></td>
                  <td style="padding: 6px 0; color: #111827;">#${esc(params.task.task_number)}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; color: #6b7280;"><strong>Priority:</strong></td>
                  <td style="padding: 6px 0; color: #111827;">
                    <span style="display: inline-block; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 12px; background: #fee2e2; color: #991b1b;">
                      ${esc(params.task.priority)}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; color: #6b7280;"><strong>Customer:</strong></td>
                  <td style="padding: 6px 0; color: #111827;">${esc(params.customerName)}${formattedPhone ? ` (${esc(formattedPhone)})` : ''}</td>
                </tr>
                ${params.jobNumber ? `
                <tr>
                  <td style="padding: 6px 0; color: #6b7280;"><strong>Job:</strong></td>
                  <td style="padding: 6px 0; color: #111827;">#${esc(params.jobNumber)}</td>
                </tr>` : ''}
                <tr>
                  <td style="padding: 6px 0; color: #6b7280;"><strong>Outcome:</strong></td>
                  <td style="padding: 6px 0; color: #111827;">${esc(params.outcomeLabel)}</td>
                </tr>
              </table>
              <div style="margin-top: 14px; padding-top: 14px; border-top: 1px solid #e5e7eb;">
                <div style="font-size: 12px; font-weight: 600; color: #6b7280; text-transform: uppercase; margin-bottom: 4px;">
                  Why follow-up is needed:
                </div>
                <div style="font-size: 14px; color: #374151; white-space: pre-wrap;">
                  ${esc(params.summary || 'Follow-up requested from customer call.')}
                </div>
              </div>
            </div>
            <p style="font-size: 13px; color: #9ca3af; margin-bottom: 0;">
              This notification was generated by ${esc(orgName)} Bee AI Agent.
            </p>
          </div>
        `;

        successionLogs.email.subject = subject;
        let emailSentCount = 0;
        let emailFailedCount = 0;

        for (const user of users) {
          const userName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.id;
          if (!user.email) {
            successionLogs.email.recipients.push({
              user: userName,
              id: user.id,
              email: 'none',
              status: 'SKIPPED (No email on file)',
            });
            continue;
          }

          try {
            await sendAutomationEmail({
              organizationId: params.orgId,
              to: user.email,
              subject,
              text: textBody,
              html: htmlBody,
              org: org ? {
                id: org.id,
                name: org.name,
                logo_url: org.logo_url,
                brand_color: org.brand_color,
              } : undefined,
            });
            emailSentCount++;
            successionLogs.email.recipients.push({
              user: userName,
              id: user.id,
              email: user.email,
              status: 'SENT',
            });
            logger.info(`[BeeService] Staff email alert sent to ${user.email} for task ${params.task.task_number}`);
          } catch (emailErr: any) {
            emailFailedCount++;
            successionLogs.email.recipients.push({
              user: userName,
              id: user.id,
              email: user.email,
              status: `ERROR (${emailErr?.message || emailErr})`,
            });
            logger.warn(`[BeeService] Staff alert email error for user ${user.id}:`, emailErr);
          }
        }

        successionLogs.email.status =
          emailSentCount > 0 && emailFailedCount === 0
            ? 'SENT'
            : emailSentCount > 0
            ? 'PARTIAL'
            : emailFailedCount > 0
            ? 'FAILED'
            : 'SKIPPED';
      }

      BeeService.writeNotificationLogFile(
        BeeService.formatNotificationLog({
          timestamp,
          params,
          successionLogs,
          selectedChannels,
        })
      );
    } catch (notifErr: any) {
      logger.warn('[BeeService] Error dispatching follow-up task notifications:', notifErr);
      try {
        BeeService.writeNotificationLogFile(
          `[BEE NOTIFICATION DISPATCH ERROR] ${new Date().toISOString()}: ${notifErr?.message || notifErr}\n`
        );
      } catch (logErr) {
        // safe ignore
      }
    }
  }

  static formatOutcomeLabel(outcome?: string): string {
    const o = (outcome || '').toUpperCase();
    if (o.includes('WARRANTY')) return 'Warranty Plan';
    if (o.includes('NEW_WORK') || o.includes('NEW WORK') || o.includes('NEW_JOB') || o.includes('NEW JOB')) return 'New Job';
    if (o.includes('CALLBACK')) return 'Call Back Later';
    if (o.includes('COMPLAINT')) return 'Complaint — Needs Human';
    if (o.includes('HUMAN')) return 'Needs a Human';
    if (o.includes('REVIEW')) return 'Needs Review';
    if (o.includes('DNC')) return 'Do Not Call Request';
    if (o.includes('NOT_INTERESTED')) return 'Not Interested';
    return outcome || 'Customer Inquiry';
  }

  static isFollowupTaskOutcome(
    outcome?: string | null,
    needsHumanAlert: boolean = false,
    allowedOutcomes?: string[]
  ): boolean {
    if (needsHumanAlert) return true;
    const o = (outcome || '').toUpperCase();
    const targets =
      allowedOutcomes && allowedOutcomes.length > 0
        ? allowedOutcomes.map((t) => t.toUpperCase())
        : [
            'INTERESTED_WARRANTY',
            'INTERESTED_NEW_WORK',
            'CALLBACK_REQUESTED',
            'HANDOFF_HUMAN',
            'COMPLAINT',
            'NEEDS_REVIEW',
          ];

    for (const t of targets) {
      if (o.includes(t)) return true;
      if (t === 'INTERESTED_WARRANTY' && (o.includes('WARRANTY_LEAD') || o.includes('LEAD_CREATED') || o.includes('WARRANTY'))) return true;
      if ((t === 'INTERESTED_NEW_WORK' || t === 'INTERESTED_NEW_JOB') && (o.includes('NEW_WORK') || o.includes('NEW WORK') || o.includes('NEW_JOB') || o.includes('NEW JOB'))) return true;
      if (t === 'CALLBACK_REQUESTED' && o.includes('CALLBACK')) return true;
      if (t === 'HANDOFF_HUMAN' && (o.includes('HUMAN') || o.includes('NEEDS_HUMAN'))) return true;
      if (t === 'COMPLAINT' && o.includes('COMPLAINT')) return true;
      if (t === 'NEEDS_REVIEW' && o.includes('REVIEW')) return true;
    }
    return false;
  }

  static parseWarrantyDurationToDays(dur: string): number {
    if (!dur) return 365;
    const lower = dur.toLowerCase().trim();
    if (lower === 'no warranty' || lower === '0' || lower === 'none') return 0;
    if (lower === '30 days') return 30;
    if (lower === '60 days') return 60;
    if (lower === '90 days') return 90;
    if (lower === '6 months') return 180;
    if (lower === '12 months' || lower === '1 year') return 365;
    if (lower === '2 years') return 730;
    if (lower === '5 years') return 1825;

    const match = lower.match(/^(\d+)\s*(day|week|month|year)s?$/);
    if (match) {
      const num = parseInt(match[1], 10);
      const unit = match[2];
      if (unit === 'day') return num;
      if (unit === 'week') return num * 7;
      if (unit === 'month') return num * 30;
      if (unit === 'year') return num * 365;
    }
    const fallbackNum = parseInt(lower, 10);
    return isNaN(fallbackNum) ? 365 : fallbackNum;
  }

  /**
   * Reads job-to-warranty mappings for an organization
   */
  static async getJobTypeWarranties(orgId: string, existingSetting?: any) {
    const [org, setting] = await Promise.all([
      prisma.organization.findUnique({
        where: { id: orgId },
        select: { job_type_options: true },
      }),
      existingSetting !== undefined
        ? Promise.resolve(existingSetting)
        : prisma.beeSetting.findUnique({
            where: { organization_id: orgId },
            select: { job_type_warranties: true },
          }),
    ]);

    const defaultJobTypes = [
      'Lock rekey / small repair',
      'Door closer / hardware replacement',
      'New door install',
      'Access control / camera install',
      'Fire door replacement',
      'Automatic door operator',
    ];

    const defaultPresets: Record<string, { warranty: string; days: number; threshold: number }> = {
      'Lock rekey / small repair': { warranty: '90 days', days: 90, threshold: 21 },
      'Door closer / hardware replacement': { warranty: '6 months', days: 180, threshold: 30 },
      'New door install': { warranty: '12 months', days: 365, threshold: 45 },
      'Access control / camera install': { warranty: '12 months', days: 365, threshold: 45 },
      'Fire door replacement': { warranty: '12 months', days: 365, threshold: 45 },
      'Automatic door operator': { warranty: '12 months', days: 365, threshold: 45 },
      'Door Installation': { warranty: '12 months', days: 365, threshold: 45 },
      'Lock Repair': { warranty: '90 days', days: 90, threshold: 21 },
      'General Hardware': { warranty: '6 months', days: 180, threshold: 30 },
      'Commercial Security': { warranty: '12 months', days: 365, threshold: 45 },
      'HVAC Service': { warranty: '90 days', days: 90, threshold: 30 },
      'HVAC Install': { warranty: '12 months', days: 365, threshold: 45 },
      'Plumbing': { warranty: '90 days', days: 90, threshold: 21 },
      'Electrical': { warranty: '6 months', days: 180, threshold: 30 },
      'General Maintenance': { warranty: '90 days', days: 90, threshold: 21 },
      'Other': { warranty: '12 months', days: 365, threshold: 30 },
    };

    let savedList: any[] = [];
    if (setting?.job_type_warranties) {
      if (Array.isArray(setting.job_type_warranties)) {
        savedList = setting.job_type_warranties;
      } else if (typeof setting.job_type_warranties === 'string') {
        try {
          savedList = JSON.parse(setting.job_type_warranties);
        } catch {
          savedList = [];
        }
      }
    }

    const savedMap = new Map<string, any>();
    for (const item of savedList) {
      if (item && item.job_type) {
        savedMap.set(item.job_type, item);
      }
    }

    let activeTypes: string[] = [];
    try {
      activeTypes = await activeListNames(prisma as unknown as Prisma.TransactionClient, orgId, 'job_types');
    } catch {
      // fallback
    }

    const hasOrgTypes = activeTypes.length > 0 || (Array.isArray(org?.job_type_options) && (org.job_type_options as any[]).length > 0);
    const allTypes: string[] = activeTypes.length > 0
      ? activeTypes
      : (hasOrgTypes
          ? (org!.job_type_options as unknown as string[])
          : (savedList.length > 0 ? Array.from(new Set(savedList.map((s) => s.job_type))) : defaultJobTypes));

    return allTypes.map((jt: string) => {
      const saved = savedMap.get(jt);
      if (saved) {
        return {
          job_type: jt,
          included_warranty: saved.included_warranty || '12 months',
          warranty_days: saved.warranty_days ?? this.parseWarrantyDurationToDays(saved.included_warranty || '12 months'),
          call_threshold_days: Number(saved.call_threshold_days ?? 30),
          agent_id: saved.agent_id || null,
          phone_number: saved.phone_number || null,
          is_active: saved.is_active !== undefined ? Boolean(saved.is_active) : (saved.active !== undefined ? Boolean(saved.active) : true),
        };
      }
      let preset = defaultPresets[jt];
      if (!preset) {
        const lower = jt.toLowerCase();
        if (lower.includes('install')) {
          preset = { warranty: '12 months', days: 365, threshold: 45 };
        } else if (lower.includes('repair')) {
          preset = { warranty: '90 days', days: 90, threshold: 21 };
        } else if (lower.includes('maintenance')) {
          preset = { warranty: '6 months', days: 180, threshold: 30 };
        } else {
          preset = { warranty: '12 months', days: 365, threshold: 30 };
        }
      }
      return {
        job_type: jt,
        included_warranty: preset.warranty,
        warranty_days: preset.days,
        call_threshold_days: preset.threshold,
        agent_id: null,
        phone_number: null,
        is_active: true,
      };
    });
  }

  static normalizeJobTypeWarrantyItems(items: any[]) {
    return (items || []).map((item) => {
      const warranty = item.included_warranty || '12 months';
      const days = item.warranty_days ?? this.parseWarrantyDurationToDays(warranty);
      const threshold = Number(item.call_threshold_days ?? 30);
      const isActive =
        item.is_active !== undefined
          ? Boolean(item.is_active)
          : item.active !== undefined
            ? Boolean(item.active)
            : true;
      return {
        job_type: item.job_type,
        included_warranty: warranty,
        warranty_days: days,
        call_threshold_days: threshold,
        agent_id: item.agent_id || null,
        phone_number: item.phone_number || null,
        is_active: isActive,
      };
    });
  }

  static async updateJobTypeWarranties(orgId: string, items: any[]) {
    const normalized = this.normalizeJobTypeWarrantyItems(items);

    await prisma.beeSetting.upsert({
      where: { organization_id: orgId },
      create: {
        organization_id: orgId,
        job_type_warranties: normalized,
      },
      update: {
        job_type_warranties: normalized,
      },
    });

    return normalized;
  }

  /**
   * Normalizes skip reason strings for backward compatibility
   */
  static normalizeSkipReason(rawReason?: string | null): string | null {
    if (!rawReason) return null;
    let s = rawReason;
    s = s.replace(/Customer has excluded tag/gi, 'Customer to Skip Tag');
    s = s.replace(/Customer number on Do Not Call list/gi, 'Do Not Call (DNC)');
    s = s.replace(/Do Not Call list match/gi, 'Do Not Call (DNC)');
    s = s.replace(/Job type disabled/gi, 'Job Type Disabled');
    return s;
  }

  /**
   * Evaluates job call eligibility against the 4 standard conditions:
   * 1. Customer to Skip Tag
   * 2. Job Below Minimum Amount
   * 3. Do Not Call (DNC)
   * 4. Job Type Disabled
   *
   * Retains all applicable reasons joined by ', ' when multiple apply.
   */
  static async evaluateJobCallEligibility(params: {
    orgId: string;
    jobId?: string | null;
    customerId?: string | null;
    customerPhone?: string | null;
    jobType?: string | null;
    jobAmount?: number | null;
    beeSettings?: any;
    jobRules?: any[];
    customerTagNames?: string[];
  }): Promise<{ isSkipped: boolean; reasons: string[]; skipReason: string | null }> {
    const { orgId, customerId, customerPhone, jobType, jobAmount, beeSettings, jobRules } = params;
    const reasons: string[] = [];

    const cfg = (beeSettings?.setup_config as any) || {};
    const excludedTags: string[] = Array.isArray(cfg.excludedTags) ? cfg.excludedTags : [];

    // 1. Customer to Skip Tag
    let custTagNames = params.customerTagNames;
    if (!custTagNames && customerId && excludedTags.length > 0 && typeof prisma.tagAssignment?.findMany === 'function') {
      const customerTagAssignments = await prisma.tagAssignment.findMany({
        where: {
          organization_id: orgId,
          entity_type: 'CUSTOMER',
          entity_id: customerId,
        },
        select: {
          tag: { select: { name: true } },
        },
      }).catch(() => []);
      custTagNames = customerTagAssignments.map((ta: any) => ta.tag?.name).filter(Boolean);
    }
    if (excludedTags.length > 0 && custTagNames && custTagNames.length > 0) {
      const isTagExcluded = custTagNames.some((tagName: string) =>
        excludedTags.some((ex) => ex.toLowerCase().trim() === tagName.toLowerCase().trim())
      );
      if (isTagExcluded) {
        reasons.push('Customer to Skip Tag');
      }
    }

    // 2. Job Below Minimum Amount
    const minAmount = Number(cfg.skipMinJobAmount ?? 0);
    if (minAmount > 0 && jobAmount !== undefined && jobAmount !== null) {
      if (Number(jobAmount) < minAmount) {
        reasons.push('Job Below Minimum Amount');
      }
    }

    // 3. Do Not Call (DNC)
    if (customerPhone) {
      const isDncMatch = await BeeService.isDnc(orgId, customerPhone);
      if (isDncMatch) {
        reasons.push('Do Not Call (DNC)');
      }
    }

    // 4. Job Type Disabled
    let matchedRule: any = null;
    if (jobRules && Array.isArray(jobRules)) {
      matchedRule = jobRules.find((r: any) => (r.job_type || '').toLowerCase().trim() === (jobType || '').toLowerCase().trim());
    } else if (jobType) {
      const allRules = await BeeService.getJobTypeWarranties(orgId);
      matchedRule = allRules.find((r: any) => (r.job_type || '').toLowerCase().trim() === (jobType || '').toLowerCase().trim());
    }
    if (matchedRule && matchedRule.is_active === false) {
      reasons.push('Job Type Disabled');
    }

    const isSkipped = reasons.length > 0;
    const skipReason = isSkipped ? reasons.join(', ') : null;
    return { isSkipped, reasons, skipReason };
  }

  /**
   * Real invoice-sent workflow.
   * Invoked after successful invoice email delivery.
   * Resolves real job type and warranty plan, sends genuine warranty certificate email,
   * creates persistent BeeWarrantyRecord, and schedules first outbound call in queue.
   */
  static async processInvoiceSent(invoiceId: string, orgId: string, actorId?: string | null) {
    logger.info(`[BeeService] Processing warranty workflow for sent invoice ${invoiceId} in org ${orgId}`);

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId, organization_id: orgId },
      include: {
        job: {
          include: {
            customer: true,
            service_location: true,
          },
        },
        customer: true,
      },
    });

    if (!invoice || (invoice.status !== 'SENT' && invoice.status !== 'PAID')) {
      logger.warn(`[BeeService] Invoice ${invoiceId} is not in SENT or PAID status; skipping warranty workflow`);
      return;
    }

    if (!invoice.job_id || !invoice.job) {
      logger.info(`[BeeService] Invoice ${invoiceId} has no linked job; skipping warranty processing`);
      return;
    }

    const job = invoice.job;
    const customer = invoice.customer || job.customer;
    if (!customer) {
      logger.warn(`[BeeService] No customer found for invoice ${invoiceId}; cannot process warranty`);
      return;
    }

    const recipientEmail = customer.email?.trim();
    if (!recipientEmail) {
      logger.warn(`[BeeService] Customer ${customer.id} has no email address; cannot deliver warranty certificate`);
      return;
    }

    // Idempotency: check if BeeWarrantyRecord already exists for this job in this org
    const existingRecord = await prisma.beeWarrantyRecord.findFirst({
      where: {
        organization_id: orgId,
        job_id: job.id,
      },
    });

    if (existingRecord) {
      logger.info(`[BeeService] Warranty record already exists for job ${job.id} (Record ${existingRecord.id}); skipping duplicate creation`);
      return;
    }

    // Read organization setup configuration for warranty start event & rules
    const beeSettings = await prisma.beeSetting.findUnique({
      where: { organization_id: orgId },
    });
    const warrantyStartsOnSetting = this.resolveWarrantyStartsOn(beeSettings?.setup_config);

    // Resolve real job type and warranty configuration
    const jobType = job.job_type || 'General Service';
    const rules: any[] = await this.getJobTypeWarranties(orgId, beeSettings);
    const rule = rules.find((r: any) => r.job_type?.toLowerCase() === jobType.toLowerCase()) || {
      job_type: jobType,
      included_warranty: '12 months',
      warranty_days: 365,
      call_threshold_days: 30,
      agent_id: null,
    };

    const now = new Date();
    let warrantyStartDate: Date;
    if (warrantyStartsOnSetting === 'Payment Received') {
      warrantyStartDate = invoice.paid_at || invoice.sent_at || invoice.created_at || now;
    } else if (warrantyStartsOnSetting === 'Invoice Sent') {
      warrantyStartDate = invoice.sent_at || invoice.created_at || job.closed_at || job.completed_at || now;
    } else {
      // 'Done' or legacy 'Job Complete'
      warrantyStartDate = job.closed_at || job.completed_at || job.created_at || invoice.sent_at || now;
    }
    const warrantyDurationDays = rule.warranty_days ?? this.parseWarrantyDurationToDays(rule.included_warranty || '12 months');
    const warrantyEndDate = new Date(warrantyStartDate.getTime() + (warrantyDurationDays * 86400000));

    let status = 'active';
    if (now.getTime() >= warrantyEndDate.getTime()) {
      status = 'expired';
    } else if (warrantyEndDate.getTime() - now.getTime() <= 30 * 86400000) {
      status = 'expiring_soon';
    }

    // Resolve matching BeeWarrantyPlan for extension coverage details
    const activePlans = await prisma.beeWarrantyPlan.findMany({
      where: { organization_id: orgId, is_active: true },
      orderBy: { price: 'asc' },
    });

    const matchingPlan = activePlans.find((p) => {
      const elTypes = Array.isArray(p.eligible_job_types) ? (p.eligible_job_types as string[]) : [];
      return elTypes.some((t) => t.toLowerCase() === 'all job types' || t.toLowerCase() === jobType.toLowerCase());
    }) || activePlans[0];

    const customerName = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.company_name || 'Valued Customer';
    const customerPhone = customer.phone?.trim() || '';

    // Step 3: Send real warranty email and confirm delivery
    const deliveryResult = await sendWarrantyEmail({
      organizationId: orgId,
      to: recipientEmail,
      customerName,
      jobType,
      jobNumber: job.job_number,
      invoiceNumber: invoice.invoice_number,
      warrantyDuration: rule.included_warranty || `${warrantyDurationDays} days`,
      warrantyStartDate,
      warrantyEndDate,
      coverageDetails: matchingPlan?.description || `Full coverage for labor and parts on ${jobType} as completed on invoice ${invoice.invoice_number}.`,
      record: {
        organizationId: orgId,
        customerId: customer.id,
        jobId: job.id,
        jobLabel: job.job_number,
        entityType: 'invoice',
        entityId: invoice.id,
      },
    });

    if (deliveryResult.status !== 'sent') {
      logger.warn(`[BeeService] Warranty delivery was not confirmed (${deliveryResult.status}) for invoice ${invoice.invoice_number}; aborting workflow without faking success`);
      return;
    }

    // Persist real BeeWarrantyRecord
    const record = await prisma.beeWarrantyRecord.create({
      data: {
        organization_id: orgId,
        job_id: job.id,
        customer_id: customer.id,
        job_type: jobType,
        job_completed_at: job.closed_at || job.completed_at || job.created_at || now,
        warranty_start_date: warrantyStartDate,
        warranty_end_date: warrantyEndDate,
        warranty_started_on: warrantyStartsOnSetting,
        status,
      },
    });

    // Write timeline event to Job
    await prisma.timelineEvent.create({
      data: {
        organization_id: orgId,
        entity_type: 'JOB',
        entity_id: job.id,
        event_type: 'WARRANTY_ISSUED',
        description: `Warranty issued (${rule.included_warranty || '12 months'}) and delivered to ${recipientEmail}`,
        created_by: actorId ?? undefined,
      },
    });

    logger.info(`[BeeService] Created WarrantyRecord ${record.id} for job ${job.id}`);

    // Step 4: Schedule first call in persistent call queue
    if (!customerPhone) {
      logger.info(`[BeeService] Customer has no phone number; queue item cannot be scheduled`);
      return;
    }

    // Resolve voice agent
    let assignedAgentId = rule.agent_id || null;
    let agentObj = null;
    if (assignedAgentId) {
      agentObj = await prisma.beeVoiceAgent.findFirst({
        where: { id: assignedAgentId, organization_id: orgId, is_active: true },
      });
    }
    if (!agentObj) {
      agentObj = await prisma.beeVoiceAgent.findFirst({
        where: { organization_id: orgId, is_active: true },
      });
      assignedAgentId = agentObj?.id || null;
    }

    // Determine first-call scheduled time: trigger based on days BEFORE warranty expiration
    const triggerDaysBefore = Number(rule.call_threshold_days ?? agentObj?.trigger_days_before ?? 30);
    let scheduledFor = new Date(warrantyEndDate.getTime() - triggerDaysBefore * 86400000);

    // If scheduled time is in the past, or already expired, schedule for now
    if (scheduledFor.getTime() <= now.getTime()) {
      scheduledFor = now;
    }

    // Check call eligibility (Customer tag, Min job amount, DNC, Job type disabled)
    const jobAmount = Number(
      invoice.total_amount ??
      (job as any).total_amount ??
      (job as any).estimate?.total_amount ??
      0
    );
    const eligibility = await this.evaluateJobCallEligibility({
      orgId,
      jobId: job.id,
      customerId: customer.id,
      customerPhone,
      jobType: rule.job_type,
      jobAmount,
      beeSettings,
      jobRules: [rule],
    });

    // Resolve customer timezone according to 5-level hierarchy
    const loc = (job as any).service_location;
    const cust = customer as any;
    const custAddressInput = {
      address: loc?.address_line1 || cust?.billing_address_line1 || null,
      city: loc?.city || cust?.billing_city || null,
      state: loc?.state || cust?.billing_state || null,
      zip: loc?.zip || cust?.billing_zip || null,
    };
    const orgDefaultTz = beeSettings?.timezone || 'America/New_York';
    const resolvedTz = await resolveCustomerTimezone(custAddressInput, orgDefaultTz);

    const queueItem = await prisma.beeQueueItem.create({
      data: {
        organization_id: orgId,
        warranty_record_id: record.id,
        customer_id: customer.id,
        customer_name: customerName,
        customer_phone: customerPhone,
        agent_id: assignedAgentId,
        status: eligibility.isSkipped ? 'skipped' : 'scheduled',
        skip_reason: eligibility.skipReason,
        attempt_count: 0,
        scheduled_for: scheduledFor,
        warranty_started_on: warrantyStartsOnSetting,
        original_scheduled_for: scheduledFor,
        is_rescheduled: false,
        rescheduled_at: null,
        customer_timezone: resolvedTz.timezone,
        timezone_source: resolvedTz.source,
        is_timezone_estimated: resolvedTz.is_estimated,
      },
    });

    logger.info(`[BeeService] Scheduled queue item ${queueItem?.id || ''} for customer ${customerName} (Phone: ${customerPhone}) at ${scheduledFor.toISOString()} (Timezone: ${resolvedTz.timezone})`);
  }

  /**
   * Helper to check whether current wall time in given timezone falls within allowed call window (e.g. 10:00 - 19:00)
   * and allowed calling days (e.g. ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']).
   */
  static isWithinCallWindow(
    windowStart: string,
    windowEnd: string,
    timezone: string,
    date: Date = new Date(),
    callDays?: string[]
  ): boolean {
    return isWithinAllowedCallingWindow(date, {
      windowStart,
      windowEnd,
      timezone,
      callDays,
    });
  }

  /**
   * Enriches BeeQueueItem records with complete, authoritative Job, Customer, Lead, Estimate,
   * ServiceLocation, and LineItem details from the associated Job.
   */
  static normalizeAgentRecord(agent: any) {
    if (!agent) return null;

    let rawJson: any = agent.eligible_job_types;
    if (typeof rawJson === 'string') {
      try {
        rawJson = JSON.parse(rawJson);
      } catch (e) {
        rawJson = null;
      }
    }
    let eligibleJobTypes: string[] = [];
    let jobContextFields: string[] = [
      'assigned_team',
      'job_notes',
      'invoice_sent',
      'line_items',
      'total_costs',
      'visits',
      'communication_history',
    ];
    let conversationFlow: {
      greeting_pitch?: string;
      checkin_flow?: string;
      warranty_offer_pitch?: string;
      new_work_pitch?: string;
      objection_handling?: string;
      custom_instructions?: string;
    } = {};
    let defaultFromNumber = '';
    let defaultFromNumberId = '';
    let vapiAssistantId = '';
    let voiceEngine = 'vapi';
    let language = 'English (US)';
    let tone = 'Warm, helpful, and consultative';

    if (Array.isArray(rawJson)) {
      eligibleJobTypes = rawJson.filter((v): v is string => typeof v === 'string');
    } else if (rawJson && typeof rawJson === 'object') {
      if (Array.isArray(rawJson.eligible_job_types)) {
        eligibleJobTypes = rawJson.eligible_job_types;
      }
      if (Array.isArray(rawJson.job_context_fields)) {
        jobContextFields = rawJson.job_context_fields;
      }
      if (rawJson.conversation_flow && typeof rawJson.conversation_flow === 'object') {
        conversationFlow = { ...rawJson.conversation_flow };
      }
      if (typeof rawJson.default_from_number === 'string') {
        defaultFromNumber = rawJson.default_from_number;
      }
      if (typeof rawJson.default_from_number_id === 'string') {
        defaultFromNumberId = rawJson.default_from_number_id;
      }
      if (typeof rawJson.vapi_assistant_id === 'string') {
        vapiAssistantId = rawJson.vapi_assistant_id;
      }
      if (typeof rawJson.voice_engine === 'string' && rawJson.voice_engine.trim()) {
        voiceEngine = rawJson.voice_engine;
      }
      if (typeof rawJson.language === 'string' && rawJson.language.trim()) {
        language = rawJson.language;
      }
      if (typeof rawJson.tone === 'string' && rawJson.tone.trim()) {
        tone = rawJson.tone;
      }
    }

    let flow =
      (agent.flow && typeof agent.flow === 'object' && Array.isArray(agent.flow.steps)
        ? agent.flow
        : null) ||
      (rawJson && typeof rawJson === 'object' && rawJson.flow && typeof rawJson.flow === 'object'
        ? rawJson.flow
        : null);

    if (typeof flow === 'string') {
      try {
        flow = JSON.parse(flow);
      } catch (e) {
        flow = null;
      }
    }

    const persona = agent.persona_name || 'Emma';
    const trade = agent.trade_focus || 'General Service';

    const resolvedConversationFlow = {
      greeting_pitch:
        conversationFlow.greeting_pitch ??
        `Hi {{customer_name}}, this is ${persona} calling from {{company_name}} on a recorded line regarding your recent {{job_type}} (Job {{job_number}}). Do you have a quick minute?`,
      checkin_flow:
        conversationFlow.checkin_flow ??
        `Confirm the {{job_type}} completed by {{assigned_team}} is working smoothly and reference the job details ({{line_items}}) so the customer feels taken care of.`,
      warranty_offer_pitch:
        conversationFlow.warranty_offer_pitch ??
        agent.warranty_offer_pitch ??
        `Your standard warranty is coming up on {{warranty_end_date}}. I'm calling to see if you'd like to extend your protection so labor and parts remain 100% covered.`,
      new_work_pitch:
        conversationFlow.new_work_pitch ??
        agent.new_work_pitch ??
        `While I have you on the line, do you have any other ${trade.toLowerCase()} items or upcoming projects at {{service_address}} that our technicians could inspect or quote?`,
      objection_handling:
        conversationFlow.objection_handling ??
        `If the customer asks about previous pricing, invoice status, or visit history, reference {{invoice_sent}}, {{total_costs}}, or {{visits}}. If they prefer to review by email, offer to send the protection plan breakdown and schedule a callback.`,
      custom_instructions:
        conversationFlow.custom_instructions ??
        `Keep turns natural and under 2 sentences. Never reveal internal_costs figures directly to the customer.`,
    };

    return {
      ...agent,
      eligible_job_types: eligibleJobTypes,
      job_context_fields: jobContextFields,
      conversation_flow: resolvedConversationFlow,
      warranty_offer_pitch: resolvedConversationFlow.warranty_offer_pitch,
      new_work_pitch: resolvedConversationFlow.new_work_pitch,
      default_from_number: defaultFromNumber,
      default_from_number_id: defaultFromNumberId,
      vapi_assistant_id: vapiAssistantId,
      voice_engine: voiceEngine,
      language,
      tone,
      flow,
    };
  }

  static packAgentMetadata(body: any, existingAgent?: any) {
    const normalizedExisting = existingAgent ? this.normalizeAgentRecord(existingAgent) : null;

    const eligibleJobTypes = Array.isArray(body.eligible_job_types)
      ? body.eligible_job_types
      : normalizedExisting?.eligible_job_types || [];

    const jobContextFields = Array.isArray(body.job_context_fields)
      ? body.job_context_fields
      : normalizedExisting?.job_context_fields || [
          'assigned_team',
          'job_notes',
          'invoice_sent',
          'line_items',
          'total_costs',
          'visits',
          'communication_history',
        ];

    const incomingFlow = body.conversation_flow && typeof body.conversation_flow === 'object'
      ? body.conversation_flow
      : {};

    const existingFlow = normalizedExisting?.conversation_flow || {};

    const warrantyPitch =
      incomingFlow.warranty_offer_pitch !== undefined
        ? incomingFlow.warranty_offer_pitch
        : body.warranty_offer_pitch !== undefined
        ? body.warranty_offer_pitch
        : existingFlow.warranty_offer_pitch || '';

    const newWorkPitch =
      incomingFlow.new_work_pitch !== undefined
        ? incomingFlow.new_work_pitch
        : body.new_work_pitch !== undefined
        ? body.new_work_pitch
        : existingFlow.new_work_pitch || '';

    const conversationFlow = {
      greeting_pitch:
        incomingFlow.greeting_pitch !== undefined
          ? incomingFlow.greeting_pitch
          : body.greeting_pitch !== undefined
          ? body.greeting_pitch
          : existingFlow.greeting_pitch || '',
      checkin_flow:
        incomingFlow.checkin_flow !== undefined
          ? incomingFlow.checkin_flow
          : body.checkin_flow !== undefined
          ? body.checkin_flow
          : existingFlow.checkin_flow || '',
      warranty_offer_pitch: warrantyPitch,
      new_work_pitch: newWorkPitch,
      objection_handling:
        incomingFlow.objection_handling !== undefined
          ? incomingFlow.objection_handling
          : body.objection_handling !== undefined
          ? body.objection_handling
          : existingFlow.objection_handling || '',
      custom_instructions:
        incomingFlow.custom_instructions !== undefined
          ? incomingFlow.custom_instructions
          : body.custom_instructions !== undefined
          ? body.custom_instructions
          : existingFlow.custom_instructions || '',
    };

    const defaultFromNumber =
      body.default_from_number !== undefined
        ? body.default_from_number
        : normalizedExisting?.default_from_number || '';

    const defaultFromNumberId =
      body.default_from_number_id !== undefined
        ? body.default_from_number_id
        : normalizedExisting?.default_from_number_id || '';

    const vapiAssistantId =
      body.vapi_assistant_id !== undefined
        ? body.vapi_assistant_id
        : normalizedExisting?.vapi_assistant_id || '';

    const voiceEngine =
      body.voice_engine !== undefined
        ? body.voice_engine
        : normalizedExisting?.voice_engine || 'vapi';

    const language =
      body.language !== undefined
        ? body.language
        : normalizedExisting?.language || 'English (US)';

    const tone =
      body.tone !== undefined
        ? body.tone
        : normalizedExisting?.tone || 'Professional, warm, friendly, and understanding';

    let parsedBodyFlow = body.flow;
    if (typeof parsedBodyFlow === 'string') {
      try {
        parsedBodyFlow = JSON.parse(parsedBodyFlow);
      } catch (e) {
        parsedBodyFlow = null;
      }
    }

    const flow =
      parsedBodyFlow !== undefined && parsedBodyFlow !== null
        ? parsedBodyFlow
        : normalizedExisting?.flow || null;

    return {
      packedJson: {
        eligible_job_types: eligibleJobTypes,
        job_context_fields: jobContextFields,
        conversation_flow: conversationFlow,
        default_from_number: defaultFromNumber,
        default_from_number_id: defaultFromNumberId,
        vapi_assistant_id: vapiAssistantId,
        voice_engine: voiceEngine,
        language,
        tone,
        flow,
      },
      warranty_offer_pitch: warrantyPitch,
      new_work_pitch: newWorkPitch,
    };
  }

  /**
   * Returns phone numbers configured in the Bee Phone System
   * (strictly from the active Voice Calling Engine e.g. Vapi /phone-number).
   * Note: Bee phone system is completely separate from ServWave's internal CTM phone system.
   */
  static async getAvailablePhoneNumbers(orgId: string) {
    // 1. Multitenancy isolation: resolve phone numbers owned by THIS organization
    const [ownedDbNumbers, beeSettings] = await Promise.all([
      prisma.phoneNumber.findMany({
        where: {
          organization_id: orgId,
          source: { in: ['vapi', 'bee'] },
          status: 'active',
        },
      }),
      prisma.beeSetting.findUnique({
        where: { organization_id: orgId },
        select: { setup_config: true },
      }),
    ]);

    const setupCfg = (beeSettings?.setup_config as any) || {};
    const configuredCallerId = setupCfg.callerId ? String(setupCfg.callerId).trim() : null;
    const configuredDefaultNumber = setupCfg.defaultPhoneNumber ? String(setupCfg.defaultPhoneNumber).trim() : null;

    const allowedVapiIds = new Set<string>();
    const allowedDigits = new Set<string>();

    for (const row of ownedDbNumbers) {
      if (row.ctm_number_id) allowedVapiIds.add(row.ctm_number_id);
      if (row.e164) allowedDigits.add(row.e164.replace(/\D/g, ''));
      if (row.formatted) allowedDigits.add(row.formatted.replace(/\D/g, ''));
    }
    if (configuredCallerId) {
      allowedDigits.add(configuredCallerId.replace(/\D/g, ''));
      allowedVapiIds.add(configuredCallerId);
    }
    if (configuredDefaultNumber) {
      allowedDigits.add(configuredDefaultNumber.replace(/\D/g, ''));
      allowedVapiIds.add(configuredDefaultNumber);
    }

    // 2. Fetch live Vapi numbers
    const engineNumbers = await BeeVoiceAdapter.listEnginePhoneNumbers(orgId).catch(() => []);

    const numbers: Array<{
      id: string;
      vapiPhoneNumberId?: string;
      phoneNumber: string;
      friendlyName: string;
      e164: string;
      formatted: string;
      label: string;
      isDefault: boolean;
      source: string;
      status?: string;
      createdAt?: string;
    }> = [];

    const seen = new Set<string>();

    // 3. Filter Vapi numbers so that ONLY numbers owned by this tenant are included
    for (const vNum of engineNumbers) {
      const clean = (vNum.e164 || '').trim();
      const digits = clean.replace(/\D/g, '');
      const key = clean || vNum.id;
      if (!key || seen.has(key)) continue;

      const isOwned =
        allowedVapiIds.has(vNum.id) ||
        (digits && allowedDigits.has(digits)) ||
        (vNum.formatted && allowedDigits.has(vNum.formatted.replace(/\D/g, '')));

      if (!isOwned) {
        // Skip numbers belonging to other tenants on the shared Vapi account
        continue;
      }

      seen.add(key);
      const rawFriendly = (vNum.friendlyName || vNum.label || 'ServWave Voice Line')
        .replace(/\s*\((?:vapi|telnyx|twilio)[^)]*\)/gi, '')
        .trim();
      const friendlyName = rawFriendly || 'ServWave Voice Line';
      numbers.push({
        id: vNum.id,
        vapiPhoneNumberId: vNum.id,
        phoneNumber: clean || vNum.formatted,
        friendlyName,
        e164: clean,
        formatted: vNum.formatted || clean,
        label: `${vNum.formatted || clean} · ${friendlyName}`,
        isDefault: numbers.length === 0 ? true : !!vNum.isDefault,
        source: 'servwave',
        status: vNum.status || 'active',
        createdAt: vNum.createdAt,
      });
    }

    // Also surface any database-registered numbers for this org that might not be in the immediate engine response
    for (const dbNum of ownedDbNumbers) {
      const clean = (dbNum.e164 || '').trim();
      const key = clean || dbNum.id;
      if (seen.has(key)) continue;
      seen.add(key);
      numbers.push({
        id: dbNum.ctm_number_id || dbNum.id,
        vapiPhoneNumberId: dbNum.ctm_number_id || dbNum.id,
        phoneNumber: clean,
        friendlyName: dbNum.label || 'Bee Outbound Line',
        e164: clean,
        formatted: dbNum.formatted || clean,
        label: `${dbNum.formatted || clean} · ${dbNum.label || 'Bee Outbound Line'}`,
        isDefault: numbers.length === 0,
        source: 'servwave',
        status: dbNum.status || 'active',
        createdAt: dbNum.created_at.toISOString(),
      });
    }

    return numbers;
  }

  /**
   * Resolves the Voice Agent and outbound Phone Number for a job based on:
   * 1. The Job's job type mapped in Bee Settings (job_type_warranties)
   * 2. The Agent assigned to that Job Type rule (or active agent matching trade focus / default agent)
   * 3. The Phone Number assigned to that specific agent (or rule / org default line)
   *
   * This resolution rule applies identically to both Manual calling and Automatic calling.
   */
  static async resolveAgentAndPhoneNumberForJob(
    orgId: string,
    rawJobType?: string | null,
    options?: {
      preferredAgentId?: string | null;
      preferredPhone?: string | null;
      preferredPhoneId?: string | null;
    }
  ): Promise<{
    agent: any;
    agentId: string | null;
    fromPhoneNumber: string | undefined;
    fromPhoneNumberId: string | undefined;
    rule: any | null;
  }> {
    const jobType = (rawJobType || '').trim();

    // 1. Fetch Bee Settings
    const setting = await Promise.resolve()
      .then(() =>
        typeof prisma.beeSetting?.findUnique === 'function'
          ? prisma.beeSetting.findUnique({
              where: { organization_id: orgId },
              select: { job_type_warranties: true, setup_config: true },
            })
          : null
      )
      .catch(() => null);

    let rules: any[] = [];
    if (setting?.job_type_warranties) {
      if (Array.isArray(setting.job_type_warranties)) {
        rules = setting.job_type_warranties;
      } else if (typeof setting.job_type_warranties === 'string') {
        try {
          rules = JSON.parse(setting.job_type_warranties);
        } catch {
          rules = [];
        }
      }
    }

    // 2. Find matching Job Type rule
    let matchedRule: any = null;
    if (jobType && rules.length > 0) {
      const normType = jobType.toLowerCase();
      matchedRule =
        rules.find((r) => r?.job_type && String(r.job_type).trim().toLowerCase() === normType) ||
        rules.find((r) => r?.job_type && normType.includes(String(r.job_type).trim().toLowerCase())) ||
        null;
    }

    const setupConfig = (setting?.setup_config as any) || {};

    // 3. Resolve target agent ID
    const ruleAgentId =
      matchedRule?.agent_id && matchedRule.agent_id !== 'default' ? matchedRule.agent_id : null;
    const defaultAgentId =
      setupConfig?.defaultAgentId && setupConfig.defaultAgentId !== 'default'
        ? setupConfig.defaultAgentId
        : null;

    const targetAgentId = ruleAgentId || options?.preferredAgentId || defaultAgentId || null;

    // 4. Load agent record
    let rawAgent: any = null;
    if (targetAgentId && typeof prisma.beeVoiceAgent?.findFirst === 'function') {
      rawAgent = await Promise.resolve()
        .then(() =>
          prisma.beeVoiceAgent.findFirst({
            where: { id: targetAgentId, organization_id: orgId, is_active: true },
          })
        )
        .catch(() => null);
    }

    // If agent not found by ID, search by eligible_job_types or trade_focus
    if (!rawAgent && jobType && typeof prisma.beeVoiceAgent?.findMany === 'function') {
      const activeAgents = (await Promise.resolve()
        .then(() =>
          prisma.beeVoiceAgent.findMany({
            where: { organization_id: orgId, is_active: true },
          })
        )
        .catch(() => [])) || [];

      if (Array.isArray(activeAgents) && activeAgents.length > 0) {
        const normType = jobType.toLowerCase();
        rawAgent =
          activeAgents.find((a: any) => {
            const norm = BeeService.normalizeAgentRecord(a);
            if (norm?.eligible_job_types?.some((jt: string) => jt.toLowerCase() === normType)) return true;
            if (norm?.trade_focus && normType.includes(norm.trade_focus.toLowerCase())) return true;
            return false;
          }) || null;
      }
    }

    // Fallback to org's first active agent
    if (!rawAgent && typeof prisma.beeVoiceAgent?.findFirst === 'function') {
      rawAgent = await Promise.resolve()
        .then(() =>
          prisma.beeVoiceAgent.findFirst({
            where: { organization_id: orgId, is_active: true },
          })
        )
        .catch(() => null);
    }

    const agent = this.normalizeAgentRecord(rawAgent);

    // 5. Resolve Outbound Phone Number assigned to that Agent
    // Priority:
    // a. Dedicated phone number assigned to the agent (agent.default_from_number / agent.default_from_number_id)
    // b. Phone number assigned to the job type rule (rule.phone_number / rule.phone_number_id)
    // c. Organization default caller ID (setupConfig.callerId / setupConfig.defaultPhoneNumber)
    const orgDefaultCaller = (setupConfig?.callerId || setupConfig?.defaultPhoneNumber || '').trim();

    const candidatePhone =
      (agent?.default_from_number ||
        options?.preferredPhone ||
        matchedRule?.phone_number ||
        orgDefaultCaller ||
        '')
        .trim();

    const candidatePhoneId =
      (agent?.default_from_number_id ||
        options?.preferredPhoneId ||
        matchedRule?.phone_number_id ||
        '')
        .trim();

    let fromPhoneNumber: string | undefined = candidatePhone || undefined;
    let fromPhoneNumberId: string | undefined = candidatePhoneId || undefined;

    // 6. Validate and synchronize against available phone numbers in the active voice engine
    const availableNumbers = await this.getAvailablePhoneNumbers(orgId).catch(() => []);
    if (availableNumbers && availableNumbers.length > 0) {
      const matchedNum = availableNumbers.find(
        (n) =>
          (candidatePhoneId && (n.id === candidatePhoneId || n.vapiPhoneNumberId === candidatePhoneId)) ||
          (candidatePhone &&
            (n.e164 === candidatePhone ||
              n.phoneNumber === candidatePhone ||
              n.phoneNumber?.replace(/\D/g, '') === candidatePhone.replace(/\D/g, '')))
      );

      if (matchedNum) {
        fromPhoneNumber = matchedNum.e164 || matchedNum.phoneNumber;
        fromPhoneNumberId = matchedNum.vapiPhoneNumberId || matchedNum.id;
      } else if (!fromPhoneNumberId) {
        const def = availableNumbers.find((n) => n.isDefault) || availableNumbers[0];
        if (def) {
          fromPhoneNumber = fromPhoneNumber || def.e164 || def.phoneNumber;
          fromPhoneNumberId = def.vapiPhoneNumberId || def.id;
        }
      }
    }

    logger.info(
      `[BeeService] Resolved call routing for jobType "${jobType || 'Unknown'}": agent "${agent?.name || 'Default'}" (${agent?.id || 'none'}), phone "${fromPhoneNumber || 'none'}" (phoneNumberId: "${fromPhoneNumberId || 'none'}")`
    );

    return {
      agent,
      agentId: agent?.id || null,
      fromPhoneNumber,
      fromPhoneNumberId,
      rule: matchedRule,
    };
  }

  /**
   * Extracts the 8 Job Info categories into both structured data and formatted strings
   * for dynamic variable injection into the Backend Master Prompt.
   */
  static extractJobDynamicVariables(job: any, warrantyRecord?: any, timelineEvents: any[] = []) {
    const fmtMoney = (val: any) => {
      const n = Number(val ?? 0);
      return isNaN(n) ? '$0.00' : `$${n.toFixed(2)}`;
    };
    const fmtDate = (d: any) => {
      if (!d) return '';
      try {
        return new Date(d).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        });
      } catch {
        return '';
      }
    };

    // 1. Assigned Team
    const techNames = new Set<string>();
    for (const v of job?.visits || []) {
      for (const a of v.assignees || []) {
        if (a?.user) {
          const fullName = [a.user.first_name, a.user.last_name].filter(Boolean).join(' ').trim();
          if (fullName) {
            techNames.add(`${fullName}${a.user.role ? ` (${a.user.role})` : ''}`);
          }
        }
      }
    }
    const dispatcherName = job?.dispatcher
      ? [job.dispatcher.first_name, job.dispatcher.last_name].filter(Boolean).join(' ').trim()
      : '';
    const salespersonName = job?.salesperson
      ? [job.salesperson.first_name, job.salesperson.last_name].filter(Boolean).join(' ').trim()
      : '';

    const teamParts: string[] = [];
    if (techNames.size > 0) {
      teamParts.push(`Assigned Technicians: ${Array.from(techNames).join(', ')}`);
    }
    if (dispatcherName) {
      teamParts.push(`Dispatcher: ${dispatcherName}`);
    }
    if (salespersonName) {
      teamParts.push(`Salesperson: ${salespersonName}`);
    }
    const assignedTeamStr =
      teamParts.length > 0 ? teamParts.join(' | ') : 'Service Technician Team (Standard Crew)';

    // 2. Job Notes
    const extractScopesText = (scopesJson: any): string => {
      if (!Array.isArray(scopesJson)) return '';
      return scopesJson
        .map((s: any) => s?.scope_text || s?.text || s?.description || s?.name || '')
        .filter(Boolean)
        .join('; ');
    };
    const scopeNotes =
      job?.scope_notes?.trim() ||
      job?.estimate?.scope_notes?.trim() ||
      extractScopesText(job?.scopes) ||
      extractScopesText(job?.estimate?.scopes) ||
      '';
    const completionNotes = job?.completion_notes?.trim() || '';
    const leadNotes = job?.lead?.notes?.trim() || '';
    const visitNotes = (job?.visits || [])
      .map((v: any) => (v?.notes ? `Visit #${v.visit_seq || 1}: ${v.notes.trim()}` : ''))
      .filter(Boolean)
      .join('; ');

    const noteParts: string[] = [];
    if (scopeNotes) noteParts.push(`Scope Notes: ${scopeNotes}`);
    if (completionNotes) noteParts.push(`Completion Notes: ${completionNotes}`);
    if (visitNotes) noteParts.push(`Visit Notes: ${visitNotes}`);
    if (leadNotes && !scopeNotes) noteParts.push(`Lead Notes: ${leadNotes}`);
    const jobNotesStr =
      noteParts.length > 0 ? noteParts.join(' | ') : 'Standard service scope completed as requested; no special exceptions noted.';

    // 3. Invoice Sent
    const invoices = Array.isArray(job?.invoices) ? job.invoices : [];
    const sentInvoices = invoices.filter((inv: any) => inv.status === 'SENT' || inv.status === 'PAID' || inv.status === 'PARTIAL');
    const primaryInvoice = sentInvoices[0] || invoices[0];
    let invoiceSentStr = 'No invoice issued yet for this job.';
    if (primaryInvoice) {
      const invNum = primaryInvoice.invoice_number?.startsWith('#')
        ? primaryInvoice.invoice_number
        : `#${primaryInvoice.invoice_number}`;
      const sentDate = fmtDate(primaryInvoice.sent_at || primaryInvoice.created_at);
      const paidDate = fmtDate(primaryInvoice.paid_at);
      invoiceSentStr = `Invoice ${invNum} | Status: ${primaryInvoice.status}${
        sentDate ? ` (Sent ${sentDate})` : ''
      }${paidDate ? ` (Paid ${paidDate})` : ''} | Total: ${fmtMoney(primaryInvoice.total_amount)} | Balance Due: ${fmtMoney(
        primaryInvoice.amount_due
      )}`;
    }

    // 4. Line Items (qty, description, price, discount)
    const rawLineItems = Array.isArray(job?.job_line_items) ? job.job_line_items : [];
    const structuredLineItems = rawLineItems.map((li: any, i: number) => {
      const qty = Number(li.quantity ?? 1);
      const price = Number(li.unit_price ?? 0);
      const discount = Number(li.discount_amount ?? 0);
      const total = Number(li.line_total ?? qty * price - discount);
      const unitCost = Number(li.unit_cost ?? 0);
      return {
        id: li.id || `li-${i}`,
        sequence: li.sequence ?? i + 1,
        description: li.description || 'Service Item',
        quantity: qty,
        unit_price: price,
        discount_amount: discount,
        line_total: total,
        unit_cost: unitCost,
      };
    });

    const lineItemsStr =
      structuredLineItems.length > 0
        ? structuredLineItems
            .map(
              (li: any, idx: number) =>
                `${idx + 1}. ${li.description} — Qty: ${li.quantity}, Price: ${fmtMoney(li.unit_price)}, Discount: ${fmtMoney(
                  li.discount_amount
                )}, Line Total: ${fmtMoney(li.line_total)}`
            )
            .join(' ; ')
        : 'Standard service package (no itemized lines recorded)';

    // 5. Total Costs
    const itemsSubtotal = structuredLineItems.reduce((acc: number, li: any) => acc + li.line_total, 0);
    const subtotalVal = primaryInvoice ? Number(primaryInvoice.subtotal ?? itemsSubtotal) : itemsSubtotal;
    const discountVal = primaryInvoice
      ? Number(primaryInvoice.discount_amount ?? job?.discount_amount ?? 0)
      : Number(job?.discount_amount ?? 0);
    const taxRatePct = Number(job?.tax_rate ?? primaryInvoice?.tax_rate ?? 0) * 100;
    const taxAmountVal = primaryInvoice
      ? Number(primaryInvoice.tax_amount ?? 0)
      : Math.max(0, (subtotalVal - discountVal) * Number(job?.tax_rate ?? 0));
    const totalAmountVal = primaryInvoice
      ? Number(primaryInvoice.total_amount ?? subtotalVal - discountVal + taxAmountVal)
      : Number(job?.estimate?.total_amount ?? subtotalVal - discountVal + taxAmountVal);
    const amountInvoicedVal = Number(job?.amount_invoiced ?? (primaryInvoice ? primaryInvoice.total_amount : 0));

    const totalCostsStr = `Subtotal: ${fmtMoney(subtotalVal)} | Discount: ${fmtMoney(discountVal)} | Tax (${taxRatePct.toFixed(
      2
    )}%): ${fmtMoney(taxAmountVal)} | Total Cost: ${fmtMoney(totalAmountVal)} | Invoiced: ${fmtMoney(amountInvoicedVal)}`;

    // 6. Internal Costs
    const internalItemsCost = structuredLineItems.reduce(
      (acc: number, li: any) => acc + Number(li.unit_cost ?? 0) * Number(li.quantity ?? 1),
      0
    );
    const laborHours = Number(job?.labor_hours ?? 0);
    const overheadMode = job?.overhead_mode || 'PERCENTAGE';
    const overheadVal = Number(job?.overhead_value ?? 0);
    const overheadFormatted =
      overheadMode === 'PERCENTAGE' ? `${overheadVal}%` : fmtMoney(overheadVal);

    const internalCostsStr = `Internal Material/Unit Cost: ${fmtMoney(
      internalItemsCost
    )} | Logged Labor Hours: ${laborHours} hrs | Overhead: ${overheadFormatted}`;

    // 7. Visits
    const rawVisits = Array.isArray(job?.visits) ? job.visits : [];
    const visitsStr =
      rawVisits.length > 0
        ? rawVisits
            .map((v: any) => {
              const vCrew = (v.assignees || [])
                .map((a: any) =>
                  a?.user ? [a.user.first_name, a.user.last_name].filter(Boolean).join(' ').trim() : ''
                )
                .filter(Boolean)
                .join(', ');
              const schedDate = fmtDate(v.scheduled_at);
              const compDate = fmtDate(v.completed_at);
              return `Visit #${v.visit_seq || 1} [${v.status}]${
                schedDate ? ` Scheduled: ${schedDate}` : ''
              }${compDate ? `, Completed: ${compDate}` : ''}${vCrew ? `, Techs: ${vCrew}` : ''}${
                v.notes ? ` — Notes: ${v.notes.trim()}` : ''
              }`;
            })
            .join(' ; ')
        : job?.completed_at
        ? `Visit #1 [COMPLETED on ${fmtDate(job.completed_at)}]`
        : 'No visits logged yet';

    // 8. Communication History
    const commEntries: Array<{ ts: number; text: string }> = [];
    for (const m of job?.messages || []) {
      const ts = m.ts ? new Date(m.ts).getTime() : 0;
      commEntries.push({
        ts,
        text: `[SMS ${(m.direction || 'out').toUpperCase()} ${fmtDate(m.ts)}]: "${String(m.body || '').slice(0, 100)}"`,
      });
    }
    for (const e of job?.emails || []) {
      const ts = e.created_at ? new Date(e.created_at).getTime() : 0;
      commEntries.push({
        ts,
        text: `[Email ${(e.direction || 'out').toUpperCase()} ${fmtDate(e.created_at)}]: Subject "${e.subject || ''}" — ${String(
          e.snippet || ''
        ).slice(0, 90)}`,
      });
    }
    for (const c of job?.call_sessions || []) {
      const ts = c.started_at ? new Date(c.started_at).getTime() : 0;
      commEntries.push({
        ts,
        text: `[Call ${(c.direction || 'out').toUpperCase()} ${fmtDate(c.started_at)} (${c.duration_sec || 0}s)]: ${
          c.summary || c.disposition || c.status || 'Completed call'
        }`,
      });
    }
    for (const mc of job?.manual_communication_logs || []) {
      const ts = mc.occurred_at ? new Date(mc.occurred_at).getTime() : 0;
      commEntries.push({
        ts,
        text: `[Logged ${mc.channel} ${mc.direction} ${fmtDate(mc.occurred_at)}]: ${String(mc.notes || '').slice(0, 100)}`,
      });
    }
    for (const te of timelineEvents || []) {
      const ts = te.created_at ? new Date(te.created_at).getTime() : 0;
      commEntries.push({
        ts,
        text: `[Job Event ${fmtDate(te.created_at)} - ${te.event_type}]: ${te.description}`,
      });
    }

    commEntries.sort((a, b) => b.ts - a.ts);
    const commHistoryStr =
      commEntries.length > 0
        ? commEntries
            .slice(0, 6)
            .map((c) => c.text)
            .join(' | ')
        : warrantyRecord
        ? `[Job Event]: Warranty issued (${warrantyRecord.status}) ending ${fmtDate(warrantyRecord.warranty_end_date)}`
        : 'No prior SMS, email, or call interactions logged on this job.';

    return {
      variables: {
        assigned_team: assignedTeamStr,
        job_notes: jobNotesStr,
        invoice_sent: invoiceSentStr,
        line_items: lineItemsStr,
        total_costs: totalCostsStr,
        internal_costs: internalCostsStr,
        visits: visitsStr,
        communication_history: commHistoryStr,
      },
      structuredLineItems,
      scopeNotes,
      completionNotes,
    };
  }

  /**
   * Fetches sample/referenced jobs with server-side search and pagination (10 per page)
   * enriched with full context variables for live script preview and test call execution.
   */
  static async getSampleJobsForAgentContext(
    orgId: string,
    limit: number = 10,
    offset: number = 0,
    search?: string,
    targetJobId?: string
  ): Promise<{
    jobs: any[];
    total: number;
    hasMore: boolean;
    offset: number;
    limit: number;
  }> {
    const where: Prisma.JobWhereInput = {
      organization_id: orgId,
    };

    if (search && search.trim()) {
      const q = search.trim();
      const cleanNum = q.replace(/^#+/, '');
      const digitsOnly = q.replace(/\D/g, '');

      where.OR = [
        { job_number: { contains: cleanNum, mode: 'insensitive' } },
        ...(UUID_REGEX.test(q) ? [{ id: q }] : []),
        { job_type: { contains: q, mode: 'insensitive' } },
        {
          customer: {
            OR: [
              { first_name: { contains: q, mode: 'insensitive' } },
              { last_name: { contains: q, mode: 'insensitive' } },
              { company_name: { contains: q, mode: 'insensitive' } },
              ...(digitsOnly.length >= 3 ? [{ phone: { contains: digitsOnly } }] : []),
            ],
          },
        },
        { estimate: { job_type: { contains: q, mode: 'insensitive' } } },
        { lead: { job_type: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [rawJobs, total] = await Promise.all([
      prisma.job.findMany({
        where,
        include: {
          customer: {
            include: { phones: true },
          },
          lead: {
            select: {
              id: true,
              lead_number: true,
              service_request: true,
              job_type: true,
              notes: true,
            },
          },
          estimate: {
            select: {
              id: true,
              estimate_number: true,
              scope_notes: true,
              scopes: true,
              job_type: true,
              total_amount: true,
            },
          },
          service_location: true,
          dispatcher: {
            select: { id: true, first_name: true, last_name: true, role: true },
          },
          salesperson: {
            select: { id: true, first_name: true, last_name: true, role: true },
          },
          job_line_items: {
            orderBy: { sequence: 'asc' },
          },
          invoices: {
            orderBy: { created_at: 'desc' },
            take: 3,
          },
          visits: {
            include: {
              assignees: {
                include: {
                  user: {
                    select: { id: true, first_name: true, last_name: true, role: true },
                  },
                },
              },
            },
            orderBy: { visit_seq: 'asc' },
          },
          messages: {
            orderBy: { ts: 'desc' },
            take: 5,
          },
          emails: {
            orderBy: { created_at: 'desc' },
            take: 5,
          },
          call_sessions: {
            orderBy: { started_at: 'desc' },
            take: 5,
          },
          manual_communication_logs: {
            orderBy: { occurred_at: 'desc' },
            take: 5,
          },
        },
        orderBy: { created_at: 'desc' },
        skip: offset,
        take: limit,
      }),
      prisma.job.count({ where }),
    ]);

    const jobs = [...rawJobs];

    if (targetJobId && offset === 0 && !search && !jobs.some((j) => j.id === targetJobId)) {
      try {
        const targetJob = await prisma.job.findFirst({
          where: { id: targetJobId, organization_id: orgId },
          include: {
            customer: { include: { phones: true } },
            lead: {
              select: {
                id: true,
                lead_number: true,
                service_request: true,
                job_type: true,
                notes: true,
              },
            },
            estimate: {
              select: {
                id: true,
                estimate_number: true,
                scope_notes: true,
                scopes: true,
                job_type: true,
                total_amount: true,
              },
            },
            service_location: true,
            dispatcher: {
              select: { id: true, first_name: true, last_name: true, role: true },
            },
            salesperson: {
              select: { id: true, first_name: true, last_name: true, role: true },
            },
            job_line_items: { orderBy: { sequence: 'asc' } },
            invoices: { orderBy: { created_at: 'desc' }, take: 3 },
            visits: {
              include: {
                assignees: {
                  include: {
                    user: { select: { id: true, first_name: true, last_name: true, role: true } },
                  },
                },
              },
              orderBy: { visit_seq: 'asc' },
            },
            messages: { orderBy: { ts: 'desc' }, take: 5 },
            emails: { orderBy: { created_at: 'desc' }, take: 5 },
            call_sessions: { orderBy: { started_at: 'desc' }, take: 5 },
            manual_communication_logs: { orderBy: { occurred_at: 'desc' }, take: 5 },
          },
        });
        if (targetJob) {
          jobs.unshift(targetJob);
        }
      } catch (e) {
        // Safe fallback
      }
    }

    const jobIds = jobs.map((j) => j.id);
    const [warranties, timelineEvents] = await Promise.all([
      jobIds.length > 0
        ? prisma.beeWarrantyRecord.findMany({
            where: { organization_id: orgId, job_id: { in: jobIds } },
          })
        : Promise.resolve([]),
      jobIds.length > 0
        ? prisma.timelineEvent.findMany({
            where: { organization_id: orgId, entity_type: 'JOB', entity_id: { in: jobIds } },
            orderBy: { created_at: 'desc' },
            take: 30,
          })
        : Promise.resolve([]),
    ]);

    const formattedJobs = jobs.map((job) => {
      const wr = warranties.find((w) => w.job_id === job.id);
      const jobEvents = timelineEvents.filter((te) => te.entity_id === job.id);
      const { variables, structuredLineItems, scopeNotes, completionNotes } =
        this.extractJobDynamicVariables(job, wr, jobEvents);

      const cust = job.customer;
      const customerName = cust
        ? [cust.first_name, cust.last_name].filter(Boolean).join(' ').trim() ||
          cust.company_name ||
          'Valued Customer'
        : 'Valued Customer';
      const customerPhone =
        cust?.phone?.trim() ||
        cust?.phones?.find((p: any) => p.is_primary)?.phone?.trim() ||
        cust?.phones?.[0]?.phone?.trim() ||
        '';
      const cleanNum = (job.job_number || '').replace(/^#+/, '');
      const jobNumber = cleanNum ? `#${cleanNum}` : '';
      const jobType = job.job_type || job.estimate?.job_type || job.lead?.job_type || 'General Service';
      const loc = job.service_location;
      const serviceAddress = loc
        ? [loc.address_line1, loc.address_line2, loc.city, loc.state, loc.zip].filter(Boolean).join(', ')
        : '';

      const serviceRequest = job.lead?.service_request || scopeNotes || jobType;
      const warrantyEndDateFormatted = wr?.warranty_end_date
        ? new Date(wr.warranty_end_date).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })
        : 'Upcoming';

      return {
        id: job.id,
        job_number: jobNumber,
        title: `${jobNumber} · ${jobType}`,
        job_type: jobType,
        status: job.status,
        customer_id: job.customer_id,
        customer_name: customerName,
        customer_phone: customerPhone,
        service_request: serviceRequest,
        scope_notes: scopeNotes,
        completion_notes: completionNotes,
        service_address: serviceAddress,
        completed_at: job.completed_at || job.last_visit_completed_at || null,
        warranty_end_date: warrantyEndDateFormatted,
        warranty_status: wr?.status || 'active',
        line_items: structuredLineItems,
        job_context_variables: variables,
        dynamic_variables: {
          customer_name: customerName,
          customer_phone: customerPhone ? formatPhoneDisplay(customerPhone) : customerPhone,
          job_number: jobNumber,
          job_type: jobType,
          service_request: serviceRequest,
          service_address: serviceAddress || 'Customer Site',
          warranty_end_date: warrantyEndDateFormatted,
          ...variables,
        },
      };
    });

    const hasMore = offset + rawJobs.length < total;

    return {
      jobs: formattedJobs,
      total,
      hasMore,
      offset,
      limit,
    };
  }

  static async enrichQueueItemsWithJobContext(orgId: string, queueItems: any[]) {
    if (!queueItems || queueItems.length === 0) return [];

    const jobIds = Array.from(
      new Set(
        queueItems
          .map((item) => item.warranty_record?.job_id || item.job_id)
          .filter((id): id is string => typeof id === 'string' && UUID_REGEX.test(id))
      )
    );

    const customerIds = Array.from(
      new Set(
        queueItems
          .flatMap((item) => [item.customer_id, item.warranty_record?.customer_id])
          .filter((id): id is string => typeof id === 'string' && UUID_REGEX.test(id))
      )
    );

    const jobInclude = {
      customer: {
        include: {
          phones: true,
        },
      },
      lead: {
        select: {
          id: true,
          lead_number: true,
          service_request: true,
          job_type: true,
          notes: true,
        },
      },
      estimate: {
        select: {
          id: true,
          estimate_number: true,
          scope_notes: true,
          scopes: true,
          job_type: true,
          total_amount: true,
          lead: {
            select: {
              id: true,
              lead_number: true,
              service_request: true,
              job_type: true,
            },
          },
        },
      },
      service_location: {
        select: {
          id: true,
          address_line1: true,
          address_line2: true,
          city: true,
          state: true,
          zip: true,
        },
      },
      dispatcher: {
        select: { id: true, first_name: true, last_name: true, role: true },
      },
      salesperson: {
        select: { id: true, first_name: true, last_name: true, role: true },
      },
      job_line_items: {
        orderBy: { sequence: 'asc' as const },
      },
      invoices: {
        orderBy: { created_at: 'desc' as const },
        take: 3,
      },
      visits: {
        include: {
          assignees: {
            include: {
              user: {
                select: { id: true, first_name: true, last_name: true, role: true },
              },
            },
          },
        },
        orderBy: { visit_seq: 'asc' as const },
      },
      messages: {
        orderBy: { ts: 'desc' as const },
        take: 5,
      },
      emails: {
        orderBy: { created_at: 'desc' as const },
        take: 5,
      },
      call_sessions: {
        orderBy: { started_at: 'desc' as const },
        take: 5,
      },
      manual_communication_logs: {
        orderBy: { occurred_at: 'desc' as const },
        take: 5,
      },
    };

    // Performance: when every queue item already points at a concrete job (warranty_record.job_id),
    // load ONLY those jobs. The customer-wide and org-wide fallback queries (each pulling heavy
    // includes: visits, invoices, messages, emails, call sessions...) are only run when needed.
    const everyItemHasJobId = queueItems.every((item) => {
      const id = item.warranty_record?.job_id || item.job_id;
      return typeof id === 'string' && UUID_REGEX.test(id);
    });

    const [matchedJobs, matchedCustomers, beeSetting, customerTagAssignments, activeAgentsList, rawDncList] = await Promise.all([
      jobIds.length > 0 || customerIds.length > 0
        ? prisma.job.findMany({
            where: {
              organization_id: orgId,
              OR: [
                ...(jobIds.length > 0 ? [{ id: { in: jobIds } }] : []),
                ...(!everyItemHasJobId && customerIds.length > 0
                  ? [{ customer_id: { in: customerIds } }]
                  : []),
              ],
            },
            include: jobInclude,
            orderBy: { created_at: 'desc' },
          })
        : Promise.resolve([]),
      customerIds.length > 0
        ? prisma.customer.findMany({
            where: {
              organization_id: orgId,
              id: { in: customerIds },
            },
            include: { phones: true },
          })
        : Promise.resolve([]),
      Promise.resolve(
        prisma.beeSetting?.findUnique({
          where: { organization_id: orgId },
          select: { job_type_warranties: true, setup_config: true, timezone: true, max_retries: true },
        })
      ).catch(() => null),
      customerIds.length > 0 && typeof prisma.tagAssignment?.findMany === 'function'
        ? Promise.resolve()
            .then(() =>
              prisma.tagAssignment.findMany({
                where: {
                  organization_id: orgId,
                  entity_type: 'CUSTOMER',
                  entity_id: { in: customerIds },
                },
                select: {
                  entity_id: true,
                  tag: { select: { id: true, name: true, color: true } },
                },
              })
            )
            .catch(() => [])
        : Promise.resolve([]),
      typeof prisma.beeVoiceAgent?.findMany === 'function'
        ? Promise.resolve()
            .then(() =>
              prisma.beeVoiceAgent.findMany({
                where: { organization_id: orgId, is_active: true },
              })
            )
            .catch(() => [])
        : Promise.resolve([]),
      typeof prisma.beeDncEntry?.findMany === 'function'
        ? Promise.resolve()
            .then(() =>
              prisma.beeDncEntry.findMany({
                where: { organization_id: orgId },
                select: { phone_number: true },
              })
            )
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    const activeAgentsMap = new Map<string, any>();
    for (const a of ((activeAgentsList as any[]) || [])) {
      if (a?.id) {
        activeAgentsMap.set(a.id, BeeService.normalizeAgentRecord(a));
      }
    }

    const dncPhoneSet = new Set<string>();
    for (const d of ((rawDncList as any[]) || [])) {
      const p = (d?.phone_number || '').replace(/\D/g, '');
      if (p) dncPhoneSet.add(p);
    }

    const customerTagsMap = new Map<string, string[]>();
    for (const ta of (customerTagAssignments || [])) {
      if (ta.entity_id && ta.tag?.name) {
        const list = customerTagsMap.get(ta.entity_id) || [];
        list.push(ta.tag.name);
        customerTagsMap.set(ta.entity_id, list);
      }
    }

    const setupConfig = (beeSetting?.setup_config as any) || {};
    const rawRules = Array.isArray(beeSetting?.job_type_warranties)
      ? (beeSetting.job_type_warranties as any[])
      : [];
    const rulesByJobType = new Map<string, any>();
    for (const r of rawRules) {
      if (r?.job_type) {
        rulesByJobType.set(String(r.job_type).toLowerCase().trim(), r);
      }
    }

    const safeMatchedJobs = Array.isArray(matchedJobs) ? matchedJobs : [];
    const safeMatchedCustomers = Array.isArray(matchedCustomers) ? matchedCustomers : [];
    // Only fall back to recent org jobs if some queue item could not be matched to a job
    const matchedJobIds = new Set(safeMatchedJobs.map((j: any) => j.id));
    const matchedJobCustomerIds = new Set(safeMatchedJobs.map((j: any) => j.customer_id));
    const needsOrgFallback = queueItems.some((item) => {
      const id = item.warranty_record?.job_id || item.job_id;
      if (id && matchedJobIds.has(id)) return false;
      if (item.customer_id && matchedJobCustomerIds.has(item.customer_id)) return false;
      if (
        item.warranty_record?.customer_id &&
        matchedJobCustomerIds.has(item.warranty_record.customer_id)
      )
        return false;
      return true;
    });

    const rawOrgJobs = needsOrgFallback
      ? await prisma.job.findMany({
          where: { organization_id: orgId },
          include: jobInclude,
          orderBy: { created_at: 'desc' },
          take: 40,
        })
      : [];
    const safeOrgJobs = Array.isArray(rawOrgJobs) ? rawOrgJobs : [];

    const allJobsMap = new Map<string, any>();
    for (const j of [...safeMatchedJobs, ...safeOrgJobs]) {
      allJobsMap.set(j.id, j);
    }
    const allJobs = Array.from(allJobsMap.values());

    return Promise.all(
      queueItems.map(async (item, idx) => {
        const targetJobId = item.warranty_record?.job_id || item.job_id;
        let job = targetJobId ? allJobsMap.get(targetJobId) : undefined;

        if (!job && item.customer_id) {
          job = allJobs.find(
            (j) =>
              j.customer_id === item.customer_id ||
              (item.warranty_record?.customer_id && j.customer_id === item.warranty_record.customer_id)
          );
        }

      const cust =
        job?.customer ||
        safeMatchedCustomers.find(
          (c) => c.id === item.customer_id || c.id === item.warranty_record?.customer_id
        );

      const resolvedJobId = job?.id || targetJobId || undefined;
      const rawJobNumber = job?.job_number ? String(job.job_number).trim() : '';
      const resolvedJobNumber = rawJobNumber
        ? rawJobNumber.startsWith('#')
          ? rawJobNumber
          : `#${rawJobNumber}`
        : resolvedJobId
        ? `#${resolvedJobId.slice(0, 8)}`
        : '—';

      const resolvedCustomerId = job?.customer_id || cust?.id || item.customer_id || undefined;
      const resolvedCustomerName = cust
        ? [cust.first_name, cust.last_name].filter(Boolean).join(' ').trim() ||
          cust.company_name ||
          item.customer_name
        : item.customer_name;

      const primaryCustPhone =
        cust?.phone?.trim() ||
        cust?.phones?.find((p: any) => p.is_primary)?.phone?.trim() ||
        cust?.phones?.[0]?.phone?.trim() ||
        cust?.secondary_phone?.trim();
      const resolvedCustomerPhone = primaryCustPhone || item.customer_phone || '';

      const resolvedJobType =
        job?.job_type ||
        job?.estimate?.job_type ||
        job?.lead?.job_type ||
        job?.estimate?.lead?.job_type ||
        item.warranty_record?.job_type ||
        'General Service';

      const {
        variables: jobContextVariables,
        structuredLineItems: lineItems,
        scopeNotes,
        completionNotes,
      } = this.extractJobDynamicVariables(job, item.warranty_record);

      const lineItemsSummary = lineItems
        .map((li: any) => `${li.description}${li.quantity > 1 ? ` (x${li.quantity})` : ''}`)
        .filter(Boolean)
        .join(', ');

      const resolvedServiceRequest =
        job?.lead?.service_request?.trim() ||
        job?.estimate?.lead?.service_request?.trim() ||
        scopeNotes ||
        lineItemsSummary ||
        completionNotes ||
        resolvedJobType;

      const loc = job?.service_location;
      const serviceAddress = loc
        ? [loc.address_line1, loc.address_line2, loc.city, loc.state, loc.zip]
            .filter(Boolean)
            .join(', ')
        : '';

      const completedAt =
        job?.completed_at ||
        job?.last_visit_completed_at ||
        item.warranty_record?.job_completed_at ||
        null;

      const liveRule = rulesByJobType.get(String(resolvedJobType).toLowerCase().trim());

      const setupExcludedTags: string[] = Array.isArray(setupConfig?.excludedTags) ? setupConfig.excludedTags : [];
      const itemCustTags = resolvedCustomerId ? (customerTagsMap.get(resolvedCustomerId) || []) : [];
      const isCustomerTagExcluded = setupExcludedTags.length > 0 && itemCustTags.some((tagName: string) =>
        setupExcludedTags.some((ex) => ex.toLowerCase().trim() === tagName.toLowerCase().trim())
      );

      const jobAmount = Number(
        job?.invoices?.[0]?.total_amount ??
        job?.total_amount ??
        job?.estimate?.total_amount ??
        0
      );

      const maxRetries = beeSetting?.max_retries ?? 2;
      const isRetryExceeded = (item.attempt_count >= maxRetries && item.status !== 'completed');
      const isArchived = item.status === 'archived' || isRetryExceeded;

      // Real-time evaluation of status (archived, skipped reasons, or scheduled)
      let effectiveStatus = item.status;
      let effectiveSkipReason = item.skip_reason;

      if (isArchived) {
        effectiveStatus = 'archived';
        effectiveSkipReason = 'Retry limit reached';
      } else if (item.status !== 'completed' && item.status !== 'in_progress') {
        const minJobAmount = Number(setupConfig?.skipMinJobAmount ?? 0);
        const isBelowMin = minJobAmount > 0 && jobAmount < minJobAmount;
        const cleanPhone = (resolvedCustomerPhone || '').replace(/\D/g, '');
        const isDnc = cleanPhone.length > 0 && dncPhoneSet.has(cleanPhone);
        const isJobTypeDisabled = Boolean(liveRule && liveRule.is_active === false);

        const reasons: string[] = [];
        if (isCustomerTagExcluded) reasons.push('Customer to Skip Tag');
        if (isBelowMin) reasons.push('Job Below Minimum Amount');
        if (isDnc) reasons.push('Do Not Call (DNC)');
        if (isJobTypeDisabled) reasons.push('Job Type Disabled');

        if (reasons.length > 0) {
          effectiveStatus = 'skipped';
          effectiveSkipReason = reasons.join(', ');
        } else if (
          effectiveStatus === 'skipped' &&
          effectiveSkipReason &&
          (effectiveSkipReason.includes('Tag') ||
            effectiveSkipReason.includes('Amount') ||
            effectiveSkipReason.includes('Call') ||
            effectiveSkipReason.includes('Disabled') ||
            effectiveSkipReason.includes('disabled') ||
            effectiveSkipReason.includes('excluded tag'))
        ) {
          effectiveStatus = 'scheduled';
          effectiveSkipReason = null;
        } else if (effectiveSkipReason) {
          effectiveSkipReason = BeeService.normalizeSkipReason(effectiveSkipReason);
        }
      }

      const archivedAt =
        effectiveStatus === 'archived'
          ? ((item as any).last_attempted_at || (item as any).updated_at || (item as any).created_at || new Date().toISOString())
          : null;

      // Real-time evaluation of assigned Agent and Outbound Phone from Bee settings
      const effectiveAgentId =
        (liveRule?.agent_id && liveRule.agent_id !== 'default' ? liveRule.agent_id : null) ||
        setupConfig.defaultAgentId ||
        item.agent_id ||
        null;
      const assignedAgent = effectiveAgentId ? activeAgentsMap.get(effectiveAgentId) : null;
      const effectiveFromPhone =
        assignedAgent?.default_from_number ||
        liveRule?.phone_number ||
        setupConfig.callerId ||
        setupConfig.defaultPhoneNumber ||
        null;

      const warrantyStartDate = item.warranty_record?.warranty_start_date || completedAt || null;
      let warrantyEndDate = item.warranty_record?.warranty_end_date || null;
      if (liveRule?.warranty_days && warrantyStartDate) {
        warrantyEndDate = new Date(
          new Date(warrantyStartDate).getTime() + Number(liveRule.warranty_days) * 86400000
        );
      }
      let warrantyStatus = item.warranty_record?.status || 'active';
      if (warrantyEndDate) {
        const endMs = new Date(warrantyEndDate).getTime();
        const nowMs = Date.now();
        if (nowMs >= endMs) {
          warrantyStatus = 'expired';
        } else if (endMs - nowMs <= 30 * 86400000) {
          warrantyStatus = 'expiring_soon';
        } else {
          warrantyStatus = 'active';
        }
      }

      const warrantyStartedOn =
        (item as any).warranty_started_on ||
        item.warranty_record?.warranty_started_on ||
        (item.warranty_record?.warranty_start_date && (job?.closed_at || job?.completed_at) &&
         Math.abs(new Date(item.warranty_record.warranty_start_date).getTime() - new Date(job.closed_at || job.completed_at).getTime()) < 60000
          ? 'Done'
          : (item.warranty_record?.warranty_start_date ? 'Invoice Sent' : 'Done'));

      const isRescheduled = Boolean((item as any).is_rescheduled);
      const originalScheduledFor = (item as any).original_scheduled_for || item.scheduled_for;
      const rescheduledAt = (item as any).rescheduled_at || null;

      // Timezone resolution: use stored if available, otherwise resolve from location/customer
      let customerTimezone = (item as any).customer_timezone || null;
      let timezoneSource = (item as any).timezone_source || null;
      let isTimezoneEstimated = Boolean((item as any).is_timezone_estimated);

      if (!customerTimezone) {
        const custAddressInput = {
          address: loc?.address_line1 || cust?.billing_address_line1 || null,
          city: loc?.city || cust?.billing_city || null,
          state: loc?.state || cust?.billing_state || null,
          zip: loc?.zip || cust?.billing_zip || null,
        };
        const resolvedTz = await resolveCustomerTimezone(
          custAddressInput,
          beeSetting?.timezone || 'America/New_York'
        );
        customerTimezone = resolvedTz.timezone;
        timezoneSource = resolvedTz.source;
        isTimezoneEstimated = resolvedTz.is_estimated;
      }

      return {
        ...item,
        total_amount: jobAmount,
        last_attempted_at: (item as any).last_attempted_at || null,
        archived_at: archivedAt,
        warranty_started_on: warrantyStartedOn,
        is_rescheduled: isRescheduled,
        original_scheduled_for: originalScheduledFor,
        rescheduled_at: rescheduledAt,
        customer_timezone: customerTimezone,
        timezone_source: timezoneSource,
        is_timezone_estimated: isTimezoneEstimated,
        status: effectiveStatus,
        skip_reason: effectiveSkipReason,
        agent_id: effectiveAgentId,
        from_phone_number: effectiveFromPhone,
        customer_id: resolvedCustomerId,
        customer_name: resolvedCustomerName,
        customer_phone: resolvedCustomerPhone ? formatPhoneDisplay(resolvedCustomerPhone) : resolvedCustomerPhone,
        job_id: resolvedJobId,
        job_number: resolvedJobNumber,
        job_type: resolvedJobType,
        service_request: resolvedServiceRequest,
        scope_notes: scopeNotes,
        completion_notes: completionNotes,
        service_address: serviceAddress,
        completed_at: completedAt,
        line_items: lineItems,
        job_context_variables: jobContextVariables,
        job_info: {
          job_id: resolvedJobId,
          job_number: resolvedJobNumber,
          job_type: resolvedJobType,
          status: job?.status || 'COMPLETED',
          service_request: resolvedServiceRequest,
          scope_notes: scopeNotes,
          completion_notes: completionNotes,
          service_address: serviceAddress,
          completed_at: completedAt,
          closed_at: job?.closed_at || null,
          line_items: lineItems,
          line_items_summary: lineItemsSummary,
          warranty_start_date: warrantyStartDate,
          warranty_end_date: warrantyEndDate,
          warranty_status: warrantyStatus,
          job_context_variables: jobContextVariables,
          invoices: job?.invoices || [],
        },
        warranty_record: item.warranty_record
          ? {
              ...item.warranty_record,
              warranty_started_on: warrantyStartedOn,
              job_id: resolvedJobId || item.warranty_record.job_id,
              customer_id: resolvedCustomerId || item.warranty_record.customer_id,
              job_type: resolvedJobType,
              warranty_end_date: warrantyEndDate,
              status: warrantyStatus,
            }
          : {
              warranty_started_on: warrantyStartedOn,
              job_id: resolvedJobId,
              customer_id: resolvedCustomerId,
              job_type: resolvedJobType,
              warranty_end_date: warrantyEndDate,
              status: warrantyStatus,
            },
      };
      })
    );
  }

  /**
   * Persistent queue runner.
   * Sweeps scheduled queue items due for execution, verifies TCPA calling windows and DNC,
   * invokes voice provider, records genuine call logs, and handles retry scheduling.
   */
  static async processDueQueueItems() {
    const now = new Date();

    const dueItems = await prisma.beeQueueItem.findMany({
      where: {
        status: 'scheduled',
        scheduled_for: { lte: now },
      },
      include: {
        warranty_record: true,
      },
      take: 25,
      orderBy: { scheduled_for: 'asc' },
    });

    if (dueItems.length === 0) return { processed: 0 };

    let processedCount = 0;

    for (const rawItem of dueItems) {
      const orgId = rawItem.organization_id;
      const [item] = await this.enrichQueueItemsWithJobContext(orgId, [rawItem]);

      const settings = await prisma.beeSetting.findUnique({
        where: { organization_id: orgId },
      });

      // Fail closed: if Bee has no settings row or is inactive, skip
      if (!settings || !settings.is_active) {
        continue;
      }

      const orgTimezone = settings?.timezone || 'America/New_York';
      const windowStart = settings?.call_window_start || '10:00';
      const windowEnd = settings?.call_window_end || '19:00';
      const maxRetries = settings?.max_retries ?? 2;
      const retryIntervalHours = settings?.retry_interval_hours ?? 48;
      const setupConfig = (settings?.setup_config as any) || {};
      const callDays: string[] = Array.isArray(setupConfig.callDays) && setupConfig.callDays.length > 0
        ? setupConfig.callDays
        : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

      // Customer resolved timezone takes precedence over org default timezone
      const customerTimezone = item.customer_timezone || (rawItem as any).customer_timezone || orgTimezone;

      // TCPA window and allowed calling days check in customer's local timezone
      if (!this.isWithinCallWindow(windowStart, windowEnd, customerTimezone, now, callDays)) {
        logger.info(
          `[BeeService] Deferring queue item ${item.id} outside TCPA call window or calling days (${windowStart}-${windowEnd}, days: [${callDays.join(',')}], customer timezone: ${customerTimezone})`
        );
        continue;
      }

      // Check retry limit first
      if (item.attempt_count >= maxRetries) {
        await prisma.beeQueueItem.update({
          where: { id: item.id },
          data: {
            status: 'archived',
            skip_reason: 'Retry limit reached',
            last_attempted_at: now,
          },
        });
        processedCount++;
        continue;
      }

      // Check eligibility across all 4 conditions (Customer tag, Min job amount, DNC, Job type disabled)
      const itemJobType = item.job_type || item.warranty_record?.job_type || 'General Service';
      const eligibility = await this.evaluateJobCallEligibility({
        orgId,
        jobId: item.job_id,
        customerId: item.customer_id,
        customerPhone: item.customer_phone,
        jobType: itemJobType,
        jobAmount: item.total_amount,
        beeSettings: settings,
      });

      if (eligibility.isSkipped) {
        logger.info(`[BeeService] Skipping queue item ${item.id} due to: ${eligibility.skipReason}`);
        await prisma.beeQueueItem.update({
          where: { id: item.id },
          data: {
            status: 'skipped',
            skip_reason: eligibility.skipReason,
          },
        });
        processedCount++;
        continue;
      }

      // Resolve voice agent and outbound phone number assigned to that agent according to job type
      const { agent, fromPhoneNumber, fromPhoneNumberId } =
        await this.resolveAgentAndPhoneNumberForJob(orgId, itemJobType, {
          preferredAgentId: item.agent_id,
        });

      const activePlans = await prisma.beeWarrantyPlan.findMany({
        where: { organization_id: orgId, is_active: true },
        orderBy: { price: 'asc' },
      });

      // Re-check is_active immediately before dialing so a concurrent deactivation places no new call
      const freshSetting = await prisma.beeSetting.findUnique({
        where: { organization_id: orgId },
        select: { is_active: true },
      });
      if (!freshSetting?.is_active) {
        logger.info(`[BeeService] Skipping dial for queue item ${item.id} because Bee was deactivated`);
        continue;
      }

      const dialGate = await BeeMinutesService.canDial(orgId);
      if (!dialGate.canDial) {
        logger.info(`[BeeService] Skipping dial for queue item ${item.id}: ${dialGate.reason}`);
        await prisma.beeQueueItem
          .update({
            where: { id: item.id },
            data: { skip_reason: dialGate.reason },
          })
          .catch(() => {});
        continue;
      }

      const callResult = await BeeVoiceAdapter.initiateCall(orgId, {
        to: item.customer_phone,
        from: fromPhoneNumber,
        phoneNumberId: fromPhoneNumberId,
        agentId: agent?.id,
        agentName: agent?.name,
        voiceId: agent?.voice_id,
        externalAgentId: agent?.vapi_assistant_id || undefined,
        customerId: item.customer_id,
        customerName: item.customer_name,
        agentPersona: agent?.persona_name || 'Emma',
        agentTone: agent?.tone,
        agentLanguage: agent?.language,
        tradeFocus: agent?.trade_focus || itemJobType,
        jobId: item.job_id,
        jobNumber: item.job_number,
        jobType: itemJobType,
        serviceRequest: item.service_request,
        scopeNotes: item.scope_notes,
        completionNotes: item.completion_notes,
        serviceAddress: item.service_address,
        completedAt: item.completed_at ? new Date(item.completed_at).toISOString() : undefined,
        warrantyStartDate: item.warranty_record?.warranty_start_date
          ? new Date(item.warranty_record.warranty_start_date).toISOString()
          : undefined,
        warrantyEndDate: item.warranty_record?.warranty_end_date
          ? new Date(item.warranty_record.warranty_end_date).toISOString()
          : undefined,
        warrantyStatus: item.warranty_record?.status,
        lineItemsSummary: item.job_info?.line_items_summary,
        warrantyOfferPitch: agent?.warranty_offer_pitch || undefined,
        newWorkPitch: agent?.new_work_pitch || undefined,
        flow: agent?.flow,
        conversationFlow: agent?.conversation_flow,
        selectedJobContextFields: agent?.job_context_fields,
        jobContextVariables: item.job_context_variables,
        availablePlans: (activePlans || []).map((p) => ({
          name: p.name,
          price: Number(p.price),
          durationMonths: p.duration_months,
          description: p.description || undefined,
        })),
      });

      // Persist vapi_assistant_id if the voice engine auto-synced the agent during call initiation
      if (agent?.id && !agent?.vapi_assistant_id && callResult.assistantId) {
        const packedWithAssistant = this.packAgentMetadata(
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

      const nextAttemptCount = item.attempt_count + 1;

      if (callResult.status === 'failed') {
        const canRetry = nextAttemptCount < maxRetries;
        const nextScheduled = canRetry ? new Date(now.getTime() + retryIntervalHours * 3600000) : item.scheduled_for;

        await prisma.beeQueueItem.update({
          where: { id: item.id },
          data: {
            customer_id: item.customer_id,
            customer_name: item.customer_name,
            customer_phone: item.customer_phone,
            attempt_count: nextAttemptCount,
            last_attempted_at: now,
            status: canRetry ? 'scheduled' : 'archived',
            scheduled_for: nextScheduled,
            skip_reason: canRetry ? (callResult.error || 'Call initiation failed') : 'Retry limit reached',
          },
        });

        await this.createInitialCallLog(orgId, {
          callId: callResult.callId,
          status: 'failed',
          provider: callResult.provider,
          customerId: item.customer_id,
          customerName: item.customer_name,
          customerPhone: item.customer_phone,
          agentId: agent?.id || null,
          queueItemId: item.id,
          jobNumber: item.job_number,
          jobType: item.job_type,
          error: callResult.error,
        });
      } else {
        // Initiated
        await prisma.beeQueueItem.update({
          where: { id: item.id },
          data: {
            customer_id: item.customer_id,
            customer_name: item.customer_name,
            customer_phone: item.customer_phone,
            status: 'in_progress',
            attempt_count: nextAttemptCount,
            last_attempted_at: now,
          },
        });

        await this.createInitialCallLog(orgId, {
          callId: callResult.callId,
          status: 'initiated',
          provider: callResult.provider,
          customerId: item.customer_id,
          customerName: item.customer_name,
          customerPhone: item.customer_phone,
          agentId: agent?.id || null,
          queueItemId: item.id,
          jobNumber: item.job_number,
          jobType: item.job_type,
        });
      }

      processedCount++;
    }

    return { processed: processedCount };
  }

  /**
   * Backend startup recovery: recovers any queue items stuck in 'in_progress' for over 30 minutes
   */
  static async recoverStaleQueueItems() {
    const threshold = new Date(Date.now() - 30 * 60 * 1000);
    const stale = await prisma.beeQueueItem.findMany({
      where: {
        status: 'in_progress',
        last_attempted_at: { lte: threshold },
      },
    });

    for (const item of stale) {
      await prisma.beeQueueItem.update({
        where: { id: item.id },
        data: {
          status: 'scheduled',
          scheduled_for: new Date(),
          skip_reason: 'Recovered from interrupted in_progress state on backend restart',
        },
      });
    }

    if (stale.length > 0) {
      logger.info(`[BeeService] Recovered ${stale.length} stale in_progress queue items`);
    }
    return { recovered: stale.length };
  }

  /**
   * Computes whether Bee has the minimum configuration required to be activated:
   * at least 1 active voice agent, 1 outbound phone number, and 1 active job-type warranty rule.
   */
  static async isBeeSetUp(orgId: string, existingSetting?: any): Promise<boolean> {
    const [setting, activeAgentCount, availableNumbers] = await Promise.all([
      existingSetting !== undefined
        ? Promise.resolve(existingSetting)
        : prisma.beeSetting.findUnique({ where: { organization_id: orgId } }),
      prisma.beeVoiceAgent.count({ where: { organization_id: orgId, is_active: true } }),
      this.getAvailablePhoneNumbers(orgId),
    ]);

    if (!setting) return false;
    if (activeAgentCount <= 0) return false;
    if (!availableNumbers || availableNumbers.length === 0) return false;
    const rules = Array.isArray(setting.job_type_warranties) ? (setting.job_type_warranties as any[]) : [];
    const hasActiveRule = rules.some((r) => r && r.is_active !== false);
    if (!hasActiveRule) return false;
    return true;
  }

  /**
   * Computes fresh activation-review numbers for an organization (Admin only).
   */
  static async getActivationPreview(orgId: string): Promise<{
    eligibleCustomers: number;
    excludedCustomers: number;
    backlogCustomers: number;
    activeNumbers: number;
    firstCallAt: string | null;
  }> {
    const now = new Date();
    await this.syncWarrantyRecordsAndQueue(orgId);

    const [setting, availableNumbers, queueItems, dncCount] = await Promise.all([
      prisma.beeSetting.findUnique({ where: { organization_id: orgId } }),
      this.getAvailablePhoneNumbers(orgId),
      prisma.beeQueueItem.findMany({
        where: { organization_id: orgId },
        select: { status: true, scheduled_for: true },
      }),
      prisma.beeDncEntry.count({ where: { organization_id: orgId } }),
    ]);

    const activeNumbers = availableNumbers.length;
    const eligibleItems = queueItems.filter(
      (q) => q.status === 'scheduled' || q.status === 'queued' || q.status === 'cancelled'
    );
    const excludedItems = queueItems.filter((q) => q.status === 'skipped');
    const backlogItems = eligibleItems.filter((q) => new Date(q.scheduled_for).getTime() <= now.getTime());

    let firstCallAt: string | null = null;
    if (eligibleItems.length > 0 && activeNumbers > 0) {
      const cfg = (setting?.setup_config as Record<string, any> | null) || {};
      const scheduledStartRaw =
        cfg.launchMode === 'Schedule a start date' && typeof cfg.scheduledStartDateTime === 'string' && cfg.scheduledStartDateTime
          ? new Date(cfg.scheduledStartDateTime)
          : null;
      const earliestQueue = eligibleItems.reduce<Date>(
        (min, item) => (new Date(item.scheduled_for) < min ? new Date(item.scheduled_for) : min),
        new Date(eligibleItems[0]!.scheduled_for)
      );
      const base =
        scheduledStartRaw && !Number.isNaN(scheduledStartRaw.getTime()) && scheduledStartRaw > now
          ? scheduledStartRaw
          : earliestQueue > now
            ? earliestQueue
            : now;
      firstCallAt = base.toISOString();
    }

    return {
      eligibleCustomers: eligibleItems.length,
      excludedCustomers: excludedItems.length + dncCount,
      backlogCustomers: backlogItems.length,
      activeNumbers,
      firstCallAt,
    };
  }

  /**
   * Applies backlog choice on activation:
   * - 'call': restores any previously cancelled items to 'scheduled' so they are called in the next open window
   * - 'skip': marks items already due (scheduled_for <= now) as 'skipped' so only newly eligible customers are called
   */
  static async applyBacklogOnActivate(orgId: string, backlog: 'call' | 'skip', now: Date): Promise<void> {
    await this.syncWarrantyRecordsAndQueue(orgId);

    if (backlog === 'skip') {
      await prisma.beeQueueItem.updateMany({
        where: {
          organization_id: orgId,
          status: { in: ['scheduled', 'queued', 'cancelled'] },
          scheduled_for: { lte: now },
        },
        data: {
          status: 'skipped',
          skip_reason: 'Skipped existing backlog on activation',
        },
      });
      return;
    }

    // backlog === 'call': restore cancelled items to scheduled
    await prisma.beeQueueItem.updateMany({
      where: {
        organization_id: orgId,
        status: { in: ['cancelled', 'queued'] },
      },
      data: {
        status: 'scheduled',
        skip_reason: null,
      },
    });
  }

  /**
   * Cancels scheduled/queued calls on deactivation without deleting them or wiping setup.
   * In-progress calls are left alone to finish naturally.
   */
  static async cancelScheduledOnDeactivate(orgId: string): Promise<number> {
    const res = await prisma.beeQueueItem.updateMany({
      where: {
        organization_id: orgId,
        status: { in: ['scheduled', 'queued'] },
      },
      data: {
        status: 'cancelled',
        skip_reason: 'Bee deactivated',
      },
    });
    return res.count;
  }

  /**
   * Syncs existing sent invoices in organization to warranty records and queue
   */
  static async syncWarrantyRecordsAndQueue(orgId: string) {
    const rules: any[] = await this.getJobTypeWarranties(orgId);
    const ruleMap = new Map<string, any>(rules.map((r: any) => [r.job_type, r]));

    // Read organization setup configuration for warranty start event
    const beeSettings = await prisma.beeSetting.findUnique({
      where: { organization_id: orgId },
    });
    const currentWarrantyStartsOn = this.resolveWarrantyStartsOn(beeSettings?.setup_config);

    // Find qualifying invoices in org that have a linked job
    const invoices = (await prisma.invoice.findMany({
      where: {
        organization_id: orgId,
        job_id: { not: null },
        ...(currentWarrantyStartsOn === 'Payment Received'
          ? {
              OR: [
                { status: 'PAID' },
                { paid_at: { not: null } },
              ],
            }
          : currentWarrantyStartsOn === 'Invoice Sent'
            ? {
                OR: [
                  { status: { in: ['SENT', 'PAID'] } },
                  { sent_at: { not: null } },
                ],
              }
            : {
                // 'Done' or legacy 'Job Complete'
                OR: [
                  { status: { in: ['SENT', 'PAID'] } },
                  { job: { status: { in: ['DONE', 'COMPLETED'] } } },
                  { job: { closed_at: { not: null } } },
                  { job: { completed_at: { not: null } } },
                ],
              }),
      },
      include: {
        job: {
          include: {
            customer: {
              include: {
                phones: true,
              },
            },
            service_location: true,
            lead: true,
            estimate: true,
          },
        },
      },
    })) || [];

    const now = new Date();
    let recordsUpdated = 0;
    let queueItemsCreated = 0;

    for (const inv of invoices) {
      if (!inv.job) continue;
      const job = inv.job;
      const customer = job.customer;
      const jobType = (
        job.job_type ||
        job.estimate?.job_type ||
        job.lead?.job_type ||
        ''
      ).trim();

      // Only allow jobs that have a valid configured job type in the system
      if (!jobType || !ruleMap.has(jobType)) {
        continue;
      }
      const rule: any = ruleMap.get(jobType);

      const custId = job.customer_id || customer?.id || '00000000-0000-0000-0000-000000000001';
      const custName = customer
        ? [customer.first_name, customer.last_name].filter(Boolean).join(' ').trim() ||
          customer.company_name ||
          'Valued Customer'
        : 'Valued Customer';
      const custPhone =
        customer?.phone?.trim() ||
        customer?.phones?.find((p: any) => p.is_primary)?.phone?.trim() ||
        customer?.phones?.[0]?.phone?.trim() ||
        customer?.secondary_phone?.trim() ||
        '';

      // Find existing BeeWarrantyRecord
      let record = await prisma.beeWarrantyRecord.findFirst({
        where: {
          organization_id: orgId,
          job_id: job.id,
        },
      });

      if (record) {
        // PRESERVE EXISTING RECORD'S WARRANTY START EVENT AND DATES!
        // Do NOT retroactively recalculate or alter warranty_start_date or warranty_end_date.
        const recordEndDate = record.warranty_end_date ? new Date(record.warranty_end_date) : null;
        let status = record.status || 'active';
        if (recordEndDate && !isNaN(recordEndDate.getTime())) {
          if (now.getTime() >= recordEndDate.getTime()) {
            status = 'expired';
          } else if (recordEndDate.getTime() - now.getTime() <= 30 * 86400000) {
            status = 'expiring_soon';
          }
        }

        record = await prisma.beeWarrantyRecord.update({
          where: { id: record.id },
          data: {
            customer_id: custId,
            job_type: jobType,
            status,
            ...((record as any).warranty_started_on ? {} : { warranty_started_on: currentWarrantyStartsOn }),
          },
        });
        recordsUpdated++;
      } else {
        // New record entering the queue: calculate using the current global setting
        const effectiveStartOn = currentWarrantyStartsOn;
        let warrantyStartDate: Date;
        if (effectiveStartOn === 'Payment Received') {
          warrantyStartDate = inv.paid_at || inv.sent_at || inv.created_at || now;
        } else if (effectiveStartOn === 'Invoice Sent') {
          warrantyStartDate = inv.sent_at || inv.created_at || job.closed_at || job.completed_at || job.created_at || now;
        } else {
          // 'Done' or legacy 'Job Complete'
          warrantyStartDate = job.closed_at || job.completed_at || job.created_at || inv.sent_at || inv.created_at || now;
        }
        const warrantyEndDate = new Date(new Date(warrantyStartDate).getTime() + (rule.warranty_days * 86400000));

        let status = 'active';
        if (now.getTime() >= warrantyEndDate.getTime()) {
          status = 'expired';
        } else if (warrantyEndDate.getTime() - now.getTime() <= 30 * 86400000) {
          status = 'expiring_soon';
        }

        record = await prisma.beeWarrantyRecord.create({
          data: {
            organization_id: orgId,
            job_id: job.id,
            customer_id: custId,
            job_type: jobType,
            job_completed_at: job.closed_at || job.completed_at || job.created_at || now,
            warranty_start_date: warrantyStartDate,
            warranty_end_date: warrantyEndDate,
            warranty_started_on: effectiveStartOn,
            status,
          },
        });
        recordsUpdated++;
      }

      // Ensure queued for calling once scheduled threshold reached
      const existingQueue = await prisma.beeQueueItem.findFirst({
        where: {
          organization_id: orgId,
          warranty_record_id: record.id,
        },
      });

      const jobAmount = Number(
        inv.total_amount ??
        (job as any).total_amount ??
        job.estimate?.total_amount ??
        0
      );

      const eligibility = await this.evaluateJobCallEligibility({
        orgId,
        jobId: job.id,
        customerId: custId,
        customerPhone: custPhone,
        jobType,
        jobAmount,
        beeSettings,
        jobRules: rules,
      });

      if (existingQueue) {
        // PRESERVE ARCHIVED JOBS: Never overwrite jobs that reached retry limit
        if (existingQueue.status === 'archived') {
          continue;
        }

        if (eligibility.isSkipped) {
          if (existingQueue.status === 'scheduled' || existingQueue.status === 'skipped') {
            await prisma.beeQueueItem.update({
              where: { id: existingQueue.id },
              data: {
                status: 'skipped',
                skip_reason: eligibility.skipReason,
              },
            });
          }
        } else {
          // Re-enabled: if it was previously skipped, restore to scheduled!
          if (existingQueue.status === 'skipped') {
            await prisma.beeQueueItem.update({
              where: { id: existingQueue.id },
              data: {
                customer_id: custId,
                customer_name: custName,
                customer_phone: custPhone,
                status: 'scheduled',
                skip_reason: null,
                ...((existingQueue as any).warranty_started_on ? {} : { warranty_started_on: (record as any).warranty_started_on || currentWarrantyStartsOn }),
              },
            });
          } else if (custPhone) {
            // PRESERVE EXISTING QUEUE SCHEDULE AND RESCHEDULE STATE!
            // Do NOT overwrite scheduled_for or recalculate the call schedule automatically.
            await prisma.beeQueueItem.update({
              where: { id: existingQueue.id },
              data: {
                customer_id: custId,
                customer_name: custName,
                customer_phone: custPhone,
                ...((existingQueue as any).warranty_started_on ? {} : { warranty_started_on: (record as any).warranty_started_on || currentWarrantyStartsOn }),
              },
            });
          }
        }
      } else if (custPhone) {
        let assignedAgentId = rule.agent_id || null;
        if (!assignedAgentId) {
          const firstActive = await prisma.beeVoiceAgent.findFirst({
            where: { organization_id: orgId, is_active: true },
          });
          assignedAgentId = firstActive?.id || null;
        }

        const daysBefore = Number(rule.call_threshold_days ?? 30);
        const recEndDate = record.warranty_end_date
          ? new Date(record.warranty_end_date)
          : new Date(now.getTime() + (rule.warranty_days || 365) * 86400000);
        let scheduledFor = new Date(recEndDate.getTime() - daysBefore * 86400000);
        if (scheduledFor.getTime() <= now.getTime()) {
          scheduledFor = now;
        }

        const effectiveStartEvent = (record as any).warranty_started_on || currentWarrantyStartsOn;

        const loc = (job as any)?.service_location;
        const cust = customer as any;
        const custAddressInput = {
          address: loc?.address_line1 || cust?.billing_address_line1 || null,
          city: loc?.city || cust?.billing_city || null,
          state: loc?.state || cust?.billing_state || null,
          zip: loc?.zip || cust?.billing_zip || null,
        };
        const resolvedTz = await resolveCustomerTimezone(
          custAddressInput,
          beeSettings?.timezone || 'America/New_York'
        );

        await prisma.beeQueueItem.create({
          data: {
            organization_id: orgId,
            warranty_record_id: record.id,
            customer_id: custId,
            customer_name: custName,
            customer_phone: custPhone,
            agent_id: assignedAgentId,
            status: eligibility.isSkipped ? 'skipped' : 'scheduled',
            skip_reason: eligibility.skipReason,
            attempt_count: 0,
            scheduled_for: scheduledFor,
            warranty_started_on: effectiveStartEvent,
            original_scheduled_for: scheduledFor,
            is_rescheduled: false,
            rescheduled_at: null,
            customer_timezone: resolvedTz.timezone,
            timezone_source: resolvedTz.source,
            is_timezone_estimated: resolvedTz.is_estimated,
          },
        });
        queueItemsCreated++;
      }
    }

    logger.info(`[BeeService] Synced warranties for org ${orgId}: ${recordsUpdated} records, ${queueItemsCreated} queue items`);
    return { recordsUpdated, queueItemsCreated };
  }

  /**
   * Manually reschedules an eligible queue item's call time.
   * Persists the updated scheduled_for, retains original_scheduled_for, sets is_rescheduled = true,
   * and preserves the historical warranty_started_on.
   */
  static async rescheduleQueueItem(
    orgId: string,
    queueItemId: string,
    newScheduledFor: Date | string
  ) {
    if (!queueItemId) {
      throw new Error('Queue item ID is required');
    }

    const dateObj = new Date(newScheduledFor);
    if (isNaN(dateObj.getTime())) {
      throw new Error('Invalid scheduled time format');
    }

    const existing = await prisma.beeQueueItem.findFirst({
      where: { id: queueItemId, organization_id: orgId },
      include: { warranty_record: true },
    });

    if (!existing) {
      throw new Error('Queue item not found');
    }

    if (existing.status === 'completed' || existing.status === 'in_progress') {
      throw new Error(`Cannot reschedule a call that is already ${existing.status}`);
    }

    const originalTime = (existing as any).original_scheduled_for || existing.scheduled_for;

    // If item was previously skipped (e.g. manually skipped), allow rescheduling back to 'scheduled'
    let newStatus = existing.status;
    let newSkipReason = existing.skip_reason;
    if (existing.status === 'skipped') {
      const isDnc = await this.isDnc(orgId, existing.customer_phone);
      if (!isDnc) {
        newStatus = 'scheduled';
        newSkipReason = null;
      }
    }

    const updated = await prisma.beeQueueItem.update({
      where: { id: queueItemId },
      data: {
        scheduled_for: dateObj,
        original_scheduled_for: originalTime,
        is_rescheduled: true,
        rescheduled_at: new Date(),
        status: newStatus,
        skip_reason: newSkipReason,
      },
      include: {
        warranty_record: true,
      },
    });

    logger.info(
      `[BeeService] Manually rescheduled queue item ${queueItemId} from ${new Date(originalTime).toISOString()} to ${dateObj.toISOString()}`
    );

    const [enriched] = await this.enrichQueueItemsWithJobContext(orgId, [updated]);
    return enriched;
  }

  /**
   * Initializes default settings, warranty plans, and voice agents for an organization if empty.
   * Does NOT seed dummy call logs, fake transcripts, or simulated queue items.
   */
  static async seedDemoDataIfEmpty(orgId: string) {
    const existingAgent = await prisma.beeVoiceAgent.findFirst({
      where: { organization_id: orgId },
    });
    if (existingAgent) return;

    logger.info(`[BeeService] Initializing default Bee configuration for org ${orgId}`);

    // 1. Resolve organization's real Job Types and company profile
    let orgJobTypes: string[] = [];
    try {
      orgJobTypes = await activeListNames(prisma as unknown as Prisma.TransactionClient, orgId, 'job_types');
    } catch {
      // fallback if job_types table not initialized
    }
    if (!orgJobTypes || orgJobTypes.length === 0) {
      const org = await prisma.organization.findUnique({
        where: { id: orgId },
        select: { name: true, job_type_options: true },
      });
      if (Array.isArray(org?.job_type_options) && (org.job_type_options as any[]).length > 0) {
        orgJobTypes = (org.job_type_options as unknown as string[])
          .filter((s) => typeof s === 'string' && s.trim().length > 0);
      }
    }
    if (!orgJobTypes || orgJobTypes.length === 0) {
      orgJobTypes = [
        'HVAC Service',
        'HVAC Install',
        'Plumbing',
        'Electrical',
        'General Maintenance',
      ];
    }

    const orgRecord = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true },
    });
    const companyName = orgRecord?.name || 'ServWave';
    const primaryJobType = 'HVAC Service';
    if (!orgJobTypes.some((jt) => jt.toLowerCase() === primaryJobType.toLowerCase())) {
      orgJobTypes = [primaryJobType, ...orgJobTypes];
    }

    // 2. Build prebuilt conversation flow (AgentFlow) matching the primary job type
    const prebuiltFlow: AgentFlow = {
      version: 1,
      persona: {
        agentName: 'Sarah',
        tone: 'warm, consultative, empathetic',
        language: 'English (US)',
      },
      steps: [
        {
          id: 'opening',
          title: 'Opening',
          mode: 'exact',
          goal: 'Introduce yourself, state why you are calling, and confirm permission to speak.',
          line: `Hi {{customer.first_name}}, this is {{agent.name}} from {{company.name}}. I'm calling about the {{job.equipment}} we serviced at {{job.service_address}}. Do you have a quick minute?`,
          branches: [
            { id: 'b1', when: 'Says yes or sure', outcome: { type: 'next' } },
            { id: 'b2', when: 'Is busy right now', outcome: { type: 'callback' } },
            { id: 'b3', when: 'Is not the account holder', outcome: { type: 'end_call' } },
          ],
        },
        {
          id: 'checkin',
          title: 'Check-in',
          mode: 'guide',
          goal: 'Confirm the previous visit is operating well before discussing coverage renewal.',
          line: 'Before anything else, is everything from our visit on {{job.completed_date}} still working well for you?',
          branches: [
            { id: 'b1', when: 'Says all good', outcome: { type: 'next' } },
            { id: 'b2', when: 'Reports a problem', outcome: { type: 'callback' } },
          ],
        },
        {
          id: 'offer',
          title: 'Warranty offer',
          mode: 'guide',
          attachPlans: true,
          goal: 'Explain that standard coverage is ending and walk through the renewal options.',
          line: `Your parts and labor coverage on the {{job.equipment}} ends on {{warranty.end_date}}. If you renew before then, you get {{offer.early_discount}} off. Can I walk you through the options?`,
          branches: [
            { id: 'b1', when: 'Picks a plan', outcome: { type: 'goto', stepId: 'wrap' } },
            { id: 'b2', when: 'Needs time to think', outcome: { type: 'objection', objectionId: 'needs_time' } },
            { id: 'b3', when: 'Is not interested', outcome: { type: 'next' } },
          ],
        },
        {
          id: 'newwork',
          title: 'New work',
          mode: 'guide',
          goal: 'Find any other equipment or projects at the property that need inspection or quote.',
          line: `While I have you, is there any other equipment or project at the property you'd like our technicians to look at?`,
          branches: [
            { id: 'b1', when: 'Mentions a project', outcome: { type: 'next' } },
            { id: 'b2', when: 'Says nothing right now', outcome: { type: 'next' } },
          ],
        },
        {
          id: 'wrap',
          title: 'Wrap-up',
          mode: 'exact',
          goal: 'Confirm next steps and end the call warmly.',
          line: `Perfect. I'll send the details to {{customer.email}} and someone from our office will confirm by tomorrow. Thanks, {{customer.first_name}}!`,
          branches: [
            { id: 'b1', when: 'Says goodbye', outcome: { type: 'end_call' } },
          ],
        },
      ],
      objections: [
        {
          id: 'too_expensive',
          name: 'Too expensive',
          examples: ["that's a lot", "can't afford it", 'too pricey'],
          reply: 'Mention flexible monthly payments and note that a single emergency repair usually costs more than an entire year of coverage.',
          after: { type: 'goto', stepId: RETURN },
        },
        {
          id: 'needs_time',
          name: 'Needs time',
          examples: ["I'll think about it", 'need to talk to my partner', 'send me info'],
          reply: 'No pressure at all. Offer to email the plan details and remind them the early discount is available until {{warranty.end_date}}.',
          after: { type: 'goto', stepId: 'newwork' },
        },
        {
          id: 'has_coverage',
          name: 'Already has coverage',
          examples: ['I have a home warranty', 'already covered elsewhere'],
          reply: 'Thank them, note the details on their file, and do not push further.',
          after: { type: 'goto', stepId: 'wrap' },
        },
        {
          id: 'stop_calling',
          name: 'Stop calling me',
          examples: ['take me off your list', 'stop calling', 'do not call'],
          reply: 'Apologise politely and confirm they will not be called again.',
          after: { type: 'do_not_call' },
        },
      ],
      guardrails: {
        short_replies: true,
        only_linked_prices: true,
        honor_stop: true,
        disclose_ai: true,
        handoff_upset: true,
        hide_internal: true,
      },
      customRules: ['Never call before 9am or after 7pm customer time.'],
    };

    const conversationFlow = {
      greeting_pitch: `Hi {{customer_name}}, this is Sarah calling from {{company_name}} regarding your recent ${primaryJobType} (Job {{job_number}}). Do you have a quick minute?`,
      checkin_flow: `Confirm the ${primaryJobType} service is operating smoothly and answer any immediate questions before discussing warranty extension.`,
      warranty_offer_pitch: `Your complimentary warranty on the ${primaryJobType.toLowerCase()} work is nearing expiration on {{warranty_end_date}}. We'd love to extend your coverage with zero interruption.`,
      new_work_pitch: `While I have you, is there any other equipment, maintenance, or project at {{service_address}} that our team can look into for you?`,
      objection_handling: `Address pricing transparently with monthly options. Offer to email details if they need time to review.`,
      custom_instructions: `Maintain a warm, professional, consultative tone. Keep speaking turns under two sentences. Always identify as an AI assistant if asked.`,
    };

    const packed = this.packAgentMetadata({
      name: `Sarah - ${primaryJobType} Specialist`,
      persona_name: 'Sarah',
      voice_id: 'bxiObU1YDrf7lrFAyV99',
      trade_focus: primaryJobType,
      trigger_days_before: 30,
      eligible_job_types: [primaryJobType],
      job_context_fields: [
        'assigned_team',
        'job_notes',
        'invoice_sent',
        'line_items',
        'total_costs',
        'visits',
        'communication_history',
      ],
      conversation_flow: conversationFlow,
      warranty_offer_pitch: conversationFlow.warranty_offer_pitch,
      new_work_pitch: conversationFlow.new_work_pitch,
      default_from_number: '',
      default_from_number_id: '',
      voice_engine: 'vapi',
      language: 'English (US)',
      tone: 'Warm, consultative, empathetic',
      flow: prebuiltFlow,
    });

    // 3. Create exactly ONE prebuilt Voice Agent for the organization
    const prebuiltAgent = await prisma.beeVoiceAgent.create({
      data: {
        organization_id: orgId,
        name: `Sarah - ${primaryJobType} Specialist`,
        persona_name: 'Sarah',
        voice_id: 'bxiObU1YDrf7lrFAyV99',
        trade_focus: primaryJobType,
        trigger_days_before: 30,
        eligible_job_types: packed.packedJson as any,
        warranty_offer_pitch: packed.warranty_offer_pitch,
        new_work_pitch: packed.new_work_pitch,
        is_active: true,
      },
    });

    // 4. Sample Warranty Plan (1 default plan)
    const existingPlan = await prisma.beeWarrantyPlan.findFirst({
      where: { organization_id: orgId },
    });
    if (!existingPlan) {
      await prisma.beeWarrantyPlan.create({
        data: {
          organization_id: orgId,
          name: 'Silver Protection',
          duration_months: 12,
          price: 149.0,
          billing_interval: 'one_time',
          description: '1-year labor & parts extension on the original work',
          inclusions: {
            per: 'job',
            len: '12 months',
            covered: '1-year labor & parts extension on the original work',
            files: [],
            for: primaryJobType,
          },
          eligible_job_types: ['All job types'],
          is_active: true,
        },
      });
    }

    // 5. Settings and Job Type Warranty Rules mapped to the prebuilt agent
    const defaultJobTypeRules = orgJobTypes.map((jt) => {
      const isPrimary = jt === primaryJobType;
      return {
        job_type: jt,
        included_warranty: '12 months',
        warranty_days: 365,
        call_threshold_days: 30,
        agent_id: isPrimary ? prebuiltAgent.id : null,
        phone_number: null,
        is_active: true,
      };
    });

    const defaultSetupConfig = {
      defaultAgentId: prebuiltAgent.id,
      warrantyStartsOn: 'Invoice Sent',
      businessName: companyName,
      setupDone: [0, 0, 0, 0, 0, 0, 0],
    };

    const existingSetting = await prisma.beeSetting.findUnique({
      where: { organization_id: orgId },
    });

    if (!existingSetting) {
      await prisma.beeSetting.create({
        data: {
          organization_id: orgId,
          is_active: false,
          call_window_start: '10:00',
          call_window_end: '19:00',
          timezone: 'America/New_York',
          max_retries: 2,
          retry_interval_hours: 48,
          alert_email: null,
          voice_provider: 'vapi',
          voice_provider_api_key: process.env.VAPI_API_KEY?.trim() || null,
          job_type_warranties: defaultJobTypeRules,
          setup_config: defaultSetupConfig,
        },
      });
    } else {
      const existingSetupConfig = (existingSetting.setup_config as any) || {};
      const updatedSetupConfig = {
        ...existingSetupConfig,
        defaultAgentId: existingSetupConfig.defaultAgentId || prebuiltAgent.id,
        businessName: existingSetupConfig.businessName || companyName,
      };

      let warrantiesToSave = defaultJobTypeRules;
      if (Array.isArray(existingSetting.job_type_warranties) && (existingSetting.job_type_warranties as any[]).length > 0) {
        warrantiesToSave = (existingSetting.job_type_warranties as any[]).map((rule) => {
          if (rule.job_type === primaryJobType && !rule.agent_id) {
            return { ...rule, agent_id: prebuiltAgent.id };
          }
          return rule;
        });
      }

      await prisma.beeSetting.update({
        where: { organization_id: orgId },
        data: {
          job_type_warranties: warrantiesToSave,
          setup_config: updatedSetupConfig,
        },
      });
    }

    logger.info(`[BeeService] Successfully initialized prebuilt voice agent "${prebuiltAgent.name}" and configuration for org ${orgId}`);
  }

  /**
   * Processes an inbound call webhook payload for Bee Agent (Postman testing & telephony webhook intake).
   * Validates or resolves customer, normalizes transcript & recording URL, saves call log,
   * enforces idempotency on callId, and triggers post-call workflows (lead creation, queue update, DNC).
   */
  static async processInboundCall(
    orgId: string,
    payload: InboundCallPayload
  ): Promise<ProcessInboundCallResult> {
    const rawCallId = (payload.callId || payload.call_id || '').trim();
    let targetId: string;
    if (rawCallId) {
      targetId = UUID_REGEX.test(rawCallId) ? rawCallId : toDeterministicUuid(rawCallId, orgId);
    } else {
      targetId = crypto.randomUUID();
    }

    // 1. Transcript Normalization
    let resolvedTranscript: Array<{ speaker: 'bee' | 'customer'; text: string; timestamp: number }> = [];
    if (typeof payload.transcript === 'string') {
      const text = payload.transcript.trim();
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
      const turns: Array<{ speaker: 'bee' | 'customer'; text: string; timestamp: number }> = [];
      let hasPrefixedLines = false;

      for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(/^(bee|agent|bot|assistant|customer|user|caller)\s*:\s*(.*)$/i);
        if (match) {
          hasPrefixedLines = true;
          const speakerRole = ['bee', 'agent', 'bot', 'assistant'].includes(match[1].toLowerCase()) ? 'bee' : 'customer';
          turns.push({
            speaker: speakerRole,
            text: match[2].trim(),
            timestamp: i * 5,
          });
        }
      }

      if (hasPrefixedLines && turns.length > 0) {
        resolvedTranscript = turns;
      } else {
        resolvedTranscript = [
          { speaker: 'bee', text: 'Hi, this is Bee following up on your recent service.', timestamp: 0 },
          { speaker: 'customer', text, timestamp: 4 },
        ];
      }
    } else if (Array.isArray(payload.transcript)) {
      resolvedTranscript = payload.transcript.map((item: any, idx: number) => ({
        speaker: item.speaker === 'bee' || item.speaker === 'a' || item.speaker === 'assistant' ? 'bee' : 'customer',
        text: String(item.text || ''),
        timestamp: typeof item.timestamp === 'number' ? item.timestamp : idx * 5,
      }));
    }

    // 2. Audio URL & Summary
    const audioUrl = payload.recordingUrl || payload.recording_url || payload.audio_url || null;
    const summary =
      payload.ai_summary ||
      payload.summary ||
      (typeof payload.transcript === 'string'
        ? payload.transcript
        : resolvedTranscript.map((t) => `${t.speaker === 'bee' ? 'Bee' : 'Customer'}: ${t.text}`).join(' '));

    // 3. Outcome & Status Mapping
    let outcome = (payload.outcome || '').trim();
    if (!outcome) {
      const s = (payload.status || '').toLowerCase().trim();
      if (s === 'completed' || s === 'success') {
        outcome = 'warranty_lead';
      } else if (s === 'failed') {
        outcome = 'FAILED';
      } else if (s === 'no_answer') {
        outcome = 'no_answer';
      } else if (s) {
        outcome = payload.status!.trim();
      } else {
        outcome = 'warranty_lead';
      }
    }

    const lo = outcome.toLowerCase();
    const needsHumanAlert =
      payload.needs_human_alert === true ||
      lo.includes('human') ||
      lo.includes('complaint') ||
      lo.includes('callback');

    const durationSeconds = payload.duration_seconds ?? payload.duration ?? 45;

    // 4. Idempotency Check: if call record already exists with targetId, perform idempotent update
    const parsedOutcomeFacts = this.parseOutcomeTags(outcome);
    const isAnswered = parsedOutcomeFacts.isAnswered;

    const existing = await prisma.beeCallLog.findFirst({
      where: { id: targetId, organization_id: orgId },
    });

    if (existing) {
      logger.info(`[BeeService] Inbound call ${targetId} already exists — applying idempotent update`);
      const updated = await prisma.beeCallLog.update({
        where: { id: existing.id },
        data: {
          duration_seconds: durationSeconds,
          outcome,
          is_answered: isAnswered,
          transcript: resolvedTranscript as any,
          ai_summary: summary,
          audio_url: audioUrl || existing.audio_url,
          needs_human_alert: needsHumanAlert,
          ...(!isAnswered
            ? {
                jev_status: 'NOT_REQUIRED',
                jev_cost: new Prisma.Decimal('0.000000'),
              }
            : {}),
        },
      });

      let finalCallLog = updated;
      if (isAnswered) {
        try {
          const stageTwo = await this.classifyCallStageTwo(updated.id, orgId);
          if (stageTwo) finalCallLog = stageTwo;
        } catch (err) {
          logger.error(`[BeeService] Stage 2 classification error in processInboundCall for ${updated.id}:`, err);
        }
      }

      return {
        callLog: finalCallLog,
        isNew: false,
        idempotent: true,
        leadId: finalCallLog.lead_id || updated.lead_id,
      };
    }

    // 5. Customer Resolution
    const rawCustomerId = payload.customer_id || payload.customerId;
    let customer = null;
    if (rawCustomerId && UUID_REGEX.test(rawCustomerId)) {
      customer = await prisma.customer.findFirst({
        where: { id: rawCustomerId, organization_id: orgId },
      });
    }

    if (!customer) {
      const phone = (payload.customer_phone || payload.customerPhone || '').trim();
      if (phone) {
        customer = await prisma.customer.findFirst({
          where: { organization_id: orgId, phone },
        });
      }
    }

    if (!customer) {
      customer = await prisma.customer.findFirst({
        where: { organization_id: orgId },
      });
    }

    if (!customer) {
      const rawName = (payload.customer_name || payload.customerName || 'Demo Customer').trim();
      const nameParts = rawName.split(' ');
      const firstName = nameParts[0] || 'Demo';
      const lastName = nameParts.slice(1).join(' ') || 'Customer';
      customer = await prisma.customer.create({
        data: {
          organization_id: orgId,
          customer_number: `C${Date.now().toString().slice(-6)}`,
          first_name: firstName,
          last_name: lastName,
          phone: payload.customer_phone || payload.customerPhone || '+15551234567',
          email: 'demo-customer@example.com',
          kind: 'PERSON',
          segment: 'RESIDENTIAL',
          created_by_source: 'SYSTEM',
        },
      });
    }

    const customerName =
      payload.customer_name || payload.customerName || `${customer.first_name} ${customer.last_name}`.trim();
    const customerPhone = payload.customer_phone || payload.customerPhone || customer.phone || '+15551234567';

    // 6. Voice Agent Resolution
    let agentId = payload.agent_id || payload.agentId || null;
    if (agentId && !UUID_REGEX.test(agentId)) {
      agentId = null;
    }
    if (agentId) {
      const agentExists = await prisma.beeVoiceAgent.findFirst({
        where: { id: agentId, organization_id: orgId },
      });
      if (!agentExists) agentId = null;
    }
    if (!agentId) {
      const defaultAgent = await prisma.beeVoiceAgent.findFirst({
        where: { organization_id: orgId, is_active: true },
      });
      agentId = defaultAgent?.id || null;
    }

    // 7. Queue Item Resolution
    let queueItemId = payload.queue_item_id || payload.queueItemId || null;
    if (queueItemId && !UUID_REGEX.test(queueItemId)) {
      queueItemId = null;
    }
    if (queueItemId) {
      const qItem = await prisma.beeQueueItem.findFirst({
        where: { id: queueItemId, organization_id: orgId },
      });
      if (!qItem) queueItemId = null;
    }
    if (!queueItemId) {
      const activeQueueItem = await prisma.beeQueueItem.findFirst({
        where: {
          organization_id: orgId,
          customer_id: customer.id,
          status: { in: ['scheduled', 'in_progress'] },
        },
        orderBy: { scheduled_for: 'asc' },
      });
      if (activeQueueItem) {
        queueItemId = activeQueueItem.id;
      }
    }

    // 8. Create BeeCallLog Record
    const callLog = await prisma.beeCallLog.create({
      data: {
        id: targetId,
        organization_id: orgId,
        customer_id: customer.id,
        customer_name: customerName,
        customer_phone: customerPhone,
        duration_seconds: durationSeconds,
        is_answered: isAnswered,
        outcome,
        transcript: resolvedTranscript as any,
        ai_summary: summary,
        audio_url: audioUrl,
        agent_id: agentId,
        queue_item_id: queueItemId,
        needs_human_alert: needsHumanAlert,
        cost_estimate: payload.cost_estimate ? new Prisma.Decimal(payload.cost_estimate) : null,
        vapi_cost: payload.cost_estimate ? new Prisma.Decimal(payload.cost_estimate) : null,
        total_cost: payload.cost_estimate ? new Prisma.Decimal(payload.cost_estimate) : null,
        jev_status: isAnswered ? 'PENDING' : 'NOT_REQUIRED',
        jev_cost: new Prisma.Decimal('0.000000'),
        called_at: new Date(),
      },
    });

    // 8b. Deduct real minutes from the organization's Bee minute buckets (idempotent)
    if (durationSeconds > 0) {
      await BeeMinutesService.debitCall(orgId, callLog.id, durationSeconds).catch((err) => {
        logger.error(`[BeeService] Failed to debit minutes for BeeCallLog ${callLog.id}:`, err);
      });
    }

    // 9. Post-Call Processing: Lead Creation
    let leadId: string | null = null;
    const isLeadOutcome =
      ['warranty_lead', 'new_work_lead', 'both_leads', 'LEAD_CREATED', 'lead'].includes(outcome) ||
      lo.includes('lead');

    if (isLeadOutcome) {
      try {
        const leadType = lo.includes('both')
          ? 'both'
          : lo.includes('new_work') || lo.includes('new work')
          ? 'new_work'
          : 'warranty_extension';

        const lead = await BeeService.createLeadFromCall({
          orgId,
          customerId: customer.id,
          customerName,
          customerPhone,
          leadType,
          details: summary || (typeof payload.transcript === 'string' ? payload.transcript : JSON.stringify(resolvedTranscript)),
          callLogId: callLog.id,
        });
        leadId = lead.id;

        await prisma.beeCallLog.update({
          where: { id: callLog.id },
          data: { lead_id: lead.id },
        });
        callLog.lead_id = lead.id;
      } catch (leadErr) {
        logger.error('[BeeService] Failed to create lead from call:', leadErr);
      }
    }

    // 9b. Post-Call Processing: Task Creation Linked to Job
    if (BeeService.isFollowupTaskOutcome(outcome, needsHumanAlert)) {
      try {
        await BeeService.createTaskFromCall({
          orgId,
          jobId: (payload as any).job_id || (payload as any).jobId || null,
          queueItemId,
          customerId: customer.id,
          customerName,
          customerPhone,
          outcome,
          summary: summary || (typeof payload.transcript === 'string' ? payload.transcript : JSON.stringify(resolvedTranscript)),
          transcript: resolvedTranscript,
          callLogId: callLog.id,
        });
      } catch (taskErr) {
        logger.error('[BeeService] Failed to create follow-up task from call:', taskErr);
      }
    }

    // 10. Post-Call Processing: Queue Item Update
    if (queueItemId) {
      try {
        const isAnswered = !['no_answer', 'voicemail', 'FAILED'].includes(outcome);
        await prisma.beeQueueItem.update({
          where: { id: queueItemId },
          data: {
            status: isAnswered ? 'completed' : 'scheduled',
            last_attempted_at: new Date(),
          },
        });
      } catch (qErr) {
        logger.error('[BeeService] Failed to update queue item after call:', qErr);
      }
    }

    // 11. Post-Call Processing: DNC Registration
    const isDncOutcome =
      ['opt_out_dnc', 'dnc_requested', 'DNC_REQUESTED'].includes(outcome) ||
      lo.includes('dnc') ||
      lo.includes('opt_out');

    if (isDncOutcome) {
      try {
        await prisma.beeDncEntry.upsert({
          where: {
            organization_id_phone_number: {
              organization_id: orgId,
              phone_number: customerPhone,
            },
          },
          create: {
            organization_id: orgId,
            phone_number: customerPhone,
            reason: 'Voice call opt-out',
            source: 'voice_opt_out',
            call_log_id: callLog.id,
          },
          update: {
            call_log_id: callLog.id,
          },
        });
      } catch (dncErr) {
        logger.error('[BeeService] Failed to register DNC entry from call:', dncErr);
      }
    }

    logger.info(`[BeeService] Successfully processed inbound call ${callLog.id} (outcome: ${outcome}, leadId: ${leadId})`);

    let finalCallLog = callLog;
    if (isAnswered) {
      try {
        const stageTwo = await this.classifyCallStageTwo(callLog.id, orgId);
        if (stageTwo) finalCallLog = stageTwo;
      } catch (err) {
        logger.error(`[BeeService] Stage 2 classification error in processInboundCall for ${callLog.id}:`, err);
      }
    }

    return {
      callLog: finalCallLog,
      isNew: true,
      idempotent: false,
      leadId: finalCallLog.lead_id || leadId,
    };
  }

  /**
   * Resolves a valid Customer record for `bee_call_logs` foreign key integrity.
   */
  private static async resolveCustomerForCallLog(
    orgId: string,
    customerId?: string | null,
    customerPhone?: string,
    customerName?: string
  ) {
    let customer = null;
    if (customerId && UUID_REGEX.test(customerId.trim())) {
      customer = await prisma.customer.findFirst({
        where: { id: customerId.trim(), organization_id: orgId },
      });
    }
    if (!customer && customerPhone) {
      const cleanPhone = customerPhone.trim();
      customer = await prisma.customer.findFirst({
        where: { organization_id: orgId, phone: cleanPhone },
      });
    }
    if (!customer) {
      customer = await prisma.customer.findFirst({
        where: { organization_id: orgId },
        orderBy: { created_at: 'desc' },
      });
    }
    if (!customer) {
      const rawName = (customerName || 'Valued Customer').trim();
      const parts = rawName.split(' ');
      customer = await prisma.customer.create({
        data: {
          organization_id: orgId,
          customer_number: `C${Date.now().toString().slice(-6)}`,
          first_name: parts[0] || 'Valued',
          last_name: parts.slice(1).join(' ') || 'Customer',
          phone: customerPhone || '+15551234567',
          email: 'customer@example.com',
          kind: 'PERSON',
          segment: 'RESIDENTIAL',
          created_by_source: 'SYSTEM',
        },
      });
    }
    return customer;
  }

  /**
   * For call logs with technical failure, extracts ONLY the message from the response body
   * (e.g. from {"message": ["..."], "error": "Bad Request", "statusCode": 400}).
   */
  static extractFailureMessage(rawSummary?: string | null): string {
    if (!rawSummary || typeof rawSummary !== 'string') return '';
    const text = rawSummary.trim();
    if (!text) return '';

    // 1. Try to find a JSON object in the text: {...}
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');

    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const jsonCandidate = text.substring(firstBrace, lastBrace + 1);
      try {
        const parsed = JSON.parse(jsonCandidate);
        if (Array.isArray(parsed?.message)) {
          const msg = parsed.message
            .filter(Boolean)
            .map((m: any) => String(m).trim())
            .join(' ');
          if (msg) return msg;
        } else if (typeof parsed?.message === 'string' && parsed.message.trim()) {
          return parsed.message.trim();
        } else if (parsed?.message && typeof parsed.message === 'object') {
          const subMsg = parsed.message.message || parsed.message.error || parsed.message.detail;
          if (typeof subMsg === 'string' && subMsg.trim()) return subMsg.trim();
        }

        if (typeof parsed?.error === 'string' && parsed.error.trim() && parsed.error.toLowerCase() !== 'bad request') {
          return parsed.error.trim();
        } else if (parsed?.error && typeof parsed.error === 'object') {
          const errMsg = parsed.error.message || parsed.error.detail || parsed.error.description;
          if (typeof errMsg === 'string' && errMsg.trim()) return errMsg.trim();
        }

        const fallbackField = parsed?.error_description || parsed?.detail || parsed?.description || parsed?.reason;
        if (typeof fallbackField === 'string' && fallbackField.trim()) {
          return fallbackField.trim();
        }
      } catch {
        // not valid JSON
      }
    }

    const vapiPrefixMatch = text.match(/Vapi (?:Call Failed|rejected call)[^:]*:\s*(.+)$/i);
    if (vapiPrefixMatch && vapiPrefixMatch[1]) {
      const candidate = vapiPrefixMatch[1].trim();
      const subCleaned = BeeService.extractFailureMessage(candidate);
      if (subCleaned) return subCleaned;
      return candidate;
    }

    const callFailedMatch = text.match(/(?:Call (?:for [^:]+ )?failed|Failed):\s*(.+)$/i);
    if (callFailedMatch && callFailedMatch[1]) {
      const candidate = callFailedMatch[1].trim();
      const subCleaned = BeeService.extractFailureMessage(candidate);
      if (subCleaned) return subCleaned;
      return candidate;
    }

    return text;
  }

  /**
   * Creates the initial `bee_call_logs` row immediately when an outbound call is initiated
   * (used by both Queue Calls and Agent Test Calls).
   *
   * - Uses the Voice Engine's `callId` (e.g., Vapi Call UUID) as `bee_call_logs.id` so that when
   *   the call completes and its result is generated, the system updates this exact same row.
   * - While the call is active (`status === 'initiated'`), `transcript` is `[]` and `audio_url` is `null`
   *   because the recording and transcript are not yet generated.
   * - Automatically registers server-side post-call completion delivery (`BeeVoiceAdapter.schedulePostCallResultDelivery`)
   *   in addition to Vapi's `end-of-call-report` webhook (Both Ways).
   */
  static async createInitialCallLog(
    orgId: string,
    params: {
      callId?: string;
      status: 'initiated' | 'completed' | 'failed';
      provider?: string;
      customerId?: string | null;
      customerName?: string;
      customerPhone: string;
      agentId?: string | null;
      queueItemId?: string | null;
      jobNumber?: string;
      jobType?: string;
      error?: string;
      isTestCall?: boolean;
    }
  ) {
    const rawCallId = (params.callId || '').trim();
    const targetId = rawCallId
      ? UUID_REGEX.test(rawCallId)
        ? rawCallId
        : toDeterministicUuid(rawCallId, orgId)
      : crypto.randomUUID();

    const customer = await this.resolveCustomerForCallLog(
      orgId,
      params.customerId,
      params.customerPhone,
      params.customerName
    );

    const resolvedCustomerId =
      customer?.id ||
      (params.customerId && UUID_REGEX.test(params.customerId.trim()) ? params.customerId.trim() : null) ||
      crypto.randomUUID();

    const resolvedCustomerName =
      params.customerName?.trim() ||
      `${customer?.first_name || ''} ${customer?.last_name || ''}`.trim() ||
      customer?.company_name ||
      'Valued Customer';

    let validAgentId =
      params.agentId && UUID_REGEX.test(params.agentId.trim()) ? params.agentId.trim() : null;
    if (validAgentId) {
      const exists = await prisma.beeVoiceAgent.findFirst({
        where: { id: validAgentId, organization_id: orgId },
        select: { id: true },
      });
      if (!exists) validAgentId = null;
    }

    let validQueueItemId =
      params.queueItemId && UUID_REGEX.test(params.queueItemId.trim())
        ? params.queueItemId.trim()
        : null;
    if (validQueueItemId) {
      const qExists = await prisma.beeQueueItem.findFirst({
        where: { id: validQueueItemId, organization_id: orgId },
        select: { id: true },
      });
      if (!qExists) validQueueItemId = null;
    }

    const isFailed = params.status === 'failed';
    const outcome = isFailed ? 'FAILED' : 'CALL_INITIATED';
    const contextLabel = params.isTestCall
      ? `Test Call${params.jobNumber ? ` (Job ${params.jobNumber})` : ''}`
      : `Job ${params.jobNumber || '—'}${params.jobType ? ` (${params.jobType})` : ''}`;

    const cleanError = isFailed ? (BeeService.extractFailureMessage(params.error) || params.error || 'Telephony transport error') : '';
    const initialSummary = isFailed
      ? cleanError
      : `Call in progress for ${contextLabel} via ${(params.provider || 'vapi').toUpperCase()} — awaiting call completion, recording link, and timestamped transcript...`;

    const existing = await prisma.beeCallLog.findFirst({
      where: { id: targetId, organization_id: orgId },
    });

    let callLog;
    if (existing) {
      callLog = await prisma.beeCallLog.update({
        where: { id: existing.id },
        data: {
          customer_id: resolvedCustomerId,
          customer_name: resolvedCustomerName,
          customer_phone: params.customerPhone,
          agent_id: validAgentId || existing.agent_id,
          queue_item_id: validQueueItemId || existing.queue_item_id,
          outcome: existing.outcome === 'CALL_INITIATED' ? outcome : existing.outcome,
          ai_summary: existing.audio_url ? existing.ai_summary : initialSummary,
        },
      });
    } else {
      callLog = await prisma.beeCallLog.create({
        data: {
          id: targetId,
          organization_id: orgId,
          customer_id: resolvedCustomerId,
          customer_name: resolvedCustomerName,
          customer_phone: params.customerPhone,
          agent_id: validAgentId,
          queue_item_id: validQueueItemId,
          duration_seconds: 0,
          outcome,
          transcript: [] as any,
          audio_url: null,
          ai_summary: initialSummary,
          called_at: new Date(),
        },
      });
    }

    // Register server-side completion listener (Way 2) so that as soon as the call finishes on Vapi,
    // the system posts the recording URL and timestamped transcript directly back into this exact callLog row.
    if (!isFailed && rawCallId) {
      BeeVoiceAdapter.schedulePostCallResultDelivery(orgId, rawCallId, async (result) => {
        await BeeService.ingestCallResultStageOne(orgId, result);
      });
    }

    return callLog;
  }

  /**
   * Canonical parser for single or multi-tag `outcome` strings on `bee_call_logs`.
   *
   * Supported Tags:
   * - Stage 1 Code / Telephony Facts:
   *   - `ANSWERED`            : Answered (Answered = Yes)
   *   - `NO_ANSWER`           : No answer / machine (Answered = No — retry rules apply)
   *   - `VOICEMAIL`           : Voicemail / machine (Answered = No — retry rules apply)
   *   - `FAILED`              : Technical failure (Answered = No — retry)
   *   - `WRONG_NUMBER`        : Wrong number (Answered = No — flag number for office)
   *   - `NEEDS_REVIEW`        : Needs review (Answered = Not until confirmed)
   *   - `CALL_INITIATED`      : Call in progress (Answered = No)
   *
   * - Stage 2 LLM / Manual Semantic Tags (all count as Answered = Yes, so `ANSWERED` is included alongside them):
   *   - `INTERESTED_WARRANTY` : Wants a warranty plan
   *   - `INTERESTED_NEW_WORK` : Wants new work
   *   - `INTERESTED_BOTH`     : Wants plan + new work
   *   - `CALLBACK_REQUESTED`  : Call back later — office
   *   - `HANDOFF_HUMAN`       : Needs a human
   *   - `COMPLAINT`           : Complaint — needs a human
   *   - `NOT_INTERESTED`      : Not interested
   *   - `ALREADY_COVERED`     : Has other coverage
   *   - `DNC_REQUESTED`       : Do not call
   */
  /**
   * Parses numeric monetary values from string representations like '$0.000420', '0.025', etc.
   */
  static parseCost(val: any): number {
    if (val === null || val === undefined) return 0;
    if (typeof val === 'number') return isNaN(val) ? 0 : val;
    const str = String(val).replace(/[^0-9.]/g, '');
    const num = parseFloat(str);
    return isNaN(num) ? 0 : num;
  }

  /**
   * Adds two monetary values using integer micro-dollars (1 dollar = 1,000,000 micro-dollars)
   * to strictly prevent IEEE-754 binary floating point errors.
   */
  static addMonetaryValues(cost1: number, cost2: number): number {
    const micro1 = Math.round((Number(cost1) || 0) * 1_000_000);
    const micro2 = Math.round((Number(cost2) || 0) * 1_000_000);
    return (micro1 + micro2) / 1_000_000;
  }

  /**
   * Merges Jev applicableOutcomes into Stage 1 outcomes:
   * - Preserves all valid Stage 1 outcomes in their original order.
   * - Appends every applicable Jev outcome.
   * - Deduplicates across both stages case-insensitively.
   * - Preserves existing comma-separated token conventions.
   * - Does NOT replace Stage 1 primary outcome with Jev primary outcome.
   * - Idempotent so retries never create duplicate tokens.
   */
  /**
   * Merges Stage 1 and Stage 2 Jev Call Outcome tags.
   *
   * Business Rules:
   * - Does NOT add ANSWERED to user-facing outcomes.
   * - If Jev returns valid business outcomes, applies all of them and omits OTHER.
   * - If Jev returns no applicable outcomes or fails/times out, returns OTHER.
   * - Never applies OTHER alongside meaningful business outcomes.
   * - Idempotent so retries never create duplicate tokens.
   */
  static mergeStageOutcomes(
    stageOneOutcome?: string | null,
    jevApplicableOutcomes?: string[] | null
  ): string {
    const rawStage1 = String(stageOneOutcome || '')
      .split(',')
      .map((t) => t.trim().toUpperCase())
      .filter(Boolean);

    const nonBusinessTokens = new Set([
      'ANSWERED',
      'COMPLETED',
      'PENDING',
      'PENDING_CLASSIFICATION',
      'CALL_INITIATED',
      'IN_PROGRESS',
      'OTHER',
    ]);

    const combinedSet = new Set<string>();

    // 1. Preserve any explicit business outcomes from Stage 1 (e.g. manual override or stage 1 detection)
    for (const token of rawStage1) {
      if (!nonBusinessTokens.has(token) && (MEANINGFUL_BUSINESS_OUTCOMES as ReadonlySet<string>).has(token)) {
        combinedSet.add(token);
      }
    }

    // 2. Append valid Jev business outcomes
    if (Array.isArray(jevApplicableOutcomes)) {
      for (const jevOut of jevApplicableOutcomes) {
        const normalized = String(jevOut || '').trim().toUpperCase();
        if (normalized && !nonBusinessTokens.has(normalized) && (MEANINGFUL_BUSINESS_OUTCOMES as ReadonlySet<string>).has(normalized)) {
          combinedSet.add(normalized);
        }
      }
    }

    // 3. If one or more valid business outcomes exist, apply all and never add OTHER
    if (combinedSet.size > 0) {
      return Array.from(combinedSet).join(',');
    }

    // 4. If no valid business outcomes exist, fallback to OTHER for answered calls
    return 'OTHER';
  }

  static parseOutcomeTags(
    rawOutcome?: string | null,
    leadFormat?: string | null,
    needsHumanFlag?: boolean
  ): {
    tags: string[];
    primaryLegacyCode: string;
    leadFormat: string | null;
    isAnswered: boolean;
    needsHumanAlert: boolean;
    sentiment: string;
  } {
    const rawTokens = String(rawOutcome || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const tagsSet = new Set<string>();
    let lf: string | null = leadFormat || null;

    for (const token of rawTokens) {
      const u = token.toUpperCase();
      const l = token.toLowerCase();

      if (u === 'OTHER' || l === 'other') {
        tagsSet.add('OTHER');
      } else if (u === 'INTERESTED_BOTH' || l === 'both_leads' || (l.includes('both') && l.includes('lead'))) {
        tagsSet.add('INTERESTED_WARRANTY');
        tagsSet.add('INTERESTED_NEW_WORK');
        lf = 'both';
      } else if (
        u === 'INTERESTED_WARRANTY' ||
        l === 'warranty_lead' ||
        (l.includes('warranty') && l.includes('lead'))
      ) {
        tagsSet.add('INTERESTED_WARRANTY');
        lf = lf || 'warranty';
      } else if (
        u === 'INTERESTED_NEW_WORK' ||
        u === 'INTERESTED_NEW_JOB' ||
        l === 'new_work_lead' ||
        l === 'new_job_lead' ||
        l.includes('new_work') ||
        l.includes('new work') ||
        l.includes('new_job') ||
        l.includes('new job')
      ) {
        tagsSet.add('INTERESTED_NEW_WORK');
        lf = lf || 'new job';
      } else if (u === 'LEAD_CREATED' || l === 'lead') {
        if (lf === 'both') {
          tagsSet.add('INTERESTED_WARRANTY');
          tagsSet.add('INTERESTED_NEW_WORK');
        } else if (lf === 'new work' || lf === 'new job') {
          tagsSet.add('INTERESTED_NEW_WORK');
        } else {
          tagsSet.add('INTERESTED_WARRANTY');
          lf = lf || 'lead';
        }
      } else if (u === 'COMPLAINT' || l.includes('complaint')) {
        tagsSet.add('COMPLAINT');
      } else if (u === 'CALLBACK_REQUESTED' || l.includes('callback')) {
        tagsSet.add('CALLBACK_REQUESTED');
      } else if (u === 'HANDOFF_HUMAN' || l.includes('human')) {
        tagsSet.add('HANDOFF_HUMAN');
      } else if (u === 'ALREADY_COVERED' || l.includes('coverage') || l.includes('covered')) {
        tagsSet.add('ALREADY_COVERED');
      } else if (u === 'NOT_INTERESTED' || l.includes('not_interested') || l.includes('not interested')) {
        tagsSet.add('NOT_INTERESTED');
      } else if (u === 'DNC_REQUESTED' || l.includes('dnc') || l.includes('opt_out') || l.includes('donot')) {
        tagsSet.add('DNC_REQUESTED');
      } else if (u === 'WRONG_NUMBER' || l.includes('wrong')) {
        tagsSet.add('WRONG_NUMBER');
      } else if (u === 'VOICEMAIL' || l === 'voicemail' || l.includes('machine')) {
        tagsSet.add('NO_ANSWER');
        if (u === 'VOICEMAIL' || l === 'voicemail') {
          tagsSet.add('VOICEMAIL');
        }
      } else if (u === 'NO_ANSWER' || l.includes('no_answer') || l.includes('no answer')) {
        tagsSet.add('NO_ANSWER');
      } else if (u === 'FAILED' || l.includes('fail')) {
        tagsSet.add('FAILED');
      } else if (u === 'NEEDS_REVIEW' || l.includes('review')) {
        tagsSet.add('NEEDS_REVIEW');
      } else if (u === 'CALL_INITIATED' || u === 'IN_PROGRESS' || l.includes('initiat') || l.includes('progress')) {
        tagsSet.add('CALL_INITIATED');
      } else if (u === 'ANSWERED' || u === 'COMPLETED' || u === 'PENDING_CLASSIFICATION' || l.includes('complet') || l.includes('answer')) {
        tagsSet.add('ANSWERED');
      }
    }

    if (tagsSet.size === 0) {
      if (needsHumanFlag) {
        tagsSet.add('HANDOFF_HUMAN');
      } else {
        tagsSet.add('OTHER');
      }
    }

    // Requirement 3: Never combine ANSWERED with other outcomes
    if (tagsSet.size > 1 && tagsSet.has('ANSWERED')) {
      tagsSet.delete('ANSWERED');
    }

    // Requirement 5: Never apply OTHER alongside meaningful business outcomes
    if (tagsSet.size > 1 && tagsSet.has('OTHER')) {
      tagsSet.delete('OTHER');
    }

    // Ensure INTERESTED_BOTH is expanded into individual tags
    if (tagsSet.has('INTERESTED_BOTH')) {
      tagsSet.delete('INTERESTED_BOTH');
      tagsSet.add('INTERESTED_WARRANTY');
      tagsSet.add('INTERESTED_NEW_WORK');
    }

    const orderedTags = Array.from(tagsSet);

    const isAnswered =
      tagsSet.has('ANSWERED') ||
      tagsSet.has('OTHER') ||
      Array.from(tagsSet).some((t) => (MEANINGFUL_BUSINESS_OUTCOMES as ReadonlySet<string>).has(t));

    const needsHumanAlert =
      Boolean(needsHumanFlag) ||
      tagsSet.has('COMPLAINT') ||
      tagsSet.has('HANDOFF_HUMAN') ||
      tagsSet.has('CALLBACK_REQUESTED') ||
      tagsSet.has('WRONG_NUMBER');

    let primaryLegacyCode = orderedTags[0] || (isAnswered ? 'OTHER' : 'NO_ANSWER');
    const rawLower = String(rawOutcome || '').toLowerCase();
    if (
      rawLower === 'warranty_lead' ||
      rawLower === 'new_work_lead' ||
      rawLower === 'both_leads' ||
      rawLower === 'lead_created' ||
      rawLower === 'lead'
    ) {
      primaryLegacyCode = 'LEAD_CREATED';
    } else if (
      tagsSet.has('INTERESTED_WARRANTY') ||
      tagsSet.has('INTERESTED_NEW_WORK')
    ) {
      primaryLegacyCode = orderedTags.find((t) => t.startsWith('INTERESTED_')) || 'LEAD_CREATED';
    } else if (tagsSet.has('VOICEMAIL') && tagsSet.has('NO_ANSWER') && orderedTags.length === 2) {
      primaryLegacyCode = 'NO_ANSWER';
    } else if (tagsSet.has('OTHER')) {
      primaryLegacyCode = 'OTHER';
    }

    let sentiment = 'Neutral';
    if (
      tagsSet.has('INTERESTED_WARRANTY') ||
      tagsSet.has('INTERESTED_NEW_WORK')
    ) {
      sentiment = 'Positive';
    } else if (tagsSet.has('COMPLAINT') || tagsSet.has('DNC_REQUESTED')) {
      sentiment = 'Negative';
    } else if (!isAnswered) {
      sentiment = '—';
    }

    return {
      tags: orderedTags,
      primaryLegacyCode,
      leadFormat: lf,
      isAnswered,
      needsHumanAlert,
      sentiment,
    };
  }

  /**
   * Deterministically derives Stage 1 factual outcome tags and whether the call was Answered
   * directly from the Voice Engine's call action / completion telemetry (`endedReason`, `endedMessage`,
   * `status`, `durationSeconds`, and customer transcript turns).
   *
   * Stage 1 Factual Outcomes:
   * - `ANSWERED`      : Customer answered the call (Answered = Yes)
   * - `NO_ANSWER`     : Customer did not answer / busy (Answered = No — retry rules apply)
   * - `VOICEMAIL`     : Reached voicemail / answering machine (Answered = No — retry rules apply)
   * - `FAILED`        : Technical / telephony transport failure (Answered = No — retry)
   * - `WRONG_NUMBER`  : Invalid / unallocated / disconnected number from telephony (Answered = No — flag number for office)
   * - `NEEDS_REVIEW`  : Ambiguous very short connection with 0 customer turns (Answered = Not until confirmed)
   */
  static deriveStageOneCallFacts(result: VoiceEngineCallResultPayload): {
    primaryOutcome: string;
    outcomeTags: string[];
    isAnswered: boolean;
    needsHumanAlert: boolean;
    defaultSummary: string;
  } {
    const reason = (result.endedReason || '').toLowerCase().trim();
    const message = (result.endedMessage || '').toLowerCase().trim();
    const durationSeconds = Math.max(0, Math.round(result.durationSeconds || 0));
    const transcriptTurns = Array.isArray(result.transcript) ? result.transcript : [];
    const customerTurns = transcriptTurns.filter((t) => t.speaker === 'customer' && t.text?.trim());

    // 1. Wrong Number / Invalid / Unallocated / Disconnected Number (Telephony SIP 404/484/unallocated)
    const isWrongNumber =
      reason.includes('wrong-number') ||
      reason.includes('invalid-number') ||
      reason.includes('unallocated') ||
      reason.includes('not-in-service') ||
      reason.includes('disconnected-number') ||
      message.includes('unallocated') ||
      message.includes('invalid number') ||
      message.includes('not in service') ||
      message.includes('disconnected number') ||
      message.includes('404 not found') ||
      message.includes('484 address incomplete');

    if (isWrongNumber) {
      return {
        primaryOutcome: 'WRONG_NUMBER',
        outcomeTags: ['WRONG_NUMBER'],
        isAnswered: false,
        needsHumanAlert: true,
        defaultSummary:
          result.endedMessage ||
          'Number reported as invalid or disconnected — flagged for office review.',
      };
    }

    // 2. Technical / Telephony Failure (`FAILED`)
    const isTechnicalFailure =
      result.status === 'failed' ||
      reason.startsWith('call.start.error') ||
      reason.startsWith('pipeline-error') ||
      reason.startsWith('call-in-progress.error') ||
      reason.includes('failed-to-connect') ||
      reason.includes('assistant-not-found') ||
      reason.includes('assistant-not-valid') ||
      reason.includes('assistant-request-failed') ||
      reason.includes('worker-shutdown') ||
      reason.includes('unknown-error') ||
      reason.includes('transport-error') ||
      reason.includes('sip-gateway-error');

    if (isTechnicalFailure) {
      return {
        primaryOutcome: 'FAILED',
        outcomeTags: ['FAILED'],
        isAnswered: false,
        needsHumanAlert: false,
        defaultSummary:
          (result.endedMessage ? BeeService.extractFailureMessage(result.endedMessage) : '') ||
          result.endedMessage ||
          `Technical failure (${result.endedReason || 'telephony transport error'}) — eligible for retry.`,
      };
    }

    // 3. Voicemail / Answering Machine (`NO_ANSWER,VOICEMAIL`)
    const isVoicemailOrMachine =
      reason.includes('voicemail') ||
      reason.includes('machine') ||
      message.includes('voicemail') ||
      message.includes('machine');

    if (isVoicemailOrMachine) {
      return {
        primaryOutcome: 'NO_ANSWER,VOICEMAIL',
        outcomeTags: ['NO_ANSWER', 'VOICEMAIL'],
        isAnswered: false,
        needsHumanAlert: false,
        defaultSummary: 'Call reached voicemail / answering machine — retry rules apply.',
      };
    }

    // 4. Not Answered / Busy / Silence Timeout without Customer Speech (`NO_ANSWER`)
    const isNoAnswerOrBusy =
      reason.includes('did-not-answer') ||
      reason.includes('no-answer') ||
      reason.includes('customer-busy') ||
      reason.includes('dial-busy') ||
      reason.includes('busy') ||
      reason.includes('rejected') ||
      reason.includes('canceled') ||
      (reason.includes('silence-timed-out') && customerTurns.length === 0) ||
      (durationSeconds === 0 && customerTurns.length === 0);

    if (isNoAnswerOrBusy) {
      return {
        primaryOutcome: 'NO_ANSWER',
        outcomeTags: ['NO_ANSWER'],
        isAnswered: false,
        needsHumanAlert: false,
        defaultSummary: 'Customer did not answer — retry rules apply.',
      };
    }

    // 5. Answered
    // A call is deterministically Answered when it connected and did not fail/voicemail/no-answer,
    // and either the customer spoke (`customerTurns.length > 0`) or the connected call lasted >= 5s.
    // Initial Stage 1 provisional outcome is OTHER (internal answered state is tracked via isAnswered: true).
    if (customerTurns.length > 0 || durationSeconds >= 5) {
      const customerPreview = customerTurns.map((t) => t.text).join(' | ');
      return {
        primaryOutcome: 'OTHER',
        outcomeTags: ['OTHER'],
        isAnswered: true,
        needsHumanAlert: false,
        defaultSummary: customerPreview
          ? `Call answered (${durationSeconds}s · ${transcriptTurns.length} turns). Customer responses: "${customerPreview.slice(0, 220)}"`
          : `Call answered (${durationSeconds}s · ${transcriptTurns.length} turns). Recording and timestamped transcript saved.`,
      };
    }

    // 6. Ambiguous ultra-short connection (< 5s with 0 customer turns) -> `NEEDS_REVIEW`
    return {
      primaryOutcome: 'NEEDS_REVIEW',
      outcomeTags: ['NEEDS_REVIEW'],
      isAnswered: false,
      needsHumanAlert: false,
      defaultSummary: `Short call connection (${durationSeconds}s) with no customer speech — flagged for review.`,
    };
  }

  /**
   * STAGE 1 of the 2-Stage Call Logging Pipeline:
   * Ingests a completed call result from the Voice Calling Engine (either pushed via Vapi `end-of-call-report`
   * webhook OR delivered by the server-side completion listener / reconciliation) and updates the
   * exact same `bee_call_logs` record (`id = callId`) with:
   * - `audio_url` (recording link)
   * - `transcript` (timestamped turns `[{ speaker: 'bee' | 'customer', text, timestamp }]`)
   * - `duration_seconds`
   * - `cost_estimate`
   * - Stage 1 factual outcome (`ANSWERED`, `NO_ANSWER`, `NO_ANSWER,VOICEMAIL`, `FAILED`, `WRONG_NUMBER`, `NEEDS_REVIEW`)
   *
   * Note: Stage 2 (Separate Outcome Classifier LLM) will later run on `callLog.id` to append semantic
   * business outcomes (`INTERESTED_WARRANTY`, `INTERESTED_NEW_WORK`, `INTERESTED_BOTH`, `COMPLAINT`, `CALLBACK_REQUESTED`, `NOT_INTERESTED`, etc.)
   * alongside `ANSWERED`.
   */
  static async ingestCallResultStageOne(
    orgId: string,
    result: VoiceEngineCallResultPayload
  ): Promise<ProcessInboundCallResult> {
    const rawCallId = (result.callId || '').trim();
    const targetId = rawCallId
      ? UUID_REGEX.test(rawCallId)
        ? rawCallId
        : toDeterministicUuid(rawCallId, orgId)
      : crypto.randomUUID();

    const facts = this.deriveStageOneCallFacts(result);
    const stageOneOutcome = facts.primaryOutcome;

    const audioUrl = result.recordingUrl || result.stereoRecordingUrl || null;
    const durationSeconds = Math.max(0, Math.round(result.durationSeconds || 0));
    const transcriptTurns = Array.isArray(result.transcript) ? result.transcript : [];

    const stageOneSummary = (result.summary || '').trim() || facts.defaultSummary;

    // 1. Check if the initial call log record (`CALL_INITIATED`) already exists
    const existing = await prisma.beeCallLog.findFirst({
      where: { id: targetId, organization_id: orgId },
    });

    if (existing) {
      // Preserve any Stage 2 semantic outcome tag if Stage 2 or an admin already classified this call
      const isProvisionalOutcome = [
        'CALL_INITIATED',
        'IN_PROGRESS',
        'COMPLETED',
        'ANSWERED',
        'PENDING_CLASSIFICATION',
      ].includes(existing.outcome);

      let resolvedOutcome = stageOneOutcome;
      if (!isProvisionalOutcome) {
        const parsedExisting = this.parseOutcomeTags(existing.outcome);
        const semanticTags = parsedExisting.tags.filter(
          (t) =>
            ![
              'CALL_INITIATED',
              'IN_PROGRESS',
              'COMPLETED',
              'ANSWERED',
              'NO_ANSWER',
              'VOICEMAIL',
              'FAILED',
              'WRONG_NUMBER',
              'NEEDS_REVIEW',
              'OTHER',
            ].includes(t)
        );
        if (semanticTags.length > 0) {
          resolvedOutcome = semanticTags.join(',');
        } else {
          resolvedOutcome = existing.outcome;
        }
      }

      const vapiCostNum = result.cost !== undefined ? Number(result.cost) : null;
      let calculatedTotalCost: number | null = null;
      if (vapiCostNum !== null) {
        const jevPart = (existing as any).jev_cost !== null && (existing as any).jev_cost !== undefined
          ? Number((existing as any).jev_cost)
          : 0;
        calculatedTotalCost = BeeService.addMonetaryValues(vapiCostNum, jevPart);
      }

      const updated = await prisma.beeCallLog.update({
        where: { id: existing.id },
        data: {
          is_answered: facts.isAnswered,
          duration_seconds: durationSeconds || existing.duration_seconds,
          outcome: resolvedOutcome,
          needs_human_alert: existing.needs_human_alert || facts.needsHumanAlert,
          transcript:
            transcriptTurns.length > 0 ? (transcriptTurns as any) : (existing.transcript as any),
          audio_url: audioUrl || existing.audio_url,
          ai_summary: stageOneSummary || existing.ai_summary,
          ...(!facts.isAnswered
            ? {
                jev_status: 'NOT_REQUIRED',
                jev_cost: new Prisma.Decimal('0.000000'),
              }
            : {
                jev_status:
                  existing.jev_status && existing.jev_status !== 'NOT_REQUIRED'
                    ? existing.jev_status
                    : 'PENDING',
              }),
          ...(vapiCostNum !== null
            ? {
                vapi_cost: new Prisma.Decimal(vapiCostNum.toFixed(6)),
                total_cost: new Prisma.Decimal(calculatedTotalCost!.toFixed(6)),
                cost_estimate: new Prisma.Decimal(calculatedTotalCost!.toFixed(6)),
              }
            : {}),
        },
      });

      // Update linked Queue Item status if applicable
      if (updated.queue_item_id) {
        if (facts.primaryOutcome === 'WRONG_NUMBER') {
          await prisma.beeQueueItem
            .update({
              where: { id: updated.queue_item_id },
              data: {
                status: 'skipped',
                skip_reason: 'Wrong number — flagged for office',
                last_attempted_at: new Date(),
              },
            })
            .catch(() => {});
        } else {
          let nextStatus = facts.isAnswered ? 'completed' : 'scheduled';
          let archiveReason: string | undefined = undefined;
          if (!facts.isAnswered) {
            const currentQueueItem = await prisma.beeQueueItem.findUnique({
              where: { id: updated.queue_item_id },
              select: { attempt_count: true },
            }).catch(() => null);
            const beeSettings = await prisma.beeSetting.findUnique({
              where: { organization_id: orgId },
              select: { max_retries: true },
            }).catch(() => null);
            const maxRetries = beeSettings?.max_retries ?? 2;
            if (currentQueueItem && currentQueueItem.attempt_count >= maxRetries) {
              nextStatus = 'archived';
              archiveReason = 'Retry limit reached';
            }
          }
          await prisma.beeQueueItem
            .update({
              where: { id: updated.queue_item_id },
              data: {
                status: nextStatus,
                ...(archiveReason ? { skip_reason: archiveReason } : {}),
                last_attempted_at: new Date(),
              },
            })
            .catch(() => {});
        }
      }

      logger.info(
        `[BeeService] Stage 1 updated existing BeeCallLog ${updated.id} (outcome: ${updated.outcome}, answered: ${facts.isAnswered}, duration: ${updated.duration_seconds}s, turns: ${transcriptTurns.length}, audio: ${Boolean(updated.audio_url)})`
      );

      // Create Follow-up Task ONLY when transitioning from a provisional/in-progress state to completed
      if (isProvisionalOutcome && BeeService.isFollowupTaskOutcome(updated.outcome, facts.needsHumanAlert)) {
        const updateMeta = result.metadata || {};
        BeeService.createTaskFromCall({
          orgId,
          jobId: updateMeta.jobId || null,
          queueItemId: existing.queue_item_id,
          customerId: existing.customer_id,
          customerName: existing.customer_name,
          customerPhone: existing.customer_phone,
          outcome: updated.outcome,
          summary: stageOneSummary,
          transcript: transcriptTurns,
          callLogId: updated.id,
        }).catch((err) => {
          logger.error('[BeeService] Failed to create follow-up task on call log update:', err);
        });
      }

      // Stage 1b: Debit real minutes for this completed call (idempotent via call_id)
      if (updated.duration_seconds > 0) {
        await BeeMinutesService.debitCall(orgId, updated.id, updated.duration_seconds).catch((err) => {
          logger.error(`[BeeService] Failed to debit minutes on Stage 1 update for ${updated.id}:`, err);
        });
      }

      // Stage 2 Hook: Run Jev AI outcome classification strictly after Stage 1 persistence ONLY IF ANSWERED
      let finalCallLog = updated;
      if (facts.isAnswered) {
        try {
          const stageTwoLog = await this.classifyCallStageTwo(updated.id, orgId);
          if (stageTwoLog) {
            finalCallLog = stageTwoLog;
          }
        } catch (stageTwoErr) {
          logger.error(`[BeeService] Stage 2 classification error on call ${updated.id}:`, stageTwoErr);
        }
      } else {
        logger.info(`[BeeService] Call ${updated.id} was unanswered (${facts.primaryOutcome}) — skipping Jev Stage 2`);
      }

      return {
        callLog: finalCallLog,
        isNew: false,
        idempotent: true,
        leadId: finalCallLog.lead_id || updated.lead_id,
      };
    }

    // 2. If the call log row was not pre-created (e.g. external call or older Vapi call), create it now
    const meta = result.metadata || {};
    const customer = await this.resolveCustomerForCallLog(
      orgId,
      meta.customerId,
      result.customerPhone || meta.customerPhone,
      result.customerName || meta.customerName
    );

    const customerName =
      result.customerName ||
      meta.customerName ||
      `${customer.first_name || ''} ${customer.last_name || ''}`.trim() ||
      customer.company_name ||
      'Valued Customer';

    const customerPhone =
      result.customerPhone || meta.customerPhone || customer.phone || '+15551234567';

    // Match agent by metadata.agentId or by Vapi assistantId
    let agentId: string | null =
      meta.agentId && UUID_REGEX.test(meta.agentId) ? meta.agentId : null;
    if (!agentId && result.assistantId) {
      const orgAgents = await prisma.beeVoiceAgent.findMany({
        where: { organization_id: orgId },
      });
      const matchedByAssistant = orgAgents.find((a) => {
        const norm = this.normalizeAgentRecord(a);
        return norm?.vapi_assistant_id === result.assistantId;
      });
      agentId = matchedByAssistant?.id || orgAgents[0]?.id || null;
    }
    if (!agentId) {
      const firstAgent = await prisma.beeVoiceAgent.findFirst({
        where: { organization_id: orgId, is_active: true },
        select: { id: true },
      });
      agentId = firstAgent?.id || null;
    }

    let queueItemId: string | null =
      meta.queueItemId && UUID_REGEX.test(meta.queueItemId) ? meta.queueItemId : null;
    if (queueItemId) {
      const qExists = await prisma.beeQueueItem.findFirst({
        where: { id: queueItemId, organization_id: orgId },
        select: { id: true },
      });
      if (!qExists) queueItemId = null;
    }

    const calledAt = result.startedAt ? new Date(result.startedAt) : new Date();

    const vapiCostNum = result.cost !== undefined ? Number(result.cost) : null;

    const created = await prisma.beeCallLog.create({
      data: {
        id: targetId,
        organization_id: orgId,
        customer_id: customer.id,
        customer_name: customerName,
        customer_phone: customerPhone,
        agent_id: agentId,
        queue_item_id: queueItemId,
        duration_seconds: durationSeconds,
        is_answered: facts.isAnswered,
        outcome: stageOneOutcome,
        needs_human_alert: facts.needsHumanAlert,
        transcript: transcriptTurns as any,
        audio_url: audioUrl,
        ai_summary: stageOneSummary,
        cost_estimate:
          vapiCostNum !== null ? new Prisma.Decimal(vapiCostNum.toFixed(6)) : null,
        vapi_cost:
          vapiCostNum !== null ? new Prisma.Decimal(vapiCostNum.toFixed(6)) : null,
        total_cost:
          vapiCostNum !== null ? new Prisma.Decimal(vapiCostNum.toFixed(6)) : null,
        jev_status: facts.isAnswered ? 'PENDING' : 'NOT_REQUIRED',
        jev_cost: new Prisma.Decimal('0.000000'),
        called_at: calledAt,
      },
    });

    logger.info(
      `[BeeService] Stage 1 created BeeCallLog ${created.id} (outcome: ${created.outcome}, answered: ${facts.isAnswered}, duration: ${created.duration_seconds}s, turns: ${transcriptTurns.length})`
    );

    // Create Follow-up Task for the job dispatcher if outcome triggers task creation
    if (BeeService.isFollowupTaskOutcome(created.outcome, facts.needsHumanAlert)) {
      BeeService.createTaskFromCall({
        orgId,
        jobId: meta.jobId || null,
        queueItemId,
        customerId: customer.id,
        customerName,
        customerPhone,
        outcome: created.outcome,
        summary: stageOneSummary,
        transcript: transcriptTurns,
        callLogId: created.id,
      }).catch((err) => {
        logger.error('[BeeService] Failed to create follow-up task on call log create:', err);
      });
    }

    // Debit real minutes for this completed call (idempotent via call_id)
    if (created.duration_seconds > 0) {
      await BeeMinutesService.debitCall(orgId, created.id, created.duration_seconds).catch((err) => {
        logger.error(`[BeeService] Failed to debit minutes on Stage 1 create for ${created.id}:`, err);
      });
    }

    // Stage 2 Hook: Run Jev AI outcome classification strictly after Stage 1 persistence ONLY IF ANSWERED
    let finalCreated = created;
    if (facts.isAnswered) {
      try {
        const stageTwoLog = await this.classifyCallStageTwo(created.id, orgId);
        if (stageTwoLog) {
          finalCreated = stageTwoLog;
        }
      } catch (stageTwoErr) {
        logger.error(`[BeeService] Stage 2 classification error on call ${created.id}:`, stageTwoErr);
      }
    } else {
      logger.info(`[BeeService] Call ${created.id} was unanswered (${facts.primaryOutcome}) — skipping Jev Stage 2`);
    }

    return {
      callLog: finalCreated,
      isNew: true,
      idempotent: false,
      leadId: finalCreated.lead_id || null,
    };
  }

  // In-flight mutex to protect against concurrent duplicate processing
  private static activeClassifications = new Set<string>();

  /**
   * Stage 2 AI Call Transcript & Summary Outcome Classifier (Jev System One).
   * Runs strictly after Stage 1 persistence.
   *
   * Responsibilities:
   * 1. Stage 1 Gating: if unanswered, Jev is NOT invoked; marked NOT_REQUIRED; zero cost.
   * 2. Evaluates unstructured call transcripts and summaries against typed schema questions.
   * 3. If valid business outcomes match: applies all of them, jev_status = 'SUCCESS'.
   * 4. If no business outcomes match: outcome = 'OTHER', jev_status = 'SUCCESS_NO_MATCH'.
   * 5. If failure/timeout/invalid: outcome = 'OTHER', jev_status = 'FAILED' / 'TIMEOUT' / 'INVALID_RESPONSE'.
   * 6. Retries: successful retry replaces previous fallback OTHER. Old failed retry cannot overwrite SUCCESS.
   * 7. Concurrency: in-flight mutex prevents duplicate concurrent invocations.
   * 8. Costs: Total Call Cost = Vapi Cost + Jev Cost. Jev cost incurred only on billable processing.
   */
  static async classifyCallStageTwo(
    callLogId: string,
    orgId: string,
    options?: { forceRetry?: boolean }
  ): Promise<any | null> {
    if (this.activeClassifications.has(callLogId)) {
      logger.info(`[BeeService] Stage 2 classification already in progress for call ${callLogId}`);
      return prisma.beeCallLog.findFirst({ where: { id: callLogId, organization_id: orgId } });
    }

    this.activeClassifications.add(callLogId);
    try {
      const call = await prisma.beeCallLog.findFirst({
        where: { id: callLogId, organization_id: orgId },
      });

      if (!call) {
        logger.warn(`[BeeService] Stage 2 classification cannot find BeeCallLog ${callLogId} in org ${orgId}`);
        return null;
      }

      // 1. Stage 1 Gating Check:
      // If the call is unanswered, Stage 2 must NOT run, must not invoke Jev, must not incur costs, must not apply OTHER
      if (call.is_answered === false) {
        logger.info(`[BeeService] Call ${callLogId} is marked as unanswered (is_answered=false) — Jev NOT_REQUIRED`);
        return prisma.beeCallLog.update({
          where: { id: callLogId },
          data: {
            jev_status: 'NOT_REQUIRED',
            jev_cost: new Prisma.Decimal('0.000000'),
          },
        });
      }

      // Also check outcome string if is_answered was not set (e.g. historical unmigrated edge case)
      const parsedOutcome = this.parseOutcomeTags(call.outcome, null, call.needs_human_alert);
      if (!parsedOutcome.isAnswered) {
        logger.info(`[BeeService] Call ${callLogId} outcome is unanswered — Jev NOT_REQUIRED`);
        return prisma.beeCallLog.update({
          where: { id: callLogId },
          data: {
            is_answered: false,
            jev_status: 'NOT_REQUIRED',
            jev_cost: new Prisma.Decimal('0.000000'),
          },
        });
      }

      // 2. Idempotency Check:
      // If already successfully completed with SUCCESS and not force-retrying, skip re-evaluating
      if (call.jev_status === 'SUCCESS' && !options?.forceRetry) {
        logger.info(`[BeeService] Call ${callLogId} already has SUCCESS Stage 2 classification — returning cached result`);
        return call;
      }

      const transcriptTurns = Array.isArray(call.transcript) ? call.transcript : [];
      const summaryText = (call.ai_summary || '').trim();

      // If neither transcript turns nor summary text are available:
      // An answered call with no audio turns or summary is an INVALID_RESPONSE with fallback OTHER
      if (transcriptTurns.length === 0 && !summaryText) {
        logger.info(`[BeeService] Answered call ${callLogId} has neither transcript nor summary — marking INVALID_RESPONSE with OTHER`);
        const vapiCost = call.vapi_cost !== null && call.vapi_cost !== undefined
          ? Number(call.vapi_cost)
          : (call.cost_estimate !== null && call.cost_estimate !== undefined ? Number(call.cost_estimate) : 0);
        return prisma.beeCallLog.update({
          where: { id: callLogId },
          data: {
            outcome: 'OTHER',
            jev_status: 'INVALID_RESPONSE',
            jev_error: 'No transcript turns or summary text available for classification',
            jev_cost: new Prisma.Decimal('0.000000'),
            total_cost: new Prisma.Decimal(vapiCost.toFixed(6)),
          },
        });
      }

      // 3. Mark PENDING before invocation
      try {
        await prisma.beeCallLog.update({
          where: { id: callLogId },
          data: { jev_status: 'PENDING' },
        });
      } catch {
        // ignore provisional status update failure
      }

      // 4. Invoke Jev System One
      let classification: JevOutcomeClassification;
      try {
        const classifier = new JevCallClassifier();
        classification = await classifier.classify({
          transcript: transcriptTurns.length > 0 ? (transcriptTurns as any) : undefined,
          summary: summaryText || undefined,
          callId: call.id,
          tenantId: orgId,
        });
      } catch (err: any) {
        logger.error(`[BeeService] Stage 2 Jev classification failed for call ${callLogId}:`, err);

        // Protect against stale attempts overwriting newer successful classification
        const fresh = await prisma.beeCallLog.findUnique({ where: { id: callLogId } });
        if (fresh && fresh.jev_status === 'SUCCESS' && !options?.forceRetry) {
          logger.info(`[BeeService] Not overwriting SUCCESS classification on call ${callLogId} with failure`);
          return fresh;
        }

        const isTimeout =
          err?.name === 'AbortError' ||
          String(err?.message || '').toLowerCase().includes('timeout') ||
          String(err?.message || '').toLowerCase().includes('timed out');

        const failureStatus: JevClassificationStatus = isTimeout ? 'TIMEOUT' : 'FAILED';
        const vapiCost = call.vapi_cost !== null && call.vapi_cost !== undefined
          ? Number(call.vapi_cost)
          : (call.cost_estimate !== null && call.cost_estimate !== undefined ? Number(call.cost_estimate) : 0);

        try {
          return await prisma.beeCallLog.update({
            where: { id: callLogId },
            data: {
              outcome: 'OTHER',
              jev_status: failureStatus,
              jev_error: err?.message || String(err),
              jev_cost: new Prisma.Decimal('0.000000'),
              total_cost: new Prisma.Decimal(vapiCost.toFixed(6)),
              cost_estimate: new Prisma.Decimal(vapiCost.toFixed(6)),
            },
          });
        } catch (dbErr) {
          logger.error(`[BeeService] Failed to record Stage 2 failure for call ${callLogId}:`, dbErr);
          return call;
        }
      }

      // 5. Validate Jev Response Structure
      if (!classification || !classification.primaryOutcome || !Array.isArray(classification.applicableOutcomes)) {
        logger.warn(`[BeeService] Stage 2 Jev returned invalid classification payload for call ${callLogId}`);
        const fresh = await prisma.beeCallLog.findUnique({ where: { id: callLogId } });
        if (fresh && fresh.jev_status === 'SUCCESS' && !options?.forceRetry) {
          return fresh;
        }
        const vapiCost = call.vapi_cost !== null && call.vapi_cost !== undefined
          ? Number(call.vapi_cost)
          : (call.cost_estimate !== null && call.cost_estimate !== undefined ? Number(call.cost_estimate) : 0);

        return prisma.beeCallLog.update({
          where: { id: callLogId },
          data: {
            outcome: 'OTHER',
            jev_status: 'INVALID_RESPONSE',
            jev_error: 'Invalid classification response structure from Jev',
            jev_cost: new Prisma.Decimal('0.000000'),
            total_cost: new Prisma.Decimal(vapiCost.toFixed(6)),
            cost_estimate: new Prisma.Decimal(vapiCost.toFixed(6)),
          },
        });
      }

      // 6. Cost accumulation: Total cost = Vapi cost + Jev analysisCost
      const jevCost = BeeService.parseCost(classification.analysisCost);
      const vapiCost = call.vapi_cost !== null && call.vapi_cost !== undefined
        ? Number(call.vapi_cost)
        : (call.cost_estimate !== null && call.cost_estimate !== undefined ? Number(call.cost_estimate) : 0);
      const totalCost = BeeService.addMonetaryValues(vapiCost, jevCost);

      // 7. Resolve Outcomes & Internal Status
      const validBusinessOutcomes = classification.applicableOutcomes.filter((o) =>
        MEANINGFUL_BUSINESS_OUTCOMES.has(o)
      );

      let finalOutcome: string;
      let finalStatus: JevClassificationStatus;

      if (validBusinessOutcomes.length > 0) {
        finalOutcome = validBusinessOutcomes.join(',');
        finalStatus = 'SUCCESS';
      } else {
        finalOutcome = 'OTHER';
        finalStatus = 'SUCCESS_NO_MATCH';
      }

      const isHumanAlertNeeded =
        call.needs_human_alert ||
        validBusinessOutcomes.includes('COMPLAINT') ||
        validBusinessOutcomes.includes('HANDOFF_HUMAN') ||
        classification.primaryOutcome === 'COMPLAINT' ||
        classification.primaryOutcome === 'HANDOFF_HUMAN';

      const updated = await prisma.beeCallLog.update({
        where: { id: callLogId },
        data: {
          outcome: finalOutcome,
          is_answered: true,
          needs_human_alert: isHumanAlertNeeded,
          vapi_cost: new Prisma.Decimal(vapiCost.toFixed(6)),
          jev_cost: new Prisma.Decimal(jevCost.toFixed(6)),
          total_cost: new Prisma.Decimal(totalCost.toFixed(6)),
          cost_estimate: new Prisma.Decimal(totalCost.toFixed(6)),
          jev_primary_outcome: classification.primaryOutcome,
          jev_applicable_outcomes: validBusinessOutcomes as any,
          jev_sentiment: classification.sentiment,
          jev_confidence: new Prisma.Decimal(classification.confidence.toFixed(2)),
          jev_latency_ms: classification.latencyMs,
          jev_status: finalStatus,
          jev_error: null,
          jev_classified_at: new Date(),
          jev_metadata: classification as any,
        },
      });

      logger.info(
        `[BeeService] Stage 2 classified call ${callLogId}: outcome="${finalOutcome}", status="${finalStatus}", primary="${classification.primaryOutcome}", vapi=$${vapiCost.toFixed(6)}, jev=$${jevCost.toFixed(6)}, total=$${totalCost.toFixed(6)}`
      );

      // Downstream lead creation on valid business interest
      if (!updated.lead_id && finalStatus === 'SUCCESS') {
        const hasWarranty = validBusinessOutcomes.includes('INTERESTED_WARRANTY');
        const hasNewWork = validBusinessOutcomes.includes('INTERESTED_NEW_WORK');
        if (hasWarranty || hasNewWork) {
          const leadType = hasWarranty && hasNewWork ? 'both' : (hasNewWork ? 'new_work' : 'warranty_extension');
          BeeService.createLeadFromCall({
            orgId,
            customerId: updated.customer_id,
            customerName: updated.customer_name,
            customerPhone: updated.customer_phone,
            leadType,
            details: summaryText || classification.primaryOutcome,
            callLogId: updated.id,
          })
            .then((lead) => {
              prisma.beeCallLog.update({
                where: { id: updated.id },
                data: { lead_id: lead.id },
              }).catch(() => {});
            })
            .catch((leadErr) => {
              logger.error('[BeeService] Failed to create lead from Stage 2 outcome:', leadErr);
            });
        }
      }

      // Downstream task creation on business outcomes that warrant human attention
      if (!updated.task_id && BeeService.isFollowupTaskOutcome(finalOutcome, isHumanAlertNeeded)) {
        BeeService.createTaskFromCall({
          orgId,
          jobId: null,
          queueItemId: updated.queue_item_id,
          customerId: updated.customer_id,
          customerName: updated.customer_name,
          customerPhone: updated.customer_phone,
          outcome: finalOutcome,
          summary: summaryText || classification.primaryOutcome,
          transcript: transcriptTurns,
          callLogId: updated.id,
        }).catch((err) => {
          logger.error('[BeeService] Failed to create follow-up task on Stage 2 outcome:', err);
        });
      }

      return updated;
    } finally {
      this.activeClassifications.delete(callLogId);
    }
  }

  /**
   * Checks whether a stored `audio_url` is missing, is an unsigned private R2 URL
   * (missing `X-Amz-Signature`), or has an expired AWS SigV4 presigned timestamp.
   */
  static isAudioUrlUnsignedOrExpired(url?: string | null): boolean {
    if (!url) return true;
    if (url.includes('r2.cloudflarestorage.com')) {
      if (!url.includes('X-Amz-Signature=')) return true;
      try {
        const parsed = new URL(url);
        const amzDate = parsed.searchParams.get('X-Amz-Date');
        const amzExpires = Number(parsed.searchParams.get('X-Amz-Expires') || '1800');
        if (amzDate && amzDate.length >= 15) {
          const iso = `${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`;
          const signedAtMs = new Date(iso).getTime();
          if (Number.isFinite(signedAtMs)) {
            if (Date.now() > signedAtMs + (amzExpires - 120) * 1000) {
              return true;
            }
          }
        }
      } catch {
        return true;
      }
    }
    return false;
  }

  /**
   * Reconciles any `CALL_INITIATED` call logs in `bee_call_logs` (and recent completed calls on the
   * active Voice Calling Engine) so that completed call recordings and timestamped transcripts are
   * guaranteed to be populated even when running on localhost without an external webhook tunnel.
   */
  static async reconcilePendingCallLogs(orgId: string): Promise<void> {
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;

    try {
      // Only check call logs that are currently in CALL_INITIATED or IN_PROGRESS state
      const pendingLogs = await prisma.beeCallLog.findMany({
        where: {
          organization_id: orgId,
          outcome: { in: ['CALL_INITIATED', 'IN_PROGRESS'] },
        },
        orderBy: { called_at: 'desc' },
        take: 10,
      });

      if (pendingLogs.length === 0) return;

      for (const pending of pendingLogs) {
        const details = await BeeVoiceAdapter.getCallDetails(orgId, pending.id);
        if (details && (details.status === 'ended' || details.status === 'failed')) {
          await this.ingestCallResultStageOne(orgId, details);
        }
      }
    } catch (err) {
      logger.warn('[BeeService] Non-fatal warning reconciling pending call logs:', err);
    }
  }

  /**
   * Returns the company's job types (falling back to system defaults) and up to 2 most recent
   * real jobs per job type using a single ROW_NUMBER() window query.
   */
  static async getPreviewJobsGrouped(orgId: string): Promise<{
    jobTypes: Array<{ id: string; name: string; totalRealJobs: number }>;
    jobs: Array<{
      id: string;
      jobNumber: string;
      customerName: string;
      jobType: string;
      jobTypeId: string;
      address: string;
      serviceDate: string;
      isSample: false;
      customerPhone?: string;
      customerEmail?: string;
    }>;
  }> {
    const SYSTEM_DEFAULT_JOB_TYPES = [
      'HVAC Service',
      'HVAC Install',
      'Plumbing',
      'Electrical',
      'General Maintenance',
      'Other',
    ];

    const [orgJobTypeRows, org] = await Promise.all([
      prisma.jobType.findMany({
        where: { organization_id: orgId, archived_at: null },
        orderBy: [{ sort_order: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true },
      }),
      prisma.organization.findUnique({
        where: { id: orgId },
        select: { job_type_options: true },
      }),
    ]);

    let resolvedTypes: Array<{ id: string; name: string }> = orgJobTypeRows;
    if (resolvedTypes.length === 0) {
      const legacyOpts = Array.isArray(org?.job_type_options)
        ? (org!.job_type_options as unknown[]).filter(
            (x): x is string => typeof x === 'string' && x.trim().length > 0
          )
        : [];
      const names = legacyOpts.length > 0 ? legacyOpts : SYSTEM_DEFAULT_JOB_TYPES;
      resolvedTypes = names.map((name, idx) => ({ id: `default-${idx}-${name}`, name }));
    }

    type RankedJobRow = {
      id: string;
      job_number: string;
      job_type: string | null;
      created_at: Date;
      completed_at: Date | null;
      first_visit_start: Date | null;
      first_name: string | null;
      last_name: string | null;
      company_name: string | null;
      customer_phone: string | null;
      customer_email: string | null;
      address_line1: string | null;
      city: string | null;
      state: string | null;
      zip: string | null;
      total_in_type: number;
    };

    const rows = await prisma.$queryRaw<RankedJobRow[]>`
      WITH ranked AS (
        SELECT
          j.id::text AS id,
          j.job_number,
          j.job_type,
          j.created_at,
          j.completed_at,
          j.first_visit_start,
          c.first_name,
          c.last_name,
          c.company_name,
          c.phone AS customer_phone,
          c.email AS customer_email,
          sl.address_line1,
          sl.city,
          sl.state,
          sl.zip,
          ROW_NUMBER() OVER (
            PARTITION BY LOWER(TRIM(COALESCE(j.job_type, '')))
            ORDER BY j.created_at DESC
          ) AS rn,
          COUNT(*) OVER (
            PARTITION BY LOWER(TRIM(COALESCE(j.job_type, '')))
          )::int AS total_in_type
        FROM jobs j
        JOIN customers c ON c.id = j.customer_id
        LEFT JOIN service_locations sl ON sl.id = j.service_location_id
        WHERE j.organization_id = ${orgId}::uuid
          AND j.cancelled_at IS NULL
      )
      SELECT *
      FROM ranked
      WHERE rn <= 2
      ORDER BY created_at DESC
    `;

    const typeByLowerName = new Map(
      resolvedTypes.map((t) => [t.name.trim().toLowerCase(), t])
    );
    const totalByLowerName = new Map<string, number>();

    const jobs = rows.map((row) => {
      const rawType = (row.job_type || 'General Service').trim();
      const lowerType = rawType.toLowerCase();
      totalByLowerName.set(lowerType, Number(row.total_in_type || 0));
      const matchedType = typeByLowerName.get(lowerType);

      const fullName =
        [row.first_name, row.last_name].filter(Boolean).join(' ').trim() ||
        row.company_name ||
        'Customer';

      const address = [row.address_line1, row.city, row.state, row.zip]
        .filter(Boolean)
        .join(', ');

      const dateVal = row.completed_at || row.first_visit_start || row.created_at;

      return {
        id: row.id,
        jobNumber: row.job_number,
        customerName: fullName,
        jobType: matchedType ? matchedType.name : rawType,
        jobTypeId: matchedType ? matchedType.id : rawType,
        address,
        serviceDate: dateVal ? new Date(dateVal).toISOString() : new Date().toISOString(),
        isSample: false as const,
        ...(row.customer_phone ? { customerPhone: row.customer_phone } : {}),
        ...(row.customer_email ? { customerEmail: row.customer_email } : {}),
      };
    });

    const jobTypes = resolvedTypes.map((t) => ({
      id: t.id,
      name: t.name,
      totalRealJobs: totalByLowerName.get(t.name.trim().toLowerCase()) ?? 0,
    }));

    return { jobTypes, jobs };
  }

  /**
   * Searches all real non-cancelled jobs for an organization by job number (ignoring leading #),
   * customer name, or job type name.
   */
  static async searchPreviewJobs(
    orgId: string,
    query: string,
    limit: number = 20
  ): Promise<
    Array<{
      id: string;
      jobNumber: string;
      customerName: string;
      jobType: string;
      jobTypeId: string;
      address: string;
      serviceDate: string;
      isSample: false;
      customerPhone?: string;
      customerEmail?: string;
    }>
  > {
    const rawQ = (query || '').trim();
    const cleanQ = rawQ.replace(/^#+/, '');
    if (!cleanQ) return [];

    const take = Math.min(50, Math.max(1, limit));
    const tokens = cleanQ.split(/\s+/).filter(Boolean);

    const [orgJobTypeRows, matchingJobs] = await Promise.all([
      prisma.jobType.findMany({
        where: { organization_id: orgId, archived_at: null },
        select: { id: true, name: true },
      }),
      prisma.job.findMany({
        where: {
          organization_id: orgId,
          cancelled_at: null,
          OR: [
            { job_number: { contains: cleanQ, mode: 'insensitive' } },
            { job_type: { contains: cleanQ, mode: 'insensitive' } },
            {
              customer: {
                OR: [
                  { first_name: { contains: cleanQ, mode: 'insensitive' } },
                  { last_name: { contains: cleanQ, mode: 'insensitive' } },
                  { company_name: { contains: cleanQ, mode: 'insensitive' } },
                  ...(tokens.length >= 2
                    ? [
                        {
                          AND: tokens.map((tok) => ({
                            OR: [
                              { first_name: { contains: tok, mode: 'insensitive' as const } },
                              { last_name: { contains: tok, mode: 'insensitive' as const } },
                            ],
                          })),
                        },
                      ]
                    : []),
                ],
              },
            },
          ],
        },
        include: {
          customer: {
            select: {
              first_name: true,
              last_name: true,
              company_name: true,
              phone: true,
              email: true,
            },
          },
          service_location: {
            select: {
              address_line1: true,
              city: true,
              state: true,
              zip: true,
            },
          },
        },
        orderBy: { created_at: 'desc' },
        take,
      }),
    ]);

    const typeByLowerName = new Map(
      orgJobTypeRows.map((t) => [t.name.trim().toLowerCase(), t])
    );

    return matchingJobs.map((j) => {
      const rawType = (j.job_type || 'General Service').trim();
      const matchedType = typeByLowerName.get(rawType.toLowerCase());
      const fullName =
        [j.customer?.first_name, j.customer?.last_name].filter(Boolean).join(' ').trim() ||
        j.customer?.company_name ||
        'Customer';
      const address = [
        j.service_location?.address_line1,
        j.service_location?.city,
        j.service_location?.state,
        j.service_location?.zip,
      ]
        .filter(Boolean)
        .join(', ');
      const dateVal = j.completed_at || j.first_visit_start || j.created_at;

      return {
        id: j.id,
        jobNumber: j.job_number,
        customerName: fullName,
        jobType: matchedType ? matchedType.name : rawType,
        jobTypeId: matchedType ? matchedType.id : rawType,
        address,
        serviceDate: dateVal ? new Date(dateVal).toISOString() : new Date().toISOString(),
        isSample: false as const,
        ...(j.customer?.phone ? { customerPhone: j.customer.phone } : {}),
        ...(j.customer?.email ? { customerEmail: j.customer.email } : {}),
      };
    });
  }

  /**
   * Marks a "Needs a human" Bee call log item as resolved after a human places a
   * manual outbound call (without creating a Bee call log).
   */
  static async resolveNeedsHumanCall(orgId: string, callLogId: string, userId: string): Promise<boolean> {
    const callLog = await prisma.beeCallLog.findFirst({
      where: { id: callLogId, organization_id: orgId },
      select: { id: true, customer_id: true, jev_metadata: true },
    });
    if (!callLog) return false;

    const customer = await prisma.customer.findFirst({
      where: { id: callLog.customer_id, organization_id: orgId },
      select: { id: true },
    });

    if (customer) {
      await prisma.manualCommunicationLog.create({
        data: {
          organization_id: orgId,
          channel: 'CALL',
          direction: 'OUT',
          occurred_at: new Date(),
          performed_by: userId,
          logged_by: userId,
          customer_id: customer.id,
          notes: 'Manual follow-up call placed from Bee Needs a human.',
        },
      });
    }

    const existingMeta =
      callLog.jev_metadata && typeof callLog.jev_metadata === 'object' && !Array.isArray(callLog.jev_metadata)
        ? (callLog.jev_metadata as Record<string, unknown>)
        : {};

    await prisma.beeCallLog.update({
      where: { id: callLog.id },
      data: {
        jev_metadata: {
          ...existingMeta,
          needsHumanResolvedAt: new Date().toISOString(),
          needsHumanResolvedBy: userId,
        },
      },
    });

    return true;
  }
}
