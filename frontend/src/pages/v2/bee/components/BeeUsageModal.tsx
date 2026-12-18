import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BEE_USAGE_COLORS,
  BEE_USAGE_CONFIG,
  BEE_USAGE_COPY,
  BeeUsage,
  MinutePack,
  PlanOption,
  UsageHistoryCycle,
  computeUsageCalculations,
  formatCurrency,
  formatMinutes,
  formatWholeCurrency,
  isBeeUsagePaused,
} from '@/lib/bee/beeUsageConfig';
import {
  useBeeUsageLedgerQuery,
  usePurchaseBeePackMutation,
  useUpdateBeePaygMutation,
} from '@/lib/api/beeUsage';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { InfoTip } from './InfoTip';
import { Button } from '@/components/ui/button';
import { toast } from '@/ui-kit/components/ui/sonner';
import { cn } from '@/lib/utils';

type UsageTabKey = 'buy' | 'payg' | 'plan';

const LAST_TAB_STORAGE_KEY = 'servwave_bee_usage_last_tab';

function readInitialTab(paused: boolean): UsageTabKey {
  if (paused) return 'payg';
  try {
    const saved = sessionStorage.getItem(LAST_TAB_STORAGE_KEY);
    if (saved === 'buy' || saved === 'payg' || saved === 'plan') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'buy';
}

interface BeeUsageModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  usage: BeeUsage;
  packs: MinutePack[];
  plans: PlanOption[];
  history: UsageHistoryCycle[];
}

export const BeeUsageModal: React.FC<BeeUsageModalProps> = ({
  open,
  onOpenChange,
  usage,
  packs,
  plans,
  history,
}) => {
  const navigate = useNavigate();
  const purchaseMutation = usePurchaseBeePackMutation();
  const updatePaygMutation = useUpdateBeePaygMutation();
  const { data: ledgerEntries = [] } = useBeeUsageLedgerQuery(25);

  const paused = isBeeUsagePaused(usage.status);
  const canManage = usage.canManage;

  const [tab, setTab] = useState<UsageTabKey>(() => readInitialTab(paused));
  const [selectedPackId, setSelectedPackId] = useState<string>(
    packs.find((p) => p.label === 'Most popular')?.id || packs[0]?.id || 'p500'
  );
  const [confirmingPack, setConfirmingPack] = useState<MinutePack | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [paygOn, setPaygOn] = useState<boolean>(usage.payg.enabled);
  const [capAmount, setCapAmount] = useState<number>(usage.payg.capAmount || 50);
  const [customInput, setCustomInput] = useState<string>('');

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setConfirmingPack(null);
      setActionError(null);
      setPaygOn(usage.payg.enabled);
      const initialCap = usage.payg.capAmount || 50;
      setCapAmount(initialCap);
      const isPreset = (BEE_USAGE_CONFIG.capOptions as readonly number[]).includes(initialCap);
      setCustomInput(isPreset ? '' : String(initialCap));
      if (paused) {
        setTab('payg');
      }
    }
    onOpenChange(nextOpen);
  };

  const handleTabChange = (val: string) => {
    if (val === 'buy' || val === 'payg' || val === 'plan') {
      setTab(val);
      setConfirmingPack(null);
      setActionError(null);
      try {
        sessionStorage.setItem(LAST_TAB_STORAGE_KEY, val);
      } catch {
        // ignore storage errors
      }
    }
  };

  const daysRemaining = Math.max(0, usage.cycle.daysInCycle - usage.cycle.dayOfCycle);
  const calc = computeUsageCalculations(usage);
  const planLeft = calc.planRemaining;
  const availableNow = calc.prepaidLeft;
  const barScale = calc.prepaidTotal || 1;
  const planUsedPct = (calc.planUsed / barScale) * 100;
  const planLeftPct = (calc.planRemaining / barScale) * 100;
  const extraUsedPct = (calc.extraUsed / barScale) * 100;
  const extraLeftPct = (calc.extraRemaining / barScale) * 100;

  const selectedPack = useMemo(
    () => packs.find((p) => p.id === selectedPackId) || packs[0],
    [packs, selectedPackId]
  );

  const isCustomCap = !(BEE_USAGE_CONFIG.capOptions as readonly number[]).includes(capAmount);
  const capBelowSpent = paygOn && capAmount < usage.payg.spentAmount;
  const capTooLow = paygOn && capAmount < BEE_USAGE_CONFIG.minCustomCap;
  const paygChanged =
    paygOn !== usage.payg.enabled || (paygOn && capAmount !== usage.payg.capAmount);

  const boughtExtraTwoCyclesInRow = useMemo(() => {
    let streak = 0;
    for (const h of history) {
      if (h.boughtExtraMinutes) {
        streak += 1;
        if (streak >= 2) return true;
      } else {
        streak = 0;
      }
    }
    return false;
  }, [history]);

  const handleConfirmPurchase = async () => {
    if (!confirmingPack) return;
    setActionError(null);
    try {
      const res = await purchaseMutation.mutateAsync(confirmingPack.id);
      setConfirmingPack(null);
      toast.success(
        res.message ||
          `Requested ${formatMinutes(confirmingPack.minutes)} extra minutes. An admin will add them via CLI.`
      );
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to submit minute request.');
    }
  };

  const handleSavePayg = async () => {
    if (capBelowSpent || capTooLow) return;
    setActionError(null);
    const wasPaused = isBeeUsagePaused(usage.status);
    try {
      const updated = await updatePaygMutation.mutateAsync({
        enabled: paygOn,
        capAmount: paygOn ? capAmount : 0,
      });
      toast.success('Saved');
      if (wasPaused && !isBeeUsagePaused(updated.status)) {
        toast.success(BEE_USAGE_COPY.resumedToast);
      }
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to save pay-as-you-go settings.');
    }
  };

  const rate = usage.payg.ratePerMinute || BEE_USAGE_CONFIG.paygRatePerMinute;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-[720px] w-full max-sm:h-[100dvh] max-sm:max-w-none max-sm:rounded-none p-0 gap-0 overflow-hidden flex flex-col max-h-[92vh]">
        <DialogHeader className="px-6 pt-5 pb-0">
          <DialogTitle className="text-xl font-bold text-text-primary">
            {BEE_USAGE_COPY.windowTitle}
          </DialogTitle>
          <DialogDescription className="text-[13px] text-text-secondary">
            {usage.plan.name} plan · cycle {usage.cycle.start} – {usage.cycle.end} · resets in{' '}
            {daysRemaining} {daysRemaining === 1 ? 'day' : 'days'}
          </DialogDescription>
        </DialogHeader>

        {/* Balance Block (always visible) */}
        <div className="mx-6 mt-4 p-4 rounded-xl bg-[#F8FAFA] border border-border flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between gap-3 flex-wrap">
            <span className="inline-flex items-center gap-1.5 text-[13px] text-text-secondary">
              {BEE_USAGE_COPY.balanceLabel}
              <InfoTip title={BEE_USAGE_COPY.balanceLabel} text={BEE_USAGE_COPY.balanceHint} />
            </span>
            <strong className="text-2xl font-bold text-text-primary tabular-nums">
              {formatMinutes(availableNow)} min
            </strong>
          </div>
          <div data-testid="modal-balance-bar" className="flex h-3.5 rounded-full overflow-hidden bg-[#EEF0F2]">
            {calc.planRemaining > 0 && (
              <div
                data-testid="modal-bar-plan-remaining"
                style={{ width: `${planLeftPct}%`, backgroundColor: BEE_USAGE_COLORS.plan }}
              />
            )}
            {calc.extraTotal > 0 && calc.extraRemaining > 0 && (
              <div
                data-testid="modal-bar-extra-remaining"
                style={{ width: `${extraLeftPct}%`, backgroundColor: BEE_USAGE_COLORS.extra }}
              />
            )}
            {calc.planUsed > 0 && (
              <div
                data-testid="modal-bar-plan-used"
                style={{ width: `${planUsedPct}%`, backgroundColor: BEE_USAGE_COLORS.planUsed }}
              />
            )}
            {calc.extraTotal > 0 && calc.extraUsed > 0 && (
              <div
                data-testid="modal-bar-extra-used"
                style={{ width: `${extraUsedPct}%`, backgroundColor: BEE_USAGE_COLORS.extraUsed }}
              />
            )}
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-text-primary">
            <span className="inline-flex items-center gap-1.5" data-testid="modal-legend-plan-used">
              <span
                aria-hidden="true"
                className="size-2.5 rounded-[3px]"
                style={{ backgroundColor: BEE_USAGE_COLORS.planUsed }}
              />
              Plan used {formatMinutes(calc.planUsed)}
            </span>
            <span className="inline-flex items-center gap-1.5" data-testid="modal-legend-plan-left">
              <span
                aria-hidden="true"
                className="size-2.5 rounded-[3px]"
                style={{ backgroundColor: BEE_USAGE_COLORS.plan }}
              />
              Plan left {formatMinutes(calc.planRemaining)} of {formatMinutes(calc.planTotal)}
            </span>
            {calc.extraTotal > 0 && calc.extraUsed > 0 && (
              <span className="inline-flex items-center gap-1.5" data-testid="modal-legend-extra-used">
                <span
                  aria-hidden="true"
                  className="size-2.5 rounded-[3px]"
                  style={{ backgroundColor: BEE_USAGE_COLORS.extraUsed }}
                />
                Extra used {formatMinutes(calc.extraUsed)}
              </span>
            )}
            {calc.extraTotal > 0 && (
              <span className="inline-flex items-center gap-1.5" data-testid="modal-legend-extra-left">
                <span
                  aria-hidden="true"
                  className="size-2.5 rounded-[3px]"
                  style={{ backgroundColor: BEE_USAGE_COLORS.extra }}
                />
                Extra left {formatMinutes(calc.extraRemaining)} of {formatMinutes(calc.extraTotal)}
              </span>
            )}
          </div>
        </div>

        {/* Tabs */}
        <Tabs value={tab} onValueChange={handleTabChange} className="flex-1 flex flex-col min-h-0 mt-4">
          <TabsList className="mx-6 justify-start bg-transparent border-b border-border rounded-none h-auto p-0 gap-2">
            <TabsTrigger
              value="buy"
              className="rounded-none border-b-2 border-transparent data-[state=active]:border-[#0F3D3E] data-[state=active]:text-[#0F3D3E] data-[state=active]:shadow-none px-3.5 py-2.5 text-sm font-semibold"
            >
              Buy minutes
            </TabsTrigger>
            <TabsTrigger
              value="payg"
              className="rounded-none border-b-2 border-transparent data-[state=active]:border-[#0F3D3E] data-[state=active]:text-[#0F3D3E] data-[state=active]:shadow-none px-3.5 py-2.5 text-sm font-semibold"
            >
              Pay-as-you-go &amp; cap
            </TabsTrigger>
            <TabsTrigger
              value="plan"
              className="rounded-none border-b-2 border-transparent data-[state=active]:border-[#0F3D3E] data-[state=active]:text-[#0F3D3E] data-[state=active]:shadow-none px-3.5 py-2.5 text-sm font-semibold"
            >
              Your plan
            </TabsTrigger>
          </TabsList>

          <div className="flex-1 overflow-y-auto px-6 py-5 min-h-[320px]">
            {/* TAB 1: BUY MINUTES */}
            <TabsContent value="buy" className="mt-0 space-y-4">
              <div className="flex items-center gap-1.5">
                <h3 className="text-[15px] font-semibold text-text-primary m-0">
                  Buy extra minutes
                </h3>
                <InfoTip
                  title="Buy extra minutes"
                  text={
                    usage.status === 'at_risk'
                      ? `You'll likely run out around ${usage.projection.runsOutOn || usage.cycle.end}.`
                      : `At your current pace you'll use about ${formatMinutes(
                          usage.projection.projectedMinutes
                        )} minutes this cycle. You're covered.`
                  }
                />
              </div>

              <div
                role="radiogroup"
                aria-label="Minute packs"
                className="grid grid-cols-1 sm:grid-cols-3 gap-3"
              >
                {packs.map((pack) => {
                  const isSel = selectedPack?.id === pack.id;
                  const estCalls = Math.round(pack.minutes / (usage.avgCallMinutes || 0.9));
                  return (
                    <button
                      key={pack.id}
                      type="button"
                      role="radio"
                      aria-checked={isSel}
                      disabled={!canManage}
                      onClick={() => {
                        setSelectedPackId(pack.id);
                        setConfirmingPack(null);
                        setActionError(null);
                      }}
                      className={cn(
                        'text-left p-4 rounded-xl border-2 transition-colors flex flex-col gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed',
                        isSel
                          ? 'border-[#0F3D3E] bg-[#F0F7F6]'
                          : 'border-border bg-white hover:border-slate-300'
                      )}
                    >
                      <span className="text-xs font-semibold text-[#0F766E] min-h-[16px]">
                        {pack.label || ''}
                      </span>
                      <span className="text-xl font-bold text-text-primary">
                        {formatMinutes(pack.minutes)} min
                      </span>
                      <span className="text-[15px] font-semibold text-text-primary">
                        {formatWholeCurrency(pack.price, usage.currency)}
                      </span>
                      <span className="text-xs text-text-secondary">
                        {formatCurrency(pack.price / pack.minutes, usage.currency)}/min · ≈{' '}
                        {formatMinutes(estCalls)} calls
                      </span>
                    </button>
                  );
                })}
              </div>

              {confirmingPack && (
                <div className="rounded-xl border border-[#0F3D3E]/30 bg-[#F0F7F6] p-3.5 flex items-center justify-between gap-3 flex-wrap">
                  <span className="text-xs font-semibold text-text-primary">
                    Confirm purchase of {formatMinutes(confirmingPack.minutes)} extra minutes (
                    {formatWholeCurrency(confirmingPack.price, usage.currency)})?
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={purchaseMutation.isPending}
                      onClick={() => setConfirmingPack(null)}
                    >
                      Back
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={purchaseMutation.isPending}
                      onClick={handleConfirmPurchase}
                      className="bg-[#0F3D3E] hover:bg-[#0F766E] text-white"
                    >
                      {purchaseMutation.isPending ? 'Charging...' : 'Confirm purchase'}
                    </Button>
                  </div>
                </div>
              )}

              {actionError && tab === 'buy' && (
                <p role="alert" className="text-xs text-[#B91C1C] m-0">
                  {actionError}
                </p>
              )}
            </TabsContent>

            {/* TAB 2: PAY-AS-YOU-GO & CAP */}
            <TabsContent value="payg" className="mt-0 space-y-4">
              <div>
                <h3 className="text-[15px] font-semibold text-text-primary m-0">
                  {BEE_USAGE_COPY.orderHeading}
                </h3>
                <p className="text-[13px] text-text-secondary mt-1 mb-0">
                  {BEE_USAGE_COPY.orderSubheading}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                <span className="px-2.5 py-1.5 rounded-lg bg-[#E6F2F1] text-[#0B2B2C]">
                  1 · Plan minutes
                </span>
                <span className="text-slate-400">→</span>
                <span className="px-2.5 py-1.5 rounded-lg bg-[#E6F2F1] text-[#0B2B2C]">
                  2 · Extra minutes
                </span>
                <span className="text-slate-400">→</span>
                <span className="px-2.5 py-1.5 rounded-lg bg-[#FFEDD5] text-[#7C2D12]">
                  3 · Pay-as-you-go
                </span>
                <span className="text-slate-400">→</span>
                <span className="px-2.5 py-1.5 rounded-lg bg-[#FEE2E2] text-[#7F1D1D]">
                  4 · Pause
                </span>
              </div>

              <div className="border border-border rounded-xl p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <strong className="text-sm font-semibold text-text-primary block">
                      {BEE_USAGE_COPY.paygSwitchLabel}
                    </strong>
                    <small className="text-xs text-text-secondary">
                      {formatCurrency(rate, usage.currency)} per minute · billed at the end of the
                      cycle
                    </small>
                  </div>
                  <Switch
                    checked={paygOn}
                    disabled={!canManage}
                    aria-label={BEE_USAGE_COPY.paygSwitchLabel}
                    onCheckedChange={(checked) => {
                      setPaygOn(checked);
                      setActionError(null);
                    }}
                  />
                </div>

                {paygOn ? (
                  <div className="space-y-3 pt-1">
                    <strong className="text-[13px] font-semibold text-text-primary block">
                      Spend cap per cycle
                    </strong>
                    <div
                      role="radiogroup"
                      aria-label="Spend cap"
                      className="grid grid-cols-2 sm:grid-cols-5 gap-2"
                    >
                      {BEE_USAGE_CONFIG.capOptions.map((c) => {
                        const isSel = capAmount === c && !isCustomCap;
                        return (
                          <button
                            key={c}
                            type="button"
                            role="radio"
                            aria-checked={isSel}
                            disabled={!canManage}
                            onClick={() => {
                              setCapAmount(c);
                              setCustomInput('');
                              setActionError(null);
                            }}
                            className={cn(
                              'p-2.5 min-h-[56px] rounded-[10px] border text-left flex flex-col justify-center gap-0.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
                              isSel
                                ? 'bg-[#0F3D3E] border-[#0F3D3E] text-white'
                                : 'bg-white border-slate-300 text-text-primary hover:border-slate-400'
                            )}
                          >
                            <b className="text-[15px]">{formatWholeCurrency(c, usage.currency)}</b>
                            <small className="text-[11px] opacity-85">
                              ≈ {formatMinutes(Math.floor(c / rate))} min
                            </small>
                          </button>
                        );
                      })}
                      <label
                        className={cn(
                          'p-2.5 min-h-[56px] rounded-[10px] border text-left flex flex-col justify-center gap-0.5 cursor-text',
                          isCustomCap
                            ? 'bg-[#0F3D3E] border-[#0F3D3E] text-white'
                            : 'bg-white border-slate-300 text-text-primary'
                        )}
                      >
                        <b className="text-[13px]">Custom</b>
                        <span className="inline-flex items-center gap-1 text-xs">
                          $
                          <input
                            type="number"
                            min={BEE_USAGE_CONFIG.minCustomCap}
                            step={5}
                            disabled={!canManage}
                            aria-label="Custom cap in dollars"
                            value={customInput || (isCustomCap ? String(capAmount) : '')}
                            onChange={(e) => {
                              setCustomInput(e.target.value);
                              const num = Number(e.target.value);
                              if (!Number.isNaN(num) && num >= 0) {
                                setCapAmount(num);
                              }
                              setActionError(null);
                            }}
                            className="w-14 bg-white text-text-primary border border-slate-300 rounded px-1.5 py-0.5 text-xs"
                          />
                        </span>
                        {(() => {
                          const customEntered = Number(
                            customInput || (isCustomCap ? capAmount : 0)
                          );
                          if (!Number.isFinite(customEntered) || customEntered <= 0) {
                            return null;
                          }
                          return (
                            <small
                              data-testid="custom-cap-minutes"
                              className="text-[11px] opacity-85"
                            >
                              ≈ {formatMinutes(Math.floor(customEntered / rate))} min
                            </small>
                          );
                        })()}
                      </label>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-xs text-text-secondary flex-wrap">
                      <span>
                        Used this cycle:{' '}
                        <strong className="text-text-primary">
                          {formatCurrency(usage.payg.spentAmount, usage.currency)}
                        </strong>{' '}
                        of {formatWholeCurrency(capAmount, usage.currency)} cap
                      </span>
                      <span>Resets {usage.cycle.resetsAt}</span>
                    </div>

                    <div className="h-2 rounded bg-[#FDE3CC] overflow-hidden">
                      <div
                        className="h-2 bg-[#EA580C]"
                        style={{
                          width: `${Math.min(
                            (usage.payg.spentAmount / (capAmount || 1)) * 100,
                            100
                          )}%`,
                        }}
                      />
                    </div>

                    {capBelowSpent && (
                      <p role="alert" className="text-xs text-[#B91C1C] m-0">
                        Cap can&apos;t be lower than the{' '}
                        {formatCurrency(usage.payg.spentAmount, usage.currency)} already used this
                        cycle.
                      </p>
                    )}

                    {!capBelowSpent && capTooLow && (
                      <p role="alert" className="text-xs text-[#B91C1C] m-0">
                        Minimum spend cap is{' '}
                        {formatWholeCurrency(BEE_USAGE_CONFIG.minCustomCap, usage.currency)}.
                      </p>
                    )}

                    {actionError && tab === 'payg' && (
                      <p role="alert" className="text-xs text-[#B91C1C] m-0">
                        {actionError}
                      </p>
                    )}

                    <p className="text-xs text-text-secondary m-0">{BEE_USAGE_COPY.paygCapNote}</p>
                  </div>
                ) : (
                  <p className="text-[13px] text-text-secondary m-0 pt-1">
                    {BEE_USAGE_COPY.paygOffText}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <strong className="text-[13px] font-semibold text-text-primary block">
                  {BEE_USAGE_COPY.adminEmailsHeading}
                </strong>
                <div className="flex flex-wrap gap-2">
                  {BEE_USAGE_COPY.adminEmailAlerts.map((label) => (
                    <span
                      key={label}
                      className="text-xs font-semibold px-3 py-1.5 rounded-full bg-[#E6F2F1] text-[#0B2B2C]"
                    >
                      ✓ {label}
                    </span>
                  ))}
                </div>
              </div>
            </TabsContent>

            {/* TAB 3: YOUR PLAN */}
            <TabsContent value="plan" className="mt-0 space-y-4">
              <div>
                <h3 className="text-[15px] font-semibold text-text-primary m-0">
                  {BEE_USAGE_COPY.planHeading}
                </h3>
                <p className="text-[13px] text-text-secondary mt-1 mb-0">
                  {BEE_USAGE_COPY.planSubheading}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {plans.map((p) => (
                  <div
                    key={p.tier}
                    className={cn(
                      'p-4 rounded-xl border-2 flex flex-col gap-1',
                      p.isCurrent ? 'border-[#0F3D3E] bg-[#F8FAFA]' : 'border-border bg-white'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-sm font-bold text-text-primary">{p.name}</strong>
                      {p.isCurrent && (
                        <span className="text-[11px] font-semibold text-[#0F766E]">
                          Current plan
                        </span>
                      )}
                    </div>
                    <span className="text-xl font-bold text-text-primary">
                      {formatMinutes(p.includedMinutes)} min / month
                    </span>
                    <span className="text-[13px] text-text-secondary">{p.priceLabel}</span>
                  </div>
                ))}
              </div>

              <div className="rounded-[10px] bg-[#F8FAFA] px-3.5 py-3 text-[13px] text-text-primary space-y-1">
                {history.length > 0 ? (
                  <p className="m-0">
                    Current cycle usage:{' '}
                    {history.map((h) => `${formatMinutes(h.usedMinutes)} min`).join(', ')}
                  </p>
                ) : (
                  <p className="m-0 text-text-secondary">No cycle usage recorded yet.</p>
                )}
                {boughtExtraTwoCyclesInRow && (
                  <p className="m-0 text-text-secondary">{BEE_USAGE_COPY.repeatExtraHint}</p>
                )}
              </div>

              {/* Usage Ledger */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-text-secondary m-0">
                  Recent usage &amp; minute ledger
                </h4>
                {ledgerEntries.length === 0 ? (
                  <p className="text-xs text-text-secondary m-0">
                    No minute ledger entries recorded yet.
                  </p>
                ) : (
                  <div className="border border-border rounded-xl overflow-hidden divide-y divide-border max-h-48 overflow-y-auto">
                    {ledgerEntries.map((entry) => (
                      <div
                        key={entry.id}
                        className="px-3 py-2 flex items-center justify-between gap-3 text-xs bg-white"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-text-primary truncate">
                            {entry.customerName
                              ? `${entry.customerName} (${entry.type})`
                              : entry.reason || entry.type}
                          </div>
                          <div className="text-[11px] text-text-secondary">
                            {new Date(entry.createdAt).toLocaleString()} · {entry.bucket}
                          </div>
                        </div>
                        <span
                          className={`font-semibold tabular-nums shrink-0 ${
                            entry.minutesDelta > 0
                              ? 'text-[#15803D]'
                              : entry.minutesDelta < 0
                              ? 'text-text-primary'
                              : 'text-text-secondary'
                          }`}
                        >
                          {entry.minutesDelta > 0 ? `+${entry.minutesDelta}` : entry.minutesDelta} min
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </TabsContent>
          </div>
        </Tabs>

        <DialogFooter className="px-6 py-4 border-t border-border flex items-center justify-between gap-3 sm:justify-between">
          <small className="text-xs text-text-secondary">
            {!canManage
              ? BEE_USAGE_COPY.nonAdminFooter
              : tab === 'buy'
              ? ''
              : tab === 'payg'
              ? 'Changes apply right away'
              : 'Plan changes are made on the plan & billing page'}
          </small>

          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>

            {tab === 'buy' && selectedPack && (
              <Button
                type="button"
                disabled={!canManage || purchaseMutation.isPending}
                onClick={() => setConfirmingPack(selectedPack)}
                className="bg-[#0F3D3E] hover:bg-[#0F766E] text-white"
              >
                Buy {formatMinutes(selectedPack.minutes)} minutes ·{' '}
                {formatWholeCurrency(selectedPack.price, usage.currency)}
              </Button>
            )}

            {tab === 'payg' && (
              <Button
                type="button"
                disabled={
                  !canManage ||
                  !paygChanged ||
                  capBelowSpent ||
                  capTooLow ||
                  updatePaygMutation.isPending
                }
                onClick={handleSavePayg}
                className="bg-[#0F3D3E] hover:bg-[#0F766E] text-white"
              >
                {updatePaygMutation.isPending ? 'Saving...' : 'Save'}
              </Button>
            )}

            {tab === 'plan' && (
              <Button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  navigate('/settings/payments');
                }}
                className="bg-[#0F3D3E] hover:bg-[#0F766E] text-white"
              >
                Go to plan &amp; billing
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
