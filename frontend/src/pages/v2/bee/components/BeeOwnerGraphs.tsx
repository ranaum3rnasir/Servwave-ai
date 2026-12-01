import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Heading } from '@/ui-kit/components/ui/heading';
import { beeApi, type BeeCallLogItem, type BeeMetricsResponse, type BeeOwnerAnalytics } from '@/lib/api/bee';
import { cn } from '@/lib/utils';
import { BeeDateRangeChip, formatBeeDateRangeLabel } from './BeeDateRangeChip';

type GraphKey = 'valueVsCost' | 'outcomes' | 'bestTime' | 'declines' | 'jobTypes';

interface GraphOverride {
  range: string;
  analytics?: BeeOwnerAnalytics;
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
}

const BUCKET_META = [
  {
    key: 'opportunities' as const,
    label: 'Opportunities',
    sub: 'Warranty + New Job',
    color: '#0F766E',
    filterOutcome: 'INTERESTED_WARRANTY',
  },
  {
    key: 'needsFollowUp' as const,
    label: 'Needs follow-up',
    sub: 'Callback + Human',
    color: '#D97706',
    filterOutcome: 'human',
  },
  {
    key: 'noConnect' as const,
    label: 'No connect',
    sub: 'Voicemail / No answer',
    color: '#94A3B8',
    filterOutcome: 'NO_ANSWER',
  },
  {
    key: 'closed' as const,
    label: 'Closed',
    sub: 'Not interested / DNC',
    color: '#475569',
    filterOutcome: 'none',
  },
];

function formatHour(h: number): string {
  if (h === 0) return '12a';
  if (h < 12) return `${h}a`;
  if (h === 12) return '12p';
  return `${h - 12}p`;
}

function heatCellClass(dialed: number, reachRate: number): string {
  if (dialed === 0) return 'bg-slate-100 text-slate-400';
  if (reachRate >= 60) return 'bg-[#0F766E] text-white';
  if (reachRate >= 40) return 'bg-[#14B8A6] text-white';
  if (reachRate >= 20) return 'bg-[#99F6E4] text-[#0F172A]';
  return 'bg-[#E2E8F0] text-slate-700';
}

function buildFallbackAnalytics(
  metrics?: BeeMetricsResponse | null,
  calls: BeeCallLogItem[] = []
): BeeOwnerAnalytics | undefined {
  if (!metrics && calls.length === 0) return undefined;

  const callsPerDay = metrics?.callsPerDay ?? [];
  const valueVsCostByDay = callsPerDay.map((d) => {
    const o = d.outcomes || {};
    const warrantyCount = o['Warranty plan'] ?? o['Warranty lead'] ?? 0;
    const newJobCount = o['New Job'] ?? o['New-work lead'] ?? o['New Job lead'] ?? 0;
    return {
      date: d.date,
      dayLabel: d.dayLabel,
      pipelineValue: warrantyCount * 250 + newJobCount * 1500,
      callCost: 0,
    };
  });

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
  const jobTypeMap = new Map<string, { dialed: number; reached: number; opportunities: number }>();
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
    const jt = c.job_type || 'General Service';
    const jtCur = jobTypeMap.get(jt) || { dialed: 0, reached: 0, opportunities: 0 };
    jtCur.dialed += 1;
    if (wasReached) jtCur.reached += 1;
    if (oc.includes('WARRANTY') || oc.includes('NEW_WORK')) jtCur.opportunities += 1;
    jobTypeMap.set(jt, jtCur);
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

  const performanceByJobType = Array.from(jobTypeMap.entries())
    .map(([name, s]) => ({
      name,
      dialed: s.dialed,
      reached: s.reached,
      opportunities: s.opportunities,
      reachRate: s.dialed > 0 ? Math.round((s.reached / s.dialed) * 100) : 0,
      opportunityRate: s.reached > 0 ? Math.round((s.opportunities / s.reached) * 100) : 0,
    }))
    .slice(0, 6);

  const upcomingCount = metrics?.upcomingExpirations?.length ?? 0;
  const expiringPipeline = [
    { window: 'Next 30 days', count: upcomingCount, estimatedValue: upcomingCount * 250 },
    { window: '31–60 days', count: 0, estimatedValue: 0 },
    { window: '61–90 days', count: 0, estimatedValue: 0 },
  ];

  return {
    valueVsCostByDay,
    outcomeBuckets,
    reachHeatmap,
    declineReasons,
    performanceByJobType,
    expiringPipeline,
  };
}

export const BeeOwnerGraphs: React.FC<BeeOwnerGraphsProps> = ({
  analytics: directAnalytics,
  metrics,
  calls,
  isLoading = false,
  dateRange = '7d',
  onFilterCallLogs,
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

  const [hoveredHeatCell, setHoveredHeatCell] = useState<{
    day: string;
    hour: number;
    dialed: number;
    reached: number;
    reachRate: number;
  } | null>(null);

  const valueVsCost = getGraphAnalytics('valueVsCost')?.valueVsCostByDay ?? [];
  const totalPipeline = useMemo(
    () => valueVsCost.reduce((sum, d) => sum + d.pipelineValue, 0),
    [valueVsCost]
  );
  const totalCost = useMemo(
    () => valueVsCost.reduce((sum, d) => sum + d.callCost, 0),
    [valueVsCost]
  );
  const roiMultiple = totalCost > 0 ? totalPipeline / totalCost : 0;

  const outcomeBuckets = getGraphAnalytics('outcomes')?.outcomeBuckets;
  const donutData = useMemo(() => {
    if (!outcomeBuckets) return [];
    return BUCKET_META.map((b) => ({
      ...b,
      value: outcomeBuckets[b.key] || 0,
    }));
  }, [outcomeBuckets]);
  const totalBucketCalls = useMemo(
    () => donutData.reduce((s, d) => s + d.value, 0),
    [donutData]
  );

  const heatmap = getGraphAnalytics('bestTime')?.reachHeatmap ?? [];
  const bestWindow = useMemo(() => {
    const withDials = heatmap.filter((c) => c.dialed > 0);
    if (withDials.length === 0) return null;
    return withDials.reduce((best, cur) => {
      if (cur.reachRate > best.reachRate) return cur;
      if (cur.reachRate === best.reachRate && cur.dialed > best.dialed) return cur;
      return best;
    });
  }, [heatmap]);

  const declineReasons = getGraphAnalytics('declines')?.declineReasons ?? [];
  const jobTypePerf = getGraphAnalytics('jobTypes')?.performanceByJobType ?? [];
  const expiringPipeline = baseAnalytics?.expiringPipeline ?? [];

  const heatDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const heatHours = useMemo(() => {
    const base = new Set<number>([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
    for (const c of heatmap) {
      if (c.dialed > 0) base.add(c.hour);
    }
    return Array.from(base).sort((a, b) => a - b);
  }, [heatmap]);

  return (
    <div className="space-y-4">
      {/* Owner Row A: Value Generated vs Call Cost + Call Outcomes at a Glance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 1. Value Generated vs. Call Cost */}
        <div className="p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div>
              <Heading level={3} scale="sm" className="font-bold text-text-primary">
                Value generated vs. call cost
              </Heading>
              <span className="text-xs text-text-secondary">
                Estimated opportunity pipeline vs. calling spend ({formatBeeDateRangeLabel(getGraphRange('valueVsCost'))})
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="inline-flex items-center rounded-full bg-[#DCFCE7] text-[#14532D] px-2.5 py-0.5 text-xs font-bold whitespace-nowrap">
                {totalCost > 0 ? `${roiMultiple.toFixed(1)}x ROI` : `$${totalPipeline.toLocaleString()} pipeline`}
              </span>
              <BeeDateRangeChip
                value={getGraphRange('valueVsCost')}
                onChange={(r) => handleGraphRangeChange('valueVsCost', r)}
              />
            </div>
          </div>

          <div className="h-[220px] w-full">
            {valueVsCost.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={valueVsCost} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="beePipelineGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0F766E" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#0F766E" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="beeCostGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#EA580C" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#EA580C" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="dayLabel" minTickGap={24} tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => `$${v}`}
                    width={48}
                  />
                  <Tooltip
                    formatter={(val: number, name: string) => [
                      `$${Number(val).toLocaleString()}`,
                      name === 'pipelineValue' ? 'Pipeline value' : 'Call cost',
                    ]}
                    contentStyle={{
                      borderRadius: '10px',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="pipelineValue"
                    stroke="#0F766E"
                    strokeWidth={2.5}
                    fill="url(#beePipelineGrad)"
                  />
                  <Area
                    type="monotone"
                    dataKey="callCost"
                    stroke="#EA580C"
                    strokeWidth={2}
                    fill="url(#beeCostGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-text-secondary">
                {isLoading ? 'Loading ROI trend...' : 'No call activity in this period.'}
              </div>
            )}
          </div>

          <div className="pt-3 mt-2 border-t border-border flex items-center justify-between text-xs text-text-secondary flex-wrap gap-2">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-[#0F766E]" />
                Pipeline: <strong className="text-text-primary">${totalPipeline.toLocaleString()}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-[#EA580C]" />
                Cost: <strong className="text-text-primary">${totalCost.toFixed(2)}</strong>
              </span>
            </div>
          </div>
        </div>

        {/* 2. Call Outcomes at a Glance */}
        <div className="p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div>
              <Heading level={3} scale="sm" className="font-bold text-text-primary">
                Call outcomes at a glance
              </Heading>
              <span className="text-xs text-text-secondary">
                Click any bucket to inspect those calls
              </span>
            </div>
            <BeeDateRangeChip
              value={getGraphRange('outcomes')}
              onChange={(r) => handleGraphRangeChange('outcomes', r)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr] items-center gap-4 my-auto">
            <div className="relative h-[180px] w-full">
              {totalBucketCalls > 0 ? (
                <>
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={donutData.filter((d) => d.value > 0)}
                        dataKey="value"
                        nameKey="label"
                        innerRadius={52}
                        outerRadius={76}
                        paddingAngle={3}
                      >
                        {donutData
                          .filter((d) => d.value > 0)
                          .map((entry) => (
                            <Cell
                              key={entry.key}
                              fill={entry.color}
                              className="cursor-pointer"
                              onClick={() => onFilterCallLogs?.(entry.filterOutcome)}
                            />
                          ))}
                      </Pie>
                      <Tooltip
                        formatter={(val: number, name: string) => [`${val} calls`, name]}
                        contentStyle={{
                          borderRadius: '10px',
                          border: '1px solid #E2E8F0',
                          fontSize: '12px',
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                    <span className="text-xl font-bold text-text-primary">{totalBucketCalls}</span>
                    <span className="text-[11px] text-text-secondary">calls</span>
                  </div>
                </>
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-text-secondary">
                  {isLoading ? 'Loading...' : 'No calls yet'}
                </div>
              )}
            </div>

            <div className="space-y-2">
              {donutData.map((b) => {
                const pct =
                  totalBucketCalls > 0 ? Math.round((b.value / totalBucketCalls) * 100) : 0;
                return (
                  <button
                    key={b.key}
                    type="button"
                    onClick={() => onFilterCallLogs?.(b.filterOutcome)}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-border/60 hover:border-slate-300 hover:bg-slate-50/70 transition-colors text-left"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="size-2.5 rounded-sm shrink-0"
                        style={{ backgroundColor: b.color }}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-text-primary truncate">
                          {b.label}
                        </div>
                        <div className="text-[11px] text-text-secondary truncate">{b.sub}</div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-xs font-bold text-text-primary tabular-nums">
                        {b.value}
                      </span>
                      <span className="text-[11px] text-text-secondary ml-1">({pct}%)</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Owner Row B: Best Time to Call Heatmap + Why Customers Didn't Convert */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 3. Best Time to Call Heatmap */}
        <div className="p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div>
              <Heading level={3} scale="sm" className="font-bold text-text-primary">
                Best time to call
              </Heading>
              <span className="text-xs text-text-secondary">
                Answer rate % by day &amp; hour
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {bestWindow && (
                <span className="inline-flex items-center rounded-full bg-[#DDEFEE] text-[#0F3D3E] px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap">
                  Best: {bestWindow.day} {formatHour(bestWindow.hour)} ({bestWindow.reachRate}%)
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
                className="grid gap-1 text-[10px] text-text-secondary text-center pb-0.5"
                style={{ gridTemplateColumns: `36px repeat(${heatHours.length}, minmax(0, 1fr))` }}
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
                  style={{ gridTemplateColumns: `36px repeat(${heatHours.length}, minmax(0, 1fr))` }}
                >
                  <span className="text-[11px] font-medium text-text-secondary">{day}</span>
                  {heatHours.map((hour) => {
                    const cell = heatmap.find((c) => c.day === day && c.hour === hour) || {
                      day,
                      hour,
                      dialed: 0,
                      reached: 0,
                      reachRate: 0,
                    };
                    return (
                      <div
                        key={hour}
                        onMouseEnter={() => setHoveredHeatCell(cell)}
                        onMouseLeave={() => setHoveredHeatCell(null)}
                        title={`${day} ${formatHour(hour)}: ${cell.reached}/${cell.dialed} reached (${cell.reachRate}%)`}
                        className={cn(
                          'h-6 rounded-[4px] flex items-center justify-center text-[10px] font-semibold transition-transform hover:scale-105',
                          heatCellClass(cell.dialed, cell.reachRate)
                        )}
                      >
                        {cell.dialed > 0 ? `${cell.reachRate}` : ''}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          <div className="pt-3 mt-2 border-t border-border flex items-center justify-between text-xs text-text-secondary">
            <span>
              {hoveredHeatCell
                ? `${hoveredHeatCell.day} ${formatHour(hoveredHeatCell.hour)}: ${hoveredHeatCell.reached} of ${hoveredHeatCell.dialed} answered (${hoveredHeatCell.reachRate}%)`
                : 'Hover a cell to inspect reach rate'}
            </span>
            <div className="flex items-center gap-1.5 text-[10px]">
              <span>Low</span>
              <span className="size-2.5 rounded-xs bg-[#E2E8F0]" />
              <span className="size-2.5 rounded-xs bg-[#99F6E4]" />
              <span className="size-2.5 rounded-xs bg-[#14B8A6]" />
              <span className="size-2.5 rounded-xs bg-[#0F766E]" />
              <span>High</span>
            </div>
          </div>
        </div>

        {/* 4. Why Reached Customers Didn't Convert */}
        <div className="p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div>
              <Heading level={3} scale="sm" className="font-bold text-text-primary">
                Why customers didn&apos;t convert
              </Heading>
              <span className="text-xs text-text-secondary">
                Top objections &amp; non-converting outcomes
              </span>
            </div>
            <BeeDateRangeChip
              value={getGraphRange('declines')}
              onChange={(r) => handleGraphRangeChange('declines', r)}
            />
          </div>

          <div className="h-[220px] w-full">
            {declineReasons.some((d) => d.count > 0) ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={declineReasons}
                  layout="vertical"
                  margin={{ top: 4, right: 24, left: 10, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} />
                  <YAxis
                    type="category"
                    dataKey="reason"
                    width={130}
                    tick={{ fontSize: 11, fill: '#334155' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    formatter={(val: number, _name: string, item: any) => [
                      `${val} calls (${item?.payload?.pct ?? 0}%)`,
                      'Count',
                    ]}
                    contentStyle={{
                      borderRadius: '10px',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="count" fill="#475569" radius={[0, 6, 6, 0]} barSize={18} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-text-secondary">
                {isLoading ? 'Loading decline breakdown...' : 'No declined or DNC calls recorded.'}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Owner Row C: Performance by Job Type + Upcoming Expiring Warranties */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 5. Performance by Job Type */}
        <div className="p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div>
              <Heading level={3} scale="sm" className="font-bold text-text-primary">
                Performance by job type
              </Heading>
              <span className="text-xs text-text-secondary">
                Reach rate % vs. opportunity rate %
              </span>
            </div>
            <BeeDateRangeChip
              value={getGraphRange('jobTypes')}
              onChange={(r) => handleGraphRangeChange('jobTypes', r)}
            />
          </div>

          <div className="h-[220px] w-full">
            {jobTypePerf.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={jobTypePerf} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => `${v}%`}
                    width={40}
                  />
                  <Tooltip
                    formatter={(val: number, name: string) => [
                      `${val}%`,
                      name === 'reachRate' ? 'Reach rate' : 'Opportunity rate',
                    ]}
                    contentStyle={{
                      borderRadius: '10px',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="reachRate" name="reachRate" fill="#3E9C93" radius={[6, 6, 0, 0]} barSize={18} />
                  <Bar dataKey="opportunityRate" name="opportunityRate" fill="#0F3D3E" radius={[6, 6, 0, 0]} barSize={18} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-text-secondary">
                {isLoading ? 'Loading job type performance...' : 'No job type data yet.'}
              </div>
            )}
          </div>

          <div className="pt-3 mt-2 border-t border-border flex items-center gap-4 text-xs text-text-secondary">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-[#3E9C93]" />
              Reach rate %
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-[#0F3D3E]" />
              Opportunity rate %
            </span>
          </div>
        </div>

        {/* 6. Upcoming Expiring Warranties (30 / 60 / 90 days) */}
        <div className="p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div>
              <Heading level={3} scale="sm" className="font-bold text-text-primary">
                Upcoming expiring warranties
              </Heading>
              <span className="text-xs text-text-secondary">
                Customers entering Bee&apos;s calling window
              </span>
            </div>
            <span className="text-xs text-text-secondary">next 90 days</span>
          </div>

          <div className="h-[220px] w-full">
            {expiringPipeline.some((e) => e.count > 0) ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={expiringPipeline} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="window" tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} width={36} />
                  <Tooltip
                    formatter={(val: number, _name: string, item: any) => [
                      `${val} warranties (~$${Number(item?.payload?.estimatedValue ?? 0).toLocaleString()})`,
                      'Expiring',
                    ]}
                    contentStyle={{
                      borderRadius: '10px',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="count" fill="#0F766E" radius={[6, 6, 0, 0]} barSize={36} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-text-secondary">
                {isLoading ? 'Loading warranty pipeline...' : 'No warranties expiring in the next 90 days.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
