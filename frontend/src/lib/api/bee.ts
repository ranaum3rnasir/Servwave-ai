import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '@/lib/axios';
import { useIsBeeAllowed } from '@/lib/useIsBeeAllowed';
import { toast } from '@/ui-kit/components/ui/sonner';
import type { PreviewJob, PreviewJobTypeMeta } from '@/lib/bee/previewJobPicker';

export const BEE_STATUS_KEY = ['bee', 'status'] as const;
export const BEE_ACTIVATION_PREVIEW_KEY = ['bee', 'activation-preview'] as const;

export interface BeeOnOff {
  isActive: boolean;
  isSetUp: boolean;
}

export type BeeBacklogChoice = 'call' | 'skip';

export interface BeeActivationPreview {
  eligibleCustomers: number;
  excludedCustomers: number;
  backlogCustomers: number;
  activeNumbers: number;
  firstCallAt: string | null;
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

function beeSwitchErrorText(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: { error?: unknown; message?: unknown } } })?.response?.data;
  if (typeof data?.error === 'string' && data.error.trim() !== '') return data.error;
  if (typeof data?.message === 'string' && data.message.trim() !== '') return data.message;
  return fallback;
}

export function useBeeStatus({ enabled = true }: { enabled?: boolean } = {}) {
  const allowed = useIsBeeAllowed();
  return useQuery<BeeOnOff>({
    queryKey: BEE_STATUS_KEY,
    queryFn: async () => {
      const r = await api.get('/api/ai-farm/bee/status', { silentErrors: true });
      if (typeof r.data?.isActive !== 'boolean' || typeof r.data?.isSetUp !== 'boolean') {
        throw new Error('Unexpected Bee status');
      }
      return { isActive: r.data.isActive, isSetUp: r.data.isSetUp };
    },
    enabled: allowed && enabled,
    staleTime: 30_000,
    retry: false,
  });
}

export function useBeeActivationPreview({ enabled = true }: { enabled?: boolean } = {}) {
  const allowed = useIsBeeAllowed();
  return useQuery<BeeActivationPreview>({
    queryKey: BEE_ACTIVATION_PREVIEW_KEY,
    queryFn: async () => {
      const r = await api.get('/api/ai-farm/bee/activation-preview', { silentErrors: true });
      const d = r.data ?? {};
      if (
        ![d.eligibleCustomers, d.excludedCustomers, d.backlogCustomers, d.activeNumbers].every(isCount) ||
        (d.firstCallAt !== null && typeof d.firstCallAt !== 'string')
      ) {
        throw new Error('Unexpected Bee activation review');
      }
      return {
        eligibleCustomers: d.eligibleCustomers,
        excludedCustomers: d.excludedCustomers,
        backlogCustomers: d.backlogCustomers,
        activeNumbers: d.activeNumbers,
        firstCallAt: d.firstCallAt,
      };
    },
    enabled: allowed && enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useSetBeeActive() {
  const qc = useQueryClient();
  return useMutation<BeeOnOff, unknown, boolean, { previous: BeeOnOff | undefined }>({
    mutationFn: async (isActive) => {
      const payload = isActive ? { isActive: true, backlog: 'call' as const } : { isActive: false };
      const r = await api.put('/api/ai-farm/bee/status', payload, { silentErrors: true });
      if (typeof r.data?.isActive !== 'boolean' || typeof r.data?.isSetUp !== 'boolean') {
        throw new Error('Unexpected Bee status');
      }
      return { isActive: r.data.isActive, isSetUp: r.data.isSetUp };
    },
    onMutate: async (isActive) => {
      await qc.cancelQueries({ queryKey: BEE_STATUS_KEY });
      const previous = qc.getQueryData<BeeOnOff>(BEE_STATUS_KEY);
      qc.setQueryData<BeeOnOff>(BEE_STATUS_KEY, { isActive, isSetUp: previous?.isSetUp ?? false });
      return { previous };
    },
    onError: (err, isActive, context) => {
      if (context?.previous) {
        qc.setQueryData<BeeOnOff>(BEE_STATUS_KEY, context.previous);
      }
      toast.error(
        beeSwitchErrorText(
          err,
          isActive ? 'Could not activate Bee. Try again later.' : 'Could not deactivate Bee. Try again later.'
        )
      );
    },
    onSuccess: (data) => {
      qc.setQueryData<BeeOnOff>(BEE_STATUS_KEY, data);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: BEE_STATUS_KEY });
      qc.invalidateQueries({ queryKey: ['bee', 'settings'] });
      qc.invalidateQueries({ queryKey: ['bee', 'queue'] });
      qc.invalidateQueries({ queryKey: ['bee', 'metrics'] });
    },
  });
}

export function useActivateBee() {
  const qc = useQueryClient();
  return useMutation<BeeOnOff, unknown, { backlog: BeeBacklogChoice; settingsVersion?: string }>({
    mutationFn: async ({ backlog, settingsVersion }) => {
      const r = await api.put(
        '/api/ai-farm/bee/status',
        { isActive: true, backlog, ...(settingsVersion ? { settingsVersion } : {}) },
        { silentErrors: true }
      );
      if (typeof r.data?.isActive !== 'boolean' || typeof r.data?.isSetUp !== 'boolean') {
        throw new Error('Unexpected Bee status');
      }
      return { isActive: r.data.isActive, isSetUp: r.data.isSetUp };
    },
    onSuccess: (data) => {
      qc.setQueryData<BeeOnOff>(BEE_STATUS_KEY, data);
    },
    onError: (err) => {
      toast.error(beeSwitchErrorText(err, 'Could not activate Bee. Try again later.'));
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: BEE_STATUS_KEY });
      qc.invalidateQueries({ queryKey: ['bee', 'settings'] });
      qc.invalidateQueries({ queryKey: BEE_ACTIVATION_PREVIEW_KEY });
      qc.invalidateQueries({ queryKey: ['bee', 'queue'] });
      qc.invalidateQueries({ queryKey: ['bee', 'metrics'] });
    },
  });
}

export interface BeeFunnelData {
  queued: number;
  totalCalls: number;
  reached: number;
  reachRate: number;
}

export interface BeeCallsPerDayItem {
  date: string;
  dayLabel: string;
  total: number;
  outcomes: Record<string, number>;
}

export interface BeeNeedsHumanItem {
  id: string;
  customerId?: string;
  customerName: string;
  customerPhone: string;
  tag: string;
  reason: string;
  callTime: string;
  createdAt: string;
  callLogId?: string;
}

export interface BeeUpcomingExpirationItem {
  id: string;
  customerName: string;
  customerPhone?: string;
  job: string;
  warrantyEndDate: string;
  daysRemaining: number;
  status: string;
}

export interface BeeRecentCallItem {
  id: string;
  customer_id?: string;
  customer_name?: string;
  customer_phone?: string;
  job_id?: string;
  job_number?: string;
  job_type?: string;
  t: string;
  c: string;
  p: string;
  j: string;
  jt?: string;
  we: string;
  ag: string;
  at: string;
  d: string;
  o: string;
  outcome?: string;
  outcomes?: string[];
  is_answered?: boolean;
  lf?: string;
  bk: string;
  v: string;
  vapi_cost?: number | string | null;
  jev_cost?: number | string | null;
  total_cost?: number | string | null;
  jev_primary_outcome?: string | null;
  jev_applicable_outcomes?: string[] | null;
  jev_sentiment?: string | null;
  jev_confidence?: number | null;
  jev_latency_ms?: number | null;
  jev_status?: string | null;
  jev_error?: string | null;
  cost_breakdown?: { vapi?: any; jev?: any; total?: any };
  ai_summary?: string;
  transcript?: any;
  audio_url?: string;
}

export interface ExpiringWarrantyStatusTotals {
  count: number;
  jobValue: number;
}

export type ExpiringWarrantyStatusKey = 'opportunity' | 'didntConvert' | 'noAnswer' | 'inQueue';
export type ExpiringWarrantyWindowKey = '0-30' | '31-60' | '61-90';

export interface ExpiringWarrantyWindow {
  key: ExpiringWarrantyWindowKey;
  startDate: string;
  endDate: string;
  count: number;
  jobValue: number;
  missingJobValueCount: number;
  unqueuedCount: number;
  statuses: Record<ExpiringWarrantyStatusKey, ExpiringWarrantyStatusTotals>;
}

export interface ExpiringWarrantiesResponse {
  ok?: boolean;
  asOf: string;
  timezone: string;
  warrantyTerm: { value: number; unit: 'days' | 'months' | 'years' } | null;
  totals: {
    count: number;
    jobValue: number;
    opportunityCount: number;
    opportunityJobValue: number;
  };
  windows: ExpiringWarrantyWindow[];
}

export interface BeeOwnerAnalytics {
  outcomeBuckets: {
    opportunities: number;
    needsFollowUp: number;
    noConnect: number;
    closed: number;
  };
  reachHeatmap: Array<{
    day: string;
    hour: number;
    dialed: number;
    reached: number;
    reachRate: number;
  }>;
  declineReasons: Array<{
    reason: string;
    count: number;
    pct: number;
  }>;
  expiringPipeline: Array<{
    window: string;
    count: number;
    estimatedValue: number;
  }>;
  nonConversionSummary?: {
    prevNonConverted: number;
    prevTotalCalls: number;
    periodDays: number;
  };
}

export interface BeeJobTypeResponsiveness {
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

export interface BeeOpportunityByAgent {
  agentId: string;
  agentName: string;
  opportunities: number;
  warrantyCount: number;
  newWorkCount: number;
  pct: number;
}

export interface BeeMetricsResponse {
  ok: boolean;
  range?: string;
  periodDays?: number;
  isActive: boolean;
  callWindow: {
    start: string;
    end: string;
    timezone: string;
  };
  kpis: {
    customersCalled?: { value: number; subtitle: string; deltaPct?: number; prevValue?: number };
    reached?: { value: number; subtitle: string; deltaPct?: number; prevValue?: number };
    warrantyLeads?: { value: number; subtitle: string; count?: number; deltaPct?: number; prevValue?: number };
    newWorkLeads?: { value: number; subtitle: string; count?: number; deltaPct?: number; prevValue?: number };
    inQueue?: { value: number; subtitle: string };
    needsHumanCount?: { value: number; subtitle: string };
    tasksCreated?: { value: number; subtitle: string; deltaPct?: number; prevValue?: number };
    tasksClosed?: { value: number; subtitle: string; deltaPct?: number; prevValue?: number };
    reachRate?: { value: number; target: number; unit: string };
    warrantyLeadRate?: { value: number; target: number; unit: string };
    newWorkLeadRate?: { value: number; target: number; unit: string };
    pipelineRevenue?: { value: number; unit: string };
    optOutRate?: { value: number; target: number; unit: string };
    needsHumanRate?: { value: number; unit: string };
  };
  funnel?: BeeFunnelData;
  callsPerDay?: BeeCallsPerDayItem[];
  ownerAnalytics?: BeeOwnerAnalytics;
  jobTypeResponsiveness?: BeeJobTypeResponsiveness[];
  opportunitiesByAgent?: BeeOpportunityByAgent[];
  needsHuman?: BeeNeedsHumanItem[];
  upcomingExpirations?: BeeUpcomingExpirationItem[];
  recentCalls?: BeeRecentCallItem[];
  counts: {
    totalCalls: number;
    answeredCalls: number;
    queueCount: number;
    activeAgentsCount: number;
    warrantyLeadsCount?: number;
    newWorkLeadsCount?: number;
    leadsCreated?: number;
  };
}

export interface BeeCallLogItem {
  id: string;
  customer_name: string;
  customer_phone: string;
  customer_id?: string;
  job_id?: string;
  job_number?: string;
  job_type?: string;
  job_title?: string;
  warranty_ends?: string;
  agent_id?: string;
  agent_name?: string;
  agent_version?: string;
  attempt?: string;
  duration_seconds: number;
  duration_formatted?: string;
  outcome: string;
  outcomes?: string[];
  is_answered?: boolean;
  outcome_label?: string;
  lead_format?: string | null;
  lead_id?: string;
  lead_label?: string;
  value?: string;
  sentiment?: string;
  vapi_cost?: number | string | null;
  jev_cost?: number | string | null;
  total_cost?: number | string | null;
  jev_primary_outcome?: string | null;
  jev_applicable_outcomes?: string[] | null;
  jev_sentiment?: string | null;
  jev_confidence?: number | null;
  jev_latency_ms?: number | null;
  jev_status?: string | null;
  jev_error?: string | null;
  cost_breakdown?: { vapi?: any; jev?: any; total?: any };
  objections?: string[];
  task?: {
    id: string;
    task_number: string;
    title: string;
    status: string;
  } | null;
  task_id?: string | null;
  task_number?: string | null;
  task_title?: string | null;
  task_status?: string | null;
  wants?: string[];
  didnt_want?: string[];
  transcript?: any;
  ai_summary?: string;
  audio_url?: string;
  needs_human_alert: boolean;
  called_at: string;
  // Direct mockup fields
  t?: string;
  c?: string;
  p?: string;
  j?: string;
  jt?: string;
  we?: string;
  ag?: string;
  at?: string;
  d?: string;
  o?: string;
  lf?: string | null;
  bk?: string;
  v?: string;
  sent?: string;
  ver?: string;
  sum?: string;
  got?: string[];
  miss?: string[];
  obj?: string[];
}

export interface BeeQueueItem {
  id: string;
  customer_id?: string;
  customer_name: string;
  customer_phone: string;
  job_id?: string;
  job_number?: string;
  job_type?: string;
  service_request?: string;
  scope_notes?: string;
  completion_notes?: string;
  service_address?: string;
  completed_at?: string | null;
  line_items?: Array<{
    id?: string;
    description: string;
    quantity: number;
    unit_price?: number;
    line_total?: number;
  }>;
  job_info?: {
    job_id?: string;
    job_number?: string;
    job_type?: string;
    status?: string;
    service_request?: string;
    scope_notes?: string;
    completion_notes?: string;
    service_address?: string;
    completed_at?: string | null;
    line_items_summary?: string;
    warranty_start_date?: string | null;
    warranty_end_date?: string | null;
    warranty_status?: string;
  };
  status: string;
  attempt_count: number;
  scheduled_for: string;
  total_amount?: number;
  last_attempted_at?: string | null;
  archived_at?: string | null;
  warranty_started_on?: 'Invoice Sent' | 'Payment Received' | 'Done' | 'Job Complete' | string | null;
  original_scheduled_for?: string | null;
  is_rescheduled?: boolean;
  rescheduled_at?: string | null;
  customer_timezone?: string | null;
  timezone_source?: 'customer_address' | 'zip_code' | 'city_state' | 'state' | 'state_estimate' | 'system_default' | string | null;
  is_timezone_estimated?: boolean;
  skip_reason?: string;
  created_at?: string;
  updated_at?: string;
  warranty_record?: {
    job_id?: string;
    customer_id?: string;
    job_type?: string;
    warranty_start_date?: string;
    warranty_end_date: string;
    warranty_started_on?: 'Invoice Sent' | 'Payment Received' | 'Done' | 'Job Complete' | string | null;
    status?: string;
  };
}

export interface BeeAgentConversationFlow {
  greeting_pitch?: string;
  checkin_flow?: string;
  warranty_offer_pitch?: string;
  new_work_pitch?: string;
  objection_handling?: string;
  custom_instructions?: string;
}

export interface BeeAvailablePhoneNumber {
  id: string;
  vapiPhoneNumberId?: string;
  phoneNumber: string;
  friendlyName: string;
  e164?: string;
  formatted?: string;
  label?: string;
  isDefault: boolean;
  source?: string;
  status?: string;
  createdAt?: string;
}

export interface BeeSampleJobContext {
  id: string;
  job_number: string;
  title?: string;
  job_type: string;
  status: string;
  customer_name: string;
  customer_phone: string;
  service_request?: string;
  service_address?: string;
  warranty_end_date?: string;
  dynamic_variables?: Record<string, string>;
  job_context_variables?: Record<string, string>;
}

export interface BeeAgentItem {
  id: string;
  name: string;
  persona_name: string;
  voice_id: string;
  trade_focus?: string;
  trigger_days_before?: number;
  eligible_job_types?: string[];
  warranty_offer_pitch?: string;
  new_work_pitch?: string;
  is_active: boolean;
  job_context_fields?: string[];
  conversation_flow?: BeeAgentConversationFlow;
  default_from_number?: string;
  default_from_number_id?: string;
  vapi_assistant_id?: string;
  voice_engine?: string;
  language?: string;
  languages?: string[];
  tone?: string;
  created_at?: string;
  calls_today?: number;
  lead_rate?: string;
  version?: number | string;
  override_caller_id?: boolean;
  goal?: string;
  flow?: any;
  updated_at?: string;
}

export interface BeeAgentsResponse {
  ok: boolean;
  agents: BeeAgentItem[];
  availableNumbers?: BeeAvailablePhoneNumber[];
  sampleJobs?: BeeSampleJobContext[];
  companyName?: string;
  agentLimit?: number;
  masterPromptTemplate?: string;
}

export interface BeeTestCallPayload {
  phoneNumber?: string;
  toNumber?: string;
  fromNumber?: string;
  phoneNumberId?: string;
  agentId?: string;
  jobId?: string;
  flow?: any;
  conversationFlow?: BeeAgentConversationFlow;
  selectedJobContextFields?: string[];
}

export interface BeeTestCallResponse {
  ok: boolean;
  message?: string;
  error?: string;
  callResult?: any;
  mergedPrompt?: string;
  dynamicVariables?: Record<string, string>;
}

export interface BeePlanFileItem {
  name: string;
  type?: string;
  size?: number;
  url?: string;
}

export interface BeePlanItem {
  id: string;
  name: string;
  duration_months: number;
  price: string | number;
  billing_interval: string;
  description?: string;
  inclusions?: string[] | any;
  eligible_job_types: string[];
  is_active: boolean;
  // Mockup extended properties
  per?: string;
  len?: string;
  billing?: string;
  covered?: string;
  files?: BeePlanFileItem[];
  for?: string;
}

export interface JobTypeWarrantyItem {
  job_type: string;
  included_warranty: string;
  warranty_days: number;
  call_threshold_days: number;
  agent_id?: string | null;
  phone_number?: string | null;
  is_active?: boolean;
}

export interface BeeDncItem {
  id: string;
  phone_number: string;
  reason?: string;
  source: string;
  created_at: string;
}

export interface BeeSettingsItem {
  id: string;
  is_active: boolean;
  call_window_start: string;
  call_window_end: string;
  timezone: string;
  max_retries: number;
  retry_interval_hours: number;
  default_lead_owner_id?: string;
  alert_email?: string;
  alert_phone?: string;
  voice_provider: string;
  voice_provider_api_key?: string;
  job_type_warranties?: JobTypeWarrantyItem[];
  setup_config?: Record<string, any>;
  updated_at?: string;
}

export const beeApi = {
  getMetrics: (range?: string) => {
    let tz: string | undefined;
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      tz = undefined;
    }
    return api.get<BeeMetricsResponse>('/api/ai-farm/bee/metrics', { params: { range, tz } }).then((r) => r.data);
  },
  getExpiringWarranties: () =>
    api.get<ExpiringWarrantiesResponse>('/api/ai-farm/bee/expiring-warranties').then((r) => r.data),
  resolveNeedsHuman: (id: string) =>
    api.post<{ ok: boolean; resolved: boolean }>(`/api/ai-farm/bee/needs-human/${id}/resolve`, {}).then((r) => r.data),
  previewVoice: async (payload: {
    voiceId: string;
    tone?: string;
    personaName?: string;
    companyName?: string;
  }): Promise<
    | { ok: true; audioBlob: Blob }
    | { ok: false; fallback: true; previewText?: string; reason?: string }
  > => {
    const resp = await api.post('/api/ai-farm/bee/voices/preview', payload, {
      responseType: 'blob',
    });
    const contentType = String(resp.headers?.['content-type'] || '').toLowerCase();
    const blob = resp.data as Blob;
    if (contentType.includes('audio/')) {
      return { ok: true, audioBlob: blob };
    }
    try {
      const text = await blob.text();
      const json = JSON.parse(text);
      return {
        ok: false,
        fallback: true,
        previewText: json?.previewText,
        reason: json?.reason,
      };
    } catch {
      return { ok: false, fallback: true };
    }
  },
  toggleStatus: (isActive: boolean) => api.post<{ ok: boolean; isActive: boolean; settings?: BeeSettingsItem }>('/api/ai-farm/bee/toggle-status', { isActive }).then((r) => r.data),
  
  getCalls: (params?: { page?: number; limit?: number; outcome?: string; agent?: string; search?: string; from?: string; to?: string }) =>
    api.get<{ ok: boolean; records: BeeCallLogItem[]; total: number; totalPages: number }>('/api/ai-farm/bee/calls', { params }).then((r) => r.data),
  getCallDetail: (id: string) =>
    api.get<{ ok: boolean; call: BeeCallLogItem }>(`/api/ai-farm/bee/calls/${id}`).then((r) => r.data),
  updateCallOutcome: (id: string, outcome: string) =>
    api.patch<{ ok: boolean; count: number }>(`/api/ai-farm/bee/calls/${id}`, { outcome }).then((r) => r.data),
  classifyCallStageTwo: (id: string) =>
    api.post<{ ok: boolean; message: string; call: BeeCallLogItem }>(`/api/ai-farm/bee/calls/${id}/classify`).then((r) => r.data),

  getQueue: (
    status?: string,
    filters?: { expiresFrom?: string; expiresTo?: string; callStatus?: string }
  ) =>
    api
      .get<{ ok: boolean; items: BeeQueueItem[] }>('/api/ai-farm/bee/queue', {
        params: { status, ...filters },
      })
      .then((r) => r.data),
  callNow: (queueItemId: string) =>
    api.post<{ ok: boolean; callResult: any }>('/api/ai-farm/bee/queue/call-now', { queueItemId }).then((r) => r.data),
  skipQueueItem: (queueItemId: string, reason?: string) =>
    api.post<{ ok: boolean; count: number }>('/api/ai-farm/bee/queue/skip', { queueItemId, reason }).then((r) => r.data),
  rescheduleQueueItem: (queueItemId: string, scheduledFor: string) =>
    api.patch<{ ok: boolean; item: BeeQueueItem }>(`/api/ai-farm/bee/queue/${queueItemId}/reschedule`, { scheduledFor }).then((r) => r.data),

  getAgents: () =>
    api.get<BeeAgentsResponse>('/api/ai-farm/bee/agents').then((r) => r.data),
  getSampleJobs: (params?: { search?: string; limit?: number; offset?: number; jobId?: string }) =>
    api
      .get<{
        ok: boolean;
        jobs: BeeSampleJobContext[];
        total: number;
        hasMore: boolean;
        offset: number;
        limit: number;
      }>('/api/ai-farm/bee/sample-jobs', { params })
      .then((r) => r.data),
  getPreviewJobs: () =>
    api
      .get<{
        ok: boolean;
        jobTypes: PreviewJobTypeMeta[];
        jobs: PreviewJob[];
      }>('/api/ai-farm/bee/preview-jobs')
      .then((r) => r.data),
  searchPreviewJobs: (params: { q: string; limit?: number }) =>
    api
      .get<{
        ok: boolean;
        jobs: PreviewJob[];
      }>('/api/ai-farm/bee/jobs/search', { params })
      .then((r) => r.data),
  createAgent: (data: Partial<BeeAgentItem>) =>
    api.post<{ ok: boolean; agent: BeeAgentItem; engineSync?: any }>('/api/ai-farm/bee/agents', data).then((r) => r.data),
  updateAgent: (id: string, data: Partial<BeeAgentItem>) =>
    api.put<{ ok: boolean; agent: BeeAgentItem; engineSync?: any }>(`/api/ai-farm/bee/agents/${id}`, data).then((r) => r.data),
  deleteAgent: (id: string) =>
    api.delete<{ ok: boolean; deleted: boolean }>(`/api/ai-farm/bee/agents/${id}`).then((r) => r.data),
  triggerTestCall: (
    phoneNumberOrPayload: string | BeeTestCallPayload,
    agentId?: string
  ) => {
    const payload: BeeTestCallPayload =
      typeof phoneNumberOrPayload === 'string'
        ? { phoneNumber: phoneNumberOrPayload, toNumber: phoneNumberOrPayload, agentId }
        : phoneNumberOrPayload;
    return api
      .post<BeeTestCallResponse>('/api/ai-farm/bee/agents/test-call', payload)
      .then((r) => r.data);
  },

  getPlans: () =>
    api.get<{ ok: boolean; plans: BeePlanItem[] }>('/api/ai-farm/bee/plans').then((r) => r.data),
  createPlan: (data: Partial<BeePlanItem>) =>
    api.post<{ ok: boolean; plan: BeePlanItem }>('/api/ai-farm/bee/plans', data).then((r) => r.data),
  updatePlan: (id: string, data: Partial<BeePlanItem>) =>
    api.put<{ ok: boolean; plan: BeePlanItem }>(`/api/ai-farm/bee/plans/${id}`, data).then((r) => r.data),
  deletePlan: (id: string) =>
    api.delete<{ ok: boolean }>(`/api/ai-farm/bee/plans/${id}`).then((r) => r.data),

  getJobTypeWarranties: () =>
    api.get<{ ok: boolean; jobTypeWarranties: JobTypeWarrantyItem[] }>('/api/ai-farm/bee/job-type-warranties').then((r) => r.data),
  updateJobTypeWarranties: (jobTypeWarranties: JobTypeWarrantyItem[]) =>
    api.put<{ ok: boolean; jobTypeWarranties: JobTypeWarrantyItem[] }>('/api/ai-farm/bee/job-type-warranties', { jobTypeWarranties }).then((r) => r.data),
  syncWarranties: () =>
    api.post<{ ok: boolean; result: any }>('/api/ai-farm/bee/warranties/sync').then((r) => r.data),

  getDnc: () =>
    api.get<{ ok: boolean; dncList: BeeDncItem[] }>('/api/ai-farm/bee/dnc').then((r) => r.data),
  addDnc: (phone_number: string, reason?: string) =>
    api.post<{ ok: boolean; entry: BeeDncItem }>('/api/ai-farm/bee/dnc', { phone_number, reason }).then((r) => r.data),
  deleteDnc: (id: string) =>
    api.delete<{ ok: boolean }>(`/api/ai-farm/bee/dnc/${id}`).then((r) => r.data),

  getSettings: () =>
    api.get<{ ok: boolean; settings: BeeSettingsItem }>('/api/ai-farm/bee/settings').then((r) => r.data),
  updateSettings: (data: Partial<BeeSettingsItem>) =>
    api.put<{ ok: boolean; settings: BeeSettingsItem }>('/api/ai-farm/bee/settings', data).then((r) => r.data),

  // Bee Phone System
  getPhoneNumbers: () =>
    api
      .get<{ ok: boolean; phoneNumbers: BeeAvailablePhoneNumber[] }>('/api/ai-farm/bee/phone-numbers')
      .then((r) => r.data),
  buyPhoneNumber: (data: { areaCode?: string; name?: string; provider?: string }) =>
    api
      .post<{ ok: boolean; phoneNumber: BeeAvailablePhoneNumber }>('/api/ai-farm/bee/phone-numbers/buy', data)
      .then((r) => r.data),
  releasePhoneNumber: (id: string) =>
    api
      .delete<{ ok: boolean; released: boolean }>(`/api/ai-farm/bee/phone-numbers/${id}`)
      .then((r) => r.data),
};

