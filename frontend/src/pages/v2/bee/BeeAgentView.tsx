import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useBeeStore } from '@/stores/beeStore';
import { BeeHomeTab } from './tabs/BeeHomeTab';
import { BeeCallLogTab } from './tabs/BeeCallLogTab';
import { BeeQueueTab } from './tabs/BeeQueueTab';
import { BeeSkippedArchivedTab } from './tabs/BeeSkippedArchivedTab';
import { BeeAgentsTab } from './tabs/BeeAgentsTab';
import { BeeWarrantyPlansTab } from './tabs/BeeWarrantyPlansTab';
import { BeeDncTab } from './tabs/BeeDncTab';
import { BeeSetupTab } from './tabs/BeeSetupTab';
import { BeeCallDrawer } from './components/BeeCallDrawer';
import { BeeUsageModal } from './components/BeeUsageModal';
import {
  useBeeMinutePacksQuery,
  useBeePlansQuery,
  useBeeUsageHistoryQuery,
  useBeeUsageQuery,
} from '@/lib/api/beeUsage';
import { getStatusPresentation, isBeeUsagePaused } from '@/lib/bee/beeUsageConfig';
import {
  LayoutDashboard,
  PhoneCall,
  ListOrdered,
  Archive,
  Bot,
  ShieldCheck,
  PhoneOff,
  SlidersHorizontal,
  ChevronRight,
  ChevronDown,
  AlertCircle,
  AlertTriangle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { useAgentStatus, useAgentDeactivateControl } from '@/lib/ai-center/agentStatus';
import { AgentStatusChip } from '@/components/ai-center/AgentStatusChip';
import { DeactivateConfirm } from '@/components/ai-center/AgentControls';
import { cn } from '@/lib/utils';

export const BeeAgentView: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    activeTab,
    setActiveTab,
    loadMetrics,
    settings,
    loadSettings,
    setupDone,
    error,
  } = useBeeStore();

  // Activate the Call Log or Call Queue tab automatically when URL specifies tab or filter params
  React.useEffect(() => {
    const tabParam = searchParams.get('tab');
    const hasQueueFilterParams =
      searchParams.has('expiresFrom') ||
      searchParams.has('expiresTo') ||
      searchParams.has('callStatus');
    if (tabParam === 'setup' && activeTab !== 'setup') {
      setActiveTab('setup');
      return;
    }
    if ((tabParam === 'queue' || hasQueueFilterParams) && activeTab !== 'queue') {
      setActiveTab('queue');
      return;
    }
    const hasFilterParams =
      searchParams.has('from') ||
      searchParams.has('to') ||
      searchParams.getAll('outcome').length > 0 ||
      searchParams.getAll('time').length > 0;
    if ((tabParam === 'calls' || hasFilterParams) && activeTab !== 'calls') {
      setActiveTab('calls');
    }
  }, [searchParams, activeTab, setActiveTab]);

  const agentStatus = useAgentStatus('bee');
  const deactivateControl = useAgentDeactivateControl('bee');

  const [isStatusPopoverOpen, setIsStatusPopoverOpen] = useState(false);
  const [isDeactivateModalOpen, setIsDeactivateModalOpen] = useState(false);
  const [isUsageModalOpen, setIsUsageModalOpen] = useState(false);

  const { data: beeUsage } = useBeeUsageQuery();
  const { data: minutePacks = [] } = useBeeMinutePacksQuery();
  const { data: planOptions = [] } = useBeePlansQuery();
  const { data: usageHistory = [] } = useBeeUsageHistoryQuery(3);
  const isUsagePaused = beeUsage ? isBeeUsagePaused(beeUsage.status) : false;
  const usageBannerText = beeUsage ? getStatusPresentation(beeUsage).bannerText : undefined;

  const handleConfirmDeactivate = () => {
    setIsDeactivateModalOpen(false);
    deactivateControl.setActive?.(false);
  };

  React.useEffect(() => {
    loadMetrics();
    loadSettings();

    const intervalId = setInterval(() => {
      loadMetrics();
    }, 10000);

    const handleSync = () => {
      if (document.visibilityState === 'visible') {
        loadMetrics();
      }
    };
    window.addEventListener('focus', handleSync);
    document.addEventListener('visibilitychange', handleSync);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', handleSync);
      document.removeEventListener('visibilitychange', handleSync);
    };
  }, [loadMetrics, loadSettings]);

  const totalSteps = 7;
  const currentDoneList =
    settings?.setup_config?.setupDone && Array.isArray(settings.setup_config.setupDone)
      ? settings.setup_config.setupDone.slice(0, totalSteps)
      : (setupDone || [0, 0, 0, 0, 0, 0, 0]).slice(0, totalSteps);
  const doneCount = currentDoneList.filter((d: number) => d === 1).length;
  const isAllDone = doneCount >= totalSteps;
  const isLive = agentStatus.status === 'active';

  const tabs = [
    { value: 'home', label: 'Home', icon: LayoutDashboard },
    { value: 'calls', label: 'Call Log', icon: PhoneCall },
    { value: 'queue', label: 'Queue', icon: ListOrdered },
    { value: 'skipped_archived', label: 'Skipped & Archived', icon: Archive },
    { value: 'agents', label: 'Agents', icon: Bot },
    { value: 'plans', label: 'Warranty Plans', icon: ShieldCheck },
    { value: 'dnc', label: 'Do Not Call', icon: PhoneOff },
    { value: 'setup', label: 'Setup', icon: SlidersHorizontal },
  ];

  return (
    <div className="w-full space-y-3.5 -mt-2">
      {/* Breadcrumbs matching Mockup */}
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <button
          type="button"
          onClick={() => navigate('/ai-farm')}
          className="hover:text-foreground font-medium transition-colors cursor-pointer"
        >
          AI Agentic Farm
        </button>
        <ChevronRight className="h-3 w-3 text-muted-foreground/50 shrink-0" />
        <span className="font-semibold text-foreground">Warranty Agent</span>
      </div>

      {/* Title Bar matching Mockup design */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 py-1">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-12 w-12 rounded-2xl bg-surface-light border border-border/80 shadow-xs flex items-center justify-center shrink-0 p-1.5 overflow-hidden">
            <img
              src="/ai-center/agents/bee.png"
              alt="Bee Agent"
              className="h-9 w-9 object-contain"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
                if (e.currentTarget.parentElement) {
                  e.currentTarget.parentElement.innerHTML =
                    '<span class="text-2xl select-none">🐝</span>';
                }
              }}
            />
          </div>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground leading-tight">
              Warranty Agent
            </h1>
            <p className="text-xs text-muted-foreground mt-0.5 truncate sm:whitespace-normal">
              Bee calls customers before their warranty ends, offers an extension and finds new work - then hands the office a lead.
            </p>
          </div>
        </div>

        {/* Right Status & Actions (Spider-style Active / Not active mechanism) */}
        <div className="shrink-0 flex items-center self-start sm:self-auto">
          {agentStatus.status === 'loading' ? (
            <Skeleton className="h-9 w-36 rounded-xl" />
          ) : agentStatus.status === 'unknown' ? null : isLive && deactivateControl.setActive ? (
            <Popover open={isStatusPopoverOpen} onOpenChange={setIsStatusPopoverOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="Bee Status"
                  disabled={deactivateControl.saving}
                  className="h-9 w-36 transition-all px-3 flex items-center justify-between cursor-pointer select-none"
                >
                  <AgentStatusChip state="active" />
                  <ChevronDown className="h-4 w-4 opacity-75 shrink-0 text-success-text" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                sideOffset={6}
                pad={1}
                className="z-[160] w-36 overflow-hidden p-1"
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setIsStatusPopoverOpen(false);
                    setIsDeactivateModalOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setIsStatusPopoverOpen(false);
                      setIsDeactivateModalOpen(true);
                    }
                  }}
                  className="w-full flex items-center justify-start gap-2 px-3 py-2 text-xs font-semibold text-danger-text hover:bg-danger-surface hover:text-danger-strong rounded-lg transition-colors cursor-pointer select-none"
                >
                  <span className="h-2 w-2 min-w-[8px] min-h-[8px] rounded-full bg-danger shrink-0" />
                  <span>Deactivate</span>
                </div>
              </PopoverContent>
            </Popover>
          ) : (
            <div aria-label="Bee Status">
              <AgentStatusChip state={isLive ? 'active' : 'not_active'} />
            </div>
          )}
        </div>
      </div>

      {/* Navigation Tabs with Mockup icons and yellow setup steps count */}
      <div className="border-b border-border/80 px-1 overflow-x-auto overflow-y-hidden scrollbar-none [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
        <div role="tablist" className="flex items-center gap-5 sm:gap-6 whitespace-nowrap">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.value;
            const Icon = tab.icon;

            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  if (
                    tab.value !== 'calls' &&
                    tab.value !== 'queue' &&
                    (searchParams.has('tab') ||
                      searchParams.has('from') ||
                      searchParams.has('to') ||
                      searchParams.has('outcome') ||
                      searchParams.has('time') ||
                      searchParams.has('expiresFrom') ||
                      searchParams.has('expiresTo') ||
                      searchParams.has('callStatus'))
                  ) {
                    const next = new URLSearchParams(searchParams);
                    next.delete('tab');
                    next.delete('from');
                    next.delete('to');
                    next.delete('outcome');
                    next.delete('time');
                    next.delete('expiresFrom');
                    next.delete('expiresTo');
                    next.delete('callStatus');
                    setSearchParams(next, { replace: true });
                  }
                  setActiveTab(tab.value as any);
                }}
                className={cn(
                  '-mb-px flex items-center gap-2 pb-2.5 pt-1.5 px-1 text-sm font-semibold transition-colors border-b-2 cursor-pointer select-none',
                  isActive
                    ? 'border-foreground text-foreground font-bold'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                <Icon
                  className={cn(
                    'h-4 w-4 shrink-0',
                    isActive ? 'text-foreground' : 'text-muted-foreground'
                  )}
                />
                <span>{tab.label}</span>
                {tab.value === 'setup' && (
                  <span
                    className={cn(
                      'ml-1 px-1.5 py-0.5 rounded-full text-[11px] font-bold transition-colors select-none',
                      isAllDone
                        ? 'bg-primary/10 text-primary border border-primary/20 dark:bg-primary/20'
                        : 'bg-[#fef3c7] text-[#b45309] border border-[#fde68a] dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-900'
                    )}
                  >
                    {doneCount}/{totalSteps}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Error banner if any */}
      {error && (
        <div className="p-3 bg-danger-surface border border-danger-border text-danger-text text-xs rounded-xl flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Paused usage banner shown across every Bee tab */}
      {isUsagePaused && usageBannerText && (
        <div
          role="alert"
          className="p-3 bg-[#FEE2E2] border border-[#FECACA] text-[#7F1D1D] text-xs rounded-xl flex items-center justify-between gap-3 flex-wrap"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="font-medium">{usageBannerText}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setIsUsageModalOpen(true)}
            className="h-7 px-2.5 text-xs border-[#FCA5A5] bg-white text-[#7F1D1D] hover:bg-red-50"
          >
            {beeUsage?.canManage ? 'Resume Bee' : 'View usage details'}
          </Button>
        </div>
      )}

      {/* Tab Panels */}
      <div className="pt-2">
        {activeTab === 'home' && (
          <BeeHomeTab
            onOpenUsageModal={() => setIsUsageModalOpen(true)}
            onNavigate={(href) => navigate(href)}
          />
        )}
        {activeTab === 'calls' && <BeeCallLogTab />}
        {activeTab === 'queue' && <BeeQueueTab />}
        {activeTab === 'skipped_archived' && <BeeSkippedArchivedTab />}
        {activeTab === 'agents' && <BeeAgentsTab />}
        {activeTab === 'plans' && <BeeWarrantyPlansTab />}
        {activeTab === 'dnc' && <BeeDncTab />}
        {activeTab === 'setup' && <BeeSetupTab />}
      </div>

      {/* Call Detail Right-Side Drawer */}
      <BeeCallDrawer />

      {/* Shared Deactivate Confirmation Dialog */}
      <DeactivateConfirm
        name="Bee"
        warning={agentStatus.copy?.deactivateWarning ?? []}
        open={isDeactivateModalOpen}
        onOpenChange={setIsDeactivateModalOpen}
        onConfirm={handleConfirmDeactivate}
      />

      {/* Bee minutes & spending window */}
      {beeUsage && (
        <BeeUsageModal
          open={isUsageModalOpen}
          onOpenChange={setIsUsageModalOpen}
          usage={beeUsage}
          packs={minutePacks}
          plans={planOptions}
          history={usageHistory}
        />
      )}
    </div>
  );
};

export default BeeAgentView;
