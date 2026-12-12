export type Outcome =
  | 'Warranty plan'
  | 'New Job'
  | 'Callback later'
  | 'Needs a human'
  | 'Has other coverage'
  | 'Not interested'
  | 'Wrong number'
  | 'Do not call'
  | 'No answer / Machine'
  | 'Other';

export type OutcomeGroupKey = 'converted' | 'needs_follow_up' | 'not_a_fit' | 'no_contact';

export interface OutcomeTagConfig {
  tag: Outcome;
  color: string;
}

export interface OutcomeGroupConfig {
  key: OutcomeGroupKey;
  label: string;
  color: string;
  tags: readonly OutcomeTagConfig[];
}

export const OUTCOME_GROUP_COLORS: Record<OutcomeGroupKey, string> = {
  converted: '#16A34A',
  needs_follow_up: '#F59E0B',
  not_a_fit: '#EF4444',
  no_contact: '#CBD5E1',
} as const;

export const OUTCOME_COLORS: Record<Outcome, string> = {
  'Warranty plan': '#15803D',
  'New Job': '#4ADE80',
  'Needs a human': '#D97706',
  'Callback later': '#FCD34D',
  'Do not call': '#991B1B',
  'Not interested': '#DC2626',
  'Has other coverage': '#F87171',
  'Wrong number': '#FCA5A5',
  'No answer / Machine': '#CBD5E1',
  Other: '#94A3B8',
} as const;

export const OUTCOME_TAG_COLORS = OUTCOME_COLORS;

export const NON_CONVERTED_OUTCOMES: readonly Outcome[] = [
  'Not interested',
  'Has other coverage',
  'Callback later',
  'Do not call',
  'Wrong number',
] as const;

export const IN_QUEUE_COLOR = '#F59E0B' as const;

export type ExpiringWarrantyStatusId = 'opportunity' | 'didntConvert' | 'noAnswer' | 'inQueue';

export interface ExpiringWarrantyStatusMeta {
  key: ExpiringWarrantyStatusId;
  label: string;
  color: string;
}

/**
 * Stacked bar order (bottom -> top) and colors for "Upcoming expiring warranties",
 * derived from the shared outcome color source.
 */
export const EXPIRING_WARRANTY_STATUSES: readonly ExpiringWarrantyStatusMeta[] = [
  { key: 'opportunity', label: 'Opportunity', color: OUTCOME_COLORS['Warranty plan'] },
  { key: 'didntConvert', label: "Didn't convert", color: OUTCOME_COLORS['Not interested'] },
  { key: 'noAnswer', label: 'No answer / Machine', color: OUTCOME_COLORS['No answer / Machine'] },
  { key: 'inQueue', label: 'In queue', color: IN_QUEUE_COLOR },
] as const;

export const OUTCOME_ORDER: readonly Outcome[] = [
  'Warranty plan',
  'New Job',
  'Needs a human',
  'Callback later',
  'Do not call',
  'Not interested',
  'Has other coverage',
  'Wrong number',
  'No answer / Machine',
  'Other',
] as const;

/**
 * Single source of truth for outcome groups, tag order (stacked bottom -> top),
 * and standard status colors.
 */
export const OUTCOME_GROUPS_CONFIG: readonly OutcomeGroupConfig[] = [
  {
    key: 'converted',
    label: 'Converted',
    color: OUTCOME_GROUP_COLORS.converted,
    tags: [
      { tag: 'Warranty plan', color: OUTCOME_TAG_COLORS['Warranty plan'] },
      { tag: 'New Job', color: OUTCOME_TAG_COLORS['New Job'] },
    ],
  },
  {
    key: 'needs_follow_up',
    label: 'Needs follow-up',
    color: OUTCOME_GROUP_COLORS.needs_follow_up,
    tags: [
      { tag: 'Needs a human', color: OUTCOME_TAG_COLORS['Needs a human'] },
      { tag: 'Callback later', color: OUTCOME_TAG_COLORS['Callback later'] },
    ],
  },
  {
    key: 'not_a_fit',
    label: 'Not a fit',
    color: OUTCOME_GROUP_COLORS.not_a_fit,
    tags: [
      { tag: 'Do not call', color: OUTCOME_TAG_COLORS['Do not call'] },
      { tag: 'Not interested', color: OUTCOME_TAG_COLORS['Not interested'] },
      { tag: 'Has other coverage', color: OUTCOME_TAG_COLORS['Has other coverage'] },
      { tag: 'Wrong number', color: OUTCOME_TAG_COLORS['Wrong number'] },
    ],
  },
  {
    key: 'no_contact',
    label: 'No contact',
    color: OUTCOME_GROUP_COLORS.no_contact,
    tags: [
      { tag: 'No answer / Machine', color: OUTCOME_TAG_COLORS['No answer / Machine'] },
      { tag: 'Other', color: OUTCOME_TAG_COLORS.Other },
    ],
  },
] as const;
