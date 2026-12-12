import { computeJobBilling } from '../../lib/jobBilling';

export type WarrantyTermUnit = 'days' | 'months' | 'years';
export type WarrantyStartsOnOption = 'Invoice Sent' | 'Payment Received' | 'Done';

export interface WarrantyTerm {
  value: number;
  unit: WarrantyTermUnit;
}

export type ExpiringWarrantyStatusKey = 'opportunity' | 'didntConvert' | 'noAnswer' | 'inQueue';
export type ExpiringWarrantyWindowKey = '0-30' | '31-60' | '61-90';

export interface StatusTotals {
  count: number;
  jobValue: number;
}

export interface ExpiringWarrantyWindow {
  key: ExpiringWarrantyWindowKey;
  startDate: string;
  endDate: string;
  count: number;
  jobValue: number;
  missingJobValueCount: number;
  unqueuedCount: number;
  statuses: Record<ExpiringWarrantyStatusKey, StatusTotals>;
}

export interface ExpiringWarrantiesResult {
  asOf: string;
  timezone: string;
  warrantyTerm: WarrantyTerm | null;
  totals: {
    count: number;
    jobValue: number;
    opportunityCount: number;
    opportunityJobValue: number;
  };
  windows: ExpiringWarrantyWindow[];
}

export interface JobTypeWarrantyRuleInput {
  job_type?: string | null;
  included_warranty?: string | null;
  warranty_days?: number | null;
  is_active?: boolean | null;
}

export interface BeeSettingTermInput {
  timezone?: string | null;
  setup_config?: {
    warrantyStartsOn?: unknown;
    warrantyTerm?: { value?: unknown; unit?: unknown } | null;
    defaultWarrantyTerm?: { value?: unknown; unit?: unknown } | null;
  } | null;
  job_type_warranties?: unknown;
}

export interface ExpiringWarrantyJobInput {
  id: string;
  job_type?: string | null;
  status?: string | null;
  completed_at?: Date | string | null;
  closed_at?: Date | string | null;
  cancelled_at?: Date | string | null;
  tax_rate?: unknown;
  discount_amount?: unknown;
  scopes?: unknown;
  customer?: { tax_exempt?: boolean | null } | null;
  job_line_items?: Array<{
    quantity: unknown;
    unit_price: unknown;
    is_taxable: boolean;
  }>;
  invoices?: Array<{
    total_amount: unknown;
    voided_at?: Date | string | null;
    status?: string | null;
    sent_at?: Date | string | null;
    paid_at?: Date | string | null;
    created_at?: Date | string | null;
  }>;
  estimate?: {
    total_amount?: unknown;
  } | null;
}

export interface ExpiringWarrantyCallLogInput {
  outcome?: string | null;
  needs_human_alert?: boolean | null;
  called_at: Date | string;
}

export interface ExpiringWarrantyQueueInput {
  id: string;
  status?: string | null;
  call_logs?: ExpiringWarrantyCallLogInput[];
}

/** Parse a warranty term from an object `{ value, unit }` or a label like `"12 months"` / `"90 days"` / `"1 year"`. */
export function parseWarrantyTerm(raw: unknown): WarrantyTerm | null {
  if (!raw) return null;

  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { value?: unknown; unit?: unknown };
    const value = Number(obj.value);
    const unitRaw = typeof obj.unit === 'string' ? obj.unit.toLowerCase().trim() : '';
    if (Number.isFinite(value) && value > 0) {
      if (unitRaw === 'day' || unitRaw === 'days') return { value: Math.floor(value), unit: 'days' };
      if (unitRaw === 'month' || unitRaw === 'months') return { value: Math.floor(value), unit: 'months' };
      if (unitRaw === 'year' || unitRaw === 'years') return { value: Math.floor(value), unit: 'years' };
    }
    return null;
  }

  if (typeof raw !== 'string') return null;
  const lower = raw.toLowerCase().trim();
  if (!lower || lower === 'no warranty' || lower === 'none' || lower === '0') return null;

  const match = /^(\d+)\s*(day|week|month|year)s?$/.exec(lower);
  if (!match?.[1] || !match[2]) return null;
  const num = parseInt(match[1], 10);
  if (!Number.isFinite(num) || num <= 0) return null;

  const unitWord = match[2];
  if (unitWord === 'day') return { value: num, unit: 'days' };
  if (unitWord === 'week') return { value: num * 7, unit: 'days' };
  if (unitWord === 'month') return { value: num, unit: 'months' };
  if (unitWord === 'year') return { value: num, unit: 'years' };
  return null;
}

function parseJobTypeRules(raw: unknown): JobTypeWarrantyRuleInput[] {
  if (Array.isArray(raw)) return raw as JobTypeWarrantyRuleInput[];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as JobTypeWarrantyRuleInput[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Resolve the org-level warranty term shown in the UI tooltip / empty check. */
export function resolveDisplayWarrantyTerm(setting: BeeSettingTermInput | null | undefined): WarrantyTerm | null {
  if (!setting) return null;
  const cfgTerm =
    parseWarrantyTerm(setting.setup_config?.warrantyTerm) ??
    parseWarrantyTerm(setting.setup_config?.defaultWarrantyTerm);
  if (cfgTerm) return cfgTerm;

  const rules = parseJobTypeRules(setting.job_type_warranties);
  const activeWithTerm = rules
    .filter((r) => r && r.is_active !== false)
    .map((r) => parseWarrantyTerm(r.included_warranty) ?? (r.warranty_days && r.warranty_days > 0 ? { value: r.warranty_days, unit: 'days' as const } : null))
    .filter((t): t is WarrantyTerm => t !== null);

  if (activeWithTerm.length > 0) return activeWithTerm[0]!;

  for (const r of rules) {
    const t =
      parseWarrantyTerm(r?.included_warranty) ??
      (r?.warranty_days && r.warranty_days > 0 ? { value: r.warranty_days, unit: 'days' as const } : null);
    if (t) return t;
  }

  return null;
}

/** Resolve the warranty term for a specific job from Bee Settings (job-type rule first, then org default). */
export function resolveWarrantyTermForJob(
  jobType: string | null | undefined,
  setting: BeeSettingTermInput | null | undefined
): WarrantyTerm | null {
  if (!setting) return null;
  const cfgTerm =
    parseWarrantyTerm(setting.setup_config?.warrantyTerm) ??
    parseWarrantyTerm(setting.setup_config?.defaultWarrantyTerm);

  const rules = parseJobTypeRules(setting.job_type_warranties);
  const normalizedType = (jobType || '').trim().toLowerCase();

  if (normalizedType && rules.length > 0) {
    const exact = rules.find((r) => (r?.job_type || '').trim().toLowerCase() === normalizedType);
    if (exact) {
      if (exact.is_active === false) return null;
      return (
        parseWarrantyTerm(exact.included_warranty) ??
        (exact.warranty_days && exact.warranty_days > 0 ? { value: exact.warranty_days, unit: 'days' } : null)
      );
    }
  }

  if (cfgTerm) return cfgTerm;
  return resolveDisplayWarrantyTerm(setting);
}

/** Format a Date into `'YYYY-MM-DD'` in the given IANA timezone. */
export function getCalendarDateInTz(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }
}

export function addDaysToYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return dt.toISOString().slice(0, 10);
}

/** Add a warranty term to a `'YYYY-MM-DD'` calendar date with calendar-month-end clamping. */
export function addWarrantyTermToYmd(startYmd: string, term: WarrantyTerm): string {
  if (term.unit === 'days') {
    return addDaysToYmd(startYmd, term.value);
  }

  const monthsToAdd = term.unit === 'years' ? term.value * 12 : term.value;
  const [y, m, d] = startYmd.split('-').map(Number);
  const zeroBasedMonth = m! - 1 + monthsToAdd;
  const targetYear = y! + Math.floor(zeroBasedMonth / 12);
  const targetMonthZero = ((zeroBasedMonth % 12) + 12) % 12; // 0..11
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonthZero + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d!, lastDayOfTargetMonth);

  const mm = String(targetMonthZero + 1).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

export function diffYmdDays(fromYmd: string, toYmd: string): number {
  const [fy, fm, fd] = fromYmd.split('-').map(Number);
  const [ty, tm, td] = toYmd.split('-').map(Number);
  const fromMs = Date.UTC(fy!, fm! - 1, fd!);
  const toMs = Date.UTC(ty!, tm! - 1, td!);
  return Math.round((toMs - fromMs) / 86400000);
}

export function resolveWarrantyStartsOn(
  setupConfig?: BeeSettingTermInput['setup_config']
): WarrantyStartsOnOption {
  const raw = setupConfig?.warrantyStartsOn;
  if (!raw) return 'Done';
  const s = String(raw).trim().toLowerCase();
  if (s === 'invoice sent' || s === 'invoice sent date' || s === 'invoice_sent' || s.includes('invoice')) {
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
  return 'Done';
}

function toValidDate(raw: Date | string | null | undefined): Date | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Resolve the warranty start anchor date for a job based on Bee Settings' `warrantyStartsOn`
 * ('Invoice Sent' | 'Payment Received' | 'Done'). Returns null if the anchor event has not occurred.
 */
export function resolveWarrantyAnchorDate(
  job: Pick<ExpiringWarrantyJobInput, 'completed_at' | 'closed_at' | 'invoices'>,
  warrantyStartsOn: WarrantyStartsOnOption
): Date | null {
  const nonVoidInvoices = (job.invoices ?? []).filter((inv) => inv.voided_at == null);

  if (warrantyStartsOn === 'Payment Received') {
    const paidDates = nonVoidInvoices
      .filter((inv) => inv.paid_at != null || String(inv.status || '').toUpperCase() === 'PAID')
      .map((inv) => toValidDate(inv.paid_at) ?? toValidDate(inv.created_at))
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime());
    return paidDates[0] ?? null;
  }

  if (warrantyStartsOn === 'Invoice Sent') {
    const sentDates = nonVoidInvoices
      .filter((inv) => {
        const st = String(inv.status || '').toUpperCase();
        return inv.sent_at != null || st === 'SENT' || st === 'PAID';
      })
      .map((inv) => toValidDate(inv.sent_at) ?? toValidDate(inv.created_at))
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime());
    return sentDates[0] ?? null;
  }

  return toValidDate(job.closed_at) ?? toValidDate(job.completed_at);
}

export function isCancelledJob(job: Pick<ExpiringWarrantyJobInput, 'status' | 'cancelled_at'>): boolean {
  return String(job.status || '').toUpperCase() === 'CANCELLED' || job.cancelled_at != null;
}

function extractScopeTotals(scopes: unknown): Array<{ flat_price: number | null; is_taxable: boolean }> {
  if (!Array.isArray(scopes)) return [];
  return scopes
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
    .map((s) => ({
      flat_price: s.flat_price != null ? Number(s.flat_price) : null,
      is_taxable: s.is_taxable !== false,
    }));
}

/**
 * Compute a job's value in integer cents using the app's canonical `computeJobBilling`
 * when the job has line items/scopes, or non-void invoices / estimate total otherwise.
 */
export function computeJobValueCents(job: ExpiringWarrantyJobInput): {
  cents: number;
  missingValue: boolean;
} {
  const lines = (job.job_line_items ?? []).map((l) => ({
    quantity: Number(l.quantity),
    unit_price: Number(l.unit_price),
    is_taxable: l.is_taxable,
  }));
  const scopes = extractScopeTotals(job.scopes);
  const nonVoidInvoices = (job.invoices ?? []).filter((i) => i.voided_at == null);

  if (lines.length > 0 || scopes.length > 0) {
    const billing = computeJobBilling({
      lines,
      scopes,
      taxRate: Number(job.tax_rate ?? 0),
      taxExempt: job.customer?.tax_exempt ?? false,
      discountAmount: Number(job.discount_amount ?? 0),
      invoices: nonVoidInvoices.map((i) => ({
        total_amount: Number(i.total_amount ?? 0),
        voided_at: null,
      })),
    });
    return { cents: Math.round(billing.total * 100), missingValue: false };
  }

  if (nonVoidInvoices.length > 0) {
    let cents = 0;
    for (const inv of nonVoidInvoices) {
      const amt = Number(inv.total_amount);
      if (Number.isFinite(amt)) cents += Math.round(amt * 100);
    }
    return { cents, missingValue: false };
  }

  if (job.estimate?.total_amount != null) {
    const amt = Number(job.estimate.total_amount);
    if (Number.isFinite(amt)) {
      return { cents: Math.round(amt * 100), missingValue: false };
    }
  }

  return { cents: 0, missingValue: true };
}

function normalizeCallOutcomeTokens(outcome: string | null | undefined, needsHumanAlert?: boolean | null): string[] {
  const raw = String(outcome || '').trim();
  if (!raw) return needsHumanAlert ? ['HANDOFF_HUMAN'] : [];
  const upper = raw.toUpperCase();
  const tokens: string[] = [];

  if (upper.includes('WARRANTY_LEAD') || upper.includes('INTERESTED_WARRANTY') || upper === 'WARRANTY PLAN') {
    tokens.push('INTERESTED_WARRANTY');
  }
  if (upper.includes('NEW_WORK_LEAD') || upper.includes('INTERESTED_NEW_WORK') || upper === 'NEW JOB') {
    tokens.push('INTERESTED_NEW_WORK');
  }
  if (upper.includes('BOTH_LEADS')) {
    tokens.push('INTERESTED_WARRANTY', 'INTERESTED_NEW_WORK');
  }
  if (upper.includes('CALLBACK')) tokens.push('CALLBACK_REQUESTED');
  if (upper.includes('NEEDS_HUMAN') || upper.includes('HANDOFF_HUMAN') || needsHumanAlert) tokens.push('HANDOFF_HUMAN');
  if (upper.includes('COMPLAINT')) tokens.push('COMPLAINT');
  if (upper.includes('ALREADY_COVERED') || upper.includes('HAS_OTHER_COVERAGE')) tokens.push('ALREADY_COVERED');
  if (upper.includes('NOT_INTERESTED')) tokens.push('NOT_INTERESTED');
  if (upper.includes('DNC') || upper.includes('DO_NOT_CALL')) tokens.push('DNC_REQUESTED');
  if (upper.includes('WRONG_NUMBER')) tokens.push('WRONG_NUMBER');
  if (upper.includes('NO_ANSWER')) tokens.push('NO_ANSWER');
  if (upper.includes('VOICEMAIL')) tokens.push('VOICEMAIL');
  if (upper.includes('FAILED')) tokens.push('FAILED');
  if (tokens.length === 0) tokens.push('OTHER');

  return tokens;
}

/**
 * Classify a Call queue item into one of the 4 stacked status buckets using its latest call's outcome.
 */
export function classifyQueueCallStatus(
  queueItem: ExpiringWarrantyQueueInput | null | undefined
): ExpiringWarrantyStatusKey {
  if (!queueItem || !queueItem.call_logs || queueItem.call_logs.length === 0) {
    return 'inQueue';
  }

  const latestCall = [...queueItem.call_logs].sort(
    (a, b) => new Date(b.called_at).getTime() - new Date(a.called_at).getTime()
  )[0]!;

  const tokens = normalizeCallOutcomeTokens(latestCall.outcome, latestCall.needs_human_alert);
  if (tokens.includes('INTERESTED_WARRANTY')) return 'opportunity';
  if (tokens.includes('CALLBACK_REQUESTED') || tokens.includes('HANDOFF_HUMAN') || tokens.includes('COMPLAINT')) {
    return 'inQueue';
  }
  if (
    tokens.includes('NOT_INTERESTED') ||
    tokens.includes('ALREADY_COVERED') ||
    tokens.includes('DNC_REQUESTED') ||
    tokens.includes('WRONG_NUMBER')
  ) {
    return 'didntConvert';
  }
  return 'noAnswer';
}

function emptyWindow(key: ExpiringWarrantyWindowKey, startDate: string, endDate: string): ExpiringWarrantyWindow {
  return {
    key,
    startDate,
    endDate,
    count: 0,
    jobValue: 0,
    missingJobValueCount: 0,
    unqueuedCount: 0,
    statuses: {
      opportunity: { count: 0, jobValue: 0 },
      didntConvert: { count: 0, jobValue: 0 },
      noAnswer: { count: 0, jobValue: 0 },
      inQueue: { count: 0, jobValue: 0 },
    },
  };
}

export function calculateExpiringWarranties(input: {
  now: Date;
  timeZone: string;
  setting: BeeSettingTermInput | null | undefined;
  jobs: ExpiringWarrantyJobInput[];
  queueByJobId: Map<string, ExpiringWarrantyQueueInput>;
}): ExpiringWarrantiesResult {
  const { now, timeZone, setting, jobs, queueByJobId } = input;
  const asOf = getCalendarDateInTz(now, timeZone);
  const displayTerm = resolveDisplayWarrantyTerm(setting);

  const windows: ExpiringWarrantyWindow[] = [
    emptyWindow('0-30', asOf, addDaysToYmd(asOf, 30)),
    emptyWindow('31-60', addDaysToYmd(asOf, 31), addDaysToYmd(asOf, 60)),
    emptyWindow('61-90', addDaysToYmd(asOf, 61), addDaysToYmd(asOf, 90)),
  ];

  const windowCents = [
    { total: 0, opportunity: 0, didntConvert: 0, noAnswer: 0, inQueue: 0 },
    { total: 0, opportunity: 0, didntConvert: 0, noAnswer: 0, inQueue: 0 },
    { total: 0, opportunity: 0, didntConvert: 0, noAnswer: 0, inQueue: 0 },
  ];

  const warrantyStartsOn = resolveWarrantyStartsOn(setting?.setup_config);

  for (const job of jobs) {
    if (isCancelledJob(job)) continue;

    const term = resolveWarrantyTermForJob(job.job_type, setting);
    if (!term) continue;

    const anchorDate = resolveWarrantyAnchorDate(job, warrantyStartsOn);
    if (!anchorDate) continue;

    const anchorYmd = getCalendarDateInTz(anchorDate, timeZone);
    const expirationYmd = addWarrantyTermToYmd(anchorYmd, term);
    const daysOut = diffYmdDays(asOf, expirationYmd);

    let wIdx = -1;
    if (daysOut >= 0 && daysOut <= 30) wIdx = 0;
    else if (daysOut >= 31 && daysOut <= 60) wIdx = 1;
    else if (daysOut >= 61 && daysOut <= 90) wIdx = 2;
    if (wIdx === -1) continue;

    const w = windows[wIdx]!;
    const wc = windowCents[wIdx]!;

    const { cents, missingValue } = computeJobValueCents(job);
    const queueItem = queueByJobId.get(job.id);
    const statusKey = classifyQueueCallStatus(queueItem);

    w.count += 1;
    wc.total += cents;
    if (missingValue) w.missingJobValueCount += 1;
    if (!queueItem) w.unqueuedCount += 1;

    w.statuses[statusKey].count += 1;
    wc[statusKey] += cents;
  }

  let totalCount = 0;
  let totalCents = 0;
  let oppCount = 0;
  let oppCents = 0;

  for (let i = 0; i < windows.length; i++) {
    const w = windows[i]!;
    const wc = windowCents[i]!;
    w.jobValue = wc.total / 100;
    w.statuses.opportunity.jobValue = wc.opportunity / 100;
    w.statuses.didntConvert.jobValue = wc.didntConvert / 100;
    w.statuses.noAnswer.jobValue = wc.noAnswer / 100;
    w.statuses.inQueue.jobValue = wc.inQueue / 100;

    totalCount += w.count;
    totalCents += wc.total;
    oppCount += w.statuses.opportunity.count;
    oppCents += wc.opportunity;
  }

  return {
    asOf,
    timezone: timeZone,
    warrantyTerm: displayTerm,
    totals: {
      count: totalCount,
      jobValue: totalCents / 100,
      opportunityCount: oppCount,
      opportunityJobValue: oppCents / 100,
    },
    windows,
  };
}
