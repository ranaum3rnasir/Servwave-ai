import {
  DEFAULT_SYSTEM_JOB_TYPES,
  SAMPLE_JOB_PAIRS,
  SampleJobTemplate,
} from './samplePreviewJobs';

export interface PreviewJob {
  id: string;
  jobNumber: string;
  customerName: string;
  jobType: string;
  jobTypeId: string;
  address: string;
  serviceDate: string;
  isSample: boolean;
  customerPhone?: string;
  customerEmail?: string;
  assignedTeam?: string;
  warrantyPlanName?: string;
  warrantyEndDate?: string;
  warrantyDaysLeft?: string;
  invoiceTotal?: string;
}

export interface PreviewJobTypeMeta {
  id: string;
  name: string;
  totalRealJobs: number;
}

export interface PreviewJobGroup {
  jobTypeId: string;
  jobType: string;
  totalRealJobs: number;
  jobs: PreviewJob[];
}

/** Strips whitespace and any leading `#` characters, lowercased for matching. */
export function normalizePreviewSearchQuery(query: string): string {
  return (query || '').trim().replace(/^#+/, '').toLowerCase();
}

/** Case-insensitive substring match, ignoring any leading `#` on the query. */
export function matchesPreviewQuery(text: string | undefined | null, query: string): boolean {
  const needle = normalizePreviewSearchQuery(query);
  if (!needle) return true;
  return (text || '').toLowerCase().includes(needle);
}

/** Builds a frontend-only sample PreviewJob for a specific job type and slot (1 or 2). */
export function createSamplePreviewJob(
  jobType: { id: string; name: string },
  typeIndex: number,
  slot: 1 | 2
): PreviewJob {
  const pair = SAMPLE_JOB_PAIRS[typeIndex % SAMPLE_JOB_PAIRS.length]!;
  const tpl: SampleJobTemplate = pair[slot - 1]!;
  return {
    id: `sample::${jobType.id}::${slot}`,
    jobNumber: tpl.jobNumber,
    customerName: tpl.customerName,
    jobType: jobType.name,
    jobTypeId: jobType.id,
    address: tpl.address,
    serviceDate: tpl.serviceDate,
    isSample: true,
    customerPhone: tpl.customerPhone,
    customerEmail: tpl.customerEmail,
    assignedTeam: tpl.assignedTeam,
    warrantyPlanName: tpl.warrantyPlanName,
    warrantyEndDate: tpl.warrantyEndDate,
    warrantyDaysLeft: tpl.warrantyDaysLeft,
    invoiceTotal: tpl.invoiceTotal,
  };
}

/** Ensures at least the system default job types exist when a company has none configured. */
export function resolvePreviewJobTypes(
  jobTypes: PreviewJobTypeMeta[] | undefined | null
): PreviewJobTypeMeta[] {
  if (Array.isArray(jobTypes) && jobTypes.length > 0) {
    return jobTypes;
  }
  return DEFAULT_SYSTEM_JOB_TYPES.map((name, idx) => ({
    id: `default-${idx}-${name}`,
    name,
    totalRealJobs: 0,
  }));
}

/**
 * Merges real jobs (up to 2 newest per job type) with frontend-only sample jobs
 * so every job type always shows exactly 2 rows in the default empty-search view.
 */
export function buildDefaultPreviewGroups(
  rawJobTypes: PreviewJobTypeMeta[] | undefined | null,
  realJobs: PreviewJob[]
): PreviewJobGroup[] {
  const jobTypes = resolvePreviewJobTypes(rawJobTypes);

  const realByTypeLower = new Map<string, PreviewJob[]>();
  for (const job of realJobs) {
    if (job.isSample) continue;
    const key = (job.jobType || '').trim().toLowerCase();
    const list = realByTypeLower.get(key) || [];
    if (list.length < 2) {
      list.push(job);
    }
    realByTypeLower.set(key, list);
  }

  const coveredKeys = new Set<string>();
  const groups: PreviewJobGroup[] = jobTypes.map((jt, typeIdx) => {
    const key = jt.name.trim().toLowerCase();
    coveredKeys.add(key);
    const realForType = [...(realByTypeLower.get(key) || [])].sort(
      (a, b) => new Date(b.serviceDate).getTime() - new Date(a.serviceDate).getTime()
    );
    const neededSamples = Math.max(0, 2 - realForType.length);
    const samples: PreviewJob[] = [];
    for (let s = 1; s <= neededSamples; s++) {
      samples.push(createSamplePreviewJob(jt, typeIdx, s as 1 | 2));
    }
    return {
      jobTypeId: jt.id,
      jobType: jt.name,
      totalRealJobs: jt.totalRealJobs,
      jobs: [...realForType, ...samples],
    };
  });

  // Also include any real jobs whose jobType isn't in the configured list
  for (const [key, list] of realByTypeLower.entries()) {
    if (!coveredKeys.has(key) && list.length > 0) {
      const sorted = [...list].sort(
        (a, b) => new Date(b.serviceDate).getTime() - new Date(a.serviceDate).getTime()
      );
      groups.push({
        jobTypeId: sorted[0]!.jobTypeId || key,
        jobType: sorted[0]!.jobType || 'Other',
        totalRealJobs: sorted.length,
        jobs: sorted.slice(0, 2),
      });
    }
  }

  return groups;
}

/**
 * Groups backend search results by job type in the same order as `jobTypes`.
 * Sample jobs appear in search results ONLY when the search query matches their job type name.
 */
export function searchPreviewGroups(
  rawJobTypes: PreviewJobTypeMeta[] | undefined | null,
  realSearchResults: PreviewJob[],
  query: string
): PreviewJobGroup[] {
  const jobTypes = resolvePreviewJobTypes(rawJobTypes);
  const needle = normalizePreviewSearchQuery(query);
  if (!needle) return [];

  const realByTypeLower = new Map<string, PreviewJob[]>();
  for (const job of realSearchResults) {
    if (job.isSample) continue;
    const key = (job.jobType || '').trim().toLowerCase();
    const list = realByTypeLower.get(key) || [];
    list.push(job);
    realByTypeLower.set(key, list);
  }

  const groups: PreviewJobGroup[] = [];
  const coveredTypeKeys = new Set<string>();

  jobTypes.forEach((jt, typeIdx) => {
    const key = jt.name.trim().toLowerCase();
    coveredTypeKeys.add(key);

    const matchingReal = realByTypeLower.get(key) || [];
    const typeMatchesQuery = matchesPreviewQuery(jt.name, needle);

    // Sample jobs show up in search results ONLY when the query matches their job type name
    // and only to fill slots (< 2 real jobs) when the type has fewer than 2 real matches.
    const samples: PreviewJob[] = [];
    if (typeMatchesQuery && matchingReal.length < 2) {
      const needed = 2 - matchingReal.length;
      for (let s = 1; s <= needed; s++) {
        samples.push(createSamplePreviewJob(jt, typeIdx, s as 1 | 2));
      }
    }

    const combined = [...matchingReal, ...samples];
    if (combined.length > 0) {
      groups.push({
        jobTypeId: jt.id,
        jobType: jt.name,
        totalRealJobs: matchingReal.length,
        jobs: combined,
      });
    }
  });

  // Include any real search results whose job_type isn't in the configured list
  for (const [key, list] of realByTypeLower.entries()) {
    if (!coveredTypeKeys.has(key) && list.length > 0) {
      groups.push({
        jobTypeId: list[0]!.jobTypeId || key,
        jobType: list[0]!.jobType || 'Other',
        totalRealJobs: list.length,
        jobs: list,
      });
    }
  }

  return groups;
}

/** Picks the newest real job across all groups, or falls back to the first sample job. */
export function pickDefaultPreviewJob(groups: PreviewJobGroup[]): PreviewJob | null {
  const allJobs = groups.flatMap((g) => g.jobs);
  const realJobs = allJobs.filter((j) => !j.isSample);
  if (realJobs.length > 0) {
    return [...realJobs].sort(
      (a, b) => new Date(b.serviceDate).getTime() - new Date(a.serviceDate).getTime()
    )[0]!;
  }
  return allJobs[0] ?? null;
}

export function getCustomerInitials(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'C';
  if (parts.length === 1) return parts[0]!.slice(0, 1).toUpperCase();
  return `${parts[0]!.slice(0, 1)}${parts[parts.length - 1]!.slice(0, 1)}`.toUpperCase();
}

export function formatShortServiceDate(isoDate: string): string {
  if (!isoDate) return '';
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
