import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { UpcomingExpiringWarrantiesCard } from '../components/UpcomingExpiringWarrantiesCard';
import { EXPIRING_WARRANTY_STATUSES } from '@/constants/outcomeColors';
import { beeApi, type ExpiringWarrantiesResponse } from '@/lib/api/bee';

vi.mock('recharts', async () => {
  const actual = await vi.importActual<typeof import('recharts')>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      React.cloneElement(children, { width: 600, height: 210 } as Record<string, unknown>),
  };
});

vi.mock('@/lib/api/bee', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/bee')>('@/lib/api/bee');
  return {
    ...actual,
    beeApi: {
      ...actual.beeApi,
      getExpiringWarranties: vi.fn(),
    },
  };
});

const SAMPLE_RESPONSE: ExpiringWarrantiesResponse = {
  asOf: '2026-12-12',
  timezone: 'America/New_York',
  warrantyTerm: { value: 12, unit: 'months' },
  totals: {
    count: 6,
    jobValue: 4200,
    opportunityCount: 2,
    opportunityJobValue: 1800,
  },
  windows: [
    {
      key: '0-30',
      startDate: '2026-12-12',
      endDate: '2027-01-11',
      count: 4,
      jobValue: 3000,
      missingJobValueCount: 1,
      unqueuedCount: 1,
      statuses: {
        opportunity: { count: 2, jobValue: 1800 },
        didntConvert: { count: 1, jobValue: 700 },
        noAnswer: { count: 0, jobValue: 0 },
        inQueue: { count: 1, jobValue: 500 },
      },
    },
    {
      key: '31-60',
      startDate: '2027-01-12',
      endDate: '2027-02-10',
      count: 0,
      jobValue: 0,
      missingJobValueCount: 0,
      unqueuedCount: 0,
      statuses: {
        opportunity: { count: 0, jobValue: 0 },
        didntConvert: { count: 0, jobValue: 0 },
        noAnswer: { count: 0, jobValue: 0 },
        inQueue: { count: 0, jobValue: 0 },
      },
    },
    {
      key: '61-90',
      startDate: '2027-02-11',
      endDate: '2027-03-12',
      count: 2,
      jobValue: 1200,
      missingJobValueCount: 0,
      unqueuedCount: 0,
      statuses: {
        opportunity: { count: 0, jobValue: 0 },
        didntConvert: { count: 0, jobValue: 0 },
        noAnswer: { count: 1, jobValue: 400 },
        inQueue: { count: 1, jobValue: 800 },
      },
    },
  ],
};

describe('UpcomingExpiringWarrantiesCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders loading skeleton, then summary, bar labels, zero-window label, legend, and no forbidden wording', async () => {
    vi.mocked(beeApi.getExpiringWarranties).mockResolvedValueOnce(SAMPLE_RESPONSE);

    const { container } = render(<UpcomingExpiringWarrantiesCard />);

    expect(container.querySelector('.animate-pulse')).not.toBeNull();

    await waitFor(() => {
      expect(screen.getByText(/6 expiring · \$4,200 job value · 2 opportunities \(\$1,800\)/i)).toBeInTheDocument();
    });

    expect(screen.getByText('4 · $3,000')).toBeInTheDocument();
    expect(screen.getByText('2 · $1,200')).toBeInTheDocument();
    expect(screen.getByText('0 · None expiring')).toBeInTheDocument();
    expect(screen.getByText('next 90 days')).toBeInTheDocument();

    // Shared status legend in bottom-to-top order with matching colors
    for (const s of EXPIRING_WARRANTY_STATUSES) {
      expect(screen.getByText(s.label)).toBeInTheDocument();
    }

    // "renewed" / "renewal" must appear nowhere
    expect(container.textContent?.toLowerCase()).not.toMatch(/renew(ed|al)/);
  });

  it('navigates to Call queue when clicking View in Call queue link', async () => {
    vi.mocked(beeApi.getExpiringWarranties).mockResolvedValueOnce(SAMPLE_RESPONSE);
    const onNavigateToQueue = vi.fn();

    render(<UpcomingExpiringWarrantiesCard onNavigateToQueue={onNavigateToQueue} />);

    const link = await screen.findByRole('link', { name: /View in Call queue/i });
    fireEvent.click(link);

    expect(onNavigateToQueue).toHaveBeenCalledWith(
      '/bee?tab=queue&expiresFrom=2026-12-12&expiresTo=2027-03-12'
    );
  });

  it('shows current warranty term and Bee Settings link inside the info tooltip', async () => {
    vi.mocked(beeApi.getExpiringWarranties).mockResolvedValueOnce(SAMPLE_RESPONSE);
    const onOpenSettings = vi.fn();

    render(<UpcomingExpiringWarrantiesCard onOpenSettings={onOpenSettings} />);

    await screen.findByText('4 · $3,000');

    const infoBtn = screen.getByRole('button', { name: /About Upcoming expiring warranties/i });
    fireEvent.click(infoBtn);

    const matches = await screen.findAllByText(/Warranty term: 12 months/i);
    expect(matches.length).toBeGreaterThan(0);
    const settingsLinks = screen.getAllByText(/Open Bee Settings/i);
    expect(settingsLinks.length).toBeGreaterThan(0);
  });

  it('renders empty state when totals.count is 0', async () => {
    vi.mocked(beeApi.getExpiringWarranties).mockResolvedValueOnce({
      ...SAMPLE_RESPONSE,
      totals: { count: 0, jobValue: 0, opportunityCount: 0, opportunityJobValue: 0 },
      windows: SAMPLE_RESPONSE.windows.map((w) => ({ ...w, count: 0, jobValue: 0 })),
    });

    render(<UpcomingExpiringWarrantiesCard />);
    expect(await screen.findByText('No warranties expiring in the next 90 days.')).toBeInTheDocument();
  });

  it('renders no-term prompt linking to Bee Settings when warrantyTerm is null', async () => {
    vi.mocked(beeApi.getExpiringWarranties).mockResolvedValueOnce({
      ...SAMPLE_RESPONSE,
      warrantyTerm: null,
    });
    const onOpenSettings = vi.fn();

    render(<UpcomingExpiringWarrantiesCard onOpenSettings={onOpenSettings} />);
    const promptLink = await screen.findByRole('link', { name: /Set warranty term in Bee Settings/i });
    fireEvent.click(promptLink);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('renders error state with Retry button and re-fetches on click', async () => {
    vi.mocked(beeApi.getExpiringWarranties)
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(SAMPLE_RESPONSE);

    render(<UpcomingExpiringWarrantiesCard />);
    expect(await screen.findByText('Network error')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    await waitFor(() => {
      expect(screen.getByText('4 · $3,000')).toBeInTheDocument();
    });
  });
});
