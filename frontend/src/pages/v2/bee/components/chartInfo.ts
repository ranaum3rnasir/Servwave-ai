export type ChartInfoId =
  | 'beeUsage'
  | 'callsPerDay'
  | 'callOutcomesAtAGlance'
  | 'bestTimeToCall'
  | 'whyCustomersDidntConvert'
  | 'responsivenessMatrix'
  | 'outcomeBreakdown'
  | 'upcomingExpiringWarranties'
  | 'opportunitiesByAgent';

export const CHART_INFO: Record<ChartInfoId, { title: string; text: string }> = {
  beeUsage: {
    title: 'Bee usage',
    text: "Plan minutes Bee has used this billing cycle. Projected use estimates your total by the end of the cycle at the current pace; the badge shows whether you're on track to stay within your plan.",
  },
  callsPerDay: {
    title: 'Calls per day',
    text: 'Calls Bee made each day, coloured by result. Switch to All outcomes to see every outcome separately; the dashed line is the daily average.',
  },
  callOutcomesAtAGlance: {
    title: 'Call outcomes at a glance',
    text: 'How every call in this period ended, as a count and a share of all calls made.',
  },
  bestTimeToCall: {
    title: 'Best time to call',
    text: 'Share of calls answered for each weekday and hour. Darker cells reach more customers; empty cells had no calls. Hover a cell for details.',
  },
  whyCustomersDidntConvert: {
    title: "Why customers didn't convert",
    text: "Primary non-conversion outcomes recorded in this period, ranked by frequency. Each call is counted once under its primary outcome to match the outcomes donut.",
  },
  responsivenessMatrix: {
    title: 'Responsiveness matrix',
    text: 'Each bubble is a job type: further right means more calls answered, higher means more interest. Bigger bubbles had more calls. Dashed lines mark the average; a dashed outline means fewer than 5 calls, so treat it with caution.',
  },
  outcomeBreakdown: {
    title: 'Outcome breakdown',
    text: 'How answered calls ended for each job type, from the best outcomes on the left to the worst on the right.',
  },
  upcomingExpiringWarranties: {
    title: 'Upcoming expiring warranties',
    text: 'Customer warranties ending in the next 90 days, grouped by how soon they expire. These are the customers Bee can call next.',
  },
  opportunitiesByAgent: {
    title: 'Opportunities by agent',
    text: "Each agent's share of all opportunities (warranty and new-job leads) created in this period.",
  },
};
