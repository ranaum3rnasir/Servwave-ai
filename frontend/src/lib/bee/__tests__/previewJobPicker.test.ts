import { describe, it, expect } from 'vitest';
import {
  PreviewJob,
  PreviewJobTypeMeta,
  buildDefaultPreviewGroups,
  matchesPreviewQuery,
  normalizePreviewSearchQuery,
  pickDefaultPreviewJob,
  searchPreviewGroups,
} from '../previewJobPicker';
import { DEFAULT_SYSTEM_JOB_TYPES } from '../samplePreviewJobs';

function makeRealJob(overrides: Partial<PreviewJob> & { id: string }): PreviewJob {
  return {
    jobNumber: 'J00100',
    customerName: 'Umer Nasir',
    jobType: 'HVAC Service',
    jobTypeId: 'jt-hvac',
    address: '14 Garden Road',
    serviceDate: '2026-03-04T10:00:00.000Z',
    isSample: false,
    ...overrides,
  };
}

describe('previewJobPicker helpers', () => {
  describe('normalizePreviewSearchQuery & matchesPreviewQuery', () => {
    it('strips leading # and matches case-insensitively anywhere in text', () => {
      expect(normalizePreviewSearchQuery('  #J0018  ')).toBe('j0018');
      expect(matchesPreviewQuery('J00188', '#j0018')).toBe(true);
      expect(matchesPreviewQuery('HVAC Service', 'hvac')).toBe(true);
      expect(matchesPreviewQuery('Umer Nasir', 'nas')).toBe(true);
      expect(matchesPreviewQuery('Plumbing Repair', 'electrical')).toBe(false);
    });
  });

  describe('buildDefaultPreviewGroups (real + sample merge)', () => {
    it('falls back to system default job types with 2 sample jobs each when company has no types or jobs', () => {
      const groups = buildDefaultPreviewGroups([], []);
      expect(groups.map((g) => g.jobType)).toEqual([...DEFAULT_SYSTEM_JOB_TYPES]);
      for (const group of groups) {
        expect(group.totalRealJobs).toBe(0);
        expect(group.jobs).toHaveLength(2);
        expect(group.jobs[0]!.isSample).toBe(true);
        expect(group.jobs[0]!.jobNumber).toBe('SAMPLE-01');
        expect(group.jobs[0]!.jobType).toBe(group.jobType);
        expect(group.jobs[1]!.isSample).toBe(true);
        expect(group.jobs[1]!.jobNumber).toBe('SAMPLE-02');
        expect(group.jobs[1]!.jobType).toBe(group.jobType);
      }
    });

    it('fills gaps with sample jobs so 2+ real -> 2 real, 1 real -> 1 real + 1 sample, 0 real -> 2 samples', () => {
      const jobTypes: PreviewJobTypeMeta[] = [
        { id: 'jt-1', name: 'HVAC Service', totalRealJobs: 3 },
        { id: 'jt-2', name: 'Plumbing Repair', totalRealJobs: 1 },
        { id: 'jt-3', name: 'Electrical Inspection', totalRealJobs: 0 },
      ];

      const realJobs: PreviewJob[] = [
        makeRealJob({
          id: 'r-1',
          jobNumber: 'J00188',
          jobType: 'HVAC Service',
          jobTypeId: 'jt-1',
          serviceDate: '2026-03-04T10:00:00.000Z',
        }),
        makeRealJob({
          id: 'r-2',
          jobNumber: 'J00187',
          jobType: 'HVAC Service',
          jobTypeId: 'jt-1',
          serviceDate: '2026-03-02T10:00:00.000Z',
        }),
        makeRealJob({
          id: 'r-3',
          jobNumber: 'J00185',
          jobType: 'HVAC Service',
          jobTypeId: 'jt-1',
          serviceDate: '2026-02-20T10:00:00.000Z',
        }),
        makeRealJob({
          id: 'r-4',
          jobNumber: 'J00186',
          jobType: 'Plumbing Repair',
          jobTypeId: 'jt-2',
          serviceDate: '2026-02-28T10:00:00.000Z',
        }),
      ];

      const groups = buildDefaultPreviewGroups(jobTypes, realJobs);

      expect(groups[0]!.jobs.map((j) => j.jobNumber)).toEqual(['J00188', 'J00187']);
      expect(groups[0]!.jobs.every((j) => !j.isSample)).toBe(true);

      expect(groups[1]!.jobs.map((j) => j.jobNumber)).toEqual(['J00186', 'SAMPLE-01']);
      expect(groups[1]!.jobs[0]!.isSample).toBe(false);
      expect(groups[1]!.jobs[1]!.isSample).toBe(true);

      expect(groups[2]!.jobs.map((j) => j.jobNumber)).toEqual(['SAMPLE-01', 'SAMPLE-02']);
      expect(groups[2]!.jobs.every((j) => j.isSample)).toBe(true);
    });
  });

  describe('pickDefaultPreviewJob', () => {
    it('picks the newest real job across all types, or first sample when no real jobs exist', () => {
      const emptyGroups = buildDefaultPreviewGroups([], []);
      const samplePick = pickDefaultPreviewJob(emptyGroups);
      expect(samplePick?.isSample).toBe(true);
      expect(samplePick?.jobType).toBe(DEFAULT_SYSTEM_JOB_TYPES[0]);

      const jobTypes: PreviewJobTypeMeta[] = [
        { id: 'jt-1', name: 'Plumbing', totalRealJobs: 1 },
        { id: 'jt-2', name: 'HVAC Service', totalRealJobs: 1 },
      ];
      const realJobs = [
        makeRealJob({
          id: 'older',
          jobNumber: 'J00186',
          jobType: 'Plumbing',
          serviceDate: '2026-02-28T10:00:00.000Z',
        }),
        makeRealJob({
          id: 'newest',
          jobNumber: 'J00188',
          jobType: 'HVAC Service',
          serviceDate: '2026-03-04T10:00:00.000Z',
        }),
      ];
      const groups = buildDefaultPreviewGroups(jobTypes, realJobs);
      expect(pickDefaultPreviewJob(groups)?.id).toBe('newest');
    });
  });

  describe('searchPreviewGroups', () => {
    const jobTypes: PreviewJobTypeMeta[] = [
      { id: 'jt-1', name: 'HVAC Service', totalRealJobs: 2 },
      { id: 'jt-2', name: 'Plumbing Repair', totalRealJobs: 1 },
      { id: 'jt-3', name: 'Electrical Inspection', totalRealJobs: 0 },
    ];

    it('groups real search results by job type without showing sample jobs for job#/customer queries', () => {
      const realResults = [
        makeRealJob({ id: 'r-1', jobNumber: 'J00188', jobType: 'HVAC Service', jobTypeId: 'jt-1' }),
        makeRealJob({ id: 'r-2', jobNumber: 'J00186', jobType: 'Plumbing Repair', jobTypeId: 'jt-2' }),
      ];

      const groups = searchPreviewGroups(jobTypes, realResults, 'J0018');
      expect(groups.map((g) => g.jobType)).toEqual(['HVAC Service', 'Plumbing Repair']);
      expect(groups[0]!.jobs).toHaveLength(1);
      expect(groups[1]!.jobs).toHaveLength(1);
      expect(groups.flatMap((g) => g.jobs).some((j) => j.isSample)).toBe(false);
    });

    it('includes sample jobs in search results ONLY when query matches their job type name', () => {
      const groups = searchPreviewGroups(jobTypes, [], 'electrical');
      expect(groups).toHaveLength(1);
      expect(groups[0]!.jobType).toBe('Electrical Inspection');
      expect(groups[0]!.jobs).toHaveLength(2);
      expect(groups[0]!.jobs.every((j) => j.isSample)).toBe(true);

      // Searching a sample customer name ("Ayesha") must NOT return sample jobs
      expect(searchPreviewGroups(jobTypes, [], 'Ayesha')).toEqual([]);
    });
  });
});
