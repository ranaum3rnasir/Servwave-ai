import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { cn } from '@/lib/utils';
import {
  OUTCOME_GROUPS_CONFIG,
  type Outcome,
  type OutcomeGroupConfig,
  type OutcomeGroupKey,
  type OutcomeTagConfig,
} from '@/constants/outcomeColors';
import { InfoTip } from './InfoTip';
import { CHART_INFO } from './chartInfo';

export {
  OUTCOME_GROUPS_CONFIG,
  type Outcome,
  type OutcomeGroupConfig,
  type OutcomeGroupKey,
  type OutcomeTagConfig,
};

export type DayRow = {
  date: string; // YYYY-MM-DD (or bucket identifier)
  bucketEnd?: string; // Optional end for future hourly buckets
} & Partial<Record<Outcome, number>>;

export type CallLogFilter = {
  from: string;
  to: string;
  outcomes?: Outcome[];
};

export function defaultGetLogsHref(filter: CallLogFilter): string {
  const params = new URLSearchParams();
  params.set('from', filter.from);
  params.set('to', filter.to);
  if (filter.outcomes && filter.outcomes.length > 0) {
    for (const o of filter.outcomes) {
      params.append('outcome', o);
    }
  }
  return `/call-logs?${params.toString()}`;
}

function parseYmdToLocalDate(ymd: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) {
    const parsed = new Date(ymd);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function formatShortDate(ymd: string): string {
  const d = parseYmdToLocalDate(ymd);
  if (!d) return ymd;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatPanelDate(ymd: string): string {
  const d = parseYmdToLocalDate(ymd);
  if (!d) return ymd;
  return d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function buildRoundedTopPath(x: number, y: number, w: number, h: number, r: number): string {
  const radius = Math.min(r, w / 2, h);
  return [
    `M ${x} ${y + h}`,
    `L ${x} ${y + radius}`,
    `Q ${x} ${y} ${x + radius} ${y}`,
    `L ${x + w - radius} ${y}`,
    `Q ${x + w} ${y} ${x + w} ${y + radius}`,
    `L ${x + w} ${y + h}`,
    'Z',
  ].join(' ');
}

export interface CallsPerDayChartProps {
  data: DayRow[];
  rangeLabel?: string;
  getLogsHref?: (filter: CallLogFilter) => string;
  onNavigate?: (href: string, filter: CallLogFilter) => void;
  headerRight?: React.ReactNode;
  isLoading?: boolean;
  className?: string;
}

type ViewMode = 'grouped' | 'all';

interface ChartDatum {
  date: string;
  shortLabel: string;
  panelLabel: string;
  rawRow: DayRow;
  totalVisible: number;
  __topKey: string | null;
  [key: string]: unknown;
}

export const CallsPerDayChart: React.FC<CallsPerDayChartProps> = ({
  data,
  rangeLabel = 'Last 30 days',
  getLogsHref = defaultGetLogsHref,
  onNavigate,
  headerRight,
  isLoading = false,
  className,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>('grouped');
  const [hiddenGroups, setHiddenGroups] = useState<Set<OutcomeGroupKey>>(() => new Set());
  const [hiddenTags, setHiddenTags] = useState<Set<Outcome>>(() => new Set());
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);
  const [isPanelHovered, setIsPanelHovered] = useState(false);

  const cardRef = useRef<HTMLDivElement>(null);
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const barCoordsRef = useRef<Record<number, { x: number; width: number }>>({});
  const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeIdx = pinnedIdx !== null ? pinnedIdx : hoveredIdx;

  const clearTimers = useCallback(() => {
    if (dwellTimerRef.current) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  // Close pinned panel on Escape or click outside
  useEffect(() => {
    if (pinnedIdx === null && hoveredIdx === null) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearTimers();
        setPinnedIdx(null);
        setHoveredIdx(null);
      }
    };

    const handlePointerDown = (e: MouseEvent) => {
      if (pinnedIdx === null) return;
      if (chartContainerRef.current && !chartContainerRef.current.contains(e.target as Node)) {
        setPinnedIdx(null);
        setHoveredIdx(null);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [pinnedIdx, hoveredIdx, clearTimers]);

  const toggleGroup = (key: OutcomeGroupKey) => {
    setHiddenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
        return next;
      }
      // Never allow hiding all four groups
      if (next.size >= OUTCOME_GROUPS_CONFIG.length - 1) {
        return prev;
      }
      next.add(key);
      return next;
    });
  };

  const allTagConfigs = useMemo(
    () => OUTCOME_GROUPS_CONFIG.flatMap((g) => g.tags),
    []
  );

  const toggleTag = (tag: Outcome) => {
    setHiddenTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) {
        next.delete(tag);
        return next;
      }
      if (next.size >= allTagConfigs.length - 1) {
        return prev;
      }
      next.add(tag);
      return next;
    });
  };

  // Total calls per group and per tag across the entire range (for legend chips)
  const { groupTotals, tagTotals } = useMemo(() => {
    const gTotals: Record<OutcomeGroupKey, number> = {
      converted: 0,
      needs_follow_up: 0,
      not_a_fit: 0,
      no_contact: 0,
    };
    const tTotals: Partial<Record<Outcome, number>> = {};
    for (const row of data) {
      for (const group of OUTCOME_GROUPS_CONFIG) {
        for (const { tag } of group.tags) {
          const val = Number(row[tag] ?? 0);
          gTotals[group.key] += val;
          tTotals[tag] = (tTotals[tag] ?? 0) + val;
        }
      }
    }
    return { groupTotals: gTotals, tagTotals: tTotals };
  }, [data]);

  // Active series definitions in bottom -> top order
  const activeSeries = useMemo(() => {
    if (viewMode === 'grouped') {
      return OUTCOME_GROUPS_CONFIG.filter((g) => !hiddenGroups.has(g.key)).map((g) => ({
        dataKey: `grp_${g.key}`,
        label: g.label,
        color: g.color,
        groupKey: g.key,
      }));
    }
    return OUTCOME_GROUPS_CONFIG.flatMap((g) =>
      g.tags
        .filter((t) => !hiddenTags.has(t.tag))
        .map((t) => ({
          dataKey: `tag_${t.tag}`,
          label: t.tag,
          color: t.color,
          groupKey: g.key,
        }))
    );
  }, [viewMode, hiddenGroups, hiddenTags]);

  // Build chart data with precomputed topVisibleKey per day
  const chartData: ChartDatum[] = useMemo(() => {
    return data.map((row) => {
      const entry: ChartDatum = {
        date: row.date,
        shortLabel: formatShortDate(row.date),
        panelLabel: formatPanelDate(row.date),
        rawRow: row,
        totalVisible: 0,
        __topKey: null,
      };

      for (const group of OUTCOME_GROUPS_CONFIG) {
        let gSum = 0;
        for (const { tag } of group.tags) {
          const val = Number(row[tag] ?? 0);
          entry[`tag_${tag}`] = val;
          gSum += val;
        }
        entry[`grp_${group.key}`] = gSum;
      }

      let topKey: string | null = null;
      let totalVis = 0;
      for (const s of activeSeries) {
        const v = Number(entry[s.dataKey] ?? 0);
        if (v > 0) {
          topKey = s.dataKey;
          totalVis += v;
        }
      }
      entry.__topKey = topKey;
      entry.totalVisible = totalVis;
      return entry;
    });
  }, [data, activeSeries]);

  const { yMax, yTicks, dailyAvg, xInterval } = useMemo(() => {
    const maxVal = chartData.reduce((m, d) => Math.max(m, d.totalVisible), 0);
    const computedMax = Math.ceil(maxVal / 2) * 2 + 2;
    const ticks: number[] = [];
    for (let v = 0; v <= computedMax; v += 2) {
      ticks.push(v);
    }
    const sum = chartData.reduce((acc, d) => acc + d.totalVisible, 0);
    const avg = chartData.length > 0 ? sum / chartData.length : 0;
    const interval = Math.max(0, Math.ceil(Math.max(chartData.length, 1) / 10) - 1);
    return { yMax: computedMax, yTicks: ticks, dailyAvg: avg, xInterval: interval };
  }, [chartData]);

  // Hover handlers with 90ms dwell when switching neighbours and 180ms grace hide
  const handleChartMouseMove = useCallback(
    (state: any) => {
      if (pinnedIdx !== null) return;
      const idx =
        typeof state?.activeTooltipIndex === 'number' &&
        state.activeTooltipIndex >= 0 &&
        state.activeTooltipIndex < chartData.length
          ? state.activeTooltipIndex
          : null;

      if (idx === null) return;

      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }

      if (hoveredIdx === null) {
        if (dwellTimerRef.current) {
          clearTimeout(dwellTimerRef.current);
          dwellTimerRef.current = null;
        }
        setHoveredIdx(idx);
        return;
      }

      if (idx === hoveredIdx) {
        if (dwellTimerRef.current) {
          clearTimeout(dwellTimerRef.current);
          dwellTimerRef.current = null;
        }
        return;
      }

      if (dwellTimerRef.current) {
        clearTimeout(dwellTimerRef.current);
      }
      dwellTimerRef.current = setTimeout(() => {
        setHoveredIdx(idx);
        dwellTimerRef.current = null;
      }, 90);
    },
    [pinnedIdx, hoveredIdx, chartData.length]
  );

  const scheduleHide = useCallback(() => {
    if (pinnedIdx !== null) return;
    if (dwellTimerRef.current) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = setTimeout(() => {
      setHoveredIdx(null);
      hideTimerRef.current = null;
    }, 180);
  }, [pinnedIdx]);

  const handleChartMouseLeave = useCallback(() => {
    if (isPanelHovered) return;
    scheduleHide();
  }, [isPanelHovered, scheduleHide]);

  const handlePanelMouseEnter = useCallback(() => {
    setIsPanelHovered(true);
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (dwellTimerRef.current) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
  }, []);

  const handlePanelMouseLeave = useCallback(() => {
    setIsPanelHovered(false);
    scheduleHide();
  }, [scheduleHide]);

  const handleChartClick = useCallback(
    (state: any) => {
      const idx =
        typeof state?.activeTooltipIndex === 'number' &&
        state.activeTooltipIndex >= 0 &&
        state.activeTooltipIndex < chartData.length
          ? state.activeTooltipIndex
          : null;
      if (idx === null) return;

      clearTimers();
      setPinnedIdx((prev) => (prev === idx ? null : idx));
      setHoveredIdx(idx);
    },
    [chartData.length, clearTimers]
  );

  // Custom bar segment shape: 2px gap between segments, 4px rounded top only on top visible segment
  const renderSegmentShape = useCallback(
    (seriesKey: string, fill: string) => (props: any) => {
      const { x, y, width, height, index, payload } = props;
      if (typeof x === 'number' && typeof width === 'number' && typeof index === 'number') {
        barCoordsRef.current[index] = { x, width };
      }
      if (!height || height <= 0 || !width || width <= 0) {
        return <g />;
      }

      const drawHeight = Math.max(1, height - 2);
      const drawY = y + (height - drawHeight);
      const isTopSegment = payload?.__topKey === seriesKey;
      const isFaded = activeIdx !== null && index !== activeIdx;

      if (isTopSegment) {
        return (
          <path
            d={buildRoundedTopPath(x, drawY, width, drawHeight, 4)}
            fill={fill}
            opacity={isFaded ? 0.35 : 1}
            style={{ transition: 'opacity 150ms ease', cursor: 'pointer' }}
          />
        );
      }

      return (
        <rect
          x={x}
          y={drawY}
          width={width}
          height={drawHeight}
          fill={fill}
          opacity={isFaded ? 0.35 : 1}
          style={{ transition: 'opacity 150ms ease', cursor: 'pointer' }}
        />
      );
    },
    [activeIdx]
  );

  const handleLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    href: string,
    filter: CallLogFilter
  ) => {
    if (
      onNavigate &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      !e.altKey &&
      e.button === 0
    ) {
      e.preventDefault();
      onNavigate(href, filter);
    }
  };

  // Compute panel position next to active bar
  const activeDatum = activeIdx !== null ? chartData[activeIdx] ?? null : null;
  const panelPosition = useMemo(() => {
    if (activeIdx === null) return null;
    const containerWidth = chartContainerRef.current?.clientWidth ?? 700;
    const bar = barCoordsRef.current[activeIdx];
    const barX = bar?.x ?? (activeIdx / Math.max(1, chartData.length)) * (containerWidth - 40) + 32;
    const barW = bar?.width ?? 16;
    const panelWidth = 248;
    const rightCandidate = barX + barW + 6;
    const left =
      rightCandidate + panelWidth <= containerWidth
        ? rightCandidate
        : Math.max(4, barX - panelWidth - 6);
    return { left, width: panelWidth };
  }, [activeIdx, chartData.length]);

  // Top-down groups for the panel (matching visual stack top -> bottom)
  const panelGroups = useMemo(() => {
    if (!activeDatum) return [];
    const reversedGroups = [...OUTCOME_GROUPS_CONFIG].reverse();
    return reversedGroups
      .filter((g) => (viewMode === 'grouped' ? !hiddenGroups.has(g.key) : true))
      .map((g) => {
        const tags = g.tags
          .filter((t) => (viewMode === 'all' ? !hiddenTags.has(t.tag) : true))
          .map((t) => ({
            tag: t.tag,
            color: t.color,
            count: Number(activeDatum.rawRow[t.tag] ?? 0),
          }))
          .filter((t) => t.count > 0);
        const total = tags.reduce((sum, t) => sum + t.count, 0);
        return { group: g, total, tags };
      })
      .filter((item) => item.total > 0);
  }, [activeDatum, viewMode, hiddenGroups, hiddenTags]);

  return (
    <section
      ref={cardRef}
      aria-label="Calls per day"
      className={cn('rounded-2xl border border-border bg-card p-6 shadow-sm flex flex-col gap-4', className)}
    >
      {/* Header row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5">
            <h3 className="m-0 text-base font-semibold text-foreground leading-tight">
              Calls per day
            </h3>
            <InfoTip {...CHART_INFO.callsPerDay} />
          </div>
          {isLoading && (
            <p className="m-0 mt-0.5 text-xs text-muted-foreground">Updating...</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Chart grouping"
            className="inline-flex items-center rounded-xl bg-[#F1F5F9] dark:bg-muted p-1 text-xs"
          >
            <button
              type="button"
              onClick={() => setViewMode('grouped')}
              aria-pressed={viewMode === 'grouped'}
              className={cn(
                'rounded-lg px-2.5 py-1 font-medium transition-colors cursor-pointer',
                viewMode === 'grouped'
                  ? 'bg-white dark:bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              Grouped
            </button>
            <button
              type="button"
              onClick={() => setViewMode('all')}
              aria-pressed={viewMode === 'all'}
              className={cn(
                'rounded-lg px-2.5 py-1 font-medium transition-colors cursor-pointer',
                viewMode === 'all'
                  ? 'bg-white dark:bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              All outcomes
            </button>
          </div>
          {headerRight}
        </div>
      </div>

      {/* Legend chips */}
      <div className="flex flex-wrap items-center gap-2">
        {viewMode === 'grouped'
          ? OUTCOME_GROUPS_CONFIG.map((group) => {
              const isHidden = hiddenGroups.has(group.key);
              const count = groupTotals[group.key];
              return (
                <button
                  key={group.key}
                  type="button"
                  onClick={() => toggleGroup(group.key)}
                  aria-pressed={!isHidden}
                  data-testid={`legend-chip-${group.key}`}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                    isHidden
                      ? 'border-dashed border-border bg-transparent text-muted-foreground'
                      : 'border-border bg-muted/40 text-foreground hover:bg-muted'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="inline-block size-2.5 rounded-full shrink-0"
                    style={
                      isHidden
                        ? { backgroundColor: 'transparent', border: `2px solid ${group.color}` }
                        : { backgroundColor: group.color }
                    }
                  />
                  <span>{group.label}</span>
                  <span className="tabular-nums text-muted-foreground">{count}</span>
                </button>
              );
            })
          : allTagConfigs.map(({ tag, color }) => {
              const isHidden = hiddenTags.has(tag);
              const count = tagTotals[tag] ?? 0;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  aria-pressed={!isHidden}
                  data-testid={`legend-chip-tag-${tag}`}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                    isHidden
                      ? 'border-dashed border-border bg-transparent text-muted-foreground'
                      : 'border-border bg-muted/40 text-foreground hover:bg-muted'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="inline-block size-2.5 rounded-full shrink-0"
                    style={
                      isHidden
                        ? { backgroundColor: 'transparent', border: `2px solid ${color}` }
                        : { backgroundColor: color }
                    }
                  />
                  <span>{tag}</span>
                  <span className="tabular-nums text-muted-foreground">{count}</span>
                </button>
              );
            })}
      </div>

      {/* Chart */}
      {chartData.length === 0 ? (
        <div className="flex h-[300px] items-center justify-center text-xs text-muted-foreground">
          {isLoading ? 'Loading call activity...' : 'No call activity data to display'}
        </div>
      ) : (
        <div
          ref={chartContainerRef}
          className="relative h-[300px] w-full select-none"
          data-testid="calls-per-day-chart-container"
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={chartData}
              barCategoryGap="22%"
              maxBarSize={22}
              margin={{ top: 12, right: 8, left: -16, bottom: 0 }}
              onMouseMove={handleChartMouseMove}
              onMouseLeave={handleChartMouseLeave}
              onClick={handleChartClick}
            >
              <CartesianGrid
                vertical={false}
                strokeDasharray="3 3"
                stroke="#E2E8F0"
              />
              <XAxis
                dataKey="shortLabel"
                interval={xInterval}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
              />
              <YAxis
                allowDecimals={false}
                domain={[0, yMax]}
                ticks={yTicks}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
              />
              <Tooltip content={() => null} cursor={false} />
              {dailyAvg > 0 && (
                <ReferenceLine
                  y={dailyAvg}
                  stroke="#64748B"
                  strokeDasharray="4 4"
                  strokeOpacity={0.75}
                  label={{
                    value: `avg ${dailyAvg.toFixed(1)}`,
                    position: 'insideTopLeft',
                    fill: '#64748B',
                    fontSize: 11,
                  }}
                />
              )}
              {activeSeries.map((s) => (
                <Bar
                  key={s.dataKey}
                  dataKey={s.dataKey}
                  stackId="calls"
                  fill={s.color}
                  isAnimationActive={false}
                  shape={renderSegmentShape(s.dataKey, s.color)}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>

          {/* Interactive hover / pinned panel */}
          {activeDatum && panelPosition && (
            <div
              role="dialog"
              aria-label={`Call breakdown for ${activeDatum.panelLabel}`}
              data-testid="calls-per-day-panel"
              onMouseEnter={handlePanelMouseEnter}
              onMouseLeave={handlePanelMouseLeave}
              style={{ left: `${panelPosition.left}px`, width: `${panelPosition.width}px` }}
              className="absolute top-2 z-30 rounded-xl border border-border bg-white dark:bg-slate-900 p-3 text-foreground shadow-lg animate-in fade-in-0 zoom-in-95 transition-[left] duration-150 ease-out"
            >
              {/* Header link */}
              {(() => {
                const headerFilter: CallLogFilter = {
                  from: activeDatum.date,
                  to: activeDatum.rawRow.bucketEnd ?? activeDatum.date,
                };
                const headerHref = getLogsHref(headerFilter);
                return (
                  <a
                    href={headerHref}
                    onClick={(e) => handleLinkClick(e, headerHref, headerFilter)}
                    className="group flex items-center justify-between gap-2 border-b border-border pb-2 text-xs no-underline text-foreground hover:text-primary"
                  >
                    <div>
                      <span className="font-semibold block">{activeDatum.panelLabel}</span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {activeDatum.totalVisible} {activeDatum.totalVisible === 1 ? 'call' : 'calls'}
                      </span>
                    </div>
                    <span className="text-[11px] font-medium text-muted-foreground group-hover:text-foreground">
                      View all →
                    </span>
                  </a>
                );
              })()}

              {/* Breakdown rows */}
              {activeDatum.totalVisible === 0 || panelGroups.length === 0 ? (
                <p className="m-0 py-3 text-center text-xs text-muted-foreground">
                  No calls this day
                </p>
              ) : (
                <div className="my-2 flex flex-col gap-1.5">
                  {panelGroups.map(({ group, total, tags }) => {
                    const groupFilter: CallLogFilter = {
                      from: activeDatum.date,
                      to: activeDatum.rawRow.bucketEnd ?? activeDatum.date,
                      outcomes: group.tags.map((t) => t.tag),
                    };
                    const groupHref = getLogsHref(groupFilter);

                    return (
                      <div key={group.key} className="flex flex-col gap-0.5">
                        <a
                          href={groupHref}
                          onClick={(e) => handleLinkClick(e, groupHref, groupFilter)}
                          className="group flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-xs font-semibold text-foreground no-underline hover:bg-muted"
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span
                              aria-hidden="true"
                              className="inline-block size-2.5 rounded-[2px] shrink-0"
                              style={{ backgroundColor: group.color }}
                            />
                            <span className="truncate">{group.label}</span>
                          </span>
                          <span className="flex items-center gap-1 tabular-nums">
                            <span>{total}</span>
                            <span className="opacity-0 group-hover:opacity-100 text-muted-foreground transition-opacity">
                              ›
                            </span>
                          </span>
                        </a>

                        {tags.map((t) => {
                          const tagFilter: CallLogFilter = {
                            from: activeDatum.date,
                            to: activeDatum.rawRow.bucketEnd ?? activeDatum.date,
                            outcomes: [t.tag],
                          };
                          const tagHref = getLogsHref(tagFilter);

                          return (
                            <a
                              key={t.tag}
                              href={tagHref}
                              onClick={(e) => handleLinkClick(e, tagHref, tagFilter)}
                              className="group flex items-center justify-between gap-2 rounded-md pl-5 pr-1.5 py-0.5 text-[11px] text-muted-foreground no-underline hover:bg-muted hover:text-foreground"
                            >
                              <span className="truncate">{t.tag}</span>
                              <span className="flex items-center gap-1 tabular-nums">
                                <span className="font-medium text-foreground">{t.count}</span>
                                <span className="opacity-0 group-hover:opacity-100 transition-opacity">
                                  ›
                                </span>
                              </span>
                            </a>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Footer hint */}
              <div className="border-t border-border pt-1.5 text-[10px] text-muted-foreground">
                {pinnedIdx !== null
                  ? 'Pinned · Esc to close'
                  : 'Click any row to open call logs'}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
