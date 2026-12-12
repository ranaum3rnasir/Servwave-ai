import React, { useMemo, useState } from 'react';
import { ArrowRight, Bot, X } from 'lucide-react';
import { Heading } from '@/ui-kit/components/ui/heading';
import {
  beeApi,
  type BeeCallLogItem,
  type BeeOpportunityByAgent,
} from '@/lib/api/bee';
import { BeeDateRangeChip } from './BeeDateRangeChip';
import { InfoTip } from './InfoTip';
import { CHART_INFO } from './chartInfo';

interface BeeOpportunitiesByAgentCardProps {
  data?: BeeOpportunityByAgent[];
  calls?: BeeCallLogItem[];
  isLoading?: boolean;
  dateRange?: string;
  onFilterCallLogs?: (filters: { agentId: string; agentName: string; outcome: string }) => void;
}

const SLICE_PALETTE = [
  '#176B5D', // Deep teal-green
  '#EA801C', // Warm orange
  '#A5B5CA', // Soft slate-blue
  '#2563EB', // Cobalt blue
  '#7C3AED', // Violet
];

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

function buildFallbackOpportunitiesByAgent(
  calls: BeeCallLogItem[],
  range: string
): BeeOpportunityByAgent[] {
  if (!calls || calls.length === 0) return [];
  const { startMs, endMs } = getRangeBounds(range);
  const map = new Map<
    string,
    { agentId: string; agentName: string; opportunities: number; warrantyCount: number; newWorkCount: number }
  >();

  for (const c of calls) {
    const rawTs = (c as any).called_at || (c as any).created_at;
    if (rawTs) {
      const t = new Date(rawTs).getTime();
      if (!Number.isNaN(t) && (t < startMs || t > endMs)) continue;
    }

    const rawTags = Array.isArray(c.outcomes) && c.outcomes.length > 0
      ? c.outcomes
      : String(c.outcome || c.o || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
    const upper = rawTags.map((t) => t.toUpperCase());
    const hasWarranty = upper.some((t) => t.includes('WARRANTY') || t === 'INTERESTED_BOTH');
    const hasNewWork = upper.some((t) => t.includes('NEW_WORK') || t.includes('NEW_JOB') || t === 'INTERESTED_BOTH');
    if (!hasWarranty && !hasNewWork) continue;

    const agentName = c.agent_name || c.ag || 'Bee Outbound Agent';
    const agentId = (c as any).agent_id || agentName;
    const cur = map.get(agentId) || {
      agentId,
      agentName,
      opportunities: 0,
      warrantyCount: 0,
      newWorkCount: 0,
    };
    cur.opportunities++;
    if (hasWarranty) cur.warrantyCount++;
    if (hasNewWork) cur.newWorkCount++;
    map.set(agentId, cur);
  }

  const total = Array.from(map.values()).reduce((s, a) => s + a.opportunities, 0);
  return Array.from(map.values())
    .map((a) => ({
      ...a,
      pct: total > 0 ? Math.round((a.opportunities / total) * 100) : 0,
    }))
    .sort((a, b) => b.opportunities - a.opportunities);
}

function describeDonutArc(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  startRad: number,
  endRad: number
): string {
  const sweep = endRad - startRad;
  // Handle single 100% slice cleanly by splitting just shy of 2*PI
  const safeEnd = sweep >= Math.PI * 2 - 0.001 ? startRad + Math.PI * 2 - 0.002 : endRad;
  const largeArc = safeEnd - startRad > Math.PI ? 1 : 0;

  const x1 = cx + outerR * Math.cos(startRad);
  const y1 = cy + outerR * Math.sin(startRad);
  const x2 = cx + outerR * Math.cos(safeEnd);
  const y2 = cy + outerR * Math.sin(safeEnd);
  const x3 = cx + innerR * Math.cos(safeEnd);
  const y3 = cy + innerR * Math.sin(safeEnd);
  const x4 = cx + innerR * Math.cos(startRad);
  const y4 = cy + innerR * Math.sin(startRad);

  return [
    `M ${x1} ${y1}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2}`,
    `L ${x3} ${y3}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4} ${y4}`,
    'Z',
  ].join(' ');
}

export const BeeOpportunitiesByAgentCard: React.FC<BeeOpportunitiesByAgentCardProps> = ({
  data: baseData,
  calls,
  isLoading = false,
  dateRange = '7d',
  onFilterCallLogs,
}) => {
  const [overrideRange, setOverrideRange] = useState<string | null>(null);
  const [overrideData, setOverrideData] = useState<BeeOpportunityByAgent[] | null>(null);
  const [overrideLoading, setOverrideLoading] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);

  const activeRange = overrideRange ?? dateRange;
  const fallbackRows = useMemo(
    () => buildFallbackOpportunitiesByAgent(calls ?? [], activeRange),
    [calls, activeRange]
  );

  const rawRows = useMemo(() => {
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
        res.opportunitiesByAgent !== undefined
          ? res.opportunitiesByAgent
          : buildFallbackOpportunitiesByAgent(calls ?? [], nextRange)
      );
    } catch {
      // keep previous data on transient error
    } finally {
      setOverrideLoading(false);
    }
  };

  // Group into up to 4 top agents + "Other" if > 5 so callouts stay crisp like the reference
  const slices = useMemo(() => {
    if (rawRows.length === 0) return [];
    const total = rawRows.reduce((s, r) => s + r.opportunities, 0);
    if (total === 0) return [];

    let condensed = rawRows;
    if (rawRows.length > 5) {
      const top = rawRows.slice(0, 4);
      const rest = rawRows.slice(4);
      const restOpps = rest.reduce((s, r) => s + r.opportunities, 0);
      const restW = rest.reduce((s, r) => s + r.warrantyCount, 0);
      const restN = rest.reduce((s, r) => s + r.newWorkCount, 0);
      condensed = [
        ...top,
        {
          agentId: 'other-agents',
          agentName: 'Other agents',
          opportunities: restOpps,
          warrantyCount: restW,
          newWorkCount: restN,
          pct: Math.round((restOpps / total) * 100),
        },
      ];
    }

    const cx = 290;
    const cy = 170;
    const innerR = 82;
    const outerR = 132;
    let cursor = -Math.PI / 2;

    const rawSlices = condensed.map((item, idx) => {
      const frac = item.opportunities / total;
      const startRad = cursor;
      const endRad = cursor + frac * Math.PI * 2;
      cursor = endRad;
      const midRad = (startRad + endRad) / 2;
      const color = SLICE_PALETTE[idx % SLICE_PALETTE.length]!;
      const ax = cx + ((innerR + outerR) / 2) * Math.cos(midRad);
      const ay = cy + ((innerR + outerR) / 2) * Math.sin(midRad);
      const bx = cx + 150 * Math.cos(midRad);
      const by = cy + 150 * Math.sin(midRad);
      const side: 'left' | 'right' = Math.cos(midRad) >= -0.05 ? 'right' : 'left';
      return {
        ...item,
        color,
        path: describeDonutArc(cx, cy, innerR, outerR, startRad, endRad),
        ax,
        ay,
        bx,
        by,
        labelY: by,
        side,
      };
    });

    // De-collide vertical callout positions on each side
    for (const side of ['left', 'right'] as const) {
      const group = rawSlices
        .filter((s) => s.side === side)
        .sort((a, b) => a.labelY - b.labelY);
      const minGap = 62;
      for (let i = 1; i < group.length; i++) {
        if (group[i]!.labelY - group[i - 1]!.labelY < minGap) {
          group[i]!.labelY = group[i - 1]!.labelY + minGap;
        }
      }
      // Keep inside viewBox [42, 296]
      if (group.length > 0 && group[group.length - 1]!.labelY > 294) {
        const shift = group[group.length - 1]!.labelY - 294;
        for (const item of group) {
          item.labelY = Math.max(42, item.labelY - shift);
        }
      }
    }

    return rawSlices;
  }, [rawRows]);

  const hoveredSlice = useMemo(
    () => slices.find((s) => s.agentId === hoveredId) ?? null,
    [slices, hoveredId]
  );

  const pinnedSlice = useMemo(
    () => slices.find((s) => s.agentId === pinnedId) ?? null,
    [slices, pinnedId]
  );

  const activeId = pinnedSlice?.agentId ?? hoveredSlice?.agentId ?? null;

  const togglePin = (agentId: string) => {
    setPinnedId((prev) => (prev === agentId ? null : agentId));
  };

  return (
    <div className="p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm h-[380px] flex flex-col justify-between">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-1.5">
          <Heading level={3} scale="sm" className="font-bold text-text-primary">
            Opportunities by agent
          </Heading>
          <InfoTip {...CHART_INFO.opportunitiesByAgent} />
        </div>
        <BeeDateRangeChip value={activeRange} onChange={handleRangeChange} />
      </div>

      {loading && slices.length === 0 ? (
        <div className="h-[290px] flex items-center justify-center animate-pulse">
          <div className="size-44 rounded-full border-[22px] border-slate-200 dark:border-slate-800" />
        </div>
      ) : slices.length === 0 ? (
        <div className="h-[290px] flex items-center justify-center text-center px-6 text-xs text-text-secondary border border-dashed border-border rounded-xl">
          No warranty or new job opportunities recorded in this range.
        </div>
      ) : (
        <div className="relative w-full flex-1 min-h-0 flex flex-col items-center justify-center animate-in fade-in-0 zoom-in-95 duration-200">
          <svg viewBox="0 0 580 340" className="w-full max-w-[560px] max-h-[300px] h-auto overflow-visible">

            {/* Donut Slices (visual layer: pointerEvents="none" so scale animation never shifts the hit area) */}
            {slices.map((s) => {
              const isDimmed = activeId !== null && activeId !== s.agentId;
              const isActive = activeId === s.agentId;
              return (
                <path
                  key={s.agentId}
                  d={s.path}
                  fill={s.color}
                  pointerEvents="none"
                  className="stroke-white dark:stroke-slate-900 transition-all duration-200 ease-out"
                  strokeWidth={2.5}
                  opacity={isDimmed ? 0.4 : 1}
                  style={{
                    transform: isActive ? 'scale(1.03)' : 'scale(1)',
                    transformOrigin: '290px 170px',
                    outline: 'none',
                  }}
                />
              );
            })}

            {/* Unscaled hit targets so hover never flickers near slice edges */}
            {slices.map((s) => (
              <path
                key={`hit-${s.agentId}`}
                d={s.path}
                fill="transparent"
                stroke="transparent"
                strokeWidth={6}
                className="cursor-pointer"
                style={{ outline: 'none' }}
                onMouseEnter={() => setHoveredId(s.agentId)}
                onMouseLeave={() => setHoveredId((prev) => (prev === s.agentId ? null : prev))}
                onClick={() => togglePin(s.agentId)}
              />
            ))}

            {/* Callout leader lines + square anchors + agent badges */}
            {slices.map((s) => {
              const endX = s.side === 'right' ? 458 : 122;
              const elbowX = s.side === 'right' ? Math.max(s.bx, 424) : Math.min(s.bx, 156);
              const isDimmed = activeId !== null && activeId !== s.agentId;
              return (
                <g
                  key={`callout-${s.agentId}`}
                  opacity={isDimmed ? 0.4 : 1}
                  className="transition-opacity duration-200 ease-out"
                >
                  <polyline
                    points={`${s.ax},${s.ay} ${elbowX},${s.labelY} ${endX},${s.labelY}`}
                    fill="none"
                    stroke="currentColor"
                    className="text-slate-700 dark:text-slate-300"
                    strokeWidth={1.25}
                    pointerEvents="none"
                  />
                  <rect
                    x={s.ax - 2.5}
                    y={s.ay - 2.5}
                    width={5}
                    height={5}
                    fill="currentColor"
                    className="text-slate-900 dark:text-slate-100"
                    pointerEvents="none"
                  />

                  <foreignObject
                    x={s.side === 'right' ? endX + 6 : endX - 124}
                    y={s.labelY - 22}
                    width={118}
                    height={64}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredId(s.agentId)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={() => togglePin(s.agentId)}
                  >
                    <div
                      className={`flex flex-col ${
                        s.side === 'right' ? 'items-start text-left' : 'items-end text-right'
                      }`}
                    >
                      <div
                        className="size-7 rounded-lg border border-border/80 bg-white dark:bg-slate-800 shadow-xs flex items-center justify-center mb-1"
                        style={{ color: s.color }}
                      >
                        <Bot className="size-4" />
                      </div>
                      <span
                        className="text-[11px] text-text-secondary truncate max-w-[114px] leading-tight"
                        title={s.agentName}
                      >
                        {s.agentName}
                      </span>
                      <span className="text-sm font-bold text-text-primary tabular-nums leading-tight">
                        {s.pct}%
                      </span>
                    </div>
                  </foreignObject>
                </g>
              );
            })}
          </svg>

          {pinnedSlice ? (
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2 rounded-xl border border-border bg-surface-light px-3 py-2 text-xs text-text-primary shadow-sm animate-in fade-in-0 zoom-in-95 duration-150">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <span
                  className="size-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: pinnedSlice.color }}
                />
                {pinnedSlice.agentName} ({pinnedSlice.pct}%)
              </span>

              {onFilterCallLogs && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      onFilterCallLogs({
                        agentId: pinnedSlice.agentId === 'other-agents' ? '' : pinnedSlice.agentId,
                        agentName: pinnedSlice.agentName,
                        outcome: 'INTERESTED_WARRANTY,INTERESTED_NEW_WORK',
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-full bg-[#0F3D3E] text-white px-2.5 py-1 text-[11px] font-semibold hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <span>View {pinnedSlice.opportunities} calls</span>
                    <ArrowRight className="size-3" />
                  </button>

                  {pinnedSlice.warrantyCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        onFilterCallLogs({
                          agentId: pinnedSlice.agentId === 'other-agents' ? '' : pinnedSlice.agentId,
                          agentName: pinnedSlice.agentName,
                          outcome: 'INTERESTED_WARRANTY',
                        })
                      }
                      className="inline-flex items-center rounded-full border border-border px-2.5 py-1 text-[11px] font-medium text-text-primary hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      Warranty ({pinnedSlice.warrantyCount})
                    </button>
                  )}

                  {pinnedSlice.newWorkCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        onFilterCallLogs({
                          agentId: pinnedSlice.agentId === 'other-agents' ? '' : pinnedSlice.agentId,
                          agentName: pinnedSlice.agentName,
                          outcome: 'INTERESTED_NEW_WORK',
                        })
                      }
                      className="inline-flex items-center rounded-full border border-border px-2.5 py-1 text-[11px] font-medium text-text-primary hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      New Job ({pinnedSlice.newWorkCount})
                    </button>
                  )}
                </>
              )}

              <button
                type="button"
                onClick={() => setPinnedId(null)}
                className="ml-0.5 rounded-full p-0.5 text-text-secondary hover:text-text-primary hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Unpin agent"
                title="Unpin"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : hoveredSlice ? (
            <div className="mt-2 rounded-full border border-border bg-surface-light px-3 py-1.5 text-xs text-text-primary shadow-sm">
              <strong className="font-semibold">{hoveredSlice.agentName}</strong>:{' '}
              {hoveredSlice.opportunities} opportunities ({hoveredSlice.pct}% · Warranty:{' '}
              {hoveredSlice.warrantyCount}, New Job: {hoveredSlice.newWorkCount})
              {onFilterCallLogs && (
                <span className="text-text-secondary"> · Click to pin</span>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
