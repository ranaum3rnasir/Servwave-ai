import React, { useEffect, useMemo, useState } from 'react';
import {
  BEE_USAGE_CONFIG,
  BEE_USAGE_COPY,
  BeeUsage,
  MinutePack,
  computeUsageCalculations,
  formatCurrency,
  formatMinutes,
  formatWholeCurrency,
  isBeeUsagePaused,
} from '@/lib/bee/beeUsageConfig';
import {
  useBeeBillingPortalMutation,
  usePurchaseBeePackMutation,
  useSetupBeeCardMutation,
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
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from './InfoTip';
import { Button } from '@/components/ui/button';
import { toast } from '@/ui-kit/components/ui/sonner';
import { cn } from '@/lib/utils';

type UsageTabKey = 'buy' | 'payg';

const LAST_TAB_STORAGE_KEY = 'servwave_bee_usage_last_tab';

function readInitialTab(paused: boolean): UsageTabKey {
  if (paused) return 'payg';
  try {
    const saved = sessionStorage.getItem(LAST_TAB_STORAGE_KEY);
    if (saved === 'buy' || saved === 'payg') {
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
  usage?: BeeUsage;
  packs: MinutePack[];
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
}

export const BeeUsageModal: React.FC<BeeUsageModalProps> = ({
  open,
  onOpenChange,
  usage,
  packs,
  isLoading = false,
  isError = false,
  onRetry,
}) => {
  const purchaseMutation = usePurchaseBeePackMutation();
  const setupCardMutation = useSetupBeeCardMutation();
  const portalMutation = useBeeBillingPortalMutation();
  const updatePaygMutation = useUpdateBeePaygMutation();
  const hasCard = Boolean(usage?.paymentMethod?.hasCard);
  const cardLabel =
    hasCard && usage?.paymentMethod?.last4
      ? `${(usage.paymentMethod.brand || 'Card').replace(/^./, (c) => c.toUpperCase())} •••• ${usage.paymentMethod.last4}`
      : hasCard
      ? 'Card on file'
      : null;

  const paused = usage ? isBeeUsagePaused(usage.status) : false;
  const canManage = usage?.canManage ?? false;

  const [tab, setTab] = useState<UsageTabKey>(() => readInitialTab(paused));
  const [selectedPackId, setSelectedPackId] = useState<string>(
    packs.find((p) => p.label === 'Most popular')?.id || packs[0]?.id || 'p500'
  );
  const [confirmingPack, setConfirmingPack] = useState<MinutePack | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [paygOn, setPaygOn] = useState<boolean>(usage?.payg.enabled ?? false);
  const [capAmount, setCapAmount] = useState<number>(usage?.payg.capAmount || 50);
  const [customInput, setCustomInput] = useState<string>('');

  useEffect(() => {
    if (!open || !usage) return;
    setPaygOn(usage.payg.enabled);
    const initialCap = usage.payg.capAmount || 50;
    setCapAmount(initialCap);
    const isPreset = (BEE_USAGE_CONFIG.capOptions as readonly number[]).includes(initialCap);
    setCustomInput(isPreset ? '' : String(initialCap));
    if (isBeeUsagePaused(usage.status)) {
      setTab('payg');
    }
  }, [open, usage]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setConfirmingPack(null);
      setActionError(null);
      if (usage) {
        setPaygOn(usage.payg.enabled);
        const initialCap = usage.payg.capAmount || 50;
        setCapAmount(initialCap);
        const isPreset = (BEE_USAGE_CONFIG.capOptions as readonly number[]).includes(initialCap);
        setCustomInput(isPreset ? '' : String(initialCap));
        if (paused) {
          setTab('payg');
        }
      }
    }
    onOpenChange(nextOpen);
  };

  const handleTabChange = (val: string) => {
    if (val === 'buy' || val === 'payg') {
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

  const selectedPack = useMemo(
    () => packs.find((p) => p.id === selectedPackId) || packs[0],
    [packs, selectedPackId]
  );

  if (isLoading && !usage) {
    return (
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-w-[720px] w-full max-sm:h-[100dvh] max-sm:max-w-none max-sm:rounded-none p-0 gap-0 overflow-hidden flex flex-col max-h-[92vh]">
          <DialogHeader className="px-6 pt-5 pb-0">
            <DialogTitle className="text-xl font-bold text-text-primary">
              {BEE_USAGE_COPY.windowTitle}
            </DialogTitle>
            <DialogDescription className="text-[13px] text-text-secondary">
              Loading current billing cycle and minute balance...
            </DialogDescription>
          </DialogHeader>
          <div className="px-6 py-6 space-y-4">
            <Skeleton className="h-24 w-full rounded-xl" />
            <div className="flex gap-3">
              <Skeleton className="h-8 w-28" />
              <Skeleton className="h-8 w-36" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Skeleton className="h-28 w-full rounded-xl" />
              <Skeleton className="h-28 w-full rounded-xl" />
              <Skeleton className="h-28 w-full rounded-xl" />
            </div>
          </div>
          <DialogFooter className="px-6 py-4 border-t border-border flex items-center justify-end">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  if (isError || !usage) {
    return (
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-w-[720px] w-full max-sm:h-[100dvh] max-sm:max-w-none max-sm:rounded-none p-0 gap-0 overflow-hidden flex flex-col max-h-[92vh]">
          <DialogHeader className="px-6 pt-5 pb-0">
            <DialogTitle className="text-xl font-bold text-text-primary">
              {BEE_USAGE_COPY.windowTitle}
            </DialogTitle>
            <DialogDescription className="text-[13px] text-text-secondary">
              Unable to load usage details right now.
            </DialogDescription>
          </DialogHeader>
          <div className="px-6 py-8 flex flex-col items-start gap-3">
            <p className="text-sm text-text-secondary m-0">{BEE_USAGE_COPY.loadingError}</p>
            {onRetry && (
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                {BEE_USAGE_COPY.retry}
              </Button>
            )}
          </div>
          <DialogFooter className="px-6 py-4 border-t border-border flex items-center justify-end">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  const daysRemaining = Math.max(0, usage.cycle.daysInCycle - usage.cycle.dayOfCycle);
  const calc = computeUsageCalculations(usage);
  const planLeft = calc.planRemaining;
  const availableNow = calc.prepaidLeft;
  const barScale = calc.prepaidTotal || 1;
  const planUsedPct = (calc.planUsed / barScale) * 100;
  const planLeftPct = (calc.planRemaining / barScale) * 100;
  const extraUsedPct = (calc.extraUsed / barScale) * 100;
  const extraLeftPct = (calc.extraRemaining / barScale) * 100;

  const isCustomCap = !(BEE_USAGE_CONFIG.capOptions as readonly number[]).includes(capAmount);
  const capBelowSpent = paygOn && capAmount < usage.payg.spentAmount;
  const capTooLow = paygOn && capAmount < BEE_USAGE_CONFIG.minCustomCap;
  const paygChanged =
    paygOn !== usage.payg.enabled || (paygOn && capAmount !== usage.payg.capAmount);

  const handleConfirmPurchase = async () => {
    if (!confirmingPack) return;
    setActionError(null);
    try {
      const res = await purchaseMutation.mutateAsync(confirmingPack.id);
      if (res.checkoutUrl) {
        window.location.assign(res.checkoutUrl);
        return;
      }
      setConfirmingPack(null);
      toast.success(res.message || 'Redirecting to checkout...');
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to start Stripe Checkout.');
    }
  };

  const handleSetupCard = async () => {
    setActionError(null);
    try {
      const url = await setupCardMutation.mutateAsync();
      if (url) window.location.assign(url);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to open card setup.');
    }
  };

  const handleOpenPortal = async () => {
    setActionError(null);
    try {
      const url = await portalMutation.mutateAsync();
      if (url) window.location.assign(url);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to open billing portal.');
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
            Cycle {usage.cycle.start} – {usage.cycle.end} · resets in{' '}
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
                style={{ width: `${planLeftPct}%`, backgroundColor: '#16A34A' }}
              />
            )}
            {calc.extraTotal > 0 && calc.extraRemaining > 0 && (
              <div
                data-testid="modal-bar-extra-remaining"
                style={{ width: `${extraLeftPct}%`, backgroundColor: '#16A34A' }}
              />
            )}
            {calc.planUsed > 0 && (
              <div
                data-testid="modal-bar-plan-used"
                style={{ width: `${planUsedPct}%`, backgroundColor: '#E2E8F0' }}
              />
            )}
            {calc.extraTotal > 0 && calc.extraUsed > 0 && (
              <div
                data-testid="modal-bar-extra-used"
                style={{ width: `${extraUsedPct}%`, backgroundColor: '#E2E8F0' }}
              />
            )}
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-text-primary">
            <span className="inline-flex items-center gap-1.5" data-testid="modal-legend-used">
              <span
                aria-hidden="true"
                className="size-2.5 rounded-[3px]"
                style={{ backgroundColor: '#CBD5E1' }}
              />
              Used {formatMinutes(calc.planUsed + calc.extraUsed)}
            </span>
            <span className="inline-flex items-center gap-1.5" data-testid="modal-legend-left">
              <span
                aria-hidden="true"
                className="size-2.5 rounded-[3px]"
                style={{ backgroundColor: '#16A34A' }}
              />
              Left {formatMinutes(availableNow)} of {formatMinutes(calc.prepaidTotal)}
            </span>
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
          </TabsList>

          <div className="flex-1 overflow-y-auto px-6 py-5 min-h-[320px]">
            {/* TAB 1: BUY MINUTES */}
            <TabsContent value="buy" className="mt-0 space-y-4">
              <div className="flex items-center gap-1.5">
                <h3 className="text-[15px] font-semibold text-text-primary m-0">
                  Buy extra minutes
                </h3>
                <InfoTip
                  side="bottom"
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

              {usage.paygPaymentFailed && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-[#FEE2E2] border border-[#FECACA] text-[#7F1D1D] text-xs font-medium flex items-center justify-between gap-2"
                >
                  <span>Your last PAYG payment failed. Update your card to resume Bee.</span>
                  {canManage && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleOpenPortal}
                      disabled={portalMutation.isPending}
                      className="h-7 px-2.5 text-xs bg-white border-[#FCA5A5] text-[#7F1D1D]"
                    >
                      Update card
                    </Button>
                  )}
                </div>
              )}

              {/* Saved Payment Method */}
              <div className="border border-border rounded-xl p-3.5 flex items-center justify-between gap-3 bg-[#F8FAFA]">
                <div>
                  <strong className="text-xs font-semibold text-text-primary block">
                    Payment method
                  </strong>
                  <small className="text-xs text-text-secondary">
                    {cardLabel || 'No card on file'}
                  </small>
                </div>
                {canManage &&
                  (hasCard ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleOpenPortal}
                      disabled={portalMutation.isPending}
                      className="h-8 text-xs"
                    >
                      {portalMutation.isPending ? 'Opening...' : 'Manage card'}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleSetupCard}
                      disabled={setupCardMutation.isPending}
                      className="h-8 text-xs bg-[#0F3D3E] hover:bg-[#0F766E] text-white"
                    >
                      {setupCardMutation.isPending ? 'Loading...' : 'Add card'}
                    </Button>
                  ))}
              </div>

              <div className="border border-border rounded-xl p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <strong className="text-sm font-semibold text-text-primary block">
                      {BEE_USAGE_COPY.paygSwitchLabel}
                    </strong>
                    <small className="text-xs text-text-secondary">
                      {formatCurrency(rate, usage.currency)} per minute · settled at $25 or cycle end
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
          </div>
        </Tabs>

        <DialogFooter className="px-6 py-4 border-t border-border flex items-center justify-between gap-3 sm:justify-between">
          <small className="text-xs text-text-secondary">
            {!canManage
              ? BEE_USAGE_COPY.nonAdminFooter
              : tab === 'payg'
              ? 'Changes apply when you save'
              : ''}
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
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
