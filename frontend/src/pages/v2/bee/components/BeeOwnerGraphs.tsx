import React, { useMemo, useState } from 'react';
import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import { ChevronRight } from 'lucide-react';
import { Heading } from '@/ui-kit/components/ui/heading';
import { beeApi, type BeeCallLogItem, type BeeMetricsResponse, type BeeOwnerAnalytics } from '@/lib/api/bee';
import { cn } from '@/lib/utils';
import { BeeDateRangeChip } from './BeeDateRangeChip';
import {
  NON_CONVERTED_OUTCOMES,
  OUTCOME_GROUPS_CONFIG,
  type Outcome,
} from '@/constants/outcomeColors';
import { InfoTip } from './InfoTip';
import { CHART_INFO } from './chartInfo';
import { UpcomingExpiringWarrantiesCard } from './UpcomingExpiringWarrantiesCard';

const OUTCOME_TAG_TO_FILTER: Record<Outcome, string> = {
  'Warranty plan': 'INTERESTED_WARRANTY',
  'New Job': 'INTERESTED_NEW_WORK',
  'Needs a human': 'human',
  'Callback later': 'CALLBACK_REQUESTED',
  'Has other coverage': 'ALREADY_COVERED',
  'Not interested': 'NOT_INTERESTED',
  'Wrong number': 'WRONG_NUMBER',
  'Do not call': 'DNC_REQUESTED',
  'No answer / Machine': 'NO_ANSWER',
  Other: 'OTHER',
};


type GraphKey = 'outcomes' | 'bestTime' | 'declines';

interface GraphOverride {
  range: string;
  analytics?: BeeOwnerAnalytics;
  callsPerDay?: BeeMetricsResponse['callsPerDay'];
  loading: boolean;
}

interface BeeOwnerGraphsProps {
  analytics?: BeeOwnerAnalytics;
  metrics?: BeeMetricsResponse | null;
  calls?: BeeCallLogItem[];
  isLoading?: boolean;
  dateRangeLabel?: string;
  dateRange?: string;
  onDateRangeChange?: (nextRange: string) => void;
  onFilterCallLogs?: (outcome: string) => void;
  onNavigateToLogs?: (href: string) => void;
  onOpenSettings?: () => void;
  callsPerDaySlot?: React.ReactNode;
  needsHumanSlot?: React.ReactNode;
}

function resolveDateRangeBounds(range: string): { from: string; to: string } {
  const fmt = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const now = new Date();
  if (range === 'today') {
    const t = fmt(now);
    return { from: t, to: t };
  }
  if (range === 'yesterday') {
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    const s = fmt(y);
    return { from: s, to: s };
  }
  if (range.startsWith('custom:')) {
    const [, start, end] = range.split(':');
    if (start && end) return { from: start, to: end };
  }
  const match = /^(\d+)d$/i.exec(range);
  const days = match?.[1] ? Math.max(1, parseInt(match[1], 10)) : 30;
  const start = new Date(now);
  start.setDate(start.getDate() - (days - 1));
  return { from: fmt(start), to: fmt(now) };
}

function formatHour(h: number): string {
  if (h === 0) return '12a';
  if (h < 12) return `${h}a`;
  if (h === 12) return '12p';
  return `${h - 12}p`;
}

const MIN_CALLS_FOR_BEST = 3;

interface AnswerRateTone {
  bg: string;
  text?: string;
  border: string;
}

const ANSWER_RATE_TONES = {
  noCalls: { bg: '#F8FAFC', border: '1px dashed #E2E8F0' },
  poor: { bg: '#FEE2E2', text: '#B91C1C', border: 'none' },
  fair: { bg: '#FEF3C7', text: '#B45309', border: 'none' },
  good: { bg: '#BBF7D0', text: '#15803D', border: 'none' },
  best: { bg: '#15803D', text: '#FFFFFF', border: 'none' },
} as const satisfies Record<string, AnswerRateTone>;

function getAnswerRateTone(dialed: number, rate: number): AnswerRateTone {
  if (dialed === 0) return ANSWER_RATE_TONES.noCalls;
  if (rate >= 75) return ANSWER_RATE_TONES.best;
  if (rate >= 50) return ANSWER_RATE_TONES.good;
  if (rate >= 25) return ANSWER_RATE_TONES.fair;
  return ANSWER_RATE_TONES.poor;
}

function buildFallbackAnalytics(
  metrics?: BeeMetricsResponse | null,
  calls: BeeCallLogItem[] = []
): BeeOwnerAnalytics | undefined {
  if (!metrics && calls.length === 0) return undefined;

  const callsPerDay = metrics?.callsPerDay ?? [];

  const outcomeBuckets = { opportunities: 0, needsFollowUp: 0, noConnect: 0, closed: 0 };
  const declineCounts = {
    'Already has coverage': 0,
    'Not interested': 0,
    'Callback later': 0,
    'Do not call': 0,
    'Wrong number': 0,
  };

  for (const d of callsPerDay) {
    const o = d.outcomes || {};
    outcomeBuckets.opportunities +=
      (o['Warranty plan'] ?? o['Warranty lead'] ?? 0) +
      (o['New Job'] ?? o['New-work lead'] ?? o['New Job lead'] ?? 0);
    outcomeBuckets.needsFollowUp +=
      (o['Callback later'] ?? o['Callback later - office'] ?? 0) +
      (o['Needs a human'] ?? o['Need Human'] ?? 0) +
      (o['complaints - Need human'] ?? 0);
    outcomeBuckets.noConnect +=
      (o['No answer / Machine'] ?? o['No answer/Machine'] ?? 0) +
      (o['Wrong number'] ?? o['Wrong Number'] ?? 0);
    outcomeBuckets.closed +=
      (o['Not interested'] ?? 0) +
      (o['Has other coverage'] ?? o['Has other Coverage'] ?? 0) +
      (o['Do not call'] ?? o['Donot Call'] ?? 0) +
      (o['Other'] ?? 0);

    declineCounts['Already has coverage'] += o['Has other coverage'] ?? o['Has other Coverage'] ?? 0;
    declineCounts['Not interested'] += o['Not interested'] ?? 0;
    declineCounts['Callback later'] += o['Callback later'] ?? o['Callback later - office'] ?? 0;
    declineCounts['Do not call'] += o['Do not call'] ?? o['Donot Call'] ?? 0;
    declineCounts['Wrong number'] += o['Wrong number'] ?? o['Wrong Number'] ?? 0;
  }

  const totalDeclines = Object.values(declineCounts).reduce((a, b) => a + b, 0);
  const declineReasons = Object.entries(declineCounts)
    .map(([reason, count]) => ({
      reason,
      count,
      pct: totalDeclines > 0 ? Math.round((count / totalDeclines) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  const heatmapMap = new Map<string, { dialed: number; reached: number }>();
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

  for (const c of calls) {
    const oc = (c.outcome || '').toUpperCase();
    const isTechnicalFailure =
      oc.includes('FAILED') || oc === 'CALL_INITIATED' || oc === 'IN_PROGRESS';
    const isNoAnswerOrWrong =
      oc.includes('NO_ANSWER') || oc.includes('VOICEMAIL') || oc.includes('WRONG_NUMBER');
    const wasReached = Boolean(c.is_answered) || (!isTechnicalFailure && !isNoAnswerOrWrong);

    const dt = new Date(c.called_at || Date.now());
    if (!isTechnicalFailure && !Number.isNaN(dt.getTime())) {
      const hKey = `${dayNames[dt.getDay()]}-${dt.getHours()}`;
      const cur = heatmapMap.get(hKey) || { dialed: 0, reached: 0 };
      cur.dialed += 1;
      if (wasReached) cur.reached += 1;
      heatmapMap.set(hKey, cur);
    }
  }

  const reachHeatmap: BeeOwnerAnalytics['reachHeatmap'] = [];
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

  const expiringPipeline: BeeOwnerAnalytics['expiringPipeline'] = [];

  return {
    outcomeBuckets,
    reachHeatmap,
    declineReasons,
    expiringPipeline,
  };
}

export const CallOutcomesAtAGlanceCard: React.FC<{
  metrics?: BeeMetricsResponse | null;
  isLoading?: boolean;
  dateRange?: string;
  onFilterCallLogs?: (outcome: string) => void;
  className?: string;
}> = ({ metrics, isLoading = false, dateRange = '7d', onFilterCallLogs, className }) => {
  const [overrideRange, setOverrideRange] = useState<string | null>(null);
  const [overrideCallsPerDay, setOverrideCallsPerDay] = useState<BeeMetricsResponse['callsPerDay'] | null>(null);

  const activeRange = overrideRange ?? dateRange;
  const outcomesCallsPerDay =
    (overrideRange ? overrideCallsPerDay : null) ?? metrics?.callsPerDay ?? [];

  const handleRangeChange = async (nextRange: string) => {
    setOverrideRange(nextRange);
    try {
      const res = await beeApi.getMetrics(nextRange);
      setOverrideCallsPerDay(res.callsPerDay ?? []);
    } catch {
      // keep previous data on transient error
    }
  };

  const donutData = useMemo(() => {
    const counts = new Map<Outcome, number>();
    for (const day of outcomesCallsPerDay) {
      const o = day.outcomes || {};
      for (const group of OUTCOME_GROUPS_CONFIG) {
        for (const { tag } of group.tags) {
          counts.set(tag, (counts.get(tag) ?? 0) + Number(o[tag] ?? 0));
        }
      }
    }
    return OUTCOME_GROUPS_CONFIG.flatMap((group) =>
      group.tags.map(({ tag, color }) => ({
        key: tag,
        label: tag,
        color,
        value: counts.get(tag) ?? 0,
        filterOutcome: OUTCOME_TAG_TO_FILTER[tag],
      }))
    );
  }, [outcomesCallsPerDay]);

  const totalBucketCalls = useMemo(
    () => donutData.reduce((s, d) => s + d.value, 0),
    [donutData]
  );

  return (
    <div
      className={cn(
        'h-full p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col justify-between',
        className
      )}
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-1.5">
          <Heading level={3} scale="sm" className="font-bold text-text-primary">
            Call outcomes at a glance
          </Heading>
          <InfoTip {...CHART_INFO.callOutcomesAtAGlance} />
        </div>
        <BeeDateRangeChip value={activeRange} onChange={handleRangeChange} />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-[240px_1fr] items-center gap-5 my-auto">
        <div className="relative h-[230px] w-full [&_.recharts-wrapper]:outline-none [&_*]:outline-none">
          {totalBucketCalls > 0 ? (
            <>
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={donutData.filter((d) => d.value > 0)}
                    dataKey="value"
                    nameKey="label"
                    innerRadius={68}
                    outerRadius={102}
                    paddingAngle={2}
                    stroke="none"
                    isAnimationActive={false}
                  >
                    {donutData
                      .filter((d) => d.value > 0)
                      .map((entry) => (
                        <Cell
                          key={entry.key}
                          fill={entry.color}
                          className="cursor-pointer focus:outline-none"
                          style={{ outline: 'none' }}
                          onClick={() => onFilterCallLogs?.(entry.filterOutcome)}
                        />
                      ))}
                  </Pie>
                  <Tooltip
                    formatter={(val: number, name: string) => [`${val} calls`, name]}
                    wrapperStyle={{ zIndex: 30, pointerEvents: 'none' }}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      opacity: 1,
                      borderRadius: '10px',
                      border: '1px solid #E2E8F0',
                      boxShadow: '0 4px 12px rgba(15, 23, 42, 0.08)',
                      fontSize: '12px',
                      color: '#0F172A',
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-2xl font-bold text-text-primary">{totalBucketCalls}</span>
                <span className="text-xs text-text-secondary">calls</span>
              </div>
            </>
          ) : (
            <div className="h-full flex items-center justify-center text-xs text-text-secondary">
              {isLoading ? 'Loading...' : 'No calls yet'}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-0.5">
          {donutData.map((b) => {
            const pct = totalBucketCalls > 0 ? Math.round((b.value / totalBucketCalls) * 100) : 0;
            return (
              <button
                key={b.key}
                type="button"
                onClick={() => onFilterCallLogs?.(b.filterOutcome)}
                className="w-full flex items-center justify-between gap-3 px-2 py-1 rounded-md hover:bg-slate-100/70 transition-colors text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-300"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="size-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: b.color }}
                  />
                  <span className="text-[13px] font-medium text-text-primary truncate">
                    {b.label}
                  </span>
                </div>
                <div className="text-right shrink-0 tabular-nums">
                  <span className="text-xs font-semibold text-text-primary">{b.value}</span>
                  <span className="text-[11px] text-text-secondary ml-1">({pct}%)</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export const BeeOwnerGraphs: React.FC<BeeOwnerGraphsProps> = ({
  analytics: directAnalytics,
  metrics,
  calls,
  isLoading = false,
  dateRange = '7d',
  onFilterCallLogs,
  onNavigateToLogs,
  onOpenSettings,
  callsPerDaySlot,
  needsHumanSlot,
}) => {
  const baseAnalytics = useMemo(
    () => directAnalytics ?? buildFallbackAnalytics(metrics, calls),
    [directAnalytics, metrics, calls]
  );
  const [graphOverrides, setGraphOverrides] = useState<Partial<Record<GraphKey, GraphOverride>>>({});

  const handleGraphRangeChange = async (key: GraphKey, nextRange: string) => {
    setGraphOverrides((prev) => ({
      ...prev,
      [key]: { range: nextRange, analytics: prev[key]?.analytics, loading: true },
    }));
    try {
      const res = await beeApi.getMetrics(nextRange);
      setGraphOverrides((prev) => ({
        ...prev,
        [key]: {
          range: nextRange,
          analytics: res.ownerAnalytics ?? buildFallbackAnalytics(res, calls),
          callsPerDay: res.callsPerDay,
          loading: false,
        },
      }));
    } catch {
      setGraphOverrides((prev) => ({
        ...prev,
        [key]: {
          range: nextRange,
          analytics: prev[key]?.analytics,
          loading: false,
        },
      }));
    }
  };

  const getGraphRange = (key: GraphKey) => graphOverrides[key]?.range ?? dateRange;
  const getGraphAnalytics = (key: GraphKey) => graphOverrides[key]?.analytics ?? baseAnalytics;

  const heatDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const heatHours = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];

  const heatmap = getGraphAnalytics('bestTime')?.reachHeatmap ?? [];
  const bestWindow = useMemo(() => {
    const eligible = heatmap
      .filter((c) => c.dialed >= MIN_CALLS_FOR_BEST && heatDays.includes(c.day) && heatHours.includes(c.hour))
      .map((c) => ({
        ...c,
        rate: Math.round((c.reached / c.dialed) * 100),
      }));
    if (eligible.length === 0) return null;
    return eligible.reduce((best, cur) => {
      if (cur.rate !== best.rate) return cur.rate > best.rate ? cur : best;
      if (cur.dialed !== best.dialed) return cur.dialed > best.dialed ? cur : best;
      const dayDiff = heatDays.indexOf(cur.day) - heatDays.indexOf(best.day);
      if (dayDiff !== 0) return dayDiff < 0 ? cur : best;
      return cur.hour < best.hour ? cur : best;
    });
  }, [heatmap]);

  const declinesCallsPerDay =
    graphOverrides.declines?.callsPerDay ?? metrics?.callsPerDay ?? [];

  const { activeDeclineBars, nonConvertedTotal, declinesTotalCalls } = useMemo(() => {
    const counts = new Map<Outcome, number>();
    let totalAll = 0;
    for (const day of declinesCallsPerDay) {
      const o = day.outcomes || {};
      for (const group of OUTCOME_GROUPS_CONFIG) {
        for (const { tag } of group.tags) {
          const val = Number(o[tag] ?? 0);
          totalAll += val;
          if (NON_CONVERTED_OUTCOMES.includes(tag)) {
            counts.set(tag, (counts.get(tag) ?? 0) + val);
          }
        }
      }
    }
    const nonConvTotal = NON_CONVERTED_OUTCOMES.reduce(
      (sum, tag) => sum + (counts.get(tag) ?? 0),
      0
    );
    const allReasons = NON_CONVERTED_OUTCOMES.map((tag) => {
      const count = counts.get(tag) ?? 0;
      const pct = nonConvTotal > 0 ? Math.round((count / nonConvTotal) * 100) : 0;
      return {
        reason: tag,
        count,
        pct,
        filterOutcome: OUTCOME_TAG_TO_FILTER[tag],
      };
    });

    return {
      activeDeclineBars: allReasons.filter((r) => r.count > 0).sort((a, b) => b.count - a.count),
      nonConvertedTotal: nonConvTotal,
      declinesTotalCalls: totalAll,
    };
  }, [declinesCallsPerDay]);

  const nonConversionSharePct =
    declinesTotalCalls > 0 ? Math.round((nonConvertedTotal / declinesTotalCalls) * 100) : 0;

  const navigateToDeclineLogs = (reason: Outcome) => {
    const filterOutcome = OUTCOME_TAG_TO_FILTER[reason];
    if (onNavigateToLogs) {
      const { from, to } = resolveDateRangeBounds(getGraphRange('declines'));
      const params = new URLSearchParams({
        tab: 'calls',
        from,
        to,
        outcome: filterOutcome,
      });
      onNavigateToLogs(`/bee?${params.toString()}`);
      return;
    }
    onFilterCallLogs?.(filterOutcome);
  };




  return (
    <div className="space-y-4">
      {/* Owner Row A: Calls Per Day + Needs a Human */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        {callsPerDaySlot}
        {needsHumanSlot ?? (
          <CallOutcomesAtAGlanceCard
            metrics={metrics}
            isLoading={isLoading}
            dateRange={dateRange}
            onFilterCallLogs={onFilterCallLogs}
          />
        )}
      </div>

      {/* Owner Row B: Best Time to Call Heatmap + Why Customers Didn't Convert */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        {/* 3. Best Time to Call Heatmap */}
        <div className="h-full p-5 rounded-2xl bg-surface-light border border-[#E4E8EC] shadow-sm flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-1.5">
              <Heading level={3} scale="sm" className="font-bold text-[#0C2D3A]">
                Best time to call
              </Heading>
              <InfoTip {...CHART_INFO.bestTimeToCall} />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {bestWindow ? (
                <span
                  className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap"
                  style={{ backgroundColor: '#DCFCE7', color: '#15803D' }}
                >
                  Best: {bestWindow.day} {formatHour(bestWindow.hour)} · {bestWindow.rate}%
                </span>
              ) : (
                <span
                  className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap"
                  style={{ backgroundColor: '#F1F5F9', color: '#64727A' }}
                >
                  Not enough data yet
                </span>
              )}
              <BeeDateRangeChip
                value={getGraphRange('bestTime')}
                onChange={(r) => handleGraphRangeChange('bestTime', r)}
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[360px] space-y-1">
              <div
                className="grid gap-1 text-[10px] text-[#64727A] text-center pb-0.5"
                style={{ gridTemplateColumns: `32px repeat(${heatHours.length}, minmax(0, 1fr))` }}
              >
                <span />
                {heatHours.map((h) => (
                  <span key={h}>{formatHour(h)}</span>
                ))}
              </div>
              {heatDays.map((day) => (
                <div
                  key={day}
                  className="grid gap-1 items-center"
                  style={{ gridTemplateColumns: `32px repeat(${heatHours.length}, minmax(0, 1fr))` }}
                >
                  <span className="text-[11px] font-medium text-[#3B4B54]">{day}</span>
                  {heatHours.map((hour) => {
                    const cell = heatmap.find((c) => c.day === day && c.hour === hour) || {
                      day,
                      hour,
                      dialed: 0,
                      reached: 0,
                      reachRate: 0,
                    };
                    const rate = cell.dialed > 0 ? Math.round((cell.reached / cell.dialed) * 100) : 0;
                    const tone = getAnswerRateTone(cell.dialed, rate);
                    const isBest =
                      bestWindow !== null && bestWindow.day === day && bestWindow.hour === hour;
                    const hourLabel = formatHour(hour);
                    const tooltip =
                      cell.dialed > 0
                        ? `${day} ${hourLabel} · ${cell.reached} of ${cell.dialed} calls answered (${rate}%) — click to view call logs`
                        : `${day} ${hourLabel} · no calls — click to view call logs`;
                    const ariaLabel =
                      cell.dialed > 0
                        ? `${day} ${hourLabel}: ${cell.reached} of ${cell.dialed} answered, ${rate}%`
                        : `${day} ${hourLabel}: no calls`;

                    const handleSlotClick = () => {
                      const { from, to } = resolveDateRangeBounds(getGraphRange('bestTime'));
                      const params = new URLSearchParams({
                        tab: 'calls',
                        from,
                        to,
                        time: `h${hour}`,
                      });
                      onNavigateToLogs?.(`/bee?${params.toString()}`);
                    };

                    return (
                      <button
                        key={hour}
                        type="button"
                        onClick={handleSlotClick}
                        title={tooltip}
                        aria-label={ariaLabel}
                        className="h-9 rounded-[6px] flex flex-col items-center justify-center cursor-pointer transition-transform hover:scale-[1.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#15803D]"
                        style={{
                          backgroundColor: tone.bg,
                          color: tone.text,
                          border: tone.border,
                          boxShadow: isBest ? '0 0 0 1.5px #FFFFFF, 0 0 0 3px #15803D' : undefined,
                        }}
                      >
                        {cell.dialed > 0 && (
                          <>
                            <span className="text-[11px] font-bold leading-none">{rate}%</span>
                            <span className="text-[9px] font-medium leading-none mt-0.5 opacity-85">
                              {cell.reached}/{cell.dialed}
                            </span>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          <div className="mt-2 pt-3 border-t border-[#EEF1F3] flex flex-wrap items-center justify-end gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2.5 text-[#3B4B54]">
              <span className="inline-flex items-center gap-1">
                <span
                  className="inline-block w-3.5 h-2.5 rounded-[3px]"
                  style={{ backgroundColor: ANSWER_RATE_TONES.noCalls.bg, border: ANSWER_RATE_TONES.noCalls.border }}
                />
                No calls
              </span>
              <span className="inline-flex items-center gap-1">
                <span
                  className="inline-block w-3.5 h-2.5 rounded-[3px]"
                  style={{ backgroundColor: ANSWER_RATE_TONES.poor.bg }}
                />
                0–24%
              </span>
              <span className="inline-flex items-center gap-1">
                <span
                  className="inline-block w-3.5 h-2.5 rounded-[3px]"
                  style={{ backgroundColor: ANSWER_RATE_TONES.fair.bg }}
                />
                25–49%
              </span>
              <span className="inline-flex items-center gap-1">
                <span
                  className="inline-block w-3.5 h-2.5 rounded-[3px]"
                  style={{ backgroundColor: ANSWER_RATE_TONES.good.bg }}
                />
                50–74%
              </span>
              <span className="inline-flex items-center gap-1">
                <span
                  className="inline-block w-3.5 h-2.5 rounded-[3px]"
                  style={{ backgroundColor: ANSWER_RATE_TONES.best.bg }}
                />
                75–100%
              </span>
            </div>
          </div>
        </div>

        {/* 4. Why Customers Didn't Convert */}
        <div className="h-full p-8 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col gap-[22px]">
          {/* Title row */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Heading level={3} scale="sm" className="font-bold text-text-primary">
                Why customers didn&apos;t convert
              </Heading>
              <InfoTip {...CHART_INFO.whyCustomersDidntConvert} ariaLabel="About this chart" />
            </div>
            <BeeDateRangeChip
              value={getGraphRange('declines')}
              onChange={(r) => handleGraphRangeChange('declines', r)}
            />
          </div>

          {/* Header summary */}
          <div className="flex flex-wrap items-baseline gap-2.5">
            <span className="text-[40px] font-bold leading-none tracking-[-0.02em] text-[#111827] tabular-nums">
              {nonConvertedTotal}
            </span>
            <span className="text-sm text-[#6B7280] tabular-nums">
              of {declinesTotalCalls} calls didn&apos;t convert ({nonConversionSharePct}%)
            </span>
          </div>

          {nonConvertedTotal > 0 ? (
            <div className="flex flex-col gap-2.5 my-auto">
              {activeDeclineBars.map((entry, idx) => {
                const isTop = idx === 0;
                const fillColor = isTop ? '#D92D20' : '#6B7280';
                const callWord = entry.count === 1 ? 'call' : 'calls';
                return (
                  <button
                    key={entry.reason}
                    type="button"
                    onClick={() => navigateToDeclineLogs(entry.reason)}
                    aria-label={`${entry.reason}: ${entry.count} ${callWord}, ${entry.pct}% of non-converted. View calls.`}
                    className="w-full min-h-[52px] grid grid-cols-[minmax(120px,148px)_1fr_84px_20px] items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-[#F7F8FA] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111827] cursor-pointer"
                  >
                    <span className="text-[13px] font-medium text-[#111827] truncate">
                      {entry.reason}
                    </span>

                    <div className="h-5 w-full rounded-full bg-[#F1F2F4] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${entry.pct}%`,
                          backgroundColor: fillColor,
                        }}
                      />
                    </div>

                    <span className="text-right text-xs tabular-nums whitespace-nowrap">
                      <strong className="font-bold text-[#111827]">{entry.count}</strong>
                      <span className="text-[#6B7280]"> · {entry.pct}%</span>
                    </span>

                    <ChevronRight className="h-4 w-4 text-[#6B7280] justify-self-end" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="py-6 text-center text-sm text-[#6B7280]">
              {isLoading ? 'Loading decline breakdown...' : 'Every call converted in this period.'}
            </div>
          )}
        </div>
      </div>

      {/* Owner Row C: Call Outcomes at a Glance + Upcoming Expiring Warranties */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        <CallOutcomesAtAGlanceCard
          metrics={metrics}
          isLoading={isLoading}
          dateRange={dateRange}
          onFilterCallLogs={onFilterCallLogs}
        />
        <UpcomingExpiringWarrantiesCard
          onNavigateToQueue={onNavigateToLogs}
          onOpenSettings={onOpenSettings}
        />
      </div>
    </div>
  );
};
