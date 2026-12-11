import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Heading } from '@/ui-kit/components/ui/heading';
import {
  beeApi,
  type BeeCallLogItem,
  type BeeJobTypeResponsiveness,
} from '@/lib/api/bee';
import { formatSnakeCase } from '@/lib/utils';
import { BeeDateRangeChip } from './BeeDateRangeChip';

interface BeeJobTypeResponsivenessCardProps {
  data?: BeeJobTypeResponsiveness[];
  calls?: BeeCallLogItem[];
  isLoading?: boolean;
  dateRange?: string;
}

function getRangeBounds(range: string): { startMs: number; endMs: number } {
  const now = new Date();
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  let daysCount = 7;

  if (range === 'today') {
    daysCount = 1;
  } else if (range === 'yesterday') {
    end.setDate(end.getDate() - 1);
    daysCount = 1;
  } else if (range.startsWith('custom:')) {
    const [, startStr, endStr] = range.split(':');
    const s = startStr ? new Date(`${startStr}T00:00:00`) : null;
    const e = endStr ? new Date(`${endStr}T23:59:59.999`) : null;
    if (s && e && !Number.isNaN(s.getTime()) && !Number.isNaN(e.getTime()) && e >= s) {
      return { startMs: s.getTime(), endMs: e.getTime() };
    }
  } else {
    const m = /^(\d+)d$/i.exec(range.trim());
    if (m) daysCount = Math.min(365, Math.max(1, Number(m[1])));
  }

  const start = new Date(end);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (daysCount - 1));
  return { startMs: start.getTime(), endMs: end.getTime() };
}

function buildFallbackJobTypeResponsiveness(
  calls: BeeCallLogItem[],
  range: string
): BeeJobTypeResponsiveness[] {
  if (!calls || calls.length === 0) return [];
  const { startMs, endMs } = getRangeBounds(range);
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
    }
  >();

  for (const c of calls) {
    const rawTs = (c as any).called_at || (c as any).created_at;
    if (rawTs) {
      const t = new Date(rawTs).getTime();
      if (!Number.isNaN(t) && (t < startMs || t > endMs)) continue;
    }

    const jt =
      c.job_type ||
      c.jt ||
      ((c as any).job_title ? String((c as any).job_title).split('·').pop()?.trim() : '') ||
      'General Service';

    let entry = buckets.get(jt);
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
      };
      buckets.set(jt, entry);
    }

    const key = String((c as any).queue_item_id || c.id);
    entry.dialedJobs.add(key);

    if (!c.is_answered) continue;

    entry.answeredJobs.add(key);
    entry.answeredCalls++;

    const rawTags = Array.isArray(c.outcomes) && c.outcomes.length > 0
      ? c.outcomes
      : String(c.outcome || c.o || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
    const upperTags = rawTags.map((t) => t.toUpperCase());
    const primary = upperTags[0] || 'OTHER';

    if (primary.includes('WARRANTY') || primary === 'INTERESTED_BOTH') entry.interestedWarranty++;
    else if (primary.includes('NEW_WORK') || primary.includes('NEW_JOB')) entry.interestedNewWork++;
    else if (primary.includes('CALLBACK')) entry.callbackRequested++;
    else if (primary.includes('ALREADY_COVERED')) entry.alreadyCovered++;
    else if (primary.includes('NOT_INTERESTED')) entry.notInterested++;
    else entry.otherAnswered++;

    if (
      upperTags.some(
        (t) =>
          t.includes('WARRANTY') ||
          t.includes('NEW_WORK') ||
          t.includes('NEW_JOB') ||
          t === 'INTERESTED_BOTH'
      )
    ) {
      entry.interestedCalls++;
    }
  }

  return Array.from(buckets.entries())
    .map(([jobType, entry]) => {
      const jobsDialed = entry.dialedJobs.size;
      const jobsAnswered = entry.answeredJobs.size;
      return {
        jobType,
        jobsDialed,
        jobsAnswered,
        answerRate: jobsDialed > 0 ? jobsAnswered / jobsDialed : 0,
        interestedWarranty: entry.interestedWarranty,
        interestedNewWork: entry.interestedNewWork,
        callbackRequested: entry.callbackRequested,
        alreadyCovered: entry.alreadyCovered,
        notInterested: entry.notInterested,
        otherAnswered: entry.otherAnswered,
        answeredCalls: entry.answeredCalls,
        interestRate: entry.answeredCalls > 0 ? entry.interestedCalls / entry.answeredCalls : 0,
        lowSample: entry.answeredCalls < 20,
      };
    })
    .sort((a, b) => b.jobsDialed - a.jobsDialed || b.interestRate - a.interestRate);
}

const OUTCOME_SEGMENTS = [
  {
    key: 'interestedWarrantyPct',
    countKey: 'interestedWarranty',
    label: 'Interested: warranty',
    color: '#0F766E',
  },
  {
    key: 'interestedNewWorkPct',
    countKey: 'interestedNewWork',
    label: 'Interested: new work',
    color: '#2563EB',
  },
  {
    key: 'callbackRequestedPct',
    countKey: 'callbackRequested',
    label: 'Callback requested',
    color: '#D97706',
  },
  {
    key: 'alreadyCoveredPct',
    countKey: 'alreadyCovered',
    label: 'Already covered',
    color: '#7C3AED',
  },
  {
    key: 'notInterestedPct',
    countKey: 'notInterested',
    label: 'Not interested',
    color: '#64748B',
  },
  {
    key: 'otherAnsweredPct',
    countKey: 'otherAnswered',
    label: 'Other',
    color: '#CBD5E1',
  },
] as const;

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function paddedDomain(values: number[]): [number, number] {
  if (values.length === 0) return [-5, 108];
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(20, maxVal - minVal);
  const pad = Math.max(10, Math.round(span * 0.12));
  const lo = Math.max(-10, Math.floor((minVal - pad) / 5) * 5);
  const hi = Math.min(115, Math.ceil((maxVal + pad) / 5) * 5);
  return [lo, hi];
}

function getPercentTicks([lo, hi]: [number, number]): number[] {
  const candidates = [0, 25, 50, 75, 100];
  const filtered = candidates.filter((t) => t >= lo && t <= hi);
  return filtered.length >= 2 ? filtered : candidates;
}

export const BeeJobTypeResponsivenessCard: React.FC<BeeJobTypeResponsivenessCardProps> = ({
  data: baseData,
  calls,
  isLoading = false,
  dateRange = '7d',
}) => {
  const [overrideRange, setOverrideRange] = useState<string | null>(null);
  const [overrideData, setOverrideData] = useState<BeeJobTypeResponsiveness[] | null>(null);
  const [overrideLoading, setOverrideLoading] = useState(false);

  const activeRange = overrideRange ?? dateRange;
  const fallbackRows = useMemo(
    () => buildFallbackJobTypeResponsiveness(calls ?? [], activeRange),
    [calls, activeRange]
  );
  const rows = useMemo(() => {
    if (overrideRange) {
      return overrideData !== null ? overrideData : fallbackRows;
    }
    return baseData !== undefined ? baseData : fallbackRows;
  }, [overrideRange, overrideData, baseData, fallbackRows]);
  const loading = overrideRange ? overrideLoading : isLoading;

  const handleRangeChange = async (nextRange: string) => {
    setOverrideRange(nextRange);
    setOverrideLoading(true);
    try {
      const res = await beeApi.getMetrics(nextRange);
      setOverrideData(
        res.jobTypeResponsiveness !== undefined
          ? res.jobTypeResponsiveness
          : buildFallbackJobTypeResponsiveness(calls ?? [], nextRange)
      );
    } catch {
      // keep previous data on transient error
    } finally {
      setOverrideLoading(false);
    }
  };

  const totalAnswered = useMemo(
    () => rows.reduce((sum, r) => sum + (r.answeredCalls || 0), 0),
    [rows]
  );

  const summary = useMemo(() => {
    const totalDialed = rows.reduce((sum, r) => sum + (r.jobsDialed || 0), 0);
    const qualified = rows.filter((r) => !r.lowSample);
    if (qualified.length === 0) {
      return {
        mostResponsive: null as BeeJobTypeResponsiveness | null,
        leastResponsive: null as BeeJobTypeResponsiveness | null,
        totalDialed,
      };
    }
    const sorted = [...qualified].sort(
      (a, b) => b.interestRate * b.answerRate - a.interestRate * a.answerRate
    );
    return {
      mostResponsive: sorted[0] ?? null,
      leastResponsive: sorted.length > 1 ? sorted[sorted.length - 1] ?? null : sorted[0] ?? null,
      totalDialed,
    };
  }, [rows]);

  const scatterPoints = useMemo(() => {
    const maxDialedSqrt = Math.max(
      1,
      ...rows.map((r) => Math.sqrt(Math.max(1, r.jobsDialed || 1)))
    );
    const base = rows.map((r) => ({
      ...r,
      displayLabel: formatSnakeCase(r.jobType),
      answerPct: Math.round((r.answerRate || 0) * 100),
      interestPct: Math.round((r.interestRate || 0) * 100),
      radius: 7 + (Math.sqrt(Math.max(1, r.jobsDialed || 1)) / maxDialedSqrt) * 13,
    }));
    const coordGroups = new Map<string, number[]>();
    base.forEach((p, idx) => {
      const k = `${p.answerPct}:${p.interestPct}`;
      const list = coordGroups.get(k) || [];
      list.push(idx);
      coordGroups.set(k, list);
    });
    return base.map((p, idx) => {
      const group = coordGroups.get(`${p.answerPct}:${p.interestPct}`) || [idx];
      const pos = group.indexOf(idx);
      const labelOffsetY = (pos - (group.length - 1) / 2) * 13;
      return { ...p, labelOffsetY };
    });
  }, [rows]);

  const medianAnswerPct = useMemo(() => {
    if (scatterPoints.length < 3) return 50;
    return Math.round(computeMedian(scatterPoints.map((p) => p.answerPct)));
  }, [scatterPoints]);

  const medianInterestPct = useMemo(() => {
    if (scatterPoints.length < 3) return 25;
    return Math.round(computeMedian(scatterPoints.map((p) => p.interestPct)));
  }, [scatterPoints]);

  const xDomain = useMemo(
    () => paddedDomain([...scatterPoints.map((p) => p.answerPct), medianAnswerPct]),
    [scatterPoints, medianAnswerPct]
  );

  const yDomain = useMemo(
    () => paddedDomain([...scatterPoints.map((p) => p.interestPct), medianInterestPct]),
    [scatterPoints, medianInterestPct]
  );

  const breakdownRows = useMemo(() => {
    return [...rows]
      .sort((a, b) => b.interestRate - a.interestRate)
      .map((r) => {
        const denom = r.answeredCalls > 0 ? r.answeredCalls : 0;
        const pct = (n: number) => (denom > 0 ? Math.round((n / denom) * 100) : 0);
        return {
          ...r,
          displayLabel: formatSnakeCase(r.jobType),
          interestedWarrantyPct: pct(r.interestedWarranty),
          interestedNewWorkPct: pct(r.interestedNewWork),
          callbackRequestedPct: pct(r.callbackRequested),
          alreadyCoveredPct: pct(r.alreadyCovered),
          notInterestedPct: pct(r.notInterested),
          otherAnsweredPct: pct(r.otherAnswered),
        };
      });
  }, [rows]);

  const barChartHeight = Math.max(220, breakdownRows.length * 38 + 32);

  return (
    <div className="p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm space-y-4">
      <div className="flex items-center justify-between gap-3">
        <Heading level={3} scale="sm" className="font-bold text-text-primary">
          Job type responsiveness
        </Heading>
        <BeeDateRangeChip value={activeRange} onChange={handleRangeChange} />
      </div>

      {loading && rows.length === 0 ? (
        <div className="space-y-4 animate-pulse">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="h-16 rounded-xl bg-slate-200/70 dark:bg-slate-800/70" />
            <div className="h-16 rounded-xl bg-slate-200/70 dark:bg-slate-800/70" />
            <div className="h-16 rounded-xl bg-slate-200/70 dark:bg-slate-800/70" />
          </div>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <div className="h-[280px] rounded-xl bg-slate-200/60 dark:bg-slate-800/60" />
            <div className="h-[280px] rounded-xl bg-slate-200/60 dark:bg-slate-800/60" />
          </div>
        </div>
      ) : rows.length === 0 || totalAnswered === 0 ? (
        <div className="h-[220px] flex items-center justify-center text-center px-6 text-xs text-text-secondary border border-dashed border-border rounded-xl">
          Not enough calls yet. This chart fills in once Bee has answered calls across your job types.
        </div>
      ) : (
        <>
          {/* Summary row above charts */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-border/70 bg-background/60 px-3.5 py-2.5">
              <div className="text-[11px] font-medium text-text-secondary">Most responsive</div>
              <div className="text-sm font-bold text-text-primary truncate mt-0.5">
                {summary.mostResponsive ? formatSnakeCase(summary.mostResponsive.jobType) : '—'}
              </div>
              <div className="text-[11px] text-text-secondary">
                {summary.mostResponsive
                  ? `${Math.round(summary.mostResponsive.answerRate * 100)}% answered · ${Math.round(
                      summary.mostResponsive.interestRate * 100
                    )}% interested`
                  : 'Needs 20+ answered calls'}
              </div>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/60 px-3.5 py-2.5">
              <div className="text-[11px] font-medium text-text-secondary">Least responsive</div>
              <div className="text-sm font-bold text-text-primary truncate mt-0.5">
                {summary.leastResponsive ? formatSnakeCase(summary.leastResponsive.jobType) : '—'}
              </div>
              <div className="text-[11px] text-text-secondary">
                {summary.leastResponsive
                  ? `${Math.round(summary.leastResponsive.answerRate * 100)}% answered · ${Math.round(
                      summary.leastResponsive.interestRate * 100
                    )}% interested`
                  : 'Needs 20+ answered calls'}
              </div>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/60 px-3.5 py-2.5">
              <div className="text-[11px] font-medium text-text-secondary">Jobs dialed</div>
              <div className="text-sm font-bold text-text-primary tabular-nums mt-0.5">
                {summary.totalDialed.toLocaleString()}
              </div>
              <div className="text-[11px] text-text-secondary">
                Across {rows.length} job {rows.length === 1 ? 'type' : 'types'}
              </div>
            </div>
          </div>

          {/* Linked Visuals: Responsiveness Matrix + Outcome Breakdown */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
            {/* 1. Responsiveness Matrix */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-text-primary">
                  Responsiveness matrix
                </span>
                <span className="text-[11px] text-text-secondary">
                  Bubble size = jobs dialed
                </span>
              </div>

              <div className="rounded-xl border border-border/60 p-3 space-y-1">
                {/* Top quadrant captions (outside SVG so they never overlap ticks/bubbles) */}
                <div className="flex items-center justify-between pl-10 pr-2 text-[10px] text-text-secondary/80">
                  <span>Warm but hard to reach</span>
                  <span>Star: reachable and warm</span>
                </div>

                <div className="h-[256px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ScatterChart margin={{ top: 14, right: 20, bottom: 24, left: 10 }}>
                      <CartesianGrid strokeDasharray="3 3" className="stroke-border/60" />
                      <XAxis
                        type="number"
                        dataKey="answerPct"
                        domain={xDomain}
                        ticks={getPercentTicks(xDomain)}
                        tickFormatter={(v) => `${Math.round(v)}%`}
                        tick={{ fontSize: 11, fill: 'currentColor' }}
                        className="text-text-secondary"
                        axisLine={false}
                        tickLine={false}
                        name="Answer rate"
                        label={{
                          value: 'Answer rate (%)',
                          position: 'insideBottom',
                          offset: -14,
                          fontSize: 11,
                          fill: 'currentColor',
                        }}
                      />
                      <YAxis
                        type="number"
                        dataKey="interestPct"
                        domain={yDomain}
                        ticks={getPercentTicks(yDomain)}
                        tickFormatter={(v) => `${Math.round(v)}%`}
                        tick={{ fontSize: 11, fill: 'currentColor' }}
                        className="text-text-secondary"
                        axisLine={false}
                        tickLine={false}
                        width={46}
                        name="Interest rate"
                        label={{
                          value: 'Interest rate (%)',
                          angle: -90,
                          position: 'insideLeft',
                          offset: 2,
                          style: { textAnchor: 'middle' },
                          fontSize: 11,
                          fill: 'currentColor',
                        }}
                      />
                      <ReferenceLine
                        x={medianAnswerPct}
                        stroke="#94A3B8"
                        strokeDasharray="4 4"
                      />
                      <ReferenceLine
                        y={medianInterestPct}
                        stroke="#94A3B8"
                        strokeDasharray="4 4"
                      />
                      <Tooltip
                        cursor={{ strokeDasharray: '3 3' }}
                        content={({ active, payload }) => {
                          if (!active || !payload || !payload[0]) return null;
                          const item = payload[0].payload as (typeof scatterPoints)[number];
                          return (
                            <div className="rounded-lg border border-border bg-surface-light px-3 py-2 text-xs text-text-primary shadow-md">
                              {`${item.displayLabel}: ${item.answerPct}% answered, ${item.interestPct}% interested, ${item.jobsDialed} jobs dialed${
                                item.lowSample ? ' (low data)' : ''
                              }`}
                            </div>
                          );
                        }}
                      />
                      <Scatter
                        data={scatterPoints}
                        shape={(props: any) => {
                          const { cx, cy, payload } = props;
                          if (typeof cx !== 'number' || typeof cy !== 'number') return <g />;
                          const isTopRight =
                            payload.answerPct >= medianAnswerPct &&
                            payload.interestPct >= medianInterestPct;
                          const fill = isTopRight ? '#0F766E' : '#94A3B8';
                          const opacity = payload.lowSample ? 0.4 : 0.85;
                          const r = payload.radius || 9;
                          const placeLeft = payload.answerPct >= 88;
                          return (
                            <g>
                              <circle
                                cx={cx}
                                cy={cy}
                                r={r}
                                fill={fill}
                                fillOpacity={opacity}
                                stroke={fill}
                                strokeWidth={1.5}
                              />
                              <text
                                x={placeLeft ? cx - r - 6 : cx + r + 6}
                                y={cy + 3.5 + (payload.labelOffsetY || 0)}
                                textAnchor={placeLeft ? 'end' : 'start'}
                                fontSize={10}
                                fill="currentColor"
                                className="text-text-secondary"
                              >
                                {payload.displayLabel}
                              </text>
                            </g>
                          );
                        }}
                      />
                    </ScatterChart>
                  </ResponsiveContainer>
                </div>

                {/* Bottom quadrant captions */}
                <div className="flex items-center justify-between pl-10 pr-2 text-[10px] text-text-secondary/80">
                  <span>Deprioritize</span>
                  <span>Reachable but cold</span>
                </div>
              </div>
            </div>

            {/* 2. Outcome Breakdown (100% stacked horizontal bar) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-text-primary">
                  Outcome breakdown
                </span>
                <span className="text-[11px] text-text-secondary">
                  Share of answered calls
                </span>
              </div>

              {/* Custom Legend above chart */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-text-secondary pb-1">
                {OUTCOME_SEGMENTS.map((seg) => (
                  <span key={seg.key} className="inline-flex items-center gap-1.5">
                    <span
                      className="size-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: seg.color }}
                    />
                    <span>{seg.label}</span>
                  </span>
                ))}
              </div>

              <div style={{ height: `${barChartHeight}px` }} className="w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={breakdownRows}
                    layout="vertical"
                    margin={{ top: 4, right: 12, left: 4, bottom: 4 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      horizontal={false}
                      className="stroke-border/60"
                    />
                    <XAxis
                      type="number"
                      domain={[0, 100]}
                      ticks={[0, 25, 50, 75, 100]}
                      tickFormatter={(v) => `${Math.round(v)}%`}
                      tick={{ fontSize: 11, fill: 'currentColor' }}
                      className="text-text-secondary"
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      type="category"
                      dataKey="displayLabel"
                      width={116}
                      tick={{ fontSize: 11, fill: 'currentColor' }}
                      className="text-text-primary"
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || !payload[0]) return null;
                        const row = payload[0].payload as (typeof breakdownRows)[number];
                        return (
                          <div className="rounded-lg border border-border bg-surface-light px-3 py-2 text-xs text-text-primary shadow-md space-y-1">
                            <div className="font-semibold">
                              {row.displayLabel} ({row.answeredCalls} answered)
                            </div>
                            {OUTCOME_SEGMENTS.map((seg) => {
                              const pct = row[seg.key];
                              const count = row[seg.countKey];
                              if (!count) return null;
                              return (
                                <div
                                  key={seg.key}
                                  className="flex items-center justify-between gap-4 text-[11px]"
                                >
                                  <span className="inline-flex items-center gap-1.5 text-text-secondary">
                                    <span
                                      className="size-2 rounded-xs"
                                      style={{ backgroundColor: seg.color }}
                                    />
                                    {seg.label}
                                  </span>
                                  <span className="font-semibold tabular-nums">
                                    {pct}% ({count})
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        );
                      }}
                    />
                    {OUTCOME_SEGMENTS.map((seg) => (
                      <Bar
                        key={seg.key}
                        dataKey={seg.key}
                        name={seg.label}
                        stackId="outcomes"
                        fill={seg.color}
                        barSize={18}
                      />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
