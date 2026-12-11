import React, { useMemo } from 'react';
import {
  BEE_USAGE_CONFIG,
  BeeUsage,
  PaygCallEntry,
  computeBilledMinutes,
  computeUsageCalculations,
  formatCurrency,
  formatMinutes,
  formatWholeCurrency,
} from '@/lib/bee/beeUsageConfig';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface BeePaygTrackerCardProps {
  usage?: BeeUsage;
  onOpenModal?: () => void;
  className?: string;
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.max(0, Math.round(seconds % 60));
  return `${mins}m ${secs.toString().padStart(2, '0')}s`;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export const BeePaygTrackerCard: React.FC<BeePaygTrackerCardProps> = ({
  usage,
  onOpenModal,
  className,
}) => {
  const calc = useMemo(() => (usage ? computeUsageCalculations(usage) : null), [usage]);

  if (!usage || !usage.payg.enabled || !calc) {
    return null;
  }

  const { payg, currency, projection } = usage;
  const spent = payg.spentAmount;
  const cap = payg.capAmount;
  const spendPct = cap > 0 ? Math.min(100, (spent / cap) * 100) : 0;

  const callLog: PaygCallEntry[] = payg.callLog ?? [];
  const billedMinutes =
    payg.billedMinutes ??
    (callLog.length > 0
      ? callLog.reduce(
          (sum, c) => sum + (c.billedMinutes ?? computeBilledMinutes(c.durationSeconds)),
          0
        )
      : Math.round(spent / (payg.ratePerMinute || BEE_USAGE_CONFIG.paygRatePerMinute)));
  const callsOnPayg = payg.callsCount ?? callLog.length;
  const avgCostPerCall = callsOnPayg > 0 ? spent / callsOnPayg : 0;

  const dailySpend = payg.dailySpend ?? [];
  const maxDailyAmount = Math.max(
    ...dailySpend.map((d) => d.amount),
    0.01
  );

  const spendByAgent = payg.spendByAgent ?? [];

  // Suggest buying extra minutes if a pack costs less than projected PAYG spend
  const cheaperPack = BEE_USAGE_CONFIG.packs.find(
    (p) => p.price < calc.projectedPaygCost && calc.projectedPaygCost > 0
  );

  const capReachedLabel =
    spent >= cap && cap > 0
      ? 'Spend cap reached'
      : projection.capReachedOn
      ? `Cap reached on ${projection.capReachedOn} at current pace`
      : 'Not projected to hit cap this cycle';

  return (
    <section
      id="bee-payg-tracker"
      data-testid="bee-payg-tracker"
      aria-labelledby="bee-payg-tracker-title"
      className={cn(
        'rounded-2xl bg-surface-light border border-border/80 p-5 shadow-sm flex flex-col gap-5',
        className
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 id="bee-payg-tracker-title" className="m-0 text-[15px] font-semibold text-text-primary">
            Pay-as-you-go tracker
          </h3>
          <p className="m-0 mt-0.5 text-xs text-text-secondary">
            {formatCurrency(payg.ratePerMinute, currency)}/min after prepaid minutes are used
          </p>
        </div>
        {onOpenModal && (
          <Button type="button" variant="outline" size="sm" onClick={onOpenModal}>
            Adjust spend cap
          </Button>
        )}
      </div>

      {/* Spend against cap bar */}
      <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-[#F8FAFA] p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-xs font-medium text-text-secondary">
            Spend this cycle against cap
          </span>
          <strong className="text-sm font-semibold text-text-primary tabular-nums">
            {formatCurrency(spent, currency)} / {formatWholeCurrency(cap, currency)}
          </strong>
        </div>
        <div
          role="progressbar"
          aria-valuenow={Math.round(spendPct)}
          aria-valuemin={0}
          aria-valuemax={100}
          className="relative h-3 w-full overflow-hidden rounded-full bg-border"
        >
          <div
            data-testid="payg-cap-progress-fill"
            className={cn(
              'h-full rounded-full transition-all duration-300',
              spendPct >= 100
                ? 'bg-[#DC2626]'
                : spendPct >= 80
                ? 'bg-[#EA580C]'
                : 'bg-[#F59E0B]'
            )}
            style={{ width: `${spendPct}%` }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
          <span data-testid="payg-cap-reached-note">{capReachedLabel}</span>
          <span className="tabular-nums">{Math.round(spendPct)}% of cap used</span>
        </div>
      </div>

      {/* KPI summary tiles */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="rounded-xl border border-border/70 p-3">
          <span className="block text-[11px] font-medium text-text-secondary">Spend to date</span>
          <strong className="mt-1 block text-lg font-bold text-text-primary tabular-nums">
            {formatCurrency(spent, currency)}
          </strong>
        </div>
        <div className="rounded-xl border border-border/70 p-3">
          <span className="block text-[11px] font-medium text-text-secondary">Minutes billed</span>
          <strong className="mt-1 block text-lg font-bold text-text-primary tabular-nums">
            {formatMinutes(billedMinutes)}
          </strong>
        </div>
        <div className="rounded-xl border border-border/70 p-3">
          <span className="block text-[11px] font-medium text-text-secondary">Calls on PAYG</span>
          <strong className="mt-1 block text-lg font-bold text-text-primary tabular-nums">
            {callsOnPayg}
          </strong>
        </div>
        <div className="rounded-xl border border-border/70 p-3">
          <span className="block text-[11px] font-medium text-text-secondary">Avg cost / call</span>
          <strong className="mt-1 block text-lg font-bold text-text-primary tabular-nums">
            {formatCurrency(avgCostPerCall, currency)}
          </strong>
        </div>
        <div className="rounded-xl border border-border/70 p-3">
          <span className="block text-[11px] font-medium text-text-secondary">Projected spend</span>
          <strong
            data-testid="payg-projected-spend"
            className="mt-1 block text-lg font-bold text-text-primary tabular-nums"
          >
            {formatCurrency(calc.projectedPaygCost, currency)}
          </strong>
        </div>
      </div>

      {/* Extra-minutes savings suggestion */}
      {cheaperPack && (
        <div
          data-testid="payg-extra-suggestion"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C4B5FD] bg-[#F5F3FF] px-4 py-3 text-xs"
        >
          <p className="m-0 text-[#4C1D95]">
            <strong>Save with extra minutes:</strong> Projected PAYG spend is{' '}
            <strong className="tabular-nums">{formatCurrency(calc.projectedPaygCost, currency)}</strong>.
            A {cheaperPack.minutes}-minute pack costs{' '}
            <strong className="tabular-nums">{formatWholeCurrency(cheaperPack.price, currency)}</strong>.
          </p>
          {onOpenModal && (
            <Button type="button" size="sm" variant="outline" onClick={onOpenModal}>
              Buy extra minutes
            </Button>
          )}
        </div>
      )}

      {/* Daily spend & Spend by agent */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-border/70 p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-text-secondary">
              Daily spend since PAYG started
            </h4>
            {payg.startedOn && (
              <span className="text-[11px] text-text-secondary">
                Started {formatShortDate(payg.startedOn)}
              </span>
            )}
          </div>
          {dailySpend.length === 0 ? (
            <p className="m-0 text-xs text-text-secondary">No PAYG spend recorded yet this cycle.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {dailySpend.map((item) => (
                <div key={item.date} className="flex items-center gap-2 text-xs">
                  <span className="w-16 shrink-0 text-text-secondary tabular-nums">
                    {formatShortDate(item.date)}
                  </span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-border">
                    <div
                      className="h-full rounded-full bg-[#EA580C]"
                      style={{ width: `${Math.min(100, (item.amount / maxDailyAmount) * 100)}%` }}
                    />
                  </div>
                  <span className="w-14 shrink-0 text-right font-semibold text-text-primary tabular-nums">
                    {formatCurrency(item.amount, currency)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-border/70 p-4 flex flex-col gap-3">
          <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-text-secondary">
            Spend by Bee agent
          </h4>
          {spendByAgent.length === 0 ? (
            <p className="m-0 text-xs text-text-secondary">No agent PAYG spend recorded yet.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {spendByAgent.map((row) => (
                <div
                  key={row.agentName}
                  className="flex items-center justify-between gap-2 text-xs border-b border-border/50 last:border-b-0 pb-1.5 last:pb-0"
                >
                  <div className="min-w-0">
                    <span className="font-medium text-text-primary truncate block">
                      {row.agentName}
                    </span>
                    <span className="text-[11px] text-text-secondary tabular-nums">
                      {row.calls} calls · {formatMinutes(row.minutes)} min
                    </span>
                  </div>
                  <strong className="font-semibold text-text-primary tabular-nums">
                    {formatCurrency(row.amount, currency)}
                  </strong>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Call log */}
      <div className="flex flex-col gap-2">
        <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-text-secondary">
          PAYG call log
        </h4>
        {callLog.length === 0 ? (
          <p className="m-0 text-xs text-text-secondary">No PAYG calls logged yet this cycle.</p>
        ) : (
          <div className="max-h-64 overflow-auto rounded-xl border border-border/70">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#F8FAFA] text-[11px] uppercase tracking-wide text-text-secondary sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-semibold">Date &amp; time</th>
                  <th className="px-3 py-2 font-semibold">Customer</th>
                  <th className="px-3 py-2 font-semibold">Agent</th>
                  <th className="px-3 py-2 font-semibold text-right">Duration</th>
                  <th className="px-3 py-2 font-semibold text-right">Billed min</th>
                  <th className="px-3 py-2 font-semibold text-right">Cost</th>
                  <th className="px-3 py-2 font-semibold">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {callLog.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50/60">
                    <td className="px-3 py-2 whitespace-nowrap text-text-secondary tabular-nums">
                      {formatDateTime(entry.calledAt)}
                    </td>
                    <td className="px-3 py-2 font-medium text-text-primary">
                      {entry.customerName}
                    </td>
                    <td className="px-3 py-2 text-text-secondary">{entry.agentName}</td>
                    <td className="px-3 py-2 text-right text-text-secondary tabular-nums">
                      {formatDuration(entry.durationSeconds)}
                    </td>
                    <td className="px-3 py-2 text-right font-medium text-text-primary tabular-nums">
                      {entry.billedMinutes}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold text-text-primary tabular-nums">
                      {formatCurrency(entry.cost, currency)}
                    </td>
                    <td className="px-3 py-2 text-text-secondary">{entry.outcome}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Alert thresholds & cap behavior note */}
      <p className="m-0 text-[11px] text-text-secondary">
        Account owner is notified at {BEE_USAGE_CONFIG.paygAlertThresholds.join('%, ')}% of the spend
        cap. At the cap, Bee finishes the call in progress, then pauses.
      </p>
    </section>
  );
};
