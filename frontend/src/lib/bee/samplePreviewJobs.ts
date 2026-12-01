/**
 * Frontend-only sample jobs and default job types for the "How it sounds" script preview.
 * Sample jobs never touch the database and must never be sent to any write, message, or call API.
 */

export const DEFAULT_SYSTEM_JOB_TYPES: readonly string[] = [
  'HVAC Service',
  'HVAC Install',
  'Plumbing',
  'Electrical',
  'General Maintenance',
  'Other',
];

export interface SampleJobTemplate {
  slot: 1 | 2;
  jobNumber: string;
  customerName: string;
  address: string;
  serviceDate: string;
  customerPhone: string;
  customerEmail: string;
  assignedTeam: string;
  warrantyPlanName: string;
  warrantyEndDate: string;
  warrantyDaysLeft: string;
  invoiceTotal: string;
}

/**
 * Deterministic sample templates used to fill empty slots when a job type has fewer than 2 real jobs.
 * Alternating pairs give each job type distinct, realistic sample names.
 */
export const SAMPLE_JOB_PAIRS: ReadonlyArray<[SampleJobTemplate, SampleJobTemplate]> = [
  [
    {
      slot: 1,
      jobNumber: 'SAMPLE-01',
      customerName: 'Sarah Miller',
      address: '14 Garden Road, Austin, TX 78704',
      serviceDate: '2026-03-04T10:00:00.000Z',
      customerPhone: '+1 (555) 234-5678',
      customerEmail: 'sarah.miller@example.com',
      assignedTeam: 'Dave Tech',
      warrantyPlanName: 'Basic Parts',
      warrantyEndDate: 'December 2',
      warrantyDaysLeft: '14',
      invoiceTotal: '$240',
    },
    {
      slot: 2,
      jobNumber: 'SAMPLE-02',
      customerName: 'Jake Thompson',
      address: '27 Oakridge Ave, Austin, TX 78701',
      serviceDate: '2026-03-02T10:00:00.000Z',
      customerPhone: '+1 (555) 345-6789',
      customerEmail: 'jake.thompson@example.com',
      assignedTeam: 'Team North',
      warrantyPlanName: 'Full Protection',
      warrantyEndDate: 'December 9',
      warrantyDaysLeft: '21',
      invoiceTotal: '$310',
    },
  ],
  [
    {
      slot: 1,
      jobNumber: 'SAMPLE-01',
      customerName: 'Emily Davis',
      address: '12 Maple Court, Austin, TX 78702',
      serviceDate: '2026-02-28T10:00:00.000Z',
      customerPhone: '+1 (555) 456-7890',
      customerEmail: 'emily.davis@example.com',
      assignedTeam: 'Team South',
      warrantyPlanName: 'Premium Annual',
      warrantyEndDate: 'December 15',
      warrantyDaysLeft: '27',
      invoiceTotal: '$420',
    },
    {
      slot: 2,
      jobNumber: 'SAMPLE-02',
      customerName: 'Michael Brooks',
      address: '88 Cedar Lane, Austin, TX 78703',
      serviceDate: '2026-02-24T10:00:00.000Z',
      customerPhone: '+1 (555) 567-8901',
      customerEmail: 'michael.brooks@example.com',
      assignedTeam: 'Dave Tech',
      warrantyPlanName: 'Basic Parts',
      warrantyEndDate: 'December 18',
      warrantyDaysLeft: '30',
      invoiceTotal: '$285',
    },
  ],
  [
    {
      slot: 1,
      jobNumber: 'SAMPLE-01',
      customerName: 'Hannah Wilson',
      address: '305 Pine Street, Austin, TX 78705',
      serviceDate: '2026-02-20T10:00:00.000Z',
      customerPhone: '+1 (555) 678-9012',
      customerEmail: 'hannah.wilson@example.com',
      assignedTeam: 'Team North',
      warrantyPlanName: 'Full Protection',
      warrantyEndDate: 'December 22',
      warrantyDaysLeft: '34',
      invoiceTotal: '$360',
    },
    {
      slot: 2,
      jobNumber: 'SAMPLE-02',
      customerName: 'David Carter',
      address: '412 Harbor Street, Austin, TX 78722',
      serviceDate: '2026-02-18T10:00:00.000Z',
      customerPhone: '+1 (555) 789-0123',
      customerEmail: 'david.carter@example.com',
      assignedTeam: 'Team South',
      warrantyPlanName: 'Premium Annual',
      warrantyEndDate: 'December 28',
      warrantyDaysLeft: '40',
      invoiceTotal: '$495',
    },
  ],
];
