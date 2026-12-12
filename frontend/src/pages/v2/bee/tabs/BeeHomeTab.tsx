import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useBeeStore } from '@/stores/beeStore';
import { requestCall } from '@/lib/communication/phoneTabHandoff';
import { CALL_NOT_SET_UP_MESSAGE, phoneDisplay } from '@/components/contact/contactDisplayPolicy';
import { openDeviceLink, telHref } from '@/components/contact/contactHrefs';
import { useContactPolicyInput } from '@/components/contact/useContactPolicyInput';
import { useAgentStatus } from '@/lib/ai-center/agentStatus';
import { formatSnakeCase } from '@/lib/utils';
import {
  Users,
  PhoneIncoming,
  ListOrdered,
  AlertTriangle,
  Play,
  Rocket,
  Pause,
  Phone,
  Hand,
  Clock,
  Sparkles,
  ShieldAlert,
  ShieldCheck,
  Hammer,
  ArrowUpRight,
  TrendingUp,
  TrendingDown,
  ClipboardList,
  CheckCircle2,
  Check,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Heading } from '@/ui-kit/components/ui/heading';
import { OutcomeBadge as MultiOutcomeBadge } from './BeeCallLogTab';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { token } from '@/design-system';
import { useBeeUsageQuery } from '@/lib/api/beeUsage';
import { beeApi, type BeeJobTypeResponsiveness, type BeeMetricsResponse } from '@/lib/api/bee';
import { BeeUsageMeterCard } from '../components/BeeUsageMeterCard';
import { BeePaygTrackerCard } from '../components/BeePaygTrackerCard';
import { BeeOwnerGraphs } from '../components/BeeOwnerGraphs';
import JobTypeResponsiveness, { type JobTypeStat } from '../components/JobTypeResponsiveness';
import { BeeOpportunitiesByAgentCard } from '../components/BeeOpportunitiesByAgentCard';
import { BeeDateRangeChip, formatBeeDateRangeLabel } from '../components/BeeDateRangeChip';
import {
  CallsPerDayChart,
  CallLogFilter,
  DayRow,
  Outcome,
} from '../components/CallsPerDayChart';

function toLocalYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildCallsPerDayRows(
  raw: Array<{ date: string; dayLabel?: string; outcomes?: Record<string, number> }>,
  rangeEndIso?: string
): DayRow[] {
  if (!raw || raw.length === 0) return [];
  const endDate = rangeEndIso ? new Date(rangeEndIso) : new Date();
  const safeEnd = Number.isNaN(endDate.getTime()) ? new Date() : endDate;

  const byYmd = new Map<string, DayRow>();
  raw.forEach((item, idx) => {
    let ymd = item.date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
      const d = new Date(safeEnd);
      d.setDate(d.getDate() - (raw.length - 1 - idx));
      ymd = toLocalYmd(d);
    }
    const row: DayRow = { date: ymd };
    for (const [k, v] of Object.entries(item.outcomes || {})) {
      row[k as Outcome] = Number(v) || 0;
    }
    byYmd.set(ymd, row);
  });

  const sortedKeys = Array.from(byYmd.keys()).sort();
  const firstKey = sortedKeys[0];
  const lastKey = sortedKeys[sortedKeys.length - 1];
  if (!firstKey || !lastKey) return [];
  const [sy = 1970, sm = 1, sd = 1] = firstKey.split('-').map(Number);
  const [ey = 1970, em = 1, ed = 1] = lastKey.split('-').map(Number);
  const cursor = new Date(sy, sm - 1, sd);
  const last = new Date(ey, em - 1, ed);
  const filled: DayRow[] = [];
  while (cursor <= last) {
    const key = toLocalYmd(cursor);
    filled.push(byYmd.get(key) ?? { date: key });
    cursor.setDate(cursor.getDate() + 1);
  }
  return filled;
}

function buildBeeCallLogsHref(filter: CallLogFilter): string {
  const params = new URLSearchParams();
  params.set('tab', 'calls');
  params.set('from', filter.from);
  params.set('to', filter.to);
  if (filter.outcomes && filter.outcomes.length > 0) {
    for (const o of filter.outcomes) {
      params.append('outcome', o);
    }
  }
  return `/bee?${params.toString()}`;
}

export interface BeeHomeTabProps {
  onOpenUsageModal?: () => void;
  onNavigate?: (href: string) => void;
}

export const BeeHomeTab: React.FC<BeeHomeTabProps> = ({ onOpenUsageModal, onNavigate }) => {
  const {
    data: beeUsage,
    isLoading: isUsageLoading,
    isError: isUsageError,
    refetch: refetchUsage,
  } = useBeeUsageQuery();
  const {
    metrics,
    calls,
    settings,
    setupDone,
    isLoading,
    error,
    setActiveTab,
    homeDateRange,
    setHomeDateRange,
    homeAgentFilter,
    setHomeAgentFilter,
    loadMetrics,
    loadCalls,
    openCallDetail,
    setCallsFilterOutcome,
    setCallsFilters,
  } = useBeeStore();

  const totalSteps = 7;
  const currentDoneList =
    settings?.setup_config?.setupDone && Array.isArray(settings.setup_config.setupDone)
      ? settings.setup_config.setupDone.slice(0, totalSteps)
      : (setupDone || [0, 0, 0, 0, 0, 0, 0]).slice(0, totalSteps);
  const doneCount = currentDoneList.filter((d: number) => d === 1).length;
  const remainingSteps = Math.max(0, totalSteps - doneCount);
  const agentStatus = useAgentStatus('bee');
  const isLive = agentStatus.status === 'active';

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const contactPolicy = useContactPolicyInput();
  const [manualDialedIds, setManualDialedIds] = useState<Set<string>>(() => new Set());
  const [resolvingHumanId, setResolvingHumanId] = useState<string | null>(null);
  const awaitingSystemCallRef = useRef(false);

  useEffect(() => {
    const handleWindowFocus = () => {
      if (awaitingSystemCallRef.current) {
        void loadMetrics(homeDateRange);
      }
    };
    window.addEventListener('focus', handleWindowFocus);
    return () => window.removeEventListener('focus', handleWindowFocus);
  }, [homeDateRange, loadMetrics]);
  const [callsPerDayRange, setCallsPerDayRange] = useState<string | null>(null);
  const [callsPerDayMetrics, setCallsPerDayMetrics] = useState<BeeMetricsResponse | null>(null);
  const [callsPerDayLoading, setCallsPerDayLoading] = useState(false);
  const [jobTypeRange, setJobTypeRange] = useState<string | null>(null);
  const [jobTypeMetrics, setJobTypeMetrics] = useState<BeeJobTypeResponsiveness[] | null>(null);

  const handleJobTypeRangeChange = async (nextRange: string) => {
    setJobTypeRange(nextRange);
    try {
      const data = await beeApi.getMetrics(nextRange);
      if (data.jobTypeResponsiveness) {
        setJobTypeMetrics(data.jobTypeResponsiveness);
      }
    } catch {
      // keep previous data if fetch fails
    }
  };

  const handleCallsPerDayRangeChange = async (nextRange: string) => {
    setCallsPerDayRange(nextRange);
    setCallsPerDayLoading(true);
    try {
      const data = await beeApi.getMetrics(nextRange);
      setCallsPerDayMetrics(data);
    } catch {
      // keep previous chart data if fetch fails
    } finally {
      setCallsPerDayLoading(false);
    }
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  React.useEffect(() => {
    loadCalls(1);
  }, [loadCalls]);

  const funnel = metrics?.funnel ?? null;
  const activeCallsPerDayMetrics = callsPerDayRange ? callsPerDayMetrics : metrics;
  const callsPerDay = activeCallsPerDayMetrics?.callsPerDay ?? [];
  const callsPerDayRows = useMemo(
    () => buildCallsPerDayRows(callsPerDay, activeCallsPerDayMetrics?.callWindow?.end),
    [callsPerDay, activeCallsPerDayMetrics?.callWindow?.end]
  );
  const jobTypeStats: JobTypeStat[] = useMemo(() => {
    const raw = (jobTypeRange ? jobTypeMetrics : undefined) ?? metrics?.jobTypeResponsiveness ?? [];
    return raw.map((r) => {
      const o = r.outcomes;
      return {
        name: formatSnakeCase(r.jobType),
        dialed: r.jobsDialed,
        answerRate: Math.round((r.answerRate || 0) * 100),
        interestRate: Math.round((r.interestRate || 0) * 100),
        outcomes: {
          warranty: o?.['Warranty plan'] ?? (o ? 0 : r.interestedWarranty ?? 0),
          newJob: o?.['New Job'] ?? (o ? 0 : r.interestedNewWork ?? 0),
          needsHuman:
            (o?.['Needs a human'] ?? 0) +
            (o?.['Callback later'] ?? (o ? 0 : r.callbackRequested ?? 0)),
          other:
            (o?.Other ?? (o ? 0 : r.otherAnswered ?? 0)) +
            (o?.['No answer / Machine'] ?? 0),
          otherCoverage: o?.['Has other coverage'] ?? (o ? 0 : r.alreadyCovered ?? 0),
          notInterested:
            (o?.['Not interested'] ?? (o ? 0 : r.notInterested ?? 0)) +
            (o?.['Wrong number'] ?? 0),
          doNotCall: o?.['Do not call'] ?? 0,
        },
      };
    });
  }, [jobTypeRange, jobTypeMetrics, metrics?.jobTypeResponsiveness]);

  const needsHumanList = metrics?.needsHuman ?? [];

  return (
    <div className="space-y-4 font-sans text-text-primary">
      {/* Toast notification */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 bg-ocean-900 text-on-fill px-4 py-2.5 rounded-xl shadow-xl text-xs font-semibold flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2">
          <Sparkles className="h-4 w-4 text-warning" />
          {toastMessage}
        </div>
      )}

      {/* Setup Readiness Banner when Bee is Deactivated */}
      {!isLive && (
        <div className="flex items-center gap-3 bg-ai-50 border border-ai-200 rounded-2xl px-5 py-3.5 text-sm shadow-xs">
          <Rocket className="h-5 w-5 text-ai-600 flex-shrink-0" />
          <div className="flex-1">
            <strong className="text-ai-600 font-bold">
              {remainingSteps > 0
                ? `Finish setup - ${remainingSteps} step${remainingSteps === 1 ? '' : 's'} left.`
                : `Setup complete - ${totalSteps} of ${totalSteps} steps done.`}
            </strong>{' '}
            <span className="text-text-secondary text-xs">
              {remainingSteps > 0
                ? `Bee can only be activated from the Test & go live tab after all ${totalSteps} setup steps are completed.`
                : 'Proceed to the Test & go live tab in Setup to activate Bee.'}
            </span>
          </div>
          <Button
            size="sm"
            onClick={() => setActiveTab('setup')}
            className="h-8 px-3"
          >
            {remainingSteps > 0 ? 'Continue setup' : 'Go to Test & go live'}
          </Button>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex items-center gap-2.5">
          <Select value={homeAgentFilter} onValueChange={(val) => setHomeAgentFilter(val)}>
            <SelectTrigger className="w-[190px] h-9">
              <SelectValue placeholder="All agents" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All agents</SelectItem>
              <SelectItem value="doors">Warranty - Doors</SelectItem>
              <SelectItem value="security">Warranty - Security</SelectItem>
            </SelectContent>
          </Select>

          <Select value={homeDateRange} onValueChange={(val) => setHomeDateRange(val)}>
            <SelectTrigger className="w-[150px] h-9">
              <SelectValue placeholder="Date range" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7d">Last 7 days</SelectItem>
              <SelectItem value="today">Today</SelectItem>
              <SelectItem value="yesterday">Yesterday</SelectItem>
              <SelectItem value="30d">Last 30 days</SelectItem>
              <SelectItem value="60d">Last 60 days</SelectItem>
              <SelectItem value="90d">Last 90 days</SelectItem>
              {homeDateRange.startsWith('custom:') && (
                <SelectItem value={homeDateRange}>
                  {formatBeeDateRangeLabel(homeDateRange)}
                </SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Top Summary: 3x2 KPI Cards (2/3) + Bee Usage Meter Card (1/3) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
        <div className="lg:col-span-2 grid grid-cols-2 sm:grid-cols-4 gap-3.5 auto-rows-fr">
          {(() => {
            const activeRange = metrics?.range ?? homeDateRange;
            const periodDays = metrics?.periodDays ?? metrics?.ownerAnalytics?.nonConversionSummary?.periodDays;
            const rangeDaysMatch = /^(\d+)d$/i.exec(activeRange.trim());
            const compLabel =
              activeRange === 'today'
                ? 'vs yesterday'
                : activeRange === 'yesterday'
                ? 'vs prior day'
                : activeRange.startsWith('custom:')
                ? periodDays
                  ? `vs prev ${periodDays} ${periodDays === 1 ? 'day' : 'days'}`
                  : 'vs prev period'
                : rangeDaysMatch
                ? `vs prev ${rangeDaysMatch[1]} days`
                : `vs prev ${activeRange}`;
            return [
              {
                key: 'customersCalled',
                label: 'Customers called',
                value: metrics?.kpis?.customersCalled?.value ?? funnel?.totalCalls ?? 0,
                deltaPct: metrics?.kpis?.customersCalled?.deltaPct,
                prevValue: metrics?.kpis?.customersCalled?.prevValue,
                icon: Users,
                iconWrapClass: 'bg-[#E6F4F1] text-[#0F766E] dark:bg-teal-950/60 dark:text-teal-300',
                isDanger: false,
                onActivate: () => {
                  setCallsFilterOutcome('all');
                  setActiveTab('calls');
                },
              },
              {
                key: 'reached',
                label: 'Reached',
                value: metrics?.kpis?.reached?.value ?? funnel?.reached ?? 0,
                deltaPct: metrics?.kpis?.reached?.deltaPct,
                prevValue: metrics?.kpis?.reached?.prevValue,
                icon: PhoneIncoming,
                iconWrapClass: 'bg-[#DCFCE7] text-[#15803D] dark:bg-emerald-950/60 dark:text-emerald-300',
                isDanger: false,
                onActivate: () => {
                  setCallsFilterOutcome('all');
                  setActiveTab('calls');
                },
              },
              {
                key: 'warrantyLeads',
                label: 'Warranty leads',
                value: metrics?.kpis?.warrantyLeads?.value ?? metrics?.counts?.warrantyLeadsCount ?? 0,
                deltaPct: metrics?.kpis?.warrantyLeads?.deltaPct,
                prevValue: metrics?.kpis?.warrantyLeads?.prevValue,
                icon: ShieldCheck,
                iconWrapClass: 'bg-[#DCFCE7] text-[#15803D] dark:bg-emerald-950/60 dark:text-emerald-300',
                isDanger: false,
                onActivate: () => {
                  setCallsFilterOutcome('INTERESTED_WARRANTY');
                  setActiveTab('calls');
                },
              },
              {
                key: 'newWorkLeads',
                label: 'New Job leads',
                value: metrics?.kpis?.newWorkLeads?.value ?? metrics?.counts?.newWorkLeadsCount ?? 0,
                deltaPct: metrics?.kpis?.newWorkLeads?.deltaPct,
                prevValue: metrics?.kpis?.newWorkLeads?.prevValue,
                icon: Hammer,
                iconWrapClass: 'bg-[#DBEAFE] text-[#1D4ED8] dark:bg-blue-950/60 dark:text-blue-300',
                isDanger: false,
                onActivate: () => {
                  setCallsFilterOutcome('INTERESTED_NEW_WORK');
                  setActiveTab('calls');
                },
              },
              {
                key: 'inQueue',
                label: 'In queue',
                value: metrics?.kpis?.inQueue?.value ?? funnel?.queued ?? 0,
                deltaPct: undefined,
                icon: ListOrdered,
                iconWrapClass: 'bg-[#FEF3C7] text-[#B45309] dark:bg-amber-950/60 dark:text-amber-300',
                isDanger: false,
                onActivate: () => setActiveTab('queue'),
              },
              {
                key: 'needsHuman',
                label: 'Needs a human',
                value: metrics?.kpis?.needsHumanCount?.value ?? needsHumanList.length,
                deltaPct: undefined,
                icon: AlertTriangle,
                iconWrapClass: 'bg-[rgba(245,158,11,0.15)] text-[#D97706]',
                isWarning: true,
                onActivate: () => {
                  const el = document.getElementById('needs-human-section');
                  if (el) el.scrollIntoView({ behavior: 'smooth' });
                },
              },
              {
                key: 'tasksCreated',
                label: 'Tasks created',
                value: metrics?.kpis?.tasksCreated?.value ?? 0,
                deltaPct: metrics?.kpis?.tasksCreated?.deltaPct,
                prevValue: metrics?.kpis?.tasksCreated?.prevValue,
                icon: ClipboardList,
                iconWrapClass: 'bg-[#EDE9FE] text-[#6D28D9] dark:bg-violet-950/60 dark:text-violet-300',
                isWarning: false,
                onActivate: () => {
                  if (onNavigate) onNavigate('/tasks');
                },
              },
              {
                key: 'tasksClosed',
                label: 'Tasks closed',
                value: metrics?.kpis?.tasksClosed?.value ?? 0,
                deltaPct: metrics?.kpis?.tasksClosed?.deltaPct,
                prevValue: metrics?.kpis?.tasksClosed?.prevValue,
                icon: CheckCircle2,
                iconWrapClass: 'bg-[#DCFCE7] text-[#15803D] dark:bg-emerald-950/60 dark:text-emerald-300',
                isWarning: false,
                onActivate: () => {
                  if (onNavigate) onNavigate('/tasks');
                },
              },
            ].map((card) => {
              const Icon = card.icon;
              const hasDelta = metrics && typeof card.deltaPct === 'number';
              const delta = card.deltaPct ?? 0;
              return (
                <div
                  key={card.key}
                  role="button"
                  tabIndex={0}
                  onClick={card.onActivate}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') card.onActivate();
                  }}
                  className={
                    card.isWarning
                      ? 'p-5 rounded-2xl bg-[#FFFBEB] border border-[#FCD34D] hover:border-warning dark:bg-warning-surface/20 dark:border-warning-border/60 text-left shadow-sm hover:shadow-md transition-all group cursor-pointer flex flex-col justify-between'
                      : 'p-5 rounded-2xl bg-surface-light border border-border/80 hover:border-brand/40 text-left shadow-sm hover:shadow-md transition-all group cursor-pointer flex flex-col justify-between'
                  }
                >
                  <div className="flex items-start justify-between gap-2">
                    <span
                      className={
                        card.isWarning
                          ? 'text-xs font-semibold text-[#B45309] dark:text-warning-text'
                          : 'text-xs font-semibold text-text-secondary group-hover:text-text-primary transition-colors'
                      }
                    >
                      {card.label}
                    </span>
                    <div className={`size-9 rounded-xl flex items-center justify-center shrink-0 ${card.iconWrapClass}`}>
                      <Icon className="h-4 w-4" />
                    </div>
                  </div>

                  <div className="mt-4 space-y-2">
                    <div className="flex items-end justify-between gap-2">
                      <div
                        className={
                          card.isWarning
                            ? 'text-3xl font-bold tracking-tight tabular-nums text-[#B45309] dark:text-warning-text leading-none'
                            : 'text-3xl font-bold tracking-tight tabular-nums text-text-primary leading-none'
                        }
                      >
                        {isLoading && !metrics ? (
                          <span
                            className={
                              card.isWarning
                                ? 'text-[#B45309] dark:text-warning-text animate-pulse text-lg'
                                : 'text-text-secondary animate-pulse text-lg'
                            }
                          >
                            Loading...
                          </span>
                        ) : metrics ? (
                          card.value
                        ) : (
                          '-'
                        )}
                      </div>
                      <ArrowUpRight
                        className={
                          card.isWarning
                            ? 'h-4 w-4 text-[#B45309] dark:text-warning-text opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all shrink-0'
                            : 'h-4 w-4 text-text-secondary opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all shrink-0'
                        }
                      />
                    </div>

                    {isLoading && !metrics ? (
                      <div className="text-[11px] text-text-secondary">Loading metrics...</div>
                    ) : !metrics && error ? (
                      <div className="text-[11px] text-text-secondary">Unavailable</div>
                    ) : hasDelta ? (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          title={
                            typeof card.prevValue === 'number'
                              ? `${card.value} vs ${card.prevValue} (${compLabel})`
                              : undefined
                          }
                          className={
                            delta > 0
                              ? 'inline-flex items-center gap-1 rounded-full bg-[#DCFCE7] text-[#15803D] dark:bg-emerald-950/60 dark:text-emerald-300 px-2 py-0.5 text-[11px] font-semibold tabular-nums'
                              : delta < 0
                              ? 'inline-flex items-center gap-1 rounded-full bg-[#FEE2E2] text-[#B91C1C] dark:bg-rose-950/60 dark:text-rose-300 px-2 py-0.5 text-[11px] font-semibold tabular-nums'
                              : 'inline-flex items-center gap-1 rounded-full bg-slate-100 text-text-secondary dark:bg-slate-800 px-2 py-0.5 text-[11px] font-semibold tabular-nums'
                          }
                        >
                          {delta > 0 ? (
                            <TrendingUp className="h-3 w-3" />
                          ) : delta < 0 ? (
                            <TrendingDown className="h-3 w-3" />
                          ) : null}
                          {delta > 0 ? `+${delta}%` : `${delta}%`}
                        </span>
                        <span className="text-[11px] text-text-secondary">{compLabel}</span>
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            });
          })()}
        </div>

        <BeeUsageMeterCard
          usage={beeUsage}
          isLoading={isUsageLoading}
          isError={isUsageError}
          onRetry={() => refetchUsage()}
          onOpenModal={() => onOpenUsageModal?.()}
          className="h-full justify-between"
        />
      </div>

      {/* Pay-as-you-go tracker (Level 3 only, hidden when PAYG is off) */}
      {beeUsage?.payg.enabled && (
        <BeePaygTrackerCard
          usage={beeUsage}
          onOpenModal={() => onOpenUsageModal?.()}
        />
      )}

      {/* Owner Analytics Graphs (with Calls per day alongside Call outcomes at a glance) */}
      <BeeOwnerGraphs
        analytics={metrics?.ownerAnalytics}
        metrics={metrics}
        calls={calls}
        isLoading={isLoading && !metrics}
        dateRange={homeDateRange}
        callsPerDaySlot={
          <CallsPerDayChart
            data={callsPerDayRows}
            rangeLabel={formatBeeDateRangeLabel(callsPerDayRange ?? homeDateRange)}
            isLoading={callsPerDayLoading || (isLoading && !metrics)}
            getLogsHref={buildBeeCallLogsHref}
            className="h-full p-5 bg-surface-light border-border/80"
            onNavigate={(href, filter) => {
              if (onNavigate) {
                onNavigate(href);
                return;
              }
              setCallsFilters({
                agent: 'all',
                outcome: filter.outcomes?.join(',') || 'all',
              });
              setActiveTab('calls');
            }}
            headerRight={
              <BeeDateRangeChip
                value={callsPerDayRange ?? homeDateRange}
                onChange={handleCallsPerDayRangeChange}
              />
            }
          />
        }
        needsHumanSlot={
          <div
            id="needs-human-section"
            className="h-full min-h-[380px] max-h-[430px] p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col gap-3"
          >
            <div className="flex items-center justify-between border-b border-border pb-3 shrink-0">
              <Heading level={3} scale="sm" className="font-bold flex items-center gap-2 text-text-primary">
                <Hand className="h-4 w-4 text-danger-strong" />
                Needs a human
              </Heading>
              <span className="text-xs font-bold text-danger-text bg-danger-surface px-2.5 py-0.5 rounded-full border border-danger-border">
                {isLoading && !metrics ? '...' : metrics ? `${needsHumanList.length} open` : '-'}
              </span>
            </div>

            <div className="divide-y divide-border flex-1 min-h-0 overflow-y-auto pr-1">
              {needsHumanList.map((item) => {
                const isComplaint = item.tag.toLowerCase().includes('complaint');
                const isCallback = item.tag.toLowerCase().includes('callback');
                const borderAccent = isComplaint
                  ? 'border-l-4 border-danger bg-danger-surface/20'
                  : isCallback
                  ? 'border-l-4 border-warning bg-warning-surface/20'
                  : 'border-l-4 border-ai-500 bg-ai-50/20';
                const callPolicy = item.customerPhone
                  ? phoneDisplay('customer_phone', item.customerPhone, null, contactPolicy)
                  : null;
                const canCall = Boolean(
                  item.customerPhone &&
                    callPolicy &&
                    (callPolicy.call === 'in_app_dial' || callPolicy.call === 'native_link')
                );
                const callDisabledReason = !item.customerPhone
                  ? 'No phone on file'
                  : callPolicy?.call === 'disabled'
                  ? CALL_NOT_SET_UP_MESSAGE
                  : 'Calling is unavailable';
                const isManualPendingConfirm = manualDialedIds.has(item.id);

                const handleCallNow = () => {
                  if (!canCall || !callPolicy || !item.customerPhone) return;
                  if (callPolicy.call === 'in_app_dial') {
                    awaitingSystemCallRef.current = true;
                    requestCall(item.customerPhone, {
                      customerId: item.customerId,
                      customerName: item.customerName,
                    });
                    showToast(`Opening phone dialer to call ${item.customerName}…`);
                    return;
                  }
                  if (callPolicy.call === 'native_link') {
                    openDeviceLink(telHref(item.customerPhone));
                    setManualDialedIds((prev) => new Set(prev).add(item.id));
                    showToast(`Dialing ${item.customerName} from your phone. Confirm once the call is completed.`);
                  }
                };

                const handleConfirmManualCall = async () => {
                  setResolvingHumanId(item.id);
                  try {
                    await beeApi.resolveNeedsHuman(item.id);
                    setManualDialedIds((prev) => {
                      const next = new Set(prev);
                      next.delete(item.id);
                      return next;
                    });
                    await loadMetrics(homeDateRange);
                    showToast(`Marked ${item.customerName} as called.`);
                  } catch {
                    showToast('Could not mark call as completed. Please try again.');
                  } finally {
                    setResolvingHumanId(null);
                  }
                };

                return (
                  <div
                    key={item.id}
                    className={`pl-3 py-3 ${borderAccent} flex items-center justify-between gap-3 hover:bg-muted/30 transition rounded-r-xl`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-text-primary">
                          {item.customerName}
                        </span>
                        <BeeOutcomeTag tag={item.tag} />
                      </div>
                      <p className="text-xs text-text-secondary line-clamp-1 mt-0.5">
                        {item.reason}
                      </p>
                    </div>

                    <div className="flex-shrink-0 flex items-center gap-2">
                      <Button
                        size="sm"
                        disabled={!canCall}
                        title={!canCall ? callDisabledReason : undefined}
                        onClick={handleCallNow}
                        className="h-8 gap-1.5"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Call now
                      </Button>
                      {isManualPendingConfirm && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={resolvingHumanId === item.id}
                          onClick={handleConfirmManualCall}
                          className="h-8 gap-1"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {resolvingHumanId === item.id ? 'Saving...' : 'Confirm call'}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}

              {needsHumanList.length === 0 && (
                <div className="text-center py-8 text-xs text-text-secondary">
                  {isLoading && !metrics
                    ? 'Loading items...'
                    : error
                    ? 'Unable to load human assistance items.'
                    : 'No active human assistance requests. All calls handled autonomously by Bee!'}
                </div>
              )}
            </div>
          </div>
        }
        onFilterCallLogs={(outcome) => {
          setCallsFilters({ agent: 'all', outcome });
          setActiveTab('calls');
        }}
        onNavigateToLogs={(href) => {
          if (onNavigate) {
            onNavigate(href);
            return;
          }
          setActiveTab('calls');
        }}
        onOpenSettings={() => setActiveTab('setup')}
      />

      {/* Job type responsiveness (Responsiveness matrix + Outcome breakdown) */}
      <JobTypeResponsiveness
        data={jobTypeStats}
        rangeLabel={formatBeeDateRangeLabel(jobTypeRange ?? homeDateRange)}
        renderRangeControl={(btn) => (
          <BeeDateRangeChip
            value={jobTypeRange ?? homeDateRange}
            onChange={handleJobTypeRangeChange}
          >
            {btn}
          </BeeDateRangeChip>
        )}
      />

      {/* Row 2: Opportunities by agent */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        <BeeOpportunitiesByAgentCard
          data={metrics?.opportunitiesByAgent}
          calls={calls}
          isLoading={isLoading && !metrics}
          dateRange={homeDateRange}
          onFilterCallLogs={({ agentId, outcome }) => {
            setCallsFilters({ agent: agentId || 'all', outcome });
            setActiveTab('calls');
          }}
        />
      </div>
    </div>
  );
};

// Clean tag badge for call outcomes matching CRM design tokens
export const BeeOutcomeTag: React.FC<{ tag: string }> = ({ tag }) => {
  const t = (tag || '').toLowerCase();
  if (t.includes('complaint')) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-danger-surface text-danger-text border border-danger-border">
        complaints - Need human
      </span>
    );
  }
  if (t.includes('callback')) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-warning-surface text-warning-text border border-warning-border">
        Callback later - office
      </span>
    );
  }
  if (t.includes('human') || t === 'need human') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-ai-50 text-ai-600 border border-ai-200">
        Need Human
      </span>
    );
  }
  if (t.includes('coverage') || t.includes('covered')) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-info-surface text-info-text border border-info-border">
        Has other Coverage
      </span>
    );
  }
  if (t.includes('not interested') || t.includes('not_interested')) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-neutral-surface text-neutral-text border border-neutral-border">
        Not interested
      </span>
    );
  }
  if (t.includes('no answer') || t.includes('machine') || t.includes('voicemail')) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-neutral-surface text-text-soft border border-border">
        No answer/Machine
      </span>
    );
  }
  if (t.includes('wrong')) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-warning-surface text-warning-strong border border-warning-border">
        Wrong Number
      </span>
    );
  }
  if (t.includes('dnc') || t.includes('opt_out') || t.includes('donot')) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-ocean-900 text-on-fill border border-ocean-900">
        Donot Call
      </span>
    );
  }
  if (t === 'other' || t === 'others') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-neutral-surface text-text-secondary border border-border">
        Other
      </span>
    );
  }
  if (t.includes('lead') || t.includes('sold') || t.includes('both') || t.includes('warranty')) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-success-surface text-success-text border border-success-border">
        Lead created
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-neutral-surface text-text-secondary border border-border">
      {formatSnakeCase(tag)}
    </span>
  );
};

// Status tag helper for upcoming expirations table matching CRM tokens
export const BeeStatusTag: React.FC<{ status: string }> = ({ status }) => {
  const s = status.toLowerCase();
  if (s.includes('lead') || s.includes('created')) {
    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-success-surface text-success-text border border-success-border">Lead created</span>;
  }
  if (s.includes('callback')) {
    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-warning-surface text-warning-text border border-warning-border">Callback</span>;
  }
  if (s.includes('queued')) {
    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-info-surface text-info-text border border-info-border">Queued</span>;
  }
  if (s.includes('skipped')) {
    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-danger-surface text-danger-text border border-danger-border">Skipped</span>;
  }
  if (s.includes('called')) {
    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-neutral-surface text-text-secondary border border-border">Called</span>;
  }
  return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-neutral-surface text-text-secondary border border-border">{formatSnakeCase(status)}</span>;
};

// Backward-compatible OutcomeBadge export for other tabs/modals
export const OutcomeBadge: React.FC<{ outcome: string }> = ({ outcome }) => {
  return <BeeOutcomeTag tag={outcome} />;
};
