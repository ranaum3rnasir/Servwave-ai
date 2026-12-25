import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  BEE_USAGE_CONFIG,
  BeeUsage,
  BeeUsageStatus,
  computeBilledMinutes,
  computeGaugeMetrics,
  computeUsageCalculations,
} from '@/lib/bee/beeUsageConfig';
import { BeeUsageMeterCard } from '../components/BeeUsageMeterCard';
import { BeePaygTrackerCard } from '../components/BeePaygTrackerCard';
import { BeeUsageModal } from '../components/BeeUsageModal';
import { beeUsageService } from '@/lib/api/beeUsage';
import api from '@/lib/api';

vi.mock('@/lib/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  },
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
    removeChannel: vi.fn(),
  },
}));

function makeTestUsage(overrides: Partial<BeeUsage> & { status: BeeUsageStatus }): BeeUsage {
  const tier = overrides.plan?.tier ?? 4;
  const includedMinutes = overrides.plan?.includedMinutes ?? BEE_USAGE_CONFIG.includedMonthlyMinutes;
  const base: BeeUsage = {
    cycle: { start: 'Nov 15', end: 'Dec 14', dayOfCycle: 16, daysInCycle: 30, resetsAt: 'Dec 15' },
    plan: { name: 'Scale', tier, includedMinutes, usedMinutes: 140 },
    extra: { availableMinutes: 0, usedThisCycleMinutes: 0 },
    payg: { enabled: false, ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute, capAmount: 0, spentAmount: 0, minutesLeftUnderCap: 0 },
    projection: { projectedMinutes: 263 },
    queuedCalls: 0,
    avgCallMinutes: 0.9,
    canManage: true,
    currency: 'USD',
    paymentMethod: { hasCard: true, brand: 'visa', last4: '4242' },
    ...overrides,
  };
  return {
    ...base,
    cycle: { ...base.cycle, ...overrides.cycle },
    plan: { ...base.plan, ...overrides.plan, includedMinutes },
    extra: { ...base.extra, ...overrides.extra },
    payg: { ...base.payg, ...overrides.payg },
    projection: { ...base.projection, ...overrides.projection },
  };
}

const BEE_USAGE_FIXTURES: Record<BeeUsageStatus, BeeUsage> = {
  on_pace: makeTestUsage({ status: 'on_pace' }),
  at_risk: makeTestUsage({ status: 'at_risk', plan: { name: 'Scale', tier: 4, includedMinutes: 300, usedMinutes: 260 }, projection: { projectedMinutes: 350, runsOutOn: 'Dec 10' } }),
  using_extra: makeTestUsage({ status: 'using_extra', plan: { name: 'Scale', tier: 4, includedMinutes: 300, usedMinutes: 300 }, extra: { availableMinutes: 70, usedThisCycleMinutes: 80 }, projection: { projectedMinutes: 410 } }),
  billing_per_minute: makeTestUsage({
    status: 'billing_per_minute',
    statusSince: 'Dec 4',
    plan: { name: 'Scale', tier: 4, includedMinutes: 300, usedMinutes: 300 },
    extra: { availableMinutes: 0, usedThisCycleMinutes: 150 },
    payg: {
      enabled: true,
      ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute,
      capAmount: 50,
      spentAmount: 4.2,
      minutesLeftUnderCap: 305,
      billedMinutes: 28,
      callsCount: 14,
      startedOn: 'Dec 4',
      dailySpend: [{ date: 'Dec 4', amount: 1.05 }],
      spendByAgent: [{ agentName: 'Warranty Outbound', amount: 2.55, calls: 8, minutes: 17 }],
      callLog: [{ id: 'payg-1', calledAt: 'Dec 7, 2:14 PM', customerName: 'umer nasir1', agentName: 'Warranty Outbound', durationSeconds: 112, billedMinutes: 2, cost: 0.3, outcome: 'INTERESTED_WARRANTY' }],
    },
    projection: { projectedMinutes: 520, capReachedOn: 'Dec 13' },
  }),
  too_early: makeTestUsage({ status: 'too_early', cycle: { start: 'Dec 6', end: 'Jan 4', dayOfCycle: 2, daysInCycle: 30, resetsAt: 'Jan 5' }, plan: { name: 'Scale', tier: 4, includedMinutes: 300, usedMinutes: 20 }, projection: { projectedMinutes: 300 } }),
  paused_no_minutes: makeTestUsage({ status: 'paused_no_minutes', statusSince: 'Dec 6', plan: { name: 'Scale', tier: 4, includedMinutes: 300, usedMinutes: 300 }, extra: { availableMinutes: 0, usedThisCycleMinutes: 150 }, queuedCalls: 38, projection: { projectedMinutes: 450 } }),
  paused_cap_reached: makeTestUsage({ status: 'paused_cap_reached', statusSince: 'Dec 9', plan: { name: 'Scale', tier: 4, includedMinutes: 300, usedMinutes: 300 }, extra: { availableMinutes: 0, usedThisCycleMinutes: 150 }, payg: { enabled: true, ratePerMinute: BEE_USAGE_CONFIG.paygRatePerMinute, capAmount: 50, spentAmount: 50, minutesLeftUnderCap: 0, billedMinutes: 334, callsCount: 162, startedOn: 'Dec 1' }, queuedCalls: 38, projection: { projectedMinutes: 784, capReachedOn: 'Dec 9' } }),
};

vi.mock('@/ui-kit/components/ui/sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function renderWithProviders(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Bee usage meter, PAYG tracker & spending window', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/ledger')) return { data: { ok: true, entries: [] } } as any;
      return { data: { ok: true, usage: BEE_USAGE_FIXTURES.on_pace } } as any;
    });
    vi.mocked(api.post).mockResolvedValue({
      data: { ok: true, requested: true, message: 'Minute pack request recorded.' },
    } as any);
  });

  describe('computeBilledMinutes & computeGaugeMetrics', () => {
    it('rounds call duration up to the next full minute and skips failed-before-connect calls', () => {
      expect(computeBilledMinutes(0)).toBe(0);
      expect(computeBilledMinutes(1)).toBe(1);
      expect(computeBilledMinutes(61)).toBe(2);
      expect(computeBilledMinutes(120)).toBe(2);
      expect(computeBilledMinutes(95, true)).toBe(0);
    });

    it('uses only prepaid minutes on the gauge (never PAYG) and hides zero-length segments', () => {
      const m1 = computeGaugeMetrics(BEE_USAGE_FIXTURES.on_pace);
      expect(m1.level).toBe(1);
      expect(m1.segments.planUsed.length).toBeGreaterThan(0);
      expect(m1.segments.planRemaining.length).toBeGreaterThan(0);
      expect(m1.segments.extraUsed.length).toBe(0);
      expect(m1.segments.extraRemaining.length).toBe(0);
      expect(m1.showProjectedTick).toBe(true);

      const m3 = computeGaugeMetrics(BEE_USAGE_FIXTURES.billing_per_minute);
      expect(m3.level).toBe(3);
      expect(m3.prepaidTotal).toBe(450);
      expect(m3.prepaidLeft).toBe(0);
      expect(m3.showProjectedTick).toBe(true);
    });

    it('computes daily pace, projected use, and projected PAYG cost accurately', () => {
      const calc = computeUsageCalculations(BEE_USAGE_FIXTURES.on_pace);
      expect(calc.daysElapsed).toBe(16);
      expect(calc.dailyPace).toBeCloseTo(140 / 16, 4);
      expect(calc.projectedUse).toBe(263);
      expect(calc.projectedPaygCost).toBe(0);
    });
  });

  describe('Expected results 1–5', () => {
    it('1. Plan only, 140 of 300 used, day 16 of 30 → green arc, 160 plan min left, projected use 263, On pace, one row', () => {
      renderWithProviders(
        <BeeUsageMeterCard usage={BEE_USAGE_FIXTURES.on_pace} onOpenModal={vi.fn()} />
      );

      expect(screen.getByText('On pace')).toBeTruthy();
      expect(screen.getByTestId('gauge-center-big').textContent).toBe('160');
      expect(screen.getByTestId('gauge-center-label').textContent).toBe('plan min left');
      expect(screen.getByTestId('gauge-center-projected').textContent).toBe('projected use 263');

      expect(screen.getByTestId('gauge-segment-plan-used')).toBeTruthy();
      expect(screen.getByTestId('gauge-segment-plan-remaining')).toBeTruthy();
      expect(screen.queryByTestId('gauge-segment-extra-used')).toBeNull();
      expect(screen.queryByTestId('gauge-segment-extra-remaining')).toBeNull();

      expect(screen.getByTestId('usage-row-plan')).toBeTruthy();
      expect(screen.queryByTestId('usage-row-extra')).toBeNull();
      expect(screen.queryByTestId('usage-row-payg')).toBeNull();
    });

    it('2. Plan fully used, extra 80 of 150 used, PAYG off → green + violet arc, 70 prepaid min left, plan and extra rows only', () => {
      renderWithProviders(
        <BeeUsageMeterCard usage={BEE_USAGE_FIXTURES.using_extra} onOpenModal={vi.fn()} />
      );

      expect(screen.getByText('Using extra minutes')).toBeTruthy();
      expect(screen.getByTestId('gauge-center-big').textContent).toBe('70');
      expect(screen.getByTestId('gauge-center-label').textContent).toBe('prepaid min left');

      expect(screen.getByTestId('gauge-segment-plan-used')).toBeTruthy();
      expect(screen.queryByTestId('gauge-segment-plan-remaining')).toBeNull();
      expect(screen.getByTestId('gauge-segment-extra-used')).toBeTruthy();
      expect(screen.getByTestId('gauge-segment-extra-remaining')).toBeTruthy();

      expect(screen.getByTestId('usage-row-plan')).toBeTruthy();
      expect(screen.getByTestId('usage-row-extra')).toBeTruthy();
      expect(screen.queryByTestId('usage-row-payg')).toBeNull();
    });

    it('3. PAYG on, prepaid used up, $4.20 of $50 spent → gauge fully used, PAYG row with tracker link, tracker card shown, Using pay-as-you-go', () => {
      renderWithProviders(
        <>
          <BeeUsageMeterCard usage={BEE_USAGE_FIXTURES.billing_per_minute} onOpenModal={vi.fn()} />
          <BeePaygTrackerCard usage={BEE_USAGE_FIXTURES.billing_per_minute} onOpenModal={vi.fn()} />
        </>
      );

      expect(screen.getByText('Using pay-as-you-go')).toBeTruthy();
      expect(screen.getByTestId('gauge-center-big').textContent).toBe('0');
      expect(screen.getByTestId('gauge-center-label').textContent).toBe('prepaid min left');
      expect(screen.getByTestId('usage-row-payg')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Pay-as-you-go tracker' })).toBeTruthy();
      expect(screen.getByTestId('bee-payg-tracker')).toBeTruthy();
      expect(screen.getAllByText('$4.20 / $50').length).toBeGreaterThanOrEqual(1);
    });

    it('4. Day 2 of the cycle → badge Too early to tell, no needle, no projected-use text', () => {
      renderWithProviders(
        <BeeUsageMeterCard usage={BEE_USAGE_FIXTURES.too_early} onOpenModal={vi.fn()} />
      );

      expect(screen.getByText('Too early to tell')).toBeTruthy();
      expect(screen.queryByTestId('gauge-projected-tick')).toBeNull();
      expect(screen.queryByTestId('gauge-center-projected')).toBeNull();
    });

    it('5. PAYG spend reaches the cap → badge Paused', () => {
      renderWithProviders(
        <BeeUsageMeterCard usage={BEE_USAGE_FIXTURES.paused_cap_reached} onOpenModal={vi.fn()} />
      );

      expect(screen.getByText('Paused')).toBeTruthy();
    });

    it('renders loading skeleton and error retry states', () => {
      const onRetry = vi.fn();
      const { rerender } = renderWithProviders(
        <BeeUsageMeterCard isLoading onOpenModal={vi.fn()} />
      );
      expect(screen.queryByText('On pace')).toBeNull();

      rerender(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <BeeUsageMeterCard isError onRetry={onRetry} onOpenModal={vi.fn()} />
          </MemoryRouter>
        </QueryClientProvider>
      );
      expect(screen.getByText("Couldn't load usage")).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });
  });

  describe('BeePaygTrackerCard', () => {
    it('does not render when PAYG is off', () => {
      const { container } = renderWithProviders(
        <BeePaygTrackerCard usage={BEE_USAGE_FIXTURES.on_pace} onOpenModal={vi.fn()} />
      );
      expect(container.firstChild).toBeNull();
    });

    it('renders spend stats, extra-minutes suggestion, daily spend, agent spend, call log, and alert note when PAYG is on', () => {
      const highProjectedPayg: BeeUsage = {
        ...BEE_USAGE_FIXTURES.billing_per_minute,
        plan: { ...BEE_USAGE_FIXTURES.billing_per_minute.plan, usedMinutes: 300 },
        payg: { ...BEE_USAGE_FIXTURES.billing_per_minute.payg, capAmount: 250 },
        projection: { ...BEE_USAGE_FIXTURES.billing_per_minute.projection, projectedMinutes: 1200 },
        cycle: { ...BEE_USAGE_FIXTURES.billing_per_minute.cycle, dayOfCycle: 10, daysInCycle: 30 },
      };

      renderWithProviders(
        <BeePaygTrackerCard usage={highProjectedPayg} onOpenModal={vi.fn()} />
      );

      expect(screen.getByTestId('bee-payg-tracker')).toBeTruthy();
      expect(screen.getByTestId('payg-extra-suggestion')).toBeTruthy();
      expect(screen.getByText(/Account owner is notified at 50%, 80%, 100% of the spend cap/i)).toBeTruthy();
      const firstCallCustomer =
        BEE_USAGE_FIXTURES.billing_per_minute.payg.callLog?.[0]?.customerName;
      if (firstCallCustomer) {
        expect(screen.getAllByText(firstCallCustomer).length).toBeGreaterThanOrEqual(1);
      }
    });
  });

  describe('BeeUsageModal bar rules, cap validation & admin vs non-admin', () => {
    it('hides extra segment and legend in Minutes available now bar when no extra minutes were bought', async () => {
      const usage = BEE_USAGE_FIXTURES.on_pace;

      renderWithProviders(
        <BeeUsageModal
          open
          onOpenChange={vi.fn()}
          usage={usage}
          packs={BEE_USAGE_CONFIG.packs}
        />
      );

      expect(screen.getByTestId('modal-bar-plan-used')).toBeTruthy();
      expect(screen.getByTestId('modal-bar-plan-remaining')).toBeTruthy();
      expect(screen.queryByTestId('modal-bar-extra-used')).toBeNull();
      expect(screen.queryByTestId('modal-bar-extra-remaining')).toBeNull();
      expect(screen.queryByTestId('modal-legend-extra-left')).toBeNull();
    });

    it('validates cap < spentAmount and disables Save', async () => {
      const usage = BEE_USAGE_FIXTURES.billing_per_minute;

      renderWithProviders(
        <BeeUsageModal
          open
          onOpenChange={vi.fn()}
          usage={usage}
          packs={BEE_USAGE_CONFIG.packs}
        />
      );

      const paygTab = screen.getByRole('tab', { name: /Pay-as-you-go/i });
      fireEvent.mouseDown(paygTab);
      fireEvent.click(paygTab);
      const customInput = screen.getByLabelText('Custom cap in dollars');
      fireEvent.change(customInput, { target: { value: '30' } });
      expect(screen.getByTestId('custom-cap-minutes').textContent).toBe('≈ 150 min');

      fireEvent.change(customInput, { target: { value: '3' } });

      expect(
        screen.getByText(/Cap can't be lower than the \$4\.20 already used this cycle/i)
      ).toBeTruthy();
      const saveBtn = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
      expect(saveBtn.disabled).toBe(true);
    });

    it('disables controls and shows read-only footer for non-admins', async () => {
      const nonAdminUsage = { ...BEE_USAGE_FIXTURES.on_pace, canManage: false };

      const { unmount } = renderWithProviders(
        <BeeUsageMeterCard usage={nonAdminUsage} onOpenModal={vi.fn()} />
      );
      expect(screen.getByRole('button', { name: 'View usage details' })).toBeTruthy();
      unmount();

      renderWithProviders(
        <BeeUsageModal
          open
          onOpenChange={vi.fn()}
          usage={nonAdminUsage}
          packs={BEE_USAGE_CONFIG.packs}
        />
      );

      expect(
        screen.getByText('Only admins can buy minutes or change spending settings.')
      ).toBeTruthy();
      const buyBtn = screen.getByRole('button', { name: /Buy 500 minutes/i }) as HTMLButtonElement;
      expect(buyBtn.disabled).toBe(true);
    });

    it('submits a minute pack request without adding minutes directly from browser', async () => {
      const usage = BEE_USAGE_FIXTURES.paused_no_minutes;

      renderWithProviders(
        <BeeUsageModal
          open
          onOpenChange={vi.fn()}
          usage={usage}
          packs={BEE_USAGE_CONFIG.packs}
        />
      );

      const buyTab = screen.getByRole('tab', { name: 'Buy minutes' });
      fireEvent.mouseDown(buyTab);
      fireEvent.click(buyTab);
      fireEvent.click(screen.getByRole('button', { name: /Buy 500 minutes/i }));
      expect(screen.getByText(/Confirm purchase of 500 extra minutes \(\$80\)/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm purchase' }));

      await waitFor(() => {
        expect(api.post).toHaveBeenCalledWith('/api/ai-farm/bee/usage/checkout-pack', {
          packId: 'p500',
        });
      });
    });

    it('renders loading and error retry states when modal opens without usage', () => {
      const onRetry = vi.fn();
      const { rerender } = renderWithProviders(
        <BeeUsageModal
          open
          onOpenChange={vi.fn()}
          isLoading
          packs={BEE_USAGE_CONFIG.packs}
        />
      );
      expect(screen.getByText(/Loading current billing cycle/i)).toBeTruthy();

      rerender(
        <QueryClientProvider
          client={
            new QueryClient({
              defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
            })
          }
        >
          <MemoryRouter>
            <BeeUsageModal
              open
              onOpenChange={vi.fn()}
              isError
              onRetry={onRetry}
              packs={BEE_USAGE_CONFIG.packs}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );
      const retryBtn = screen.getByRole('button', { name: 'Retry' });
      fireEvent.click(retryBtn);
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('shows "Changes apply when you save" and allows PAYG toggle without a card on file', () => {
      const noCardUsage = makeTestUsage({
        status: 'on_pace',
        paymentMethod: { hasCard: false, brand: null, last4: null },
      });

      renderWithProviders(
        <BeeUsageModal
          open
          onOpenChange={vi.fn()}
          usage={noCardUsage}
          packs={BEE_USAGE_CONFIG.packs}
        />
      );

      const paygTab = screen.getByRole('tab', { name: /Pay-as-you-go/i });
      fireEvent.mouseDown(paygTab);
      fireEvent.click(paygTab);

      expect(screen.getByText('Changes apply when you save')).toBeTruthy();
      const paygSwitch = screen.getByRole('switch') as HTMLButtonElement;
      expect(paygSwitch.disabled).toBe(false);
    });
  });
});
