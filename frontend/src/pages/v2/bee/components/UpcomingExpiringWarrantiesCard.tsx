import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Heading } from '@/ui-kit/components/ui/heading';
import {
  beeApi,
  type ExpiringWarrantiesResponse,
  type ExpiringWarrantyStatusKey,
  type ExpiringWarrantyWindow,
} from '@/lib/api/bee';
import {
  EXPIRING_WARRANTY_STATUSES,
  type ExpiringWarrantyStatusId,
} from '@/constants/outcomeColors';
import { InfoTip } from './InfoTip';

export interface UpcomingExpiringWarrantiesCardProps {
  onNavigateToQueue?: (href: string) => void;
  onOpenSettings?: () => void;
}

const WINDOW_LABELS: Record<ExpiringWarrantyWindow['key'], string> = {
  '0-30': '0–30 days',
  '31-60': '31–60 days',
  '61-90': '61–90 days',
};

export function formatWarrantyCurrency(amount: number): string {
  const hasCents = Math.round(amount * 100) % 100 !== 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  }).format(amount);
}

export function formatShortDateRange(startYmd: string, endYmd: string): string {
  const fmt = (ymd: string) => {
    const [y, m, d] = ymd.split('-').map(Number);
    if (!y || !m || !d) return ymd;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
    }).format(dt);
  };
  return `${fmt(startYmd)} – ${fmt(endYmd)}`;
}

export function formatWarrantyTermLabel(
  term: { value: number; unit: 'days' | 'months' | 'years' } | null | undefined
): string {
  if (!term) return 'Not configured';
  const unitLabel = term.value === 1 ? term.unit.replace(/s$/, '') : term.unit;
  return `${term.value} ${unitLabel}`;
}

interface ChartRow {
  key: ExpiringWarrantyWindow['key'];
  windowLabel: string;
  dateRangeLabel: string;
  startDate: string;
  endDate: string;
  count: number;
  jobValue: number;
  missingJobValueCount: number;
  unqueuedCount: number;
  topLabel: string;
  opportunity: number;
  didntConvert: number;
  noAnswer: number;
  inQueue: number;
  topStatusKey: ExpiringWarrantyStatusId | null;
  statuses: ExpiringWarrantyWindow['statuses'];
}

interface StackedBarShapeProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fill?: string;
  payload?: ChartRow;
  statusKey: ExpiringWarrantyStatusId;
  hoveredKey: string | null;
}

const StackedBarSegmentShape: React.FC<StackedBarShapeProps> = ({
  x = 0,
  y = 0,
  width = 0,
  height = 0,
  fill = '#CBD5E1',
  payload,
  statusKey,
  hoveredKey,
}) => {
  if (!payload || height <= 0 || width <= 0) return null;
  const isTop = payload.topStatusKey === statusKey;
  const r = isTop ? Math.min(6, width / 2, height) : 0;
  const segId = `${payload.key}:${statusKey}`;
  const isDimmed = hoveredKey !== null && hoveredKey !== segId;

  const d =
    r > 0
      ? `M ${x},${y + height} L ${x},${y + r} Q ${x},${y} ${x + r},${y} L ${x + width - r},${y} Q ${x + width},${y} ${x + width},${y + r} L ${x + width},${y + height} Z`
      : `M ${x},${y} H ${x + width} V ${y + height} H ${x} Z`;

  return (
    <path
      d={d}
      fill={fill}
      fillOpacity={isDimmed ? 0.55 : 1}
      style={{ cursor: 'pointer', outline: 'none', transition: 'fill-opacity 150ms ease' }}
    />
  );
};

export const UpcomingExpiringWarrantiesCard: React.FC<UpcomingExpiringWarrantiesCardProps> = ({
  onNavigateToQueue,
  onOpenSettings,
}) => {
  const [data, setData] = useState<ExpiringWarrantiesResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredSegment, setHoveredSegment] = useState<{
    windowKey: ExpiringWarrantyWindow['key'];
    statusKey: ExpiringWarrantyStatusId;
  } | null>(null);

  const fetchExpiringWarranties = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await beeApi.getExpiringWarranties();
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load expiring warranties');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchExpiringWarranties();
  }, [fetchExpiringWarranties]);

  const openQueueFiltered = (expiresFrom: string, expiresTo: string, callStatus?: ExpiringWarrantyStatusKey) => {
    const params = new URLSearchParams({
      tab: 'queue',
      expiresFrom,
      expiresTo,
    });
    if (callStatus) params.set('callStatus', callStatus);
    onNavigateToQueue?.(`/bee?${params.toString()}`);
  };

  const openSettings = (e?: React.MouseEvent) => {
    e?.preventDefault();
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    onNavigateToQueue?.('/bee?tab=setup');
  };

  const chartRows = useMemo<ChartRow[]>(() => {
    if (!data?.windows) return [];
    return data.windows.map((w) => {
      let topStatusKey: ExpiringWarrantyStatusId | null = null;
      for (const s of EXPIRING_WARRANTY_STATUSES) {
        if ((w.statuses[s.key]?.count ?? 0) > 0) {
          topStatusKey = s.key;
        }
      }
      return {
        key: w.key,
        windowLabel: WINDOW_LABELS[w.key],
        dateRangeLabel: formatShortDateRange(w.startDate, w.endDate),
        startDate: w.startDate,
        endDate: w.endDate,
        count: w.count,
        jobValue: w.jobValue,
        missingJobValueCount: w.missingJobValueCount,
        unqueuedCount: w.unqueuedCount,
        topLabel: w.count > 0 ? `${w.count} · ${formatWarrantyCurrency(w.jobValue)}` : '0',
        opportunity: w.statuses.opportunity.count,
        didntConvert: w.statuses.didntConvert.count,
        noAnswer: w.statuses.noAnswer.count,
        inQueue: w.statuses.inQueue.count,
        topStatusKey,
        statuses: w.statuses,
      };
    });
  }, [data]);

  const statusLegendTotals = useMemo(() => {
    const map: Record<ExpiringWarrantyStatusId, number> = {
      opportunity: 0,
      didntConvert: 0,
      noAnswer: 0,
      inQueue: 0,
    };
    for (const row of chartRows) {
      map.opportunity += row.opportunity;
      map.didntConvert += row.didntConvert;
      map.noAnswer += row.noAnswer;
      map.inQueue += row.inQueue;
    }
    return map;
  }, [chartRows]);

  const termLabel = formatWarrantyTermLabel(data?.warrantyTerm);
  const overallRange =
    data?.windows && data.windows.length > 0
      ? {
          from: data.windows[0]!.startDate,
          to: data.windows[data.windows.length - 1]!.endDate,
        }
      : null;

  const hoveredKeyString = hoveredSegment
    ? `${hoveredSegment.windowKey}:${hoveredSegment.statusKey}`
    : null;

  return (
    <div className="h-full p-5 rounded-2xl bg-surface-light border border-border/80 shadow-sm flex flex-col justify-between">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
        <div>
          <div className="flex items-center gap-1.5">
            <Heading level={3} scale="sm" className="font-bold text-text-primary">
              Upcoming expiring warranties
            </Heading>
            <InfoTip
              title="Upcoming expiring warranties"
              text='Shows completed jobs expiring in the next 90 days (completion date + warranty term from Bee Settings). "Opportunity" means the call ended with a Warranty plan outcome.'
            >
              <div className="mt-1.5 pt-1.5 border-t border-border/60 flex flex-col gap-1">
                <span className="font-medium text-text-primary">Warranty term: {termLabel}</span>
                <a
                  href="/bee?tab=setup"
                  onClick={openSettings}
                  className="text-primary font-semibold hover:underline w-fit"
                >
                  Open Bee Settings →
                </a>
              </div>
            </InfoTip>
          </div>
          {data && data.warrantyTerm && (
            <p className="mt-1 text-xs text-text-secondary tabular-nums">
              {data.totals.count} expiring · {formatWarrantyCurrency(data.totals.jobValue)} job value ·{' '}
              {data.totals.opportunityCount}{' '}
              {data.totals.opportunityCount === 1 ? 'opportunity' : 'opportunities'} (
              {formatWarrantyCurrency(data.totals.opportunityJobValue)})
            </p>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="text-xs text-text-secondary">next 90 days</span>
          {data && data.warrantyTerm && overallRange && (
            <a
              href={`/bee?tab=queue&expiresFrom=${overallRange.from}&expiresTo=${overallRange.to}`}
              onClick={(e) => {
                e.preventDefault();
                openQueueFiltered(overallRange.from, overallRange.to);
              }}
              className="text-xs font-semibold text-primary hover:underline whitespace-nowrap"
            >
              View in Call queue →
            </a>
          )}
        </div>
      </div>

      {/* Body / States */}
      {isLoading ? (
        <div className="h-[220px] flex flex-col justify-end gap-3 px-4 py-4 animate-pulse">
          <div className="grid grid-cols-3 gap-8 items-end h-full">
            <div className="h-3/4 rounded-t-md bg-slate-200/80" />
            <div className="h-1/2 rounded-t-md bg-slate-200/80" />
            <div className="h-2/3 rounded-t-md bg-slate-200/80" />
          </div>
          <div className="h-3 w-full rounded bg-slate-100" />
        </div>
      ) : error ? (
        <div className="h-[220px] flex flex-col items-center justify-center gap-2 text-center px-4">
          <p className="text-xs text-danger-text font-medium">{error}</p>
          <button
            type="button"
            onClick={() => void fetchExpiringWarranties()}
            className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-slate-100 transition-colors cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : !data?.warrantyTerm ? (
        <div className="h-[220px] flex flex-col items-center justify-center gap-2 text-center px-4">
          <p className="text-xs text-text-secondary">
            No warranty term is configured in Bee Settings yet.
          </p>
          <a
            href="/bee?tab=setup"
            onClick={openSettings}
            className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-primary hover:bg-slate-50 transition-colors"
          >
            Set warranty term in Bee Settings →
          </a>
        </div>
      ) : data.totals.count === 0 ? (
        <div className="h-[220px] flex items-center justify-center text-xs text-text-secondary text-center px-4">
          No warranties expiring in the next 90 days.
        </div>
      ) : (
        <>
          <div className="h-[210px] w-full [&_.recharts-wrapper]:outline-none [&_*]:outline-none">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={chartRows}
                margin={{ top: 24, right: 12, left: 12, bottom: 4 }}
              >
                <XAxis
                  dataKey="windowLabel"
                  axisLine={{ stroke: '#E2E8F0' }}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: '#64728B' }}
                />
                <YAxis
                  hide
                  domain={[0, (dataMax: number) => Math.max(1, Math.ceil(dataMax * 1.2))]}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                  wrapperStyle={{ zIndex: 30, pointerEvents: 'none' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const row = payload[0]?.payload as ChartRow | undefined;
                    if (!row) return null;

                    const activeStatusMeta = hoveredSegment
                      ? EXPIRING_WARRANTY_STATUSES.find((s) => s.key === hoveredSegment.statusKey)
                      : undefined;
                    const statusDetail = activeStatusMeta
                      ? row.statuses[activeStatusMeta.key]
                      : null;

                    return (
                      <div className="rounded-[10px] border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A] shadow-md space-y-1">
                        <div className="font-semibold">
                          {row.windowLabel} ({row.dateRangeLabel})
                        </div>
                        {activeStatusMeta && statusDetail ? (
                          <div className="flex items-center gap-1.5">
                            <span
                              className="size-2 rounded-full shrink-0"
                              style={{ backgroundColor: activeStatusMeta.color }}
                            />
                            <span>
                              {activeStatusMeta.label}: <strong>{statusDetail.count}</strong> ·{' '}
                              {formatWarrantyCurrency(statusDetail.jobValue)}
                            </span>
                          </div>
                        ) : (
                          <div>
                            Total: <strong>{row.count}</strong> · {formatWarrantyCurrency(row.jobValue)}
                          </div>
                        )}
                        {row.missingJobValueCount > 0 && (
                          <div className="text-[11px] text-[#64727A]">
                            {row.missingJobValueCount}{' '}
                            {row.missingJobValueCount === 1 ? 'job' : 'jobs'} missing a job value
                          </div>
                        )}
                      </div>
                    );
                  }}
                />

                {EXPIRING_WARRANTY_STATUSES.map((statusMeta, idx) => {
                  const isLastStack = idx === EXPIRING_WARRANTY_STATUSES.length - 1;
                  return (
                    <Bar
                      key={statusMeta.key}
                      dataKey={statusMeta.key}
                      name={statusMeta.label}
                      stackId="warranty"
                      fill={statusMeta.color}
                      barSize={56}
                      isAnimationActive={false}
                      shape={(shapeProps: any) => (
                        <StackedBarSegmentShape
                          {...shapeProps}
                          fill={statusMeta.color}
                          statusKey={statusMeta.key}
                          hoveredKey={hoveredKeyString}
                        />
                      )}
                      onMouseEnter={(barData: any) => {
                        const row = (barData?.payload ?? barData) as ChartRow | undefined;
                        if (row?.key) {
                          setHoveredSegment({ windowKey: row.key, statusKey: statusMeta.key });
                        }
                      }}
                      onMouseLeave={() => setHoveredSegment(null)}
                      onClick={(barData: any) => {
                        const row = (barData?.payload ?? barData) as ChartRow | undefined;
                        if (row?.startDate && row?.endDate) {
                          openQueueFiltered(row.startDate, row.endDate, statusMeta.key);
                        }
                      }}
                    >
                      {isLastStack && (
                        <LabelList
                          dataKey="topLabel"
                          position="top"
                          content={(labelProps: any) => {
                            const { x = 0, y = 0, width = 0, index } = labelProps;
                            const row = typeof index === 'number' ? chartRows[index] : undefined;
                            if (!row) return null;
                            if (row.count === 0) {
                              return (
                                <text
                                  x={x + width / 2}
                                  y={y - 6}
                                  textAnchor="middle"
                                  fill="#64748B"
                                  fontSize={11}
                                  fontWeight={500}
                                >
                                  0 · None expiring
                                </text>
                              );
                            }
                            return (
                              <text
                                x={x + width / 2}
                                y={y - 8}
                                textAnchor="middle"
                                fill="#0F172A"
                                fontSize={11}
                                fontWeight={600}
                              >
                                {row.topLabel}
                              </text>
                            );
                          }}
                        />
                      )}
                    </Bar>
                  );
                })}
              </BarChart>
            </ResponsiveContainer>
          </div>

          {/* 4-status legend matching donut style */}
          <div className="mt-2 pt-3 border-t border-border flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {EXPIRING_WARRANTY_STATUSES.map((statusMeta) => (
              <div
                key={statusMeta.key}
                className="inline-flex items-center gap-2 text-xs text-text-primary"
              >
                <span
                  className="size-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: statusMeta.color }}
                />
                <span className="font-medium">{statusMeta.label}</span>
                <span className="font-semibold tabular-nums text-text-secondary">
                  {statusLegendTotals[statusMeta.key]}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
