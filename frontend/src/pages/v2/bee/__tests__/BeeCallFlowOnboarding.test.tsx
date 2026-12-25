import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

vi.hoisted(() => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
});

import { BeeAgentsTab } from '../tabs/BeeAgentsTab';
import { useBeeStore } from '@/stores/beeStore';
import { warrantyFlow } from '@/lib/bee/exampleFlow';
import type { BeeAgentItem } from '@/lib/api/bee';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/lib/api/bee', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/bee')>();
  return {
    ...actual,
    beeApi: {
      ...actual.beeApi,
      getPreviewJobs: vi.fn().mockResolvedValue({ jobTypes: [], jobs: [] }),
      searchPreviewJobs: vi.fn().mockResolvedValue([]),
    },
  };
});

const existingAgent: BeeAgentItem = {
  id: 'agent-existing-1',
  name: 'Existing Warranty Agent',
  persona_name: 'Sarah',
  voice_id: '21m00Tcm4TlvDq8ikWAM',
  language: 'English',
  is_active: true,
  calls_today: 4,
  flow: JSON.parse(JSON.stringify(warrantyFlow)),
};

function setupStore(agents: BeeAgentItem[] = [existingAgent]) {
  useBeeStore.setState({
    agents,
    hasLoadedAgents: true,
    isLoadingAgents: false,
    availableNumbers: [],
    warrantyPlans: [],
    sampleJobs: [],
    companyName: 'Acme HVAC',
    loadAgents: vi.fn().mockResolvedValue(undefined),
    loadAvailableNumbers: vi.fn().mockResolvedValue(undefined),
    loadWarrantyPlans: vi.fn().mockResolvedValue(undefined),
    loadSampleJobs: vi.fn().mockResolvedValue(undefined),
    loadSettings: vi.fn().mockResolvedValue(undefined),
    createAgent: vi.fn().mockResolvedValue(undefined),
    updateAgent: vi.fn().mockResolvedValue(undefined),
    deleteAgent: vi.fn().mockResolvedValue(undefined),
  } as any);
}

describe('BeeCallFlowOnboarding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    setupStore();
  });

  it('shows the welcome message once for a new agent on first reaching Call flow, and starts with 4 blank steps', async () => {
    render(<BeeAgentsTab />);

    fireEvent.click(screen.getAllByRole('button', { name: /Deploy new agent/i })[0]!);
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    // Welcome dialog appears
    const welcomeDialog = await screen.findByRole('dialog', {
      name: /Want help writing your first script\?/i,
    });
    expect(welcomeDialog).toBeInTheDocument();

    // Collapsed steps 2-4 show "Needs a script"
    expect(screen.getAllByText('Needs a script')).toHaveLength(3);

    // Dismiss welcome
    fireEvent.click(screen.getByRole('button', { name: /I'll write it myself/i }));
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: /Want help writing your first script\?/i })
      ).not.toBeInTheDocument();
    });

    // Switch back to Voice & persona and return to Call flow -> welcome must NOT reopen
    fireEvent.click(screen.getByRole('button', { name: /Voice & persona/i }));
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    expect(
      screen.queryByRole('dialog', { name: /Want help writing your first script\?/i })
    ).not.toBeInTheDocument();
  });

  it('never opens onboarding automatically from Edit or Duplicate', async () => {
    render(<BeeAgentsTab />);

    // Duplicate does not open modal or onboarding
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    expect(
      screen.queryByRole('dialog', { name: /Want help writing your first script\?/i })
    ).not.toBeInTheDocument();

    // Edit -> Call flow does not open welcome
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    expect(screen.getByRole('button', { name: /Guide me/i })).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: /Want help writing your first script\?/i })
    ).not.toBeInTheDocument();
  });

  it('walks through all 5 stops, fills examples only when empty, and never overwrites user text', async () => {
    render(<BeeAgentsTab />);

    fireEvent.click(screen.getAllByRole('button', { name: /Deploy new agent/i })[0]!);
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    // Start guide from welcome
    fireEvent.click(await screen.findByRole('button', { name: /Write it with me/i }));

    // Stop 1: Goal
    const guideDialog = screen.getByRole('dialog', { name: /Give this step a goal/i });
    expect(within(guideDialog).getByText('Stop 1 of 5')).toBeInTheDocument();
    expect(within(guideDialog).queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();

    const fillBtn1 = within(guideDialog).getByRole('button', { name: /Fill in an example/i });
    fireEvent.click(fillBtn1);

    // Button disappears after filling
    expect(within(guideDialog).queryByRole('button', { name: /Fill in an example/i })).not.toBeInTheDocument();
    expect(
      screen.getByDisplayValue('Say who is calling and ask if it is a good time.')
    ).toBeInTheDocument();

    // Next -> Stop 2: Script
    fireEvent.click(within(guideDialog).getByRole('button', { name: 'Next' }));
    expect(within(guideDialog).getByText('Stop 2 of 5')).toBeInTheDocument();
    fireEvent.click(within(guideDialog).getByRole('button', { name: /Fill in an example/i }));
    expect(within(guideDialog).queryByRole('button', { name: /Fill in an example/i })).not.toBeInTheDocument();
    // Detail chips appear in the editor and "How it sounds" preview updates
    expect(screen.getByText('Customer first name')).toBeInTheDocument();
    expect(screen.getByText('Company name')).toBeInTheDocument();
    expect(screen.getByText('ServWave')).toBeInTheDocument();

    // Next -> Stop 3: Customer answer
    fireEvent.click(within(guideDialog).getByRole('button', { name: 'Next' }));
    expect(within(guideDialog).getByText('Stop 3 of 5')).toBeInTheDocument();
    fireEvent.click(within(guideDialog).getByRole('button', { name: 'Says yes or sure' }));
    expect(screen.getByDisplayValue('Says yes or sure')).toBeInTheDocument();

    // Next -> Stop 4: Escalation point
    fireEvent.click(within(guideDialog).getByRole('button', { name: 'Next' }));
    expect(within(guideDialog).getByText('Stop 4 of 5')).toBeInTheDocument();

    // Next -> Stop 5: Full step list collapsed, "Write step 2"
    fireEvent.click(within(guideDialog).getByRole('button', { name: 'Next' }));
    expect(within(guideDialog).getByText('Stop 5 of 5')).toBeInTheDocument();
    const writeStep2Btn = within(guideDialog).getByRole('button', { name: /Write step 2/i });
    fireEvent.click(writeStep2Btn);

    // Guide closes and step 2 ("Reason for the call") is now expanded
    expect(screen.queryByText('Stop 5 of 5')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Reason for the call')).toBeInTheDocument();
  });

  it('starts at Stop 5 when "Guide me" is clicked on an agent with 0 steps', async () => {
    setupStore([
      {
        ...existingAgent,
        id: 'agent-one-step',
        flow: {
          ...warrantyFlow,
          steps: [warrantyFlow.steps[0]!],
        },
      },
    ]);

    render(<BeeAgentsTab />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    // Delete the only step so the flow has 0 steps
    fireEvent.click(screen.getByTitle('Delete step'));

    fireEvent.click(screen.getByRole('button', { name: /Guide me/i }));

    expect(screen.getByText('Stop 5 of 5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('never overwrites existing user text when "Guide me" is opened on a filled agent, and Escape closes only the guide', async () => {
    render(<BeeAgentsTab />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    // Switch to Objections tab first to verify Guide me switches back to Call steps
    fireEvent.click(screen.getByRole('tab', { name: /Objections/i }));
    fireEvent.click(screen.getByRole('button', { name: /Guide me/i }));

    expect(screen.getByText('Stop 1 of 5')).toBeInTheDocument();
    // Existing goal is preserved and "Fill in an example" is NOT shown
    expect(
      screen.getByDisplayValue(warrantyFlow.steps[0]!.goal)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Fill in an example/i })).not.toBeInTheDocument();

    // Stop 2 also preserves existing script and hides "Fill in an example"
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Stop 2 of 5')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Fill in an example/i })).not.toBeInTheDocument();

    // Escape closes ONLY the guide, leaving the agent modal open
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByText('Stop 2 of 5')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Guide me/i })).toBeInTheDocument();
  });
});
