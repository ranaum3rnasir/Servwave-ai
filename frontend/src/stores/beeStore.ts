import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { registerStoreReset } from '@/lib/storeReset';
import { clearRetiredBeeStorage } from '@/lib/useIsBeeAllowed';

clearRetiredBeeStorage();
import {
  beeApi,
  BeeMetricsResponse,
  BeeCallLogItem,
  BeeQueueItem,
  BeeAgentItem,
  BeeAvailablePhoneNumber,
  BeeSampleJobContext,
  BeeTestCallPayload,
  BeeTestCallResponse,
  BeePlanItem,
  BeeDncItem,
  BeeSettingsItem,
} from '@/lib/api/bee';

interface BeeState {
  // Navigation
  activeTab: 'home' | 'calls' | 'queue' | 'skipped_archived' | 'agents' | 'plans' | 'dnc' | 'setup';
  setActiveTab: (tab: 'home' | 'calls' | 'queue' | 'skipped_archived' | 'agents' | 'plans' | 'dnc' | 'setup') => void;

  // Global loading
  isLoading: boolean;
  isLoadingAgents: boolean;
  hasLoadedAgents: boolean;
  isLoadingCalls: boolean;
  hasLoadedCalls: boolean;
  callsError: string | null;
  isLoadingSettings: boolean;
  hasLoadedSettings: boolean;
  error: string | null;

  // Home
  metrics: BeeMetricsResponse | null;
  homeDateRange: string;
  setHomeDateRange: (range: string) => Promise<void>;
  homeAgentFilter: string;
  setHomeAgentFilter: (agent: string) => void;
  loadMetrics: (range?: string) => Promise<void>;

  // Call Logs
  calls: BeeCallLogItem[];
  callsTotal: number;
  callsPage: number;
  callsPageSize: number;
  callsFilterOutcome: string;
  callsFilterAgent: string;
  callsSearch: string;
  selectedCallDetail: BeeCallLogItem | null;
  loadCalls: (page?: number, limit?: number, extra?: { from?: string; to?: string }) => Promise<void>;
  setCallsFilterOutcome: (outcome: string) => void;
  setCallsFilterAgent: (agent: string) => void;
  setCallsFilters: (filters: { outcome?: string; agent?: string }) => void;
  setCallsSearch: (search: string) => void;
  openCallDetail: (call: BeeCallLogItem) => void;
  closeCallDetail: () => void;

  // Queue
  queueItems: BeeQueueItem[];
  skippedItems: BeeQueueItem[];
  archivedItems: BeeQueueItem[];
  loadQueue: (filters?: { expiresFrom?: string; expiresTo?: string; callStatus?: string }) => Promise<void>;
  callNow: (queueItemId: string) => Promise<void>;
  skipQueueItem: (queueItemId: string, reason?: string) => Promise<void>;
  rescheduleQueueItem: (queueItemId: string, scheduledFor: string) => Promise<void>;

  // Agents
  agents: BeeAgentItem[];
  availableNumbers: BeeAvailablePhoneNumber[];
  sampleJobs: BeeSampleJobContext[];
  agentCompanyName: string;
  agentLimit: number;
  masterPromptTemplate: string;
  loadAgents: () => Promise<void>;
  createAgent: (data: Partial<BeeAgentItem>) => Promise<void>;
  updateAgent: (id: string, data: Partial<BeeAgentItem>) => Promise<void>;
  deleteAgent: (id: string) => Promise<void>;
  testCall: (phone: string, agentId?: string) => Promise<string>;
  triggerTestCallFull: (payload: BeeTestCallPayload) => Promise<BeeTestCallResponse>;

  // Phone Numbers (Dedicated Bee Phone System)
  loadPhoneNumbers: () => Promise<void>;
  buyPhoneNumber: (data: { areaCode?: string; name?: string; provider?: string }) => Promise<BeeAvailablePhoneNumber>;
  releasePhoneNumber: (id: string) => Promise<void>;

  // Plans
  plans: BeePlanItem[];
  loadPlans: () => Promise<void>;
  createPlan: (data: Partial<BeePlanItem>) => Promise<void>;
  updatePlan: (id: string, data: Partial<BeePlanItem>) => Promise<void>;
  deletePlan: (id: string) => Promise<void>;

  // Job Type Warranties
  jobTypeWarranties: import('@/lib/api/bee').JobTypeWarrantyItem[];
  loadJobTypeWarranties: () => Promise<void>;
  saveJobTypeWarranties: (items: import('@/lib/api/bee').JobTypeWarrantyItem[]) => Promise<void>;
  syncWarranties: () => Promise<void>;

  // DNC
  dncList: BeeDncItem[];
  loadDnc: () => Promise<void>;
  addDnc: (phone: string, reason?: string) => Promise<void>;
  deleteDnc: (id: string) => Promise<void>;

  // Setup
  settings: BeeSettingsItem | null;
  setupDone: number[];
  setSetupDone: (done: number[]) => void;
  loadSettings: () => Promise<void>;
  updateSettings: (data: Partial<BeeSettingsItem>) => Promise<void>;
}

let latestMetricsSeq = 0;
let metricsInFlight = false;

export const useBeeStore = create<BeeState>()(
  persist(
    (set, get) => ({
      activeTab: 'home',
      setActiveTab: (tab) => set({ activeTab: tab }),

      isLoading: false,
      isLoadingAgents: false,
      hasLoadedAgents: false,
      isLoadingCalls: false,
      hasLoadedCalls: false,
      callsError: null,
      isLoadingSettings: false,
      hasLoadedSettings: false,
      error: null,
      setupDone: [0, 0, 0, 0, 0, 0, 0],
      setSetupDone: (done) => set({ setupDone: done }),

      // Home
      metrics: null,
      homeDateRange: '7d',
      homeAgentFilter: 'all',
      setHomeDateRange: async (range: string) => {
        set({ homeDateRange: range });
        await get().loadMetrics(range);
      },
      setHomeAgentFilter: (agent: string) => set({ homeAgentFilter: agent }),
      loadMetrics: async (range?: string) => {
        const targetRange = range || get().homeDateRange;
        if (!range && metricsInFlight) return;
        metricsInFlight = true;
        const reqSeq = ++latestMetricsSeq;
        try {
          if (!get().metrics) set({ isLoading: true, error: null });
          const data = await beeApi.getMetrics(targetRange);
          if (reqSeq !== latestMetricsSeq || get().homeDateRange !== targetRange) {
            return;
          }
          set({ metrics: data, isLoading: false, error: null });
        } catch (err: any) {
          const errMsg =
            err.response?.data?.error === 'FEATURE_DISABLED'
              ? 'Bee is not enabled for your organization.'
              : err.response?.data?.message || err.response?.data?.error || err.message || 'Failed to load Bee metrics';
          if (!get().metrics) {
            set({ metrics: null, error: errMsg, isLoading: false });
          } else {
            set({ error: errMsg, isLoading: false });
          }
        } finally {
          metricsInFlight = false;
        }
      },

      // Calls
      calls: [],
      callsTotal: 0,
      callsPage: 1,
      callsPageSize: 25,
      callsFilterOutcome: 'all',
      callsFilterAgent: 'all',
      callsSearch: '',
      selectedCallDetail: null,
      loadCalls: async (page, limit, extra) => {
        try {
          set({
            isLoadingCalls: true,
            callsError: null,
            ...(get().calls.length === 0 ? { isLoading: true, error: null } : {}),
          });
          const { callsFilterOutcome, callsFilterAgent, callsSearch, callsPage, callsPageSize } = get();
          const targetPage = page ?? callsPage;
          const targetLimit = limit ?? callsPageSize;
          const res = await beeApi.getCalls({
            page: targetPage,
            limit: targetLimit,
            outcome: callsFilterOutcome,
            agent: callsFilterAgent,
            search: callsSearch,
            from: extra?.from,
            to: extra?.to,
          });
          set({
            calls: res.records,
            callsTotal: res.total,
            callsPage: targetPage,
            callsPageSize: targetLimit,
            isLoading: false,
            isLoadingCalls: false,
            hasLoadedCalls: true,
            callsError: null,
          });
        } catch (err: any) {
          const msg = err.message || 'Failed to load call logs';
          set({
            error: msg,
            callsError: msg,
            isLoading: false,
            isLoadingCalls: false,
          });
        }
      },
  setCallsFilterOutcome: (outcome) => {
    set({ callsFilterOutcome: outcome });
    get().loadCalls(1);
  },
  setCallsFilterAgent: (agent) => {
    set({ callsFilterAgent: agent });
    get().loadCalls(1);
  },
  setCallsFilters: ({ outcome, agent }) => {
    set((state) => ({
      callsFilterOutcome: outcome !== undefined ? outcome : state.callsFilterOutcome,
      callsFilterAgent: agent !== undefined ? agent : state.callsFilterAgent,
    }));
    get().loadCalls(1);
  },
  setCallsSearch: (search) => {
    set({ callsSearch: search });
    get().loadCalls(1);
  },
  openCallDetail: (call) => {
    set({ selectedCallDetail: call });
    beeApi
      .getCallDetail(call.id)
      .then((res) => {
        if (res?.call) {
          const freshAudioUrl = res.call.audio_url || call.audio_url;
          const freshTranscript =
            Array.isArray(res.call.transcript) && res.call.transcript.length > 0
              ? res.call.transcript
              : call.transcript;
          const freshDuration = res.call.duration_seconds || call.duration_seconds;
          const freshSummary = res.call.ai_summary || call.ai_summary;
          set((state) => {
            if (!state.selectedCallDetail || state.selectedCallDetail.id !== call.id) {
              return state;
            }
            const merged: BeeCallLogItem = {
              ...state.selectedCallDetail,
              audio_url: freshAudioUrl,
              transcript: freshTranscript,
              duration_seconds: freshDuration,
              ai_summary: freshSummary,
              sum: freshSummary || state.selectedCallDetail.sum,
              task: res.call.task ?? state.selectedCallDetail.task,
              task_id: res.call.task_id ?? state.selectedCallDetail.task_id,
              task_number: res.call.task_number ?? state.selectedCallDetail.task_number,
              task_title: res.call.task_title ?? state.selectedCallDetail.task_title,
              task_status: res.call.task_status ?? state.selectedCallDetail.task_status,
            };
            return {
              selectedCallDetail: merged,
              calls: state.calls.map((c) => (c.id === call.id ? merged : c)),
            };
          });
        }
      })
      .catch(() => {});
  },
  closeCallDetail: () => set({ selectedCallDetail: null }),

  // Queue
  queueItems: [],
  skippedItems: [],
  archivedItems: [],
  loadQueue: async (filters) => {
    try {
      if (get().queueItems.length === 0 && get().skippedItems.length === 0 && get().archivedItems.length === 0) {
        set({ isLoading: true, error: null });
      }
      if (filters && (filters.expiresFrom || filters.expiresTo || filters.callStatus)) {
        const res = await beeApi.getQueue('all', filters);
        set({
          queueItems: res.items,
          isLoading: false,
        });
        return;
      }
      const [scheduledRes, skippedRes, archivedRes] = await Promise.all([
        beeApi.getQueue('scheduled'),
        beeApi.getQueue('skipped'),
        beeApi.getQueue('archived'),
      ]);
      set({
        queueItems: scheduledRes.items,
        skippedItems: skippedRes.items,
        archivedItems: archivedRes.items,
        isLoading: false,
      });
    } catch (err: any) {
      set({ error: err.message || 'Failed to load queue', isLoading: false });
    }
  },
  callNow: async (queueItemId) => {
    try {
      const targetQueueItem = get().queueItems.find((q) => q.id === queueItemId);
      const rawQueueAgentId = (targetQueueItem as any)?.agent_id || (targetQueueItem as any)?.assigned_agent_id;
      // Optimistically mark the item as in progress so the UI responds instantly
      set((state) => ({
        queueItems: state.queueItems.map((q) =>
          q.id === queueItemId ? ({ ...q, status: 'in_progress' } as BeeQueueItem) : q
        ),
        skippedItems: state.skippedItems.map((q) =>
          q.id === queueItemId ? ({ ...q, status: 'in_progress' } as BeeQueueItem) : q
        ),
        archivedItems: state.archivedItems.map((q) =>
          q.id === queueItemId ? ({ ...q, status: 'in_progress' } as BeeQueueItem) : q
        ),
        agents: rawQueueAgentId
          ? state.agents.map((ag) =>
              ag.id === rawQueueAgentId
                ? { ...ag, calls_today: (ag.calls_today || 0) + 1 }
                : ag
            )
          : state.agents,
      }));
      await beeApi.callNow(queueItemId);
      // Refresh queue, call logs and metrics in the background (non-blocking)
      void get().loadQueue();
      void get().loadCalls(1);
      void get().loadMetrics();
    } catch (err: any) {
      set({ error: err.message || 'Call trigger failed' });
      void get().loadQueue();
      throw err;
    }
  },
  skipQueueItem: async (queueItemId, reason) => {
    try {
      await beeApi.skipQueueItem(queueItemId, reason);
      await get().loadQueue();
    } catch (err: any) {
      set({ error: err.message || 'Skip failed' });
    }
  },
  rescheduleQueueItem: async (queueItemId, scheduledFor) => {
    const prevQueue = get().queueItems;
    set((state) => ({
      queueItems: state.queueItems.map((q) =>
        q.id === queueItemId
          ? ({
              ...q,
              scheduled_for: scheduledFor,
              original_scheduled_for: q.original_scheduled_for || q.scheduled_for,
              is_rescheduled: true,
              rescheduled_at: new Date().toISOString(),
            } as BeeQueueItem)
          : q
      ),
    }));

    try {
      const res = await beeApi.rescheduleQueueItem(queueItemId, scheduledFor);
      if (res?.item) {
        set((state) => ({
          queueItems: state.queueItems.map((q) => (q.id === queueItemId ? res.item : q)),
        }));
      }
      void get().loadQueue();
    } catch (err: any) {
      set({ queueItems: prevQueue, error: err.message || 'Reschedule failed' });
      throw err;
    }
  },

  // Agents
  agents: [],
  availableNumbers: [],
  sampleJobs: [],
  agentCompanyName: '',
  agentLimit: 5,
  masterPromptTemplate: '',
  loadAgents: async () => {
    try {
      if (get().agents.length === 0) set({ isLoading: true, isLoadingAgents: true, error: null });
      else set({ isLoadingAgents: true });
      const res = await beeApi.getAgents();
      set({
        agents: res.agents || [],
        availableNumbers: res.availableNumbers || [],
        sampleJobs: res.sampleJobs || [],
        agentCompanyName: res.companyName || '',
        agentLimit: res.agentLimit ?? 5,
        masterPromptTemplate: res.masterPromptTemplate || '',
        isLoading: false,
        isLoadingAgents: false,
        hasLoadedAgents: true,
      });
    } catch (err: any) {
      set({
        error: err.message || 'Failed to load agents',
        isLoading: false,
        isLoadingAgents: false,
        hasLoadedAgents: true,
      });
    }
  },
  createAgent: async (data) => {
    try {
      await beeApi.createAgent(data);
      await get().loadAgents();
    } catch (err: any) {
      set({ error: err.message || 'Failed to deploy agent' });
      throw err;
    }
  },
  updateAgent: async (id, data) => {
    try {
      await beeApi.updateAgent(id, data);
      await get().loadAgents();
    } catch (err: any) {
      set({ error: err.message || 'Failed to update agent' });
      throw err;
    }
  },
  deleteAgent: async (id) => {
    try {
      await beeApi.deleteAgent(id);
      await get().loadAgents();
    } catch (err: any) {
      set({ error: err.message || 'Failed to delete agent' });
      throw err;
    }
  },
  testCall: async (phone, agentId) => {
    const res = await beeApi.triggerTestCall(phone, agentId);
    if (res.ok && agentId) {
      set((state) => ({
        agents: state.agents.map((ag) =>
          ag.id === agentId ? { ...ag, calls_today: (ag.calls_today || 0) + 1 } : ag
        ),
      }));
    }
    return res.message || 'Test call initiated.';
  },
  triggerTestCallFull: async (payload) => {
    try {
      const res = await beeApi.triggerTestCall(payload);
      if (res.ok && payload.agentId) {
        set((state) => ({
          agents: state.agents.map((ag) =>
            ag.id === payload.agentId ? { ...ag, calls_today: (ag.calls_today || 0) + 1 } : ag
          ),
        }));
      }
      return res;
    } catch (err: any) {
      if (err.response?.data) {
        return err.response.data as BeeTestCallResponse;
      }
      throw err;
    }
  },

  // Phone Numbers (Dedicated Bee Phone System)
  loadPhoneNumbers: async () => {
    try {
      const res = await beeApi.getPhoneNumbers();
      if (res.ok) {
        set({ availableNumbers: res.phoneNumbers || [] });
      }
    } catch (err: any) {
      console.error('Failed to load Bee phone numbers:', err);
    }
  },
  buyPhoneNumber: async (data) => {
    try {
      const res = await beeApi.buyPhoneNumber(data);
      if (res.ok && res.phoneNumber) {
        set((state) => ({
          availableNumbers: [res.phoneNumber, ...state.availableNumbers.filter((n) => n.id !== res.phoneNumber.id)],
        }));
        return res.phoneNumber;
      }
      throw new Error('Failed to buy phone number');
    } catch (err: any) {
      console.error('Failed to buy phone number:', err);
      throw err;
    }
  },
  releasePhoneNumber: async (id) => {
    try {
      await beeApi.releasePhoneNumber(id);
      set((state) => ({
        availableNumbers: state.availableNumbers.filter((n) => n.id !== id),
      }));
    } catch (err: any) {
      console.error('Failed to release phone number:', err);
      throw err;
    }
  },

  // Plans
  plans: [],
  loadPlans: async () => {
    try {
      if (get().plans.length === 0) set({ isLoading: true, error: null });
      const res = await beeApi.getPlans();
      set({ plans: res.plans, isLoading: false });
    } catch (err: any) {
      set({ error: err.message || 'Failed to load warranty plans', isLoading: false });
    }
  },
  createPlan: async (data) => {
    try {
      await beeApi.createPlan(data);
      await get().loadPlans();
    } catch (err: any) {
      set({ error: err.message || 'Failed to create plan' });
      throw err;
    }
  },
  updatePlan: async (id, data) => {
    try {
      await beeApi.updatePlan(id, data);
      await get().loadPlans();
    } catch (err: any) {
      set({ error: err.message || 'Failed to update plan' });
      throw err;
    }
  },
  deletePlan: async (id) => {
    try {
      await beeApi.deletePlan(id);
      await get().loadPlans();
    } catch (err: any) {
      set({ error: err.message || 'Failed to delete plan' });
      throw err;
    }
  },

  // Job Type Warranties
  jobTypeWarranties: [],
  loadJobTypeWarranties: async () => {
    try {
      const res = await beeApi.getJobTypeWarranties();
      set({ jobTypeWarranties: res.jobTypeWarranties });
    } catch (err: any) {
      set({ error: err.message || 'Failed to load job type warranties' });
    }
  },
  saveJobTypeWarranties: async (items) => {
    try {
      const res = await beeApi.updateJobTypeWarranties(items);
      set({ jobTypeWarranties: res.jobTypeWarranties });
      void get().loadQueue();
      void get().loadMetrics();
    } catch (err: any) {
      set({ error: err.message || 'Failed to save job type warranties' });
      throw err;
    }
  },
  syncWarranties: async () => {
    try {
      await beeApi.syncWarranties();
      await Promise.all([
        get().loadJobTypeWarranties(),
        get().loadMetrics(),
        get().loadQueue(),
      ]);
    } catch (err: any) {
      set({ error: err.message || 'Failed to sync warranties' });
      throw err;
    }
  },

  // DNC
  dncList: [],
  loadDnc: async () => {
    try {
      if (get().dncList.length === 0) set({ isLoading: true, error: null });
      const res = await beeApi.getDnc();
      set({ dncList: res.dncList, isLoading: false });
    } catch (err: any) {
      set({ error: err.message || 'Failed to load DNC list', isLoading: false });
    }
  },
  addDnc: async (phone, reason) => {
    try {
      await beeApi.addDnc(phone, reason);
      await get().loadDnc();
    } catch (err: any) {
      set({ error: err.message || 'Failed to add DNC number' });
      throw err;
    }
  },
  deleteDnc: async (id) => {
    const prevList = get().dncList;
    // Optimistic removal so UI updates immediately
    set({
      dncList: prevList.filter((item) => item.id !== id && item.phone_number !== id),
      error: null,
    });
    try {
      await beeApi.deleteDnc(id);
      await get().loadDnc();
    } catch (err: any) {
      // Rollback on failure
      set({ dncList: prevList, error: err.response?.data?.error || err.message || 'Failed to delete DNC number' });
      throw err;
    }
  },

  // Setup
  settings: null,
  loadSettings: async () => {
    try {
      set({
        isLoadingSettings: true,
        ...(!get().settings ? { isLoading: true, error: null } : {}),
      });
      const res = await beeApi.getSettings();
      const cfgDone = res.settings?.setup_config?.setupDone;
      set({
        settings: res.settings,
        ...(Array.isArray(cfgDone) && cfgDone.length > 0 ? { setupDone: cfgDone } : {}),
        isLoading: false,
        isLoadingSettings: false,
        hasLoadedSettings: true,
      });
    } catch (err: any) {
      set({ error: err.message || 'Failed to load settings', isLoading: false, isLoadingSettings: false });
    }
  },
  updateSettings: async (data) => {
    try {
      const res = await beeApi.updateSettings(data);
      const cfgDone = res.settings?.setup_config?.setupDone;
      const updatedJobRules = res.settings?.job_type_warranties;
      set({
        settings: res.settings,
        ...(Array.isArray(cfgDone) && cfgDone.length > 0 ? { setupDone: cfgDone } : {}),
        ...(Array.isArray(updatedJobRules) && updatedJobRules.length > 0
          ? { jobTypeWarranties: updatedJobRules }
          : {}),
      });
      void get().loadQueue();
      void get().loadMetrics();
    } catch (err: any) {
      set({ error: err.message || 'Failed to save settings' });
      throw err;
    }
  },
    }),
    {
      name: 'servwave_bee_store',
      partialize: (state) => ({
        activeTab: state.activeTab,
        homeDateRange: state.homeDateRange,
        homeAgentFilter: state.homeAgentFilter,
        callsFilterOutcome: state.callsFilterOutcome,
      }),
    }
  )
);

// Register account-scoped store reset on logout
registerStoreReset(() => {
  useBeeStore.persist.clearStorage();
  useBeeStore.setState({
    metrics: null,
    calls: [],
    callsTotal: 0,
    callsPage: 1,
    callsFilterOutcome: 'all',
    callsFilterAgent: 'all',
    callsSearch: '',
    selectedCallDetail: null,
    queueItems: [],
    skippedItems: [],
    archivedItems: [],
    agents: [],
    availableNumbers: [],
    sampleJobs: [],
    agentCompanyName: '',
    agentLimit: 5,
    masterPromptTemplate: '',
    plans: [],
    jobTypeWarranties: [],
    dncList: [],
    settings: null,
    setupDone: [0, 0, 0, 0, 0, 0, 0],
    isLoading: false,
    isLoadingAgents: false,
    hasLoadedAgents: false,
    error: null,
  });
});

