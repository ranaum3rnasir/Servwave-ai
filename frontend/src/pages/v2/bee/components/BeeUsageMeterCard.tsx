import React from 'react';
import {
  BEE_USAGE_COLORS,
  BEE_USAGE_COPY,
  BeeUsage,
  computeGaugeMetrics,
  formatCurrency,
  formatMinutes,
  formatWholeCurrency,
  getStatusPresentation,
  isBeeUsagePaused,
} from '@/lib/bee/beeUsageConfig';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { InfoTip } from './InfoTip';
import { CHART_INFO } from './chartInfo';

interface BeeUsageMeterCardProps {
  usage?: BeeUsage;
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
  onOpenModal: () => void;
  onScrollToPaygTracker?: () => void;
  className?: string;
}

const TONE_CLASSES: Record<'ok' | 'warn' | 'orange' | 'red' | 'neutral', string> = {
  ok: 'bg-[#DCFCE7] text-[#14532D]',
  warn: 'bg-[#FEF3C7] text-[#78350F]',
  orange: 'bg-[#FFEDD5] text-[#7C2D12]',
  red: 'bg-[#FEE2E2] text-[#7F1D1D]',
  neutral: 'bg-slate-100 text-slate-700',
};

export const BeeUsageMeterCard: React.FC<BeeUsageMeterCardProps> = ({
  usage,
  isLoading = false,
  isError = false,
  onRetry,
  onOpenModal,
  onScrollToPaygTracker,
  className,
}) => {
  if (isLoading && !usage) {
    return (
      <section
        aria-label={BEE_USAGE_COPY.cardTitle}
        className={cn(
          'rounded-2xl bg-surface-light border border-border/80 p-4 shadow-sm flex flex-col gap-3',
          className
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-5 w-20 rounded-full" />
        </div>
        <div className="flex justify-center py-2">
          <Skeleton className="h-28 w-52 rounded-t-full" />
        </div>
        <div className="space-y-2 border-t border-border/60 pt-2.5">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-full" />
        </div>
        <Skeleton className="h-4 w-44" />
      </section>
    );
  }

  if (isError || !usage) {
    return (
      <section
        aria-label={BEE_USAGE_COPY.cardTitle}
        className={cn(
          'rounded-2xl bg-surface-light border border-border/80 p-4 shadow-sm flex flex-col items-start justify-between gap-3',
          className
        )}
      >
        <div className="flex items-center justify-between w-full gap-2">
          <h3 className="m-0 text-sm font-semibold text-text-primary">
            {BEE_USAGE_COPY.cardTitle}
          </h3>
        </div>
        <p className="text-xs text-text-secondary m-0">{BEE_USAGE_COPY.loadingError}</p>
        {onRetry && (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {BEE_USAGE_COPY.retry}
          </Button>
        )}
      </section>
    );
  }

  const gauge = computeGaugeMetrics(usage);
  const st = getStatusPresentation(usage);
  const paused = isBeeUsagePaused(usage.status);
  const actionLabel = !usage.canManage
    ? 'View usage details'
    : paused
    ? 'Resume Bee: buy minutes or raise the cap'
    : 'Buy minutes or set a spend cap';

  const paygValueText = `${formatCurrency(
    usage.payg.spentAmount,
    usage.currency
  )} / ${formatWholeCurrency(usage.payg.capAmount, usage.currency)}`;

  const handleScrollToTracker = () => {
    if (onScrollToPaygTracker) {
      onScrollToPaygTracker();
      return;
    }
    const el = document.getElementById('bee-payg-tracker');
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <section
      aria-labelledby="bee-usage-meter-title"
      className={cn(
        'rounded-2xl bg-surface-light border border-border/80 p-4 shadow-sm flex flex-col gap-2.5',
        className
      )}
    >
      {/* Header row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h3 id="bee-usage-meter-title" className="m-0 text-[15px] font-semibold text-text-primary">
            {BEE_USAGE_COPY.cardTitle}
          </h3>
          <InfoTip {...CHART_INFO.beeUsage} />
        </div>
        <span
          className={cn(
            'inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap',
            TONE_CLASSES[st.tone]
          )}
        >
          {st.chipText}
        </span>
      </div>

      {/* Status banner (hidden when on_pace) */}
      {st.bannerText && (
        <p
          className={cn(
            'm-0 rounded-lg px-2.5 py-2 text-xs leading-snug',
            TONE_CLASSES[st.tone]
          )}
        >
          {st.bannerText}
        </p>
      )}

      {/* Semicircle SVG Gauge */}
      <div className="relative w-full max-w-[260px] self-center">
        <svg
          viewBox="0 0 200 112"
          role="img"
          aria-label={`Bee usage: ${st.chipText}. ${st.centerBig} ${st.centerSmall}.`}
          className="w-full block"
        >
          {/* Prepaid segments (left to right: plan used -> plan remaining -> extra used -> extra remaining) */}
          {gauge.segments.planUsed.length > 0 && (
            <path
              data-testid="gauge-segment-plan-used"
              d="M20 100 A80 80 0 0 1 180 100"
              fill="none"
              stroke={BEE_USAGE_COLORS.planUsed}
              strokeWidth="16"
              strokeDasharray={gauge.segments.planUsed.dasharray}
              strokeDashoffset={gauge.segments.planUsed.dashoffset}
              className="transition-[stroke-dasharray] duration-300 ease-out motion-reduce:transition-none"
            />
          )}
          {gauge.segments.planRemaining.length > 0 && (
            <path
              data-testid="gauge-segment-plan-remaining"
              d="M20 100 A80 80 0 0 1 180 100"
              fill="none"
              stroke={BEE_USAGE_COLORS.plan}
              strokeWidth="16"
              strokeDasharray={gauge.segments.planRemaining.dasharray}
              strokeDashoffset={gauge.segments.planRemaining.dashoffset}
              className="transition-[stroke-dasharray] duration-300 ease-out motion-reduce:transition-none"
            />
          )}
          {gauge.segments.extraUsed.length > 0 && (
            <path
              data-testid="gauge-segment-extra-used"
              d="M20 100 A80 80 0 0 1 180 100"
              fill="none"
              stroke={BEE_USAGE_COLORS.extraUsed}
              strokeWidth="16"
              strokeDasharray={gauge.segments.extraUsed.dasharray}
              strokeDashoffset={gauge.segments.extraUsed.dashoffset}
              className="transition-[stroke-dasharray] duration-300 ease-out motion-reduce:transition-none"
            />
          )}
          {gauge.segments.extraRemaining.length > 0 && (
            <path
              data-testid="gauge-segment-extra-remaining"
              d="M20 100 A80 80 0 0 1 180 100"
              fill="none"
              stroke={BEE_USAGE_COLORS.extra}
              strokeWidth="16"
              strokeDasharray={gauge.segments.extraRemaining.dasharray}
              strokeDashoffset={gauge.segments.extraRemaining.dashoffset}
              className="transition-[stroke-dasharray] duration-300 ease-out motion-reduce:transition-none"
            />
          )}

          {/* Projected-use tick */}
          {gauge.showProjectedTick && (
            <line
              data-testid="gauge-projected-tick"
              x1={gauge.tickX1}
              y1={gauge.tickY1}
              x2={gauge.tickX2}
              y2={gauge.tickY2}
              stroke="#111827"
              strokeWidth="2.5"
            />
          )}
        </svg>

        <div className="absolute inset-x-0 bottom-0.5 flex flex-col items-center text-center pointer-events-none">
          <span data-testid="gauge-center-big" className="text-2xl font-bold leading-none text-text-primary">
            {st.centerBig}
          </span>
          <span
            data-testid="gauge-center-label"
            className="text-[11px] font-medium text-text-secondary max-w-[160px] mt-1 leading-tight"
          >
            {st.centerLabel}
          </span>
          {st.projectedText && (
            <span
              data-testid="gauge-center-projected"
              className="text-[11px] text-text-secondary max-w-[160px] leading-tight"
            >
              {st.projectedText}
            </span>
          )}
        </div>
      </div>

      {/* Breakdown rows */}
      <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5 text-xs">
        <div className="flex items-center justify-between gap-2" data-testid="usage-row-plan">
          <span className="flex items-center gap-1.5 text-text-secondary">
            <span
              aria-hidden="true"
              className="inline-block size-2.5 rounded-[3px]"
              style={{ backgroundColor: BEE_USAGE_COLORS.plan }}
            />
            Plan minutes
          </span>
          <strong className="font-semibold text-text-primary tabular-nums">
            {formatMinutes(usage.plan.usedMinutes)} / {formatMinutes(usage.plan.includedMinutes)}
          </strong>
        </div>

        {gauge.extraTotal > 0 && (
          <div className="flex items-center justify-between gap-2" data-testid="usage-row-extra">
            <span className="flex items-center gap-1.5 text-text-secondary">
              <span
                aria-hidden="true"
                className="inline-block size-2.5 rounded-[3px]"
                style={{ backgroundColor: BEE_USAGE_COLORS.extra }}
              />
              Extra minutes
            </span>
            <strong className="font-semibold text-text-primary tabular-nums">
              {formatMinutes(usage.extra.usedThisCycleMinutes)} / {formatMinutes(gauge.extraTotal)}
            </strong>
          </div>
        )}

        {usage.payg.enabled && (
          <div className="flex items-center justify-between gap-2" data-testid="usage-row-payg">
            <span className="flex items-center gap-1.5 text-text-secondary flex-wrap">
              <span>Pay-as-you-go</span>
              <button
                type="button"
                onClick={handleScrollToTracker}
                className="text-[11px] font-semibold text-[#0F3D3E] underline underline-offset-2 hover:text-[#0F766E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xs"
              >
                Pay-as-you-go tracker
              </button>
            </span>
            <strong className="font-semibold text-text-primary tabular-nums">{paygValueText}</strong>
          </div>
        )}
      </div>

      {/* Action link/button */}
      <button
        type="button"
        onClick={onOpenModal}
        className="self-start text-left text-xs font-semibold text-[#0F3D3E] underline underline-offset-2 hover:text-[#0F766E] py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xs"
      >
        {actionLabel}
      </button>
    </section>
  );
};
