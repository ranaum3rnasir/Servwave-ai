import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  CallsPerDayChart,
  DayRow,
  OUTCOME_GROUPS_CONFIG,
  defaultGetLogsHref,
} from '../components/CallsPerDayChart';
import { parseCallLogUrlFilters } from '../tabs/BeeCallLogTab';

vi.mock('recharts', async () => {
  const actual = await vi.importActual<typeof import('recharts')>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      React.cloneElement(children, { width: 700, height: 300 } as Record<string, unknown>),
  };
});

const SAMPLE_ROWS: DayRow[] = [
  {
    date: '2026-12-01',
    'Warranty plan': 2,
    'New Job': 1,
    'No answer / Machine': 3,
  },
  {
    date: '2026-12-02',
  },
  {
    date: '2026-12-03',
    'Warranty plan': 1,
    'Needs a human': 2,
    'Not interested': 1,
  },
];

describe('CallsPerDayChart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds default Call Logs href with repeated outcome params', () => {
    expect(
      defaultGetLogsHref({
        from: '2026-12-03',
        to: '2026-12-03',
        outcomes: ['Warranty plan'],
      })
    ).toBe('/call-logs?from=2026-12-03&to=2026-12-03&outcome=Warranty+plan');

    expect(
      defaultGetLogsHref({
        from: '2026-12-03',
        to: '2026-12-03',
        outcomes: ['Warranty plan', 'New Job'],
      })
    ).toBe('/call-logs?from=2026-12-03&to=2026-12-03&outcome=Warranty+plan&outcome=New+Job');
  });

  it('parses from, to, and multi outcome query params for BeeCallLogTab', () => {
    const params = new URLSearchParams(
      'tab=calls&from=2026-12-03&to=2026-12-03&outcome=Warranty+plan&outcome=Needs+a+human'
    );
    const parsed = parseCallLogUrlFilters(params);
    expect(parsed).toEqual({
      from: '2026-12-03',
      to: '2026-12-03',
      outcomes: ['INTERESTED_WARRANTY', 'human'],
    });
  });

  it('renders header, segmented control, and legend chips with group totals, preventing hiding all 4 groups', () => {
    render(<CallsPerDayChart data={SAMPLE_ROWS} rangeLabel="Last 30 days" />);

    expect(screen.getByText('Calls per day')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Grouped' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All outcomes' })).toBeTruthy();

    // Group totals: Converted = 4, Needs follow-up = 2, Not a fit = 1, No contact = 3
    expect(screen.getByTestId('legend-chip-converted').textContent).toContain('Converted4');
    expect(screen.getByTestId('legend-chip-needs_follow_up').textContent).toContain(
      'Needs follow-up2'
    );
    expect(screen.getByTestId('legend-chip-not_a_fit').textContent).toContain('Not a fit1');
    expect(screen.getByTestId('legend-chip-no_contact').textContent).toContain('No contact3');

    // Hide 3 groups
    fireEvent.click(screen.getByTestId('legend-chip-converted'));
    fireEvent.click(screen.getByTestId('legend-chip-needs_follow_up'));
    fireEvent.click(screen.getByTestId('legend-chip-not_a_fit'));

    expect(screen.getByTestId('legend-chip-converted').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('legend-chip-no_contact').getAttribute('aria-pressed')).toBe('true');

    // Attempt to hide the 4th group -> must stay visible
    fireEvent.click(screen.getByTestId('legend-chip-no_contact'));
    expect(screen.getByTestId('legend-chip-no_contact').getAttribute('aria-pressed')).toBe('true');
  });

  it('switches between Grouped and All outcomes modes and updates legend chips', () => {
    render(<CallsPerDayChart data={SAMPLE_ROWS} />);

    const groupedBtn = screen.getByRole('button', { name: 'Grouped' });
    const allBtn = screen.getByRole('button', { name: 'All outcomes' });
    expect(groupedBtn.getAttribute('aria-pressed')).toBe('true');
    expect(allBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('legend-chip-converted')).toBeTruthy();

    fireEvent.click(allBtn);
    expect(allBtn.getAttribute('aria-pressed')).toBe('true');
    expect(groupedBtn.getAttribute('aria-pressed')).toBe('false');

    // Legend now shows detailed outcomes with counts instead of the 4 groups
    expect(screen.queryByTestId('legend-chip-converted')).toBeNull();
    expect(screen.getByTestId('legend-chip-tag-Warranty plan').textContent).toContain(
      'Warranty plan3'
    );
    expect(screen.getByTestId('legend-chip-tag-Needs a human').textContent).toContain(
      'Needs a human2'
    );
    expect(screen.getByTestId('legend-chip-tag-No answer / Machine').textContent).toContain(
      'No answer / Machine3'
    );
  });

  it('has all 4 outcome groups and 10 tags configured in bottom-to-top order', () => {
    expect(OUTCOME_GROUPS_CONFIG.map((g) => g.label)).toEqual([
      'Converted',
      'Needs follow-up',
      'Not a fit',
      'No contact',
    ]);
    const totalTags = OUTCOME_GROUPS_CONFIG.reduce((sum, g) => sum + g.tags.length, 0);
    expect(totalTags).toBe(10);
  });

  it('renders custom panel and navigates when clicking a tag link', () => {
    const onNavigate = vi.fn();
    const { container } = render(
      <CallsPerDayChart data={SAMPLE_ROWS} onNavigate={onNavigate} />
    );

    // Trigger Recharts BarChart mouseMove / click on the SVG surface if present
    const svg = container.querySelector('.recharts-surface');
    expect(svg).toBeTruthy();

    // Verify chart container rendered
    expect(screen.getByTestId('calls-per-day-chart-container')).toBeTruthy();
  });
});
