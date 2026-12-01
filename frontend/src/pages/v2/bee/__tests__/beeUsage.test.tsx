import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  BEE_USAGE_CONFIG,
  BEE_USAGE_FIXTURES,
  BeeUsageStatus,
  computeGaugeMetrics,
} from '@/lib/bee/beeUsageConfig';
import { BeeUsageMeterCard } from '../components/BeeUsageMeterCard';
import { BeeUsageModal } from '../components/BeeUsageModal';
import { setMockBeeUsageFixture, beeUsageService } from '@/lib/api/beeUsage';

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

describe('Bee usage meter & spending window', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    setMockBeeUsageFixture('on_pace');
  });

  describe('computeGaugeMetrics (zone & fill calculations)', () => {
    it('sets PAYG orange zone length to 0 when PAYG is off', () => {
      const m = computeGaugeMetrics(BEE_USAGE_FIXTURES.at_risk);
      expect(m.paygMinutesCap).toBe(0);
      expect(m.zones.payg.length).toBe(0);
      expect(m.fills.payg.length).toBe(0);
      expect(m.showProjectedTick).toBe(true);
    });

    it('computes proportional zones and fills when PAYG is on', () => {
      const m = computeGaugeMetrics(BEE_USAGE_FIXTURES.billing_per_minute);
      expect(m.includedMinutes).toBe(600);
      expect(m.extraTotal).toBe(150);
      expect(m.paygMinutesCap).toBe(Math.floor(50 / 0.15));
      expect(m.zones.plan.length).toBeGreaterThan(0);
      expect(m.zones.extra.length).toBeGreaterThan(0);
      expect(m.zones.payg.length).toBeGreaterThan(0);
      expect(m.fills.payg.length).toBeGreaterThan(0);
      expect(m.showProjectedTick).toBe(false);
    });
  });

  describe('BeeUsageMeterCard across all 5 statuses', () => {
    const cases: Array<{
      status: BeeUsageStatus;
      chip: string;
      big: string;
      smallSubstr: string;
      bannerSubstr?: string;
    }> = [
      {
        status: 'on_pace',
        chip: 'On pace',
        big: '453',
        smallSubstr: 'prepaid min left · projected use 557',
      },
      {
        status: 'at_risk',
        chip: 'May run out by Dec 10',
        big: '80',
        smallSubstr: 'prepaid min left · projected use 690',
        bannerSubstr: "At this pace you'll run out of minutes around Dec 10",
      },
      {
        status: 'billing_per_minute',
        chip: 'Billing per minute',
        big: '$12.45',
        smallSubstr: 'of $50 cap',
        bannerSubstr: 'Prepaid minutes ran out on Dec 4',
      },
      {
        status: 'paused_no_minutes',
        chip: 'Bee paused',
        big: 'Paused',
        smallSubstr: '38 calls waiting',
        bannerSubstr: 'Bee is out of minutes. 38 calls are waiting.',
      },
      {
        status: 'paused_cap_reached',
        chip: 'Bee paused',
        big: 'Paused',
        smallSubstr: '38 calls waiting',
        bannerSubstr: 'Spend cap reached on Dec 9',
      },
    ];

    it.each(cases)('renders $status correctly', ({ status, chip, big, smallSubstr, bannerSubstr }) => {
      const fixture = BEE_USAGE_FIXTURES[status];
      renderWithProviders(
        <BeeUsageMeterCard usage={fixture} onOpenModal={vi.fn()} />
      );

      expect(screen.getByText(chip)).toBeTruthy();
      expect(screen.getByTestId('gauge-center-big').textContent).toBe(big);
      expect(screen.getByTestId('gauge-center-small').textContent).toContain(smallSubstr);

      if (bannerSubstr) {
        expect(screen.getByText((t) => t.includes(bannerSubstr))).toBeTruthy();
      }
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

  describe('BeeUsageModal cap validation & admin vs non-admin', () => {
    it('validates cap < spentAmount and disables Save', async () => {
      const usage = BEE_USAGE_FIXTURES.billing_per_minute;
      const plans = await beeUsageService.getPlans();
      const history = await beeUsageService.getUsageHistory(3);

      renderWithProviders(
        <BeeUsageModal
          open
          onOpenChange={vi.fn()}
          usage={usage}
          packs={BEE_USAGE_CONFIG.packs}
          plans={plans}
          history={history}
        />
      );

      const paygTab = screen.getByRole('tab', { name: /Pay-as-you-go/i });
      fireEvent.mouseDown(paygTab);
      fireEvent.click(paygTab);
      const customInput = screen.getByLabelText('Custom cap in dollars');
      fireEvent.change(customInput, { target: { value: '10' } });

      expect(
        screen.getByText(/Cap can't be lower than the \$12\.45 already used this cycle/i)
      ).toBeTruthy();
      const saveBtn = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
      expect(saveBtn.disabled).toBe(true);
    });

    it('disables controls and shows read-only footer for non-admins', async () => {
      const nonAdminUsage = { ...BEE_USAGE_FIXTURES.on_pace, canManage: false };
      const plans = await beeUsageService.getPlans();
      const history = await beeUsageService.getUsageHistory(3);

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
          plans={plans}
          history={history}
        />
      );

      expect(
        screen.getByText('Only admins can buy minutes or change spending settings.')
      ).toBeTruthy();
      const buyBtn = screen.getByRole('button', { name: /Buy 500 minutes/i }) as HTMLButtonElement;
      expect(buyBtn.disabled).toBe(true);
    });

    it('allows purchasing a pack and updates usage in place', async () => {
      setMockBeeUsageFixture('paused_no_minutes');
      const usage = await beeUsageService.getUsage();
      const plans = await beeUsageService.getPlans();
      const history = await beeUsageService.getUsageHistory(3);

      renderWithProviders(
        <BeeUsageModal
          open
          onOpenChange={vi.fn()}
          usage={usage}
          packs={BEE_USAGE_CONFIG.packs}
          plans={plans}
          history={history}
        />
      );

      const buyTab = screen.getByRole('tab', { name: 'Buy minutes' });
      fireEvent.mouseDown(buyTab);
      fireEvent.click(buyTab);
      fireEvent.click(screen.getByRole('button', { name: /Buy 500 minutes/i }));
      expect(screen.getByText(/Charge \$55 to Visa/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm purchase' }));

      await waitFor(async () => {
        const refreshed = await beeUsageService.getUsage();
        expect(refreshed.extra.availableMinutes).toBe(500);
        expect(refreshed.status).toBe('on_pace');
      });
    });
  });
});
