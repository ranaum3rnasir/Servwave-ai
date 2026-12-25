import React, { useState, useMemo, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { useBeeStore } from '@/stores/beeStore';
import {
  beeApi,
  BeeAgentItem,
  BeeAgentConversationFlow,
  BeeTestCallResponse,
  BeeSampleJobContext,
} from '@/lib/api/bee';
import { BeeJobSearchSelect } from '../components/BeeJobSearchSelect';
import { PreviewJobPicker } from '../components/PreviewJobPicker';
import {
  PreviewJob,
  PreviewJobTypeMeta,
  buildDefaultPreviewGroups,
  pickDefaultPreviewJob,
} from '@/lib/bee/previewJobPicker';
import {
  Plus,
  Play,
  Square,
  Volume2,
  VolumeX,
  Check,
  CheckCircle2,
  AlertCircle,
  Eye,
  Lock,
  Database,
  Receipt,
  ListOrdered,
  DollarSign,
  CalendarClock,
  MessageSquare,
  StickyNote,
  Trash2,
  Phone,
  PhoneCall,
  Sparkles,
  ArrowLeft,
  ArrowRight,
  Info,
  Loader2,
  Pencil,
} from 'lucide-react';
import {
  JOB_DYNAMIC_VARIABLES,
  CUSTOMER_DYNAMIC_VARIABLES,
  JOB_CONTEXT_VARIABLES,
  CORE_DYNAMIC_VARIABLES,
  ALL_DYNAMIC_VARIABLES,
  validateScriptVariables,
  isVariableUsedInText,
  getUsedJobContextKeys,
  DynamicVariableDefinition,
} from '@/lib/bee/dynamicVariables';
import {
  AgentFlow,
  Step,
  Objection,
  Branch,
  Outcome,
  VARIABLES,
  validateFlow,
} from '@/lib/bee/agentFlow';
import { warrantyFlow as DEFAULT_AGENT_FLOW, createNewAgentFlow } from '@/lib/bee/exampleFlow';
import { BeeScriptEditor } from '../components/BeeScriptEditor';
import { BeeFlowStepCard } from '../components/BeeFlowStepCard';
import { BeeObjectionAfterSelect } from '../components/BeeObjectionAfterSelect';
import {
  BeeCallFlowOnboarding,
  type OnboardingMode,
  type GuideStop,
} from '../components/BeeCallFlowOnboarding';
import { BookingModal, type BookingTarget } from '@/components/ai-center/BookingModal';
import { AI_AGENTS } from '@/lib/ai-center/agents';

const DEFAULT_BEE_AGENT_LIMIT = 5;
const BEE_CATALOG_AGENT = AI_AGENTS.find((a) => a.id === 'emily');
const BEE_BOOKING_TARGET: BookingTarget = {
  agentId: BEE_CATALOG_AGENT?.id ?? 'emily',
  name: BEE_CATALOG_AGENT?.name ?? 'Bee',
  role: BEE_CATALOG_AGENT?.role ?? 'AI Warranty Upseller',
  initial: 'B',
  color: BEE_CATALOG_AGENT?.avatarColor ?? '#10B981',
};
import { Heading } from '@/ui-kit/components/ui/heading';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn, formatPhone, formatPhoneInput } from '@/lib/utils';


export interface JobContextFieldDefinition {
  key: string;
  label: string;
  token: string;
  shortDesc: string;
  details: string;
  icon: React.ComponentType<{ className?: string }>;
  sensitive?: boolean;
}

export const JOB_CONTEXT_FIELD_DEFINITIONS: JobContextFieldDefinition[] = [
  {
    key: 'assigned_team',
    label: 'Assigned Team',
    token: '{{assigned_team}}',
    shortDesc: 'Technicians, dispatcher & salesperson on the job',
    details:
      'Pulls assigned visit technicians, job dispatcher, and salesperson names so the agent can mention who serviced the property.',
    icon: CalendarClock,
  },
  {
    key: 'job_notes',
    label: 'Job Notes',
    token: '{{job_notes}}',
    shortDesc: 'Scope notes, completion notes & estimate notes',
    details:
      'Includes job scope_notes, technician completion_notes, estimate notes, and visit field notes.',
    icon: StickyNote,
  },
  {
    key: 'line_items',
    label: 'Line Items (Qty, Description, Price, Discount)',
    token: '{{line_items}}',
    shortDesc: 'Itemized qty, description, unit price, discount & total',
    details:
      'Itemizes every job line item with quantity, description, unit price, discount amount, and line total.',
    icon: ListOrdered,
  },
  {
    key: 'total_costs',
    label: 'Total Costs',
    token: '{{total_costs}}',
    shortDesc: 'Subtotal, discounts, tax rate/amount & grand total',
    details:
      'Provides full customer-facing job totals including subtotal, discount, tax rate, tax amount, grand total, and invoiced total.',
    icon: DollarSign,
  },
  {
    key: 'internal_costs',
    label: 'Internal Costs',
    token: '{{internal_costs}}',
    shortDesc: 'Internal material cost, labor hours & overhead',
    details:
      'Provides internal unit costs, labor hours, and overhead metrics for margin-aware renewal offers (kept internal unless explicitly referenced).',
    icon: Lock,
    sensitive: true,
  },
  {
    key: 'visits',
    label: 'Visits',
    token: '{{visits}}',
    shortDesc: 'Visit history, dates, status, techs & visit notes',
    details:
      'Lists all scheduled and completed visits on the job with timestamps, assigned technicians, and visit notes.',
    icon: CalendarClock,
  },
  {
    key: 'communication_history',
    label: 'Communication History',
    token: '{{communication_history}}',
    shortDesc: 'Recent SMS, emails, prior call logs & timeline events',
    details:
      'Summarizes recent SMS messages, emails, prior voice call outcomes, manual communication logs, and job timeline events.',
    icon: MessageSquare,
  },
];

const DEFAULT_CONVERSATION_FLOW: Required<BeeAgentConversationFlow> = {
  greeting_pitch:
    'Hi {{customer_name}}, this is {{agent_persona}} calling from {{company_name}} on a recorded line. I am checking in on the {{job_type}} work our team completed for you on Job {{job_number}}.',
  checkin_flow:
    'Before we talk about coverage, I wanted to make sure everything from our visit ({{line_items}}) with {{assigned_team}} is still working smoothly for you. Have you noticed any issues since we wrapped up?',
  warranty_offer_pitch:
    'Because your current warranty coverage on {{job_type}} is coming up for renewal on {{warranty_end_date}}, we can extend full parts and labor protection so you have zero surprise repair bills.',
  new_work_pitch:
    'While I have you on the line, is there any other equipment, maintenance, or new project around the property you would like our technicians to take a look at?',
  objection_handling:
    'If the customer asks about past billing or what was included, reference {{total_costs}} and {{line_items}} clearly. If they want time to think, offer to email or text the plan details with no pressure.',
  custom_instructions:
    'Keep responses natural and under 2 sentences at a time. Use the selected Job Info variables naturally when answering customer questions.',
};

const DEFAULT_JOB_CONTEXT_FIELDS = [
  'assigned_team',
  'job_notes',
  'line_items',
  'total_costs',
  'visits',
  'communication_history',
];

type FlowFieldKey = keyof BeeAgentConversationFlow;
type WizardStepId = 'basics' | 'conversation_flow' | 'launch';

const WIZARD_STEPS: Array<{ id: WizardStepId; label: string; number: string }> = [
  { id: 'basics', label: 'Voice & persona', number: '1' },
  { id: 'conversation_flow', label: 'Call flow', number: '2' },
  { id: 'launch', label: 'Test & launch', number: '3' },
];

export const FLOW_SECTIONS: Array<{ key: FlowFieldKey; label: string }> = [
  { key: 'greeting_pitch', label: '1. Greeting' },
  { key: 'checkin_flow', label: '2. Check-In' },
  { key: 'warranty_offer_pitch', label: '3. Warranty Pitch & Packages' },
  { key: 'new_work_pitch', label: '4. New Job' },
  { key: 'objection_handling', label: '5. Objections' },
  { key: 'custom_instructions', label: '6. Rules' },
];

export const FLOW_SECTION_LABELS: Record<FlowFieldKey, string> = {
  greeting_pitch: '1. Greeting',
  checkin_flow: '2. Check-In',
  warranty_offer_pitch: '3. Warranty Pitch & Packages',
  new_work_pitch: '4. New Job',
  objection_handling: '5. Objections',
  custom_instructions: '6. Rules',
};

export interface ElevenLabsVoiceOption {
  id: string; // Vapi 11labs voice ID
  name: string;
  gender: 'Female' | 'Male';
  accent: string;
  description: string;
  previewUrl: string;
}

export const ELEVENLABS_VAPI_VOICES: ElevenLabsVoiceOption[] = [
  // ── Female Voices ──
  {
    id: 'bxiObU1YDrf7lrFAyV99',
    name: 'Ashley',
    gender: 'Female',
    accent: 'Young & Energetic',
    description: 'Young, energetic, and engaging female voice',
    previewUrl:
      'https://storage.googleapis.com/eleven-public-prod/database/workspace/15682eb6c1c24fbbafbaf263d560dcff/voices/bxiObU1YDrf7lrFAyV99/53MTM7dRlSHo8IsE5F9z.mp3',
  },
  {
    id: 'gYGXjks6FzTWwNQ6X7hC',
    name: 'Monique',
    gender: 'Female',
    accent: 'Empathetic & Calm',
    description: 'Calm, empathetic, and nurturing conversational female voice',
    previewUrl:
      'https://storage.googleapis.com/eleven-public-prod/database/workspace/a81b7e9e88e04fb98dfa6b89671d2b67/voices/gYGXjks6FzTWwNQ6X7hC/EhiqACnKZJIvhLzfUGMA.mp3',
  },
  {
    id: 'EzYPtQ0Q95D22ZYQsPLX',
    name: 'Hope',
    gender: 'Female',
    accent: 'Natural & Relatable',
    description: 'Effortlessly natural, professional, and refreshingly human agent voice',
    previewUrl:
      'https://storage.googleapis.com/eleven-public-prod/database/workspace/e219aba9bd7442daa87c084f511be4f3/voices/EzYPtQ0Q95D22ZYQsPLX/lwGHr3yG0Y2jE92hzlua.mp3',
  },

  // ── Male Voices ──
  {
    id: 'eVbXsk380msCd98VvvmQ',
    name: 'Brady',
    gender: 'Male',
    accent: 'Warm & Engaging',
    description: 'Clear, encouraging, and confident male voice with easy warmth',
    previewUrl:
      'https://api.us.elevenlabs.io/v1/voices/eVbXsk380msCd98VvvmQ/previews/audio?payload=eyJ2b2ljZV9zb3VyY2UiOiJjdXN0b20iLCJ3b3Jrc3BhY2VfaWQiOiI1MTRkOTRlOTI0MWM0OGU4Yjc5MDUzNzU3MjljNDM2ZiIsImZpbGVuYW1lIjoiSHhjaXFOb3R0ZjNLMEs0MUtubVcubXAzIiwidGltZXN0YW1wIjoxNzk2MDQwMDAwMDAwMDAwfQ%3D%3D',
  },
  {
    id: '8GmsjNWRZ3Rk8VmRpvBZ',
    name: 'Daniel',
    gender: 'Male',
    accent: 'Warm & Confident',
    description: 'Warm, confident, and compelling baritone with clear articulation',
    previewUrl:
      'https://storage.googleapis.com/eleven-public-prod/database/workspace/77c87c6612e1409888fc6cfe07c0b8b9/voices/8GmsjNWRZ3Rk8VmRpvBZ/eEtpKIchcT1v3m5g3xwX.mp3',
  },
  {
    id: 'UL7YtIO1odGIVqCrjI0U',
    name: 'Rich',
    gender: 'Male',
    accent: 'Casual & Natural',
    description: 'Casual, natural young adult voice ideal for conversational support',
    previewUrl:
      'https://storage.googleapis.com/eleven-public-prod/database/user/0hzwBFRkRZgXwjO0ke22KFczxRB2/voices/UL7YtIO1odGIVqCrjI0U/QbkTVAfj23ffwdhinQ6d.mp3',
  },
];

export const DEFAULT_ELEVENLABS_VOICE: ElevenLabsVoiceOption = ELEVENLABS_VAPI_VOICES[0]!;

const DEFAULT_BEE_TONE = 'Professional, warm, friendly, and understanding';

export const resolveVoiceForAgent = (agent: BeeAgentItem): ElevenLabsVoiceOption => {
  return (
    ELEVENLABS_VAPI_VOICES.find(
      (v) =>
        v.id === agent.voice_id ||
        v.name.toLowerCase() === agent.voice_id?.toLowerCase() ||
        v.name.toLowerCase() === agent.persona_name?.toLowerCase()
    ) || DEFAULT_ELEVENLABS_VOICE
  );
};

export const formatJobNumber = (num?: string): string => {
  if (!num) return '';
  const clean = num.replace(/^#+/, '');
  return clean ? `#${clean}` : '';
};

export const BeeAgentsTab: React.FC = () => {
  const {
    agents,
    isLoadingAgents,
    hasLoadedAgents,
    availableNumbers,
    sampleJobs,
    plans,
    agentCompanyName,
    agentLimit: storeAgentLimit,
    settings,
    loadAgents,
    loadSettings,
    loadPlans,
    setActiveTab,
    updateSettings,
    createAgent,
    updateAgent,
    deleteAgent,
    triggerTestCallFull,
  } = useBeeStore();

  // Wizard / Editor Panel State
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [activeWizardStep, setActiveWizardStep] = useState<WizardStepId>('basics');
  const [isSavingAgent, setIsSavingAgent] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);

  // Agent Form Fields (Step 1: Basics - only Agent Name, Voice, Language, Tone)
  const [name, setName] = useState('Commercial Care - Fire Doors');
  const [personaName, setPersonaName] = useState(DEFAULT_ELEVENLABS_VOICE.name);
  const [voiceId, setVoiceId] = useState(DEFAULT_ELEVENLABS_VOICE.id);
  const [isActive, setIsActive] = useState(true);

  // Voice Preview State
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const [loadingVoicePreviewKey, setLoadingVoicePreviewKey] = useState<string | null>(null);
  const previewObjectUrlRef = useRef<string | null>(null);
  const previewRequestSeqRef = useRef(0);
  const audioPreviewRef = useRef<HTMLAudioElement | null>(null);

  // Step 2: Conversation flow (merged with What to offer + Script & rules)
  const [selectedJobFields, setSelectedJobFields] = useState<string[]>(
    DEFAULT_JOB_CONTEXT_FIELDS
  );
  const [conversationFlow, setConversationFlow] =
    useState<Required<BeeAgentConversationFlow>>(DEFAULT_CONVERSATION_FLOW);
  const [activeFlowField, setActiveFlowField] =
    useState<FlowFieldKey>('greeting_pitch');
  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  // Dynamic variable selector category & validation states ('job' vs 'customer')
  const [variableCategoryTab, setVariableCategoryTab] = useState<'job' | 'customer'>('job');
  const [sectionErrors, setSectionErrors] = useState<Record<string, string[]>>({});
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const cursorPositionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });

  const updateCursor = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    cursorPositionRef.current = {
      start: e.currentTarget.selectionStart,
      end: e.currentTarget.selectionEnd,
    };
  };

  // Early renewal packages pitched in Section 3 (Warranty Pitch)
  const [selectedPlans, setSelectedPlans] = useState<string[]>([
    '1-Year Warranty Extension ($199/yr or $19/mo)',
    '2-Year Complete Protection ($349/2yr)',
  ]);
  const [discountOffer, setDiscountOffer] = useState('10% early renewal discount');
  const [crossSellOffer, setCrossSellOffer] = useState(
    'Annual tune-up inspection ($89 special)'
  );

  // Script Preview with Referenced Existing Job
  const [previewJobId, setPreviewJobId] = useState<string>('');

  // Step 3: Test & launch
  const [testToNumber, setTestToNumber] = useState('');
  const [testFromNumber, setTestFromNumber] = useState('');
  const [testJobId, setTestJobId] = useState('');
  const [isTriggeringTestCall, setIsTriggeringTestCall] = useState(false);
  const [testCallResponse, setTestCallResponse] =
    useState<BeeTestCallResponse | null>(null);

  // Delete modal state
  const [agentToDelete, setAgentToDelete] = useState<BeeAgentItem | null>(null);
  const [isDeletingAgent, setIsDeletingAgent] = useState(false);

  // Voice Engine (Vapi / API Key) Modal State
  const [isEngineModalOpen, setIsEngineModalOpen] = useState(false);
  const [engineProvider, setEngineProvider] = useState<string>('vapi');
  const [vapiApiKeyInput, setVapiApiKeyInput] = useState<string>('');
  const [isSavingEngine, setIsSavingEngine] = useState(false);
  const [engineSaveFeedback, setEngineSaveFeedback] = useState<string | null>(null);

  // Standalone quick Test Call modal state
  const [isQuickTestOpen, setIsQuickTestOpen] = useState(false);
  const [quickTestAgent, setQuickTestAgent] = useState<BeeAgentItem | null>(null);

  // Agent Limit & Support Booking Modal state
  const [isLimitModalOpen, setIsLimitModalOpen] = useState(false);
  const [bookingTarget, setBookingTarget] = useState<BookingTarget | null>(null);

  // ── Call Flow Builder State (Step 2) ──
  const [agentFlow, setAgentFlow] = useState<AgentFlow>(DEFAULT_AGENT_FLOW);
  const [flowTab, setFlowTab] = useState<'steps' | 'objections'>('steps');
  const [expandedStepId, setExpandedStepId] = useState<string>(DEFAULT_AGENT_FLOW.steps[0]?.id ?? '');
  const [isNewAgentSession, setIsNewAgentSession] = useState(false);
  const [hasShownWelcomeForSession, setHasShownWelcomeForSession] = useState(false);
  const [onboardingMode, setOnboardingMode] = useState<OnboardingMode>('closed');
  const [onboardingStop, setOnboardingStop] = useState<GuideStop>(1);
  const editorDialogContentRef = useRef<HTMLDivElement>(null);
  const guideMeButtonRef = useRef<HTMLButtonElement>(null);
  const [isEditingAgentName, setIsEditingAgentName] = useState(false);
  const agentNameInputRef = useRef<HTMLInputElement>(null);
  const [previewJobTypes, setPreviewJobTypes] = useState<PreviewJobTypeMeta[]>([]);
  const [defaultPreviewRealJobs, setDefaultPreviewRealJobs] = useState<PreviewJob[]>([]);
  const [selectedFlowPreviewJob, setSelectedFlowPreviewJob] = useState<PreviewJob | null>(() =>
    pickDefaultPreviewJob(buildDefaultPreviewGroups([], []))
  );
  const [selectedTestCallPreviewJob, setSelectedTestCallPreviewJob] = useState<PreviewJob | null>(null);
  const [isLoadingPreviewJobs, setIsLoadingPreviewJobs] = useState(false);

  // Load grouped preview jobs (2 newest real jobs per job type) when the editor opens
  useEffect(() => {
    if (!isEditorOpen) return;
    let cancelled = false;
    setIsLoadingPreviewJobs(true);
    beeApi
      .getPreviewJobs()
      .then((res) => {
        if (cancelled) return;
        const types = res.jobTypes || [];
        const jobs = res.jobs || [];
        setPreviewJobTypes(types);
        setDefaultPreviewRealJobs(jobs);
        const groups = buildDefaultPreviewGroups(types, jobs);
        const defaultPick = pickDefaultPreviewJob(groups);
        if (defaultPick) {
          setSelectedFlowPreviewJob(defaultPick);
        }
      })
      .catch(() => {
        if (!cancelled) {
          const mappedFromSampleJobs: PreviewJob[] = (sampleJobs || []).map((j) => ({
            id: j.id,
            jobNumber: j.job_number,
            customerName: j.customer_name || 'Customer',
            jobType: j.job_type || 'General Service',
            jobTypeId: j.job_type || 'General Service',
            address: j.service_address || '',
            serviceDate: j.warranty_end_date || new Date().toISOString(),
            isSample: false,
            customerPhone: j.customer_phone,
          }));
          setDefaultPreviewRealJobs(mappedFromSampleJobs);
          const fallbackGroups = buildDefaultPreviewGroups([], mappedFromSampleJobs);
          setSelectedFlowPreviewJob((prev) => prev ?? pickDefaultPreviewJob(fallbackGroups));
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPreviewJobs(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isEditorOpen]);

  // Per-customer variable values for live preview interpolation
  const previewVarValues = useMemo(() => {
    const resolvedPersona =
      personaName.trim() ||
      ELEVENLABS_VAPI_VOICES.find((v) => v.id === voiceId)?.name ||
      'Ashley';
    const pj = selectedFlowPreviewJob;
    const nameParts = (pj?.customerName || 'Ayesha Malik').trim().split(/\s+/);
    const firstName = nameParts[0] || 'Customer';
    const lastName = nameParts.slice(1).join(' ') || '';
    const formattedServiceDate = pj?.serviceDate
      ? (() => {
          const d = new Date(pj.serviceDate);
          return Number.isNaN(d.getTime())
            ? 'March 4'
            : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
        })()
      : 'March 4';

    return {
      'customer.first_name': firstName,
      'customer.last_name': lastName,
      'customer.email': pj?.customerEmail || 'customer@example.com',
      'customer.phone': pj?.customerPhone || '+1 (555) 234-5678',
      'agent.name': resolvedPersona,
      'company.name': agentCompanyName || 'ServWave',
      'job.number': (pj?.jobNumber || 'SAMPLE-01').replace(/^#+/, ''),
      'job.type': pj?.jobType || 'HVAC Service',
      'job.equipment': pj?.jobType || 'HVAC Service',
      'job.service_address': pj?.address || '14 Garden Road, Austin, TX 78704',
      'job.completed_date': formattedServiceDate,
      'job.assigned_team': pj?.assignedTeam || 'Dave Tech',
      'warranty.plan_name': pj?.warrantyPlanName || 'Basic Parts',
      'warranty.end_date': pj?.warrantyEndDate || 'December 2',
      'warranty.days_left': pj?.warrantyDaysLeft || '14',
      'offer.early_discount': '10%',
      'invoice.date': formattedServiceDate,
      'invoice.total': pj?.invoiceTotal || '$240',
    } as Record<string, string>;
  }, [selectedFlowPreviewJob, personaName, voiceId, agentCompanyName]);

  // Interpolate line with amber highlights
  const interpolateLine = (line: string): Array<{ text: string; isVar: boolean }> => {
    const segments: Array<{ text: string; isVar: boolean }> = [];
    let last = 0;
    const re = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) {
        segments.push({ text: line.slice(last, m.index), isVar: false });
      }
      const tokenKey = m[1] || '';
      const val = previewVarValues[tokenKey] || tokenKey;
      segments.push({ text: val, isVar: true });
      last = m.index + m[0].length;
    }
    if (last < line.length) {
      segments.push({ text: line.slice(last), isVar: false });
    }
    return segments;
  };

  // Auto-open Call flow welcome once per newly created agent
  useEffect(() => {
    if (!isEditorOpen || activeWizardStep !== 'conversation_flow') {
      if (onboardingMode !== 'closed') {
        setOnboardingMode('closed');
      }
      return;
    }
    if (isNewAgentSession && !hasShownWelcomeForSession) {
      setHasShownWelcomeForSession(true);
      setOnboardingMode('welcome');
    }
  }, [isEditorOpen, activeWizardStep, isNewAgentSession, hasShownWelcomeForSession, onboardingMode]);

  const startCallFlowGuide = () => {
    setFlowTab('steps');
    if (agentFlow.steps.length === 0) {
      setExpandedStepId('');
      setOnboardingStop(5);
    } else {
      setExpandedStepId(agentFlow.steps[0]!.id);
      setOnboardingStop(1);
    }
    setOnboardingMode('guide');
  };

  const handleGuideStopChange = (nextStop: GuideStop) => {
    if (nextStop === 5) {
      setExpandedStepId('');
    } else if (agentFlow.steps.length > 0) {
      setExpandedStepId(agentFlow.steps[0]!.id);
    }
    setOnboardingStop(nextStop);
  };

  const handleFinishGuideToStep2 = () => {
    setOnboardingMode('closed');
    if (agentFlow.steps.length >= 2) {
      setExpandedStepId(agentFlow.steps[1]!.id);
    } else if (agentFlow.steps.length === 1) {
      setExpandedStepId(agentFlow.steps[0]!.id);
    }
  };

  const handleFillGoalExample = () => {
    const firstStep = agentFlow.steps[0];
    if (!firstStep || firstStep.goal.trim()) return;
    updateStep(firstStep.id, {
      ...firstStep,
      goal: 'Say who is calling and ask if it is a good time.',
    });
  };

  const handleFillScriptExample = () => {
    const firstStep = agentFlow.steps[0];
    if (!firstStep || firstStep.line.trim()) return;
    updateStep(firstStep.id, {
      ...firstStep,
      line: "Hi {{customer.first_name}}, this is {{agent.name}} from {{company.name}}. I'm calling about your {{job.equipment}}. Do you have a quick minute?",
    });
  };

  const handlePickAnswerOption = (answerText: string) => {
    const firstStep = agentFlow.steps[0];
    if (!firstStep) return;
    if (firstStep.branches.length === 0) {
      updateStep(firstStep.id, {
        ...firstStep,
        branches: [{ id: `b_${Date.now()}`, when: answerText, outcome: { type: 'next' } }],
      });
      return;
    }
    const nextBranches = firstStep.branches.map((b, idx) =>
      idx === 0 ? { ...b, when: answerText } : b
    );
    updateStep(firstStep.id, {
      ...firstStep,
      branches: nextBranches,
    });
  };

  // Flow check issues
  const flowIssues = useMemo(() => validateFlow(agentFlow), [agentFlow]);

  // Mutation helpers for agentFlow
  const updateStep = (id: string, updated: Step) => {
    setAgentFlow((prev) => ({
      ...prev,
      steps: prev.steps.map((s) => (s.id === id ? updated : s)),
    }));
  };
  const deleteStep = (id: string) => {
    setAgentFlow((prev) => ({
      ...prev,
      steps: prev.steps.filter((s) => s.id !== id),
    }));
    setExpandedStepId('');
  };
  const moveStep = (id: string, dir: 'up' | 'down') => {
    setAgentFlow((prev) => {
      const steps = [...prev.steps];
      const idx = steps.findIndex((s) => s.id === id);
      if (dir === 'up' && idx > 0) {
        const temp = steps[idx - 1]!;
        steps[idx - 1] = steps[idx]!;
        steps[idx] = temp;
      }
      if (dir === 'down' && idx < steps.length - 1) {
        const temp = steps[idx + 1]!;
        steps[idx + 1] = steps[idx]!;
        steps[idx] = temp;
      }
      return { ...prev, steps };
    });
  };
  const addStep = () => {
    const newId = `step_${Date.now()}`;
    const newStep: Step = {
      id: newId,
      title: 'New step',
      goal: '',
      line: '',
      mode: 'guide',
      branches: [{ id: `b_${Date.now()}`, when: 'Customer responds', outcome: { type: 'end_call' } }],
    };
    setAgentFlow((prev) => ({
      ...prev,
      steps: [...prev.steps, newStep],
    }));
    setExpandedStepId(newId);
  };
  const updateObjection = (id: string, updated: Objection) => {
    setAgentFlow((prev) => ({
      ...prev,
      objections: prev.objections.map((o) => (o.id === id ? updated : o)),
    }));
  };
  const deleteObjection = (id: string) => {
    setAgentFlow((prev) => ({
      ...prev,
      objections: prev.objections.filter((o) => o.id !== id),
    }));
  };

  useEffect(() => {
    loadAgents();
    loadSettings();
    loadPlans();
  }, [loadAgents, loadSettings, loadPlans]);

  const activeWarrantyPlans = useMemo(
    () => (plans || []).filter((p) => p.is_active),
    [plans]
  );

  useEffect(() => {
    if (settings) {
      const prov = (settings.voice_provider || 'vapi').toLowerCase();
      setEngineProvider(
        prov === 'cascade' || prov === 'speech_to_speech' ? prov : 'vapi'
      );
      if (settings.voice_provider_api_key) {
        setVapiApiKeyInput(settings.voice_provider_api_key);
      }
    }
  }, [settings]);

  useEffect(() => {
    if (sampleJobs.length > 0 && !testJobId && sampleJobs[0]?.id) {
      setTestJobId(sampleJobs[0].id);
      // By default no job is referenced for preview; Bee uses raw variables until user explicitly selects a job
    }
  }, [sampleJobs, testJobId]);

  useEffect(() => {
    if (availableNumbers.length > 0) {
      const def =
        availableNumbers.find((n) => n.source === 'vapi') ||
        availableNumbers.find((n) => n.isDefault) ||
        availableNumbers[0];
      if (def && !testFromNumber) {
        setTestFromNumber(def.phoneNumber || def.friendlyName);
      }
    }
  }, [availableNumbers, testFromNumber]);

  // Display real agents from the database (no mock fallback)
  const displayAgents = useMemo(() => {
    return (agents || []).map((a) => ({
      ...a,
      calls_today: a.calls_today ?? 0,
    }));
  }, [agents]);

  const stopVoicePreview = () => {
    previewRequestSeqRef.current += 1;
    if (audioPreviewRef.current) {
      audioPreviewRef.current.pause();
      audioPreviewRef.current.currentTime = 0;
      audioPreviewRef.current = null;
    }
    if (previewObjectUrlRef.current) {
      URL.revokeObjectURL(previewObjectUrlRef.current);
      previewObjectUrlRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setLoadingVoicePreviewKey(null);
    setPlayingVoiceId(null);
  };

  // Voice Preview Playback (plays real ElevenLabs voice sample; browser speech fallback if audio fails)
  const handlePlayVoicePreview = (
    voice: ElevenLabsVoiceOption,
    opts?: { personaName?: string; previewKey?: string }
  ) => {
    const key = opts?.previewKey ?? voice.id;
    if (playingVoiceId === key || loadingVoicePreviewKey === key) {
      stopVoicePreview();
      return;
    }

    stopVoicePreview();
    const reqSeq = previewRequestSeqRef.current;
    const activePersona = opts?.personaName ?? personaName;
    setLoadingVoicePreviewKey(key);

    playFallbackSpeech(voice, {
      personaName: activePersona,
      previewKey: key,
      reqSeq,
    });
  };

  const playFallbackSpeech = (
    voice: ElevenLabsVoiceOption,
    opts?: { personaName?: string; customText?: string; previewKey?: string; reqSeq?: number }
  ) => {
    const key = opts?.previewKey ?? voice.id;
    const reqSeq = opts?.reqSeq ?? previewRequestSeqRef.current;

    const speakWithBrowser = () => {
      if (reqSeq !== previewRequestSeqRef.current) return;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const speaker = opts?.personaName || voice.name;
        const company = agentCompanyName || 'our company';
        const text =
          opts?.customText ||
          `Hi, this is ${speaker} calling on behalf of ${company}. I am checking in on your recent warranty service.`;
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.pitch = voice.gender === 'Female' ? 1.15 : 0.92;
        utterance.rate = 1.0;
        utterance.onstart = () => {
          if (reqSeq !== previewRequestSeqRef.current) {
            window.speechSynthesis.cancel();
            return;
          }
          setLoadingVoicePreviewKey(null);
          setPlayingVoiceId(key);
        };
        utterance.onend = () => {
          setLoadingVoicePreviewKey(null);
          setPlayingVoiceId(null);
        };
        utterance.onerror = (e) => {
          if (e.error !== 'interrupted' && e.error !== 'canceled') {
            setLoadingVoicePreviewKey(null);
            setPlayingVoiceId(null);
          }
        };
        window.speechSynthesis.speak(utterance);
      } else {
        setLoadingVoicePreviewKey(null);
        setPlayingVoiceId(null);
      }
    };

    if (voice.previewUrl) {
      const audio = new Audio(voice.previewUrl);
      audio.preload = 'auto';
      audioPreviewRef.current = audio;
      audio.onplaying = () => {
        if (reqSeq !== previewRequestSeqRef.current) {
          audio.pause();
          return;
        }
        setLoadingVoicePreviewKey(null);
        setPlayingVoiceId(key);
      };
      audio.onended = () => {
        setLoadingVoicePreviewKey(null);
        setPlayingVoiceId(null);
      };
      audio.onerror = () => speakWithBrowser();
      audio.play().catch(() => speakWithBrowser());
      return;
    }

    speakWithBrowser();
  };

  const maxBeeAgents = storeAgentLimit ?? DEFAULT_BEE_AGENT_LIMIT;

  const openCreateModal = () => {
    if (agents.length >= maxBeeAgents) {
      setIsLimitModalOpen(true);
      return;
    }
    setEditingAgentId(null);
    setEditorError(null);
    setSectionErrors({});
    setName('Warranty Care Specialist');
    setVoiceId(DEFAULT_ELEVENLABS_VOICE.id);
    setPersonaName(DEFAULT_ELEVENLABS_VOICE.name);
    setIsActive(true);
    setSelectedJobFields([...DEFAULT_JOB_CONTEXT_FIELDS]);
    setConversationFlow({ ...DEFAULT_CONVERSATION_FLOW });
    setSelectedPlans([
      '1-Year Warranty Extension ($199/yr or $19/mo)',
      '2-Year Complete Protection ($349/2yr)',
    ]);
    setDiscountOffer('10% early renewal discount');
    setCrossSellOffer('Annual tune-up inspection ($89 special)');
    setActiveWizardStep('basics');
    const newFlow = createNewAgentFlow();
    setAgentFlow(newFlow);
    setFlowTab('steps');
    setExpandedStepId(newFlow.steps[0]?.id ?? '');
    setIsNewAgentSession(true);
    setHasShownWelcomeForSession(false);
    setOnboardingMode('closed');
    setOnboardingStop(1);
    setIsEditingAgentName(false);
    setIsEditorOpen(true);
  };

  const openEditModal = (agent: BeeAgentItem) => {
    setEditingAgentId(agent.id);
    setEditorError(null);
    setSectionErrors({});
    setName(agent.name || '');
    const matchedVoice = ELEVENLABS_VAPI_VOICES.find(
      (v) =>
        v.id === agent.voice_id ||
        v.name.toLowerCase() === (agent.persona_name || '').toLowerCase()
    );
    const resolvedVoice = matchedVoice || DEFAULT_ELEVENLABS_VOICE;
    setVoiceId(resolvedVoice.id);
    setPersonaName(agent.persona_name?.trim() || resolvedVoice.name);
    setIsActive(agent.is_active ?? true);
    setSelectedJobFields(
      Array.isArray(agent.job_context_fields) && agent.job_context_fields.length > 0
        ? agent.job_context_fields
        : [...DEFAULT_JOB_CONTEXT_FIELDS]
    );
    setConversationFlow({
      ...DEFAULT_CONVERSATION_FLOW,
      ...(agent.conversation_flow || {}),
    });
    if (agent.flow && agent.flow.steps && agent.flow.steps.length > 0) {
      setAgentFlow(JSON.parse(JSON.stringify(agent.flow)));
      setExpandedStepId(agent.flow.steps[0]?.id ?? '');
    } else {
      setAgentFlow(JSON.parse(JSON.stringify(DEFAULT_AGENT_FLOW)));
      setExpandedStepId(DEFAULT_AGENT_FLOW.steps[0]?.id ?? '');
    }
    setFlowTab('steps');
    setActiveWizardStep('basics');
    setIsNewAgentSession(false);
    setHasShownWelcomeForSession(true);
    setOnboardingMode('closed');
    setOnboardingStop(1);
    setIsEditingAgentName(false);
    setIsEditorOpen(true);
  };

  const handleDuplicate = async (agent: BeeAgentItem) => {
    if (agents.length >= maxBeeAgents) {
      setIsLimitModalOpen(true);
      return;
    }
    try {
      const payload: Partial<BeeAgentItem> = {
        name: `${agent.name} (Copy)`,
        persona_name: agent.persona_name || 'Rachel',
        voice_id: agent.voice_id || DEFAULT_ELEVENLABS_VOICE.id,
        language: 'English',
        languages: ['English'],
        tone: DEFAULT_BEE_TONE,
        is_active: false,
        version: '0',
        job_context_fields: agent.job_context_fields || DEFAULT_JOB_CONTEXT_FIELDS,
        conversation_flow: agent.conversation_flow || DEFAULT_CONVERSATION_FLOW,
      };
      await createAgent(payload);
    } catch {
      // handled in store
    }
  };

  const openQuickTestCall = (agent: BeeAgentItem) => {
    setQuickTestAgent(agent);
    setTestCallResponse(null);
    if (availableNumbers.length > 0) {
      const matched =
        availableNumbers.find((n) => n.phoneNumber === agent.default_from_number) ||
        availableNumbers[0];
      if (matched) setTestFromNumber(matched.phoneNumber);
    }
    setIsQuickTestOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!agentToDelete) return;
    try {
      setIsDeletingAgent(true);
      await deleteAgent(agentToDelete.id);
      setAgentToDelete(null);
    } catch {
      // handled in store
    } finally {
      setIsDeletingAgent(false);
    }
  };

  const validateActiveSection = (): boolean => {
    const text = conversationFlow[activeFlowField] || '';
    const result = validateScriptVariables(text);
    if (!result.isValid) {
      setSectionErrors((prev) => ({
        ...prev,
        [activeFlowField]: result.errors,
      }));
      toast.error(`Invalid dynamic variable in ${FLOW_SECTION_LABELS[activeFlowField]}: ${result.errors[0]}`);
      textareaRef.current?.focus();
      return false;
    }
    setSectionErrors((prev) => ({
      ...prev,
      [activeFlowField]: [],
    }));
    return true;
  };

  const validateAllSections = (): boolean => {
    const flowIssues = validateFlow(agentFlow);
    const flowErrors = flowIssues.filter((i) => i.level === 'error');
    const firstErr = flowErrors[0];
    if (firstErr) {
      const msg = `${firstErr.where ? `${firstErr.where}: ` : ''}${firstErr.message}`;
      toast.error(msg);
      setEditorError(msg);
      return false;
    }
    return true;
  };

  const handleSwitchFlowSection = (targetKey: FlowFieldKey) => {
    if (targetKey === activeFlowField) return;
    if (!validateActiveSection()) return;
    setActiveFlowField(targetKey);
    setTimeout(() => textareaRef.current?.focus(), 50);
  };

  const handleSwitchWizardStep = (targetStep: WizardStepId) => {
    if (targetStep === activeWizardStep) return;
    if (activeWizardStep === 'conversation_flow') {
      if (!validateAllSections()) return;
    }
    setActiveWizardStep(targetStep);
  };

  const handleContinueStep = () => {
    if (activeWizardStep === 'basics') {
      if (!name.trim()) {
        setEditorError('Please enter an Agent Name.');
        return;
      }
      setEditorError(null);
      setActiveWizardStep('conversation_flow');
      return;
    }
    if (activeWizardStep === 'conversation_flow') {
      if (!validateAllSections()) return;
      setActiveWizardStep('launch');
      return;
    }
  };

  const handleSaveAgent = async (forcedActive?: boolean, e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!name.trim()) {
      setEditorError('Please enter an Agent Name.');
      setActiveWizardStep('basics');
      return;
    }

    // Validate all 6 sections
    if (!validateAllSections()) {
      return;
    }

    try {
      setIsSavingAgent(true);
      setEditorError(null);
      const selectedVoiceObj =
        ELEVENLABS_VAPI_VOICES.find((v) => v.id === voiceId) || DEFAULT_ELEVENLABS_VOICE;

      // Automatically aggregate all used job context fields across all sections
      const usedContextFields = getUsedJobContextKeys(conversationFlow);
      const finalJobFields = Array.from(new Set([...selectedJobFields, ...usedContextFields]));

      const targetIsActive = forcedActive !== undefined ? forcedActive : isActive;

      // Derive backward-compatible conversation_flow fields from agentFlow
      const greetingStep = agentFlow.steps.find((s) => s.id === 'step-1' || s.title.toLowerCase().includes('open') || s.title.toLowerCase().includes('greet'));
      const checkinStep = agentFlow.steps.find((s) => s.id === 'step-2' || s.title.toLowerCase().includes('check'));
      const warrantyStep = agentFlow.steps.find((s) => s.id === 'step-3' || s.title.toLowerCase().includes('warrant'));
      const newWorkStep = agentFlow.steps.find((s) => s.id === 'step-4' || s.title.toLowerCase().includes('new work'));

      const derivedConversationFlow: BeeAgentConversationFlow = {
        greeting_pitch: greetingStep ? greetingStep.line : conversationFlow.greeting_pitch,
        checkin_flow: checkinStep ? checkinStep.line : conversationFlow.checkin_flow,
        warranty_offer_pitch: warrantyStep ? warrantyStep.line : conversationFlow.warranty_offer_pitch,
        new_work_pitch: newWorkStep ? newWorkStep.line : conversationFlow.new_work_pitch,
        objection_handling: agentFlow.objections.map((o) => `If customer: ${o.examples.join(', ')} -> Respond: ${o.reply}`).join('\n') || conversationFlow.objection_handling,
        custom_instructions: conversationFlow.custom_instructions,
      };

      const resolvedPersonaName = personaName.trim() || selectedVoiceObj.name;
      const syncedFlow: AgentFlow = {
        ...agentFlow,
        persona: {
          ...agentFlow.persona,
          agentName: resolvedPersonaName,
        },
      };

      const payload: Partial<BeeAgentItem> = {
        name: name.trim(),
        persona_name: resolvedPersonaName,
        voice_id: voiceId,
        language: 'English',
        languages: ['English'],
        tone: DEFAULT_BEE_TONE,
        voice_engine: engineProvider || 'vapi',
        is_active: targetIsActive,
        job_context_fields: finalJobFields,
        flow: syncedFlow,
        conversation_flow: derivedConversationFlow,
        warranty_offer_pitch: derivedConversationFlow.warranty_offer_pitch,
        new_work_pitch: derivedConversationFlow.new_work_pitch,
      };

      if (editingAgentId) {
        await updateAgent(editingAgentId, payload);
      } else {
        await createAgent(payload);
      }
      setIsEditorOpen(false);
      toast.success(targetIsActive ? 'Agent deployed successfully' : 'Agent saved as draft');
    } catch (err: any) {
      if (err?.response?.data?.code === 'BEE_AGENT_LIMIT_EXCEEDED') {
        setIsEditorOpen(false);
        setIsLimitModalOpen(true);
        return;
      }
      setEditorError(
        err.response?.data?.error || err.message || 'Failed to save agent'
      );
    } finally {
      setIsSavingAgent(false);
    }
  };

  const handleTriggerTestCall = async (targetPhone: string, fromPhone: string, agentId?: string) => {
    if (!targetPhone.trim()) return;
    try {
      setIsTriggeringTestCall(true);
      setTestCallResponse(null);
      const matchedNum = availableNumbers.find(
        (n) => n.phoneNumber === fromPhone || n.e164 === fromPhone || n.id === fromPhone
      );
      // Explicitly include latest conversationFlow and selectedJobFields
      const res = await triggerTestCallFull({
        toNumber: targetPhone.trim(),
        phoneNumber: targetPhone.trim(),
        fromNumber: fromPhone.trim() || undefined,
        phoneNumberId: matchedNum?.vapiPhoneNumberId || matchedNum?.id || undefined,
        agentId: agentId || editingAgentId || undefined,
        jobId: testJobId || undefined,
        flow: agentFlow,
        conversationFlow,
        selectedJobContextFields: selectedJobFields,
      });
      setTestCallResponse(res);
    } catch (err: any) {
      setTestCallResponse({
        ok: false,
        error: err.message || 'Failed to trigger test call.',
      });
    } finally {
      setIsTriggeringTestCall(false);
    }
  };

  const insertVariableIntoFlow = (token: string) => {
    const currentText = conversationFlow[activeFlowField] || '';
    const textarea = textareaRef.current;
    let start = cursorPositionRef.current.start;
    let end = cursorPositionRef.current.end;

    if (textarea && document.activeElement === textarea) {
      start = textarea.selectionStart;
      end = textarea.selectionEnd;
    }

    if (start > currentText.length) start = currentText.length;
    if (end > currentText.length) end = currentText.length;

    const before = currentText.slice(0, start);
    const after = currentText.slice(end);

    const prefix = before.length > 0 && !before.endsWith(' ') && !before.endsWith('\n') ? ' ' : '';
    const suffix = after.length > 0 && !after.startsWith(' ') && !after.startsWith('\n') ? ' ' : '';

    const insertion = `${prefix}${token}${suffix}`;
    const newText = before + insertion + after;
    const newCursorPos = start + insertion.length;

    setConversationFlow((prev) => ({
      ...prev,
      [activeFlowField]: newText,
    }));

    cursorPositionRef.current = { start: newCursorPos, end: newCursorPos };
    if (textarea) {
      setTimeout(() => {
        textarea.focus();
        textarea.setSelectionRange(newCursorPos, newCursorPos);
      }, 0);
    }

    // Live validate updated text
    const valResult = validateScriptVariables(newText);
    setSectionErrors((prev) => ({
      ...prev,
      [activeFlowField]: valResult.errors,
    }));

    setCopiedToken(token);
    setTimeout(() => setCopiedToken(null), 1400);
  };

  const toggleJobContextField = (key: string) => {
    setSelectedJobFields((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const [activePreviewJob, setActivePreviewJob] = useState<BeeSampleJobContext | null>(null);

  // Referenced Job calculation for live conversation script preview
  const selectedPreviewJob = useMemo(() => {
    if (activePreviewJob && activePreviewJob.id === previewJobId) return activePreviewJob;
    if (previewJobId && sampleJobs.length) {
      const found = sampleJobs.find((j) => j.id === previewJobId);
      if (found) return found;
    }
    return null;
  }, [activePreviewJob, sampleJobs, previewJobId]);

  const compiledScriptPreview = useMemo(() => {
    if (!selectedPreviewJob) {
      // Default: no job referenced yet, display raw script with variables
      return {
        greeting: conversationFlow.greeting_pitch || '',
        checkin: conversationFlow.checkin_flow || '',
        warranty: conversationFlow.warranty_offer_pitch || '',
        newWork: conversationFlow.new_work_pitch || '',
        objections: conversationFlow.objection_handling || '',
        custom: conversationFlow.custom_instructions || '',
      };
    }
    const j = selectedPreviewJob;
    const rawVars = (j.job_context_variables || {}) as Record<string, string>;

    const formatVar = (key: string, fallback: string) => {
      const isFieldEnabled =
        selectedJobFields.includes(key) ||
        isVariableUsedInText(Object.values(conversationFlow).join(' '), key);
      if (!isFieldEnabled) return `[${key} not enabled]`;
      return rawVars[key] || fallback;
    };

    const vars: Record<string, string> = {
      customer_name: j.customer_name || 'Customer',
      phone: formatPhone(j.customer_phone) || '(555) 000-0000',
      customer_phone: formatPhone(j.customer_phone) || '(555) 000-0000',
      company_name: agentCompanyName || 'ServWave',
      agent_persona: ELEVENLABS_VAPI_VOICES.find((v) => v.id === voiceId)?.name || 'Rachel',
      agent_tone: DEFAULT_BEE_TONE,
      agent_language: 'English',
      job_number: formatJobNumber(j.job_number) || 'JOB-1001',
      job_type: j.job_type || 'General Service',
      service_request: j.service_request || j.job_type || 'Warranty service inspection',
      service_address: j.service_address || '123 Main Street',
      warranty_end_date: j.warranty_end_date
        ? new Date(j.warranty_end_date).toLocaleDateString([], {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })
        : 'within 30 days',
      assigned_team: formatVar('assigned_team', 'Dave Tech (Senior Technician)'),
      job_notes: formatVar('job_notes', 'All equipment tested and verified operating correctly.'),
      invoice_sent: formatVar('invoice_sent', 'Invoice #INV-2041 sent on completion, paid in full ($480).'),
      line_items: formatVar('line_items', '1x Standard Unit, 2x Hardware Assemblies'),
      total_costs: formatVar('total_costs', '$480.00 total'),
      internal_costs: formatVar('internal_costs', '[Confidential Internal Costs]'),
      visits: formatVar('visits', '1 completed visit on record'),
      communication_history: formatVar('communication_history', 'Completion confirmation SMS delivered'),
      renewal_plans: selectedPlans.join(', '),
      renewal_discount: discountOffer,
    };

    const renderText = (template: string) => {
      return (template || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => {
        return vars[k] !== undefined ? vars[k] : `{{${k}}}`;
      });
    };

    return {
      greeting: renderText(conversationFlow.greeting_pitch),
      checkin: renderText(conversationFlow.checkin_flow),
      warranty: renderText(conversationFlow.warranty_offer_pitch),
      newWork: renderText(conversationFlow.new_work_pitch),
      objections: renderText(conversationFlow.objection_handling),
      rules: renderText(conversationFlow.custom_instructions),
    };
  }, [
    selectedPreviewJob,
    selectedJobFields,
    agentCompanyName,
    voiceId,
    conversationFlow,
    selectedPlans,
    discountOffer,
  ]);

  const handleSaveEngineConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setIsSavingEngine(true);
      setEngineSaveFeedback(null);
      await updateSettings({
        voice_provider: engineProvider,
        ...(vapiApiKeyInput.trim()
          ? { voice_provider_api_key: vapiApiKeyInput.trim() }
          : {}),
      });
      await loadAgents();
      setEngineSaveFeedback(
        'Voice Calling Engine configuration saved and phone lines synchronized!'
      );
    } catch (err: any) {
      setEngineSaveFeedback(
        err.message || 'Failed to update Voice Engine configuration.'
      );
    } finally {
      setIsSavingEngine(false);
    }
  };

  const selectedVoice: ElevenLabsVoiceOption =
    ELEVENLABS_VAPI_VOICES.find((v) => v.id === voiceId) || DEFAULT_ELEVENLABS_VOICE;

  const currentSectionText = conversationFlow[activeFlowField] || '';
  const displayedVariables =
    variableCategoryTab === 'job' ? JOB_DYNAMIC_VARIABLES : CUSTOMER_DYNAMIC_VARIABLES;

  return (
    <div className="space-y-6 text-slate-900 font-sans">
      {/* Top Header */}
      <div className="flex items-center justify-between">
        <Heading level={1} scale="xl" className="font-bold text-slate-900 tracking-tight">
          Agents
        </Heading>

        <div className="flex items-center gap-3">
          <Button
            type="button"
            onClick={openCreateModal}
            className="h-9 bg-[#0c192c] hover:bg-slate-800 text-white font-semibold text-xs px-4 rounded-lg flex items-center gap-1.5 shadow-sm transition-all"
          >
            <Plus className="h-3.5 w-3.5" />
            Deploy new agent
          </Button>
        </div>
      </div>

      {/* Agents Cards Grid / Loading Skeleton / Empty State */}
      {(!hasLoadedAgents || isLoadingAgents) && displayAgents.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5" aria-busy="true" aria-label="Loading agents">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs flex flex-col justify-between animate-pulse"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="h-5 w-40 rounded bg-slate-200" />
                  <div className="h-5 w-14 rounded-full bg-slate-200" />
                </div>
                <div className="mt-2 h-3.5 w-28 rounded bg-slate-100" />
                <div className="my-4 flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/80 p-3.5">
                  <div className="space-y-1.5">
                    <div className="h-7 w-8 rounded bg-slate-200" />
                    <div className="h-3 w-16 rounded bg-slate-100" />
                  </div>
                  <div className="h-9 w-24 rounded-lg bg-slate-200" />
                </div>
              </div>
              <div className="grid grid-cols-4 gap-2 pt-2 border-t border-slate-100">
                <div className="h-7 rounded-lg bg-slate-100" />
                <div className="h-7 rounded-lg bg-slate-100" />
                <div className="h-7 rounded-lg bg-slate-100" />
                <div className="h-7 rounded-lg bg-slate-100" />
              </div>
            </div>
          ))}
        </div>
      ) : displayAgents.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-semibold text-slate-900">No agents deployed yet</p>
          <p className="mt-1 text-xs text-slate-500">
            Deploy your first Warranty Agent to start calling customers.
          </p>
          <Button
            type="button"
            onClick={openCreateModal}
            className="mt-4 h-9 bg-[#0c192c] hover:bg-slate-800 text-white font-semibold text-xs px-4 rounded-lg inline-flex items-center gap-1.5 shadow-sm"
          >
            <Plus className="h-3.5 w-3.5" />
            Deploy new agent
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {displayAgents.map((agent) => {
          const isRunning = Boolean(agent.is_active);
          const agentVoice = resolveVoiceForAgent(agent);
          const isVoicePlaying = playingVoiceId === agent.id;
          const isVoiceLoading = loadingVoicePreviewKey === agent.id;

          return (
            <div
              key={agent.id}
              className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs flex flex-col justify-between hover:border-slate-300 transition-all"
            >
              <div>
                {/* Title and Status Badge */}
                <div className="flex items-start justify-between gap-3">
                  <h3
                    className="font-bold text-base text-slate-900 break-words whitespace-normal leading-snug flex-1"
                    title={agent.name}
                  >
                    {agent.name}
                  </h3>

                  <Badge
                    tone={isRunning ? 'success' : 'neutral'}
                    variant="outline"
                    className={cn(
                      'rounded-full px-3 py-0.5 text-xs font-semibold shrink-0 select-none border',
                      isRunning
                        ? 'bg-success-surface text-success-text border-success-border'
                        : 'bg-neutral-surface text-neutral-text border-neutral-border'
                    )}
                  >
                    {isRunning ? 'Live' : 'Draft'}
                  </Badge>
                </div>

                {/* Subtitle Line (Version removed) */}
                <p className="text-xs text-slate-500 font-normal mt-1 truncate">
                  {agent.persona_name || agentVoice.name} · {agent.language || 'English'}
                </p>

                {/* Redesigned Metrics & One-click Voice Preview (Lead rate & Version removed) */}
                <div className="flex items-center justify-between my-4 p-3.5 rounded-xl bg-slate-50/80 border border-slate-100">
                  <div>
                    <div className="text-2xl font-bold text-slate-900 leading-tight">
                      {agent.calls_today ?? 0}
                    </div>
                    <div className="text-xs text-slate-500 font-normal mt-0.5">
                      calls today
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      handlePlayVoicePreview(agentVoice, {
                        personaName: agent.persona_name,
                        previewKey: agent.id,
                      })
                    }
                    className={cn(
                      'h-9 px-3 flex items-center gap-1.5 rounded-lg border text-xs font-semibold transition-all shadow-2xs',
                      isVoicePlaying
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800 animate-pulse'
                        : 'border-slate-200 bg-white hover:bg-slate-100/80 text-slate-700'
                    )}
                    title={
                      isVoicePlaying
                        ? `Stop ${agentVoice.name} voice preview`
                        : `Listen to ${agentVoice.name}'s voice (${agentVoice.gender} · ${agentVoice.accent})`
                    }
                  >
                    {isVoiceLoading ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>Loading</span>
                      </>
                    ) : isVoicePlaying ? (
                      <>
                        <VolumeX className="h-3.5 w-3.5 text-emerald-700" />
                        <span>Stop voice</span>
                      </>
                    ) : (
                      <>
                        <Volume2 className="h-3.5 w-3.5 text-slate-600" />
                        <span>Play voice</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Action Buttons Row: Edit, Duplicate, Test call, Delete */}
              <div className="grid grid-cols-4 gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => openEditModal(agent)}
                  className="w-full py-1.5 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs text-center transition-colors"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => handleDuplicate(agent)}
                  className="w-full py-1.5 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs text-center transition-colors"
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  onClick={() => openQuickTestCall(agent)}
                  className="w-full py-1.5 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs text-center transition-colors"
                >
                  Test call
                </button>
                <button
                  type="button"
                  onClick={() => setAgentToDelete(agent)}
                  className="w-full py-1.5 px-2 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 font-semibold text-xs text-center transition-colors flex items-center justify-center gap-1"
                  title="Delete from ServWave and Vapi"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete
                </button>
              </div>
            </div>
          );
        })}
        </div>
      )}

      {/* Deploy new agent / Edit agent Modal */}
      <Dialog open={isEditorOpen} onOpenChange={setIsEditorOpen}>
        <DialogContent
          ref={editorDialogContentRef}
          onEscapeKeyDown={(e) => {
            if (onboardingMode !== 'closed') {
              e.preventDefault();
              return;
            }
            if (isEditingAgentName) {
              e.preventDefault();
              setIsEditingAgentName(false);
            }
          }}
          onInteractOutside={(e) => {
            if (onboardingMode !== 'closed') {
              e.preventDefault();
            }
          }}
          className={cn(
            'max-w-[1360px] w-full max-h-[94vh] flex flex-col p-0 overflow-hidden bg-white sm:rounded-[20px] border shadow-2xl',
            onboardingMode !== 'closed' ? 'border-transparent' : 'border-[#E2E8F0]'
          )}
        >
          {/* Modal Header */}
          <div className="shrink-0 px-6 pt-6 pb-0 bg-white flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3 pr-8">
              {isEditingAgentName ? (
                <input
                  ref={agentNameInputRef}
                  type="text"
                  aria-label="Agent Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => setIsEditingAgentName(false)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === 'Escape') {
                      e.preventDefault();
                      setIsEditingAgentName(false);
                    }
                  }}
                  placeholder="New agent"
                  autoFocus
                  className="text-[24px] font-extrabold text-[#0F172A] tracking-[-0.01em] bg-slate-50/60 border border-slate-300 rounded-lg px-2 py-0.5 -ml-2 outline-none transition-colors w-full max-w-[480px]"
                />
              ) : (
                <div className="flex items-center gap-2 min-w-0 max-w-[520px]">
                  <h2 className="m-0 text-[24px] font-extrabold text-[#0F172A] tracking-[-0.01em] truncate">
                    {name.trim() || 'New agent'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setIsEditingAgentName(true);
                      setTimeout(() => agentNameInputRef.current?.focus(), 0);
                    }}
                    aria-label="Edit agent name"
                    title="Edit agent name"
                    className="w-7 h-7 rounded-lg text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 inline-flex items-center justify-center transition-colors shrink-0"
                  >
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              )}

              <Badge
                tone={isActive ? 'success' : 'neutral'}
                variant="outline"
                className={cn(
                  'rounded-full px-3 py-1 text-xs font-semibold shrink-0 select-none border inline-flex items-center gap-1.5',
                  isActive
                    ? 'bg-success-surface text-success-text border-success-border'
                    : 'bg-neutral-surface text-neutral-text border-neutral-border'
                )}
              >
                <span
                  className={cn(
                    'w-2 h-2 rounded-full',
                    isActive ? 'bg-[#10B981] animate-pulse' : 'bg-[#94A3B8]'
                  )}
                />
                <span>{isActive ? 'Live' : 'Draft'}</span>
              </Badge>
            </div>

            {/* Stepper Nav */}
            <nav aria-label="Setup steps" className="flex items-center gap-7 flex-wrap border-b border-[#E2E8F0]">
              {WIZARD_STEPS.map((step) => {
                const isCurrent = activeWizardStep === step.id;
                const isPast =
                  (activeWizardStep === 'conversation_flow' && step.id === 'basics') ||
                  (activeWizardStep === 'launch' && (step.id === 'basics' || step.id === 'conversation_flow'));

                return (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => handleSwitchWizardStep(step.id)}
                    className={cn(
                      'flex items-center gap-2 transition-all',
                      isCurrent
                        ? 'pb-3 text-[14px] font-bold text-[#0F172A] border-b-2 border-[#0F172A]'
                        : 'pb-3.5 text-[14px] font-semibold text-[#475569] border-b-2 border-transparent hover:text-[#0F172A]'
                    )}
                  >
                    {isPast ? (
                      <span className="w-[22px] h-[22px] rounded-full bg-[#DCFCE7] text-[#166534] inline-flex items-center justify-center">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M20 6 9 17l-5-5" />
                        </svg>
                      </span>
                    ) : (
                      <span
                        className={cn(
                          'w-[22px] h-[22px] rounded-full inline-flex items-center justify-center text-[12px] font-bold box-border',
                          isCurrent
                            ? 'bg-[#0F172A] text-white'
                            : 'border border-[#CBD5E1] text-[#475569]'
                        )}
                      >
                        {step.number}
                      </span>
                    )}
                    <span>{step.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Modal Body (Scrollable) */}
          <div className="flex-1 overflow-y-auto px-6 py-5">
            {editorError && (
              <div className="mb-5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{editorError}</span>
              </div>
            )}

          {/* Step 1: Basics (Only Agent Name, Voice, Language, Tone) */}
          {activeWizardStep === 'basics' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6">
                {/* Persona Name */}
                <div>
                  <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                    Persona Name
                  </Label>
                  <Input
                    value={personaName}
                    onChange={(e) => setPersonaName(e.target.value)}
                    placeholder="e.g. Ashley, Monique"
                    className="h-10 text-xs rounded-lg border-slate-200"
                  />
                </div>

                {/* Voice Selection */}
                <div>
                  <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                    Voice
                  </Label>
                  <div className="flex items-center gap-2">
                    <Select
                      value={voiceId}
                      onValueChange={(nextId) => {
                        const prevVoiceName = ELEVENLABS_VAPI_VOICES.find((v) => v.id === voiceId)?.name;
                        const nextVoice = ELEVENLABS_VAPI_VOICES.find((v) => v.id === nextId);
                        setVoiceId(nextId);
                        if (
                          nextVoice &&
                          (!personaName.trim() ||
                            (prevVoiceName && personaName.trim().toLowerCase() === prevVoiceName.toLowerCase()))
                        ) {
                          setPersonaName(nextVoice.name);
                        }
                      }}
                    >
                      <SelectTrigger className="h-10 text-xs rounded-lg border-slate-200 flex-1">
                        <SelectValue placeholder="Select voice" />
                      </SelectTrigger>
                      <SelectContent className="z-[160] max-h-72">
                        {ELEVENLABS_VAPI_VOICES.map((v) => (
                          <SelectItem key={v.id} value={v.id} className="text-xs">
                            <span className="font-semibold text-slate-900">{v.name}</span>
                            <span className="text-slate-500 ml-1.5">({v.gender} · {v.accent})</span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <button
                      type="button"
                      onClick={() =>
                        handlePlayVoicePreview(selectedVoice, {
                          personaName,
                          previewKey: 'modal',
                        })
                      }
                      className={cn(
                        'h-10 px-3 flex items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold transition-all shrink-0',
                        playingVoiceId === 'modal'
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 animate-pulse'
                          : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                      )}
                      title={playingVoiceId === 'modal' ? 'Stop voice sample' : 'Play tone-aware voice sample'}
                    >
                      {loadingVoicePreviewKey === 'modal' ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>Loading...</span>
                        </>
                      ) : playingVoiceId === 'modal' ? (
                        <>
                          <Square className="h-3 w-3 fill-current" />
                          <span>Stop</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3 w-3 fill-current" />
                          <span>Preview</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Language Selection (English only) */}
                <div>
                  <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                    Language
                  </Label>
                  <Select value="English" onValueChange={() => {}}>
                    <SelectTrigger className="h-10 text-xs rounded-lg border-slate-200 w-full bg-slate-50/50">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="z-[160]">
                      <SelectItem value="English" className="text-xs">
                        English (United States)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          )}

          {/* Step 2: Call Flow Builder */}
          {activeWizardStep === 'conversation_flow' && (
            <div className="flex flex-col lg:flex-row gap-0 -mx-6 -my-5 min-h-[620px] bg-white">
              {/* Left Panel: Call Steps / Objections */}
              <div className="flex-[999_1_620px] min-w-0 p-6 lg:p-8 lg:pb-10 overflow-y-auto border-r border-[#E2E8F0] flex flex-col gap-5">
                {/* Tab Bar: Call steps, Objections + Guide me */}
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div role="tablist" aria-label="Flow sections" className="flex items-center gap-1.5 p-1 bg-[#F1F5F9] rounded-[12px] w-fit">
                    {([
                      { id: 'steps', label: 'Call steps', count: agentFlow.steps.length },
                      { id: 'objections', label: 'Objections', count: agentFlow.objections.length },
                    ] as const).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={flowTab === tab.id}
                        onClick={() => setFlowTab(tab.id)}
                        className={cn(
                          'h-[38px] px-3.5 rounded-[9px] text-[14px] font-bold inline-flex items-center gap-2 transition-all border-none',
                          flowTab === tab.id
                            ? 'bg-white text-[#0F172A] shadow-xs'
                            : 'bg-transparent text-[#475569] hover:text-[#0F172A]'
                        )}
                      >
                        <span>{tab.label}</span>
                        <span
                          className={cn(
                            'text-[12px] rounded-full px-2 py-0.5 font-bold',
                            flowTab === tab.id
                              ? 'bg-[#0F172A] text-white'
                              : 'bg-[#E2E8F0] text-[#334155]'
                          )}
                        >
                          {tab.count}
                        </span>
                      </button>
                    ))}
                  </div>

                  <button
                    ref={guideMeButtonRef}
                    type="button"
                    onClick={startCallFlowGuide}
                    className="h-[38px] px-3.5 rounded-[10px] border border-[#E2E8F0] bg-white hover:bg-slate-50 text-[#0F172A] text-[13px] font-bold inline-flex items-center gap-1.5 transition-colors shadow-2xs"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[#475569]" aria-hidden="true" />
                    <span>Guide me</span>
                  </button>
                </div>

                {/* Call Steps Tab */}
                {flowTab === 'steps' && (
                  <div className="flex flex-col gap-5">
                    <p className="m-0 text-[14px] text-[#475569] leading-relaxed">
                      Click a step to customize what Bee says and how she handles each response.
                    </p>

                    {/* Step list with vertical rail */}
                    <div className="relative pl-1" data-tour="step-list">
                      {/* Rail connector */}
                      <div className="absolute left-[15px] top-4 bottom-8 w-[2px] bg-[#E2E8F0] z-0" />

                      <div className="space-y-4 relative z-10">
                        {agentFlow.steps.map((step, idx) => (
                          <div key={step.id} className="flex items-start gap-3.5">
                            {/* Rail circle node */}
                            <div
                              className={cn(
                                'w-8 h-8 rounded-full flex items-center justify-center text-[13px] font-extrabold shrink-0 mt-3.5 box-border transition-all',
                                expandedStepId === step.id
                                  ? 'bg-[#0F172A] text-white shadow-xs'
                                  : 'bg-white text-[#0F172A] border-[1.5px] border-[#CBD5E1]'
                              )}
                            >
                              {idx + 1}
                            </div>

                            {/* Step Card */}
                            <div className="flex-1 min-w-0">
                              <BeeFlowStepCard
                                step={step}
                                index={idx}
                                isExpanded={expandedStepId === step.id}
                                allSteps={agentFlow.steps}
                                objections={agentFlow.objections}
                                onToggle={() =>
                                  setExpandedStepId(expandedStepId === step.id ? '' : step.id)
                                }
                                onUpdate={(updated) => updateStep(step.id, updated)}
                                onDelete={() => deleteStep(step.id)}
                                onMoveUp={() => moveStep(step.id, 'up')}
                                onMoveDown={() => moveStep(step.id, 'down')}
                                canMoveUp={idx > 0}
                                canMoveDown={idx < agentFlow.steps.length - 1}
                                availablePlans={activeWarrantyPlans}
                                onManagePlans={() => {
                                  setIsEditorOpen(false);
                                  setActiveTab('plans');
                                }}
                              />
                            </div>
                          </div>
                        ))}

                        {/* Add Step Action Row */}
                        <div className="flex items-center gap-3.5 pt-1" data-tour="add-step-row">
                          <div className="w-7 h-7 rounded-full border-2 border-dashed border-[#94A3B8] shrink-0" />
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <button
                              type="button"
                              onClick={addStep}
                              className="h-[38px] px-3.5 rounded-[10px] border border-dashed border-[#94A3B8] hover:border-[#0F172A] bg-white text-[13px] font-bold text-[#0F172A] inline-flex items-center gap-1.5 transition-colors shadow-2xs"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              <span>Add step</span>
                            </button>
                            <span className="text-[13px] text-[#475569]">
                              or start from a template:
                              {[
                                {
                                  name: 'Warranty offer',
                                  title: 'Warranty offer',
                                  goal: 'Explain that coverage is ending and offer the renewal plans.',
                                  line: 'Your parts and labor coverage on the {{job.equipment}} ends on {{warranty.end_date}}. If you renew before then, you get {{offer.early_discount}} off. Can I walk you through the options?',
                                  attachPlans: true,
                                },
                                {
                                  name: 'Renewal',
                                  title: 'Warranty offer',
                                  goal: 'Explain that coverage is ending and offer renewal.',
                                  line: 'Your parts and labor coverage on the {{job.equipment}} ends on {{warranty.end_date}}. If you renew before then, you get {{offer.early_discount}} off. Can I walk you through the options?',
                                },
                                {
                                  name: 'Win-back',
                                  title: 'Win-back',
                                  goal: 'Re-engage a customer who recently passed on coverage.',
                                  line: 'Hi {{customer.first_name}}, following up on your {{job.equipment}} service at {{job.service_address}} — we can still lock in your {{offer.early_discount}} renewal incentive until {{warranty.end_date}}.',
                                },
                                {
                                  name: 'Maintenance reminder',
                                  title: 'Maintenance reminder',
                                  goal: 'Schedule an annual equipment tune-up.',
                                  line: 'It has been a year since our last visit on {{job.completed_date}}. Your {{job.equipment}} is due for its seasonal maintenance inspection. Would you like to schedule that now?',
                                },
                              ].map((t) => (
                                <button
                                  key={t.name}
                                  type="button"
                                  onClick={() => {
                                    const newId = `step_${Date.now()}`;
                                    const newStep: Step = {
                                      id: newId,
                                      title: t.title,
                                      goal: t.goal,
                                      line: t.line,
                                      mode: 'guide',
                                      ...(t.attachPlans
                                        ? {
                                            attachPlans: true,
                                            selectedPlanIds: activeWarrantyPlans.map((p) => p.id),
                                          }
                                        : {}),
                                      branches: [
                                        {
                                          id: `b_${Date.now()}`,
                                          when: 'Customer is interested',
                                          outcome: { type: 'next' },
                                        },
                                        {
                                          id: `b_${Date.now() + 1}`,
                                          when: 'Busy right now',
                                          outcome: { type: 'callback' },
                                        },
                                      ],
                                    };
                                    setAgentFlow((prev) => ({
                                      ...prev,
                                      steps: [...prev.steps, newStep],
                                    }));
                                    setExpandedStepId(newId);
                                  }}
                                  className="ml-1.5 font-semibold text-[#0F172A] underline underline-offset-2 hover:text-blue-700"
                                >
                                  {t.name}
                                </button>
                              ))}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Objections Tab */}
                {flowTab === 'objections' && (
                  <div className="flex flex-col gap-3.5">
                    <p className="m-0 mb-1 text-[14px] text-[#475569] leading-relaxed">
                      Objections can come up at any point in the call. Bee answers, then goes back to the step it was on unless you say otherwise.
                    </p>

                    <div className="flex flex-col gap-3">
                      {agentFlow.objections.map((obj) => (
                        <div
                          key={obj.id}
                          className="border border-[#E2E8F0] rounded-[14px] p-4 px-[18px] flex flex-col gap-2.5 bg-white shadow-2xs"
                        >
                          <div className="flex items-center justify-between gap-2.5 flex-wrap">
                            <input
                              value={obj.name}
                              onChange={(e) =>
                                updateObjection(obj.id, { ...obj, name: e.target.value })
                              }
                              placeholder="Objection Name (e.g. Too expensive)"
                              className="text-[15px] font-bold text-[#0F172A] bg-transparent border-0 outline-none p-0 flex-1 min-w-[140px]"
                            />
                            <div className="flex items-center gap-2 shrink-0">
                              <BeeObjectionAfterSelect
                                after={obj.after}
                                allSteps={agentFlow.steps}
                                onChange={(after) => updateObjection(obj.id, { ...obj, after })}
                              />
                              <button
                                type="button"
                                onClick={() => deleteObjection(obj.id)}
                                className="w-7 h-7 rounded-[8px] border border-transparent hover:border-[#E2E8F0] hover:bg-slate-50 text-[#475569] hover:text-rose-600 transition-colors inline-flex items-center justify-center"
                                title="Delete objection"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="text-[13px] text-[#475569] flex items-center gap-1.5 flex-wrap">
                            <span>Sounds like:</span>
                            <input
                              value={obj.examples.join(', ')}
                              onChange={(e) =>
                                updateObjection(obj.id, {
                                  ...obj,
                                  examples: e.target.value
                                    .split(',')
                                    .map((s) => s.trim())
                                    .filter(Boolean),
                                })
                              }
                              placeholder="e.g. that's a lot, can't afford it"
                              className="text-[13px] text-[#0F172A] font-medium bg-transparent border-0 border-b border-dashed border-[#CBD5E1] focus:border-[#0F172A] outline-none px-1 flex-1 min-w-[200px]"
                            />
                          </div>

                          <div className="text-[14px] leading-relaxed bg-[#F8FAFC] rounded-[10px] p-2.5 px-3">
                            <BeeScriptEditor
                              value={obj.reply}
                              onChange={(val) => updateObjection(obj.id, { ...obj, reply: val })}
                              placeholder="Explain how Bee should respond..."
                              rows={2}
                            />
                          </div>
                        </div>
                      ))}

                      <button
                        type="button"
                        onClick={() => {
                          const newObj: Objection = {
                            id: `obj_${Date.now()}`,
                            name: 'New objection',
                            examples: ['I need to think about it'],
                            reply: 'No pressure at all. I can email or text the plan details so you have them in writing.',
                            after: { type: 'goto', stepId: '__return__' },
                          };
                          setAgentFlow((prev) => ({
                            ...prev,
                            objections: [...prev.objections, newObj],
                          }));
                        }}
                        className="self-start h-11 px-4 rounded-[12px] border border-dashed border-[#94A3B8] hover:border-[#0F172A] bg-white text-[14px] font-bold text-[#0F172A] inline-flex items-center gap-1.5 transition-colors shadow-2xs"
                      >
                        <Plus className="h-4 w-4" />
                        <span>Add objection</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Right Panel: Live Preview */}
              <div className="flex-[1_1_400px] min-w-0 lg:min-w-[380px] lg:max-w-[460px] bg-[#F8FAFC] border-l border-[#E2E8F0] p-6 overflow-y-auto flex flex-col gap-4 self-stretch">
                {/* Preview Header */}
                <h4 className="m-0 text-[14px] font-extrabold text-[#0F172A]">
                  How it sounds
                </h4>

                {/* Searchable Preview Job Picker */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-bold text-[#475569] uppercase tracking-[0.06em]">
                    Preview with customer
                  </span>
                  <PreviewJobPicker
                    jobTypes={previewJobTypes}
                    defaultRealJobs={defaultPreviewRealJobs}
                    selectedJob={selectedFlowPreviewJob}
                    onSelect={setSelectedFlowPreviewJob}
                    isLoadingInitial={isLoadingPreviewJobs}
                  />
                </div>

                {/* Amber info banner when a sample job is selected */}
                {selectedFlowPreviewJob?.isSample && (
                  <div className="flex items-center gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] font-medium text-[#92400E]">
                    <Info className="h-4 w-4 text-[#D97706] shrink-0" aria-hidden="true" />
                    <span>
                      No {selectedFlowPreviewJob.jobType} jobs yet. Showing sample data.
                    </span>
                  </div>
                )}

                {/* Step Preview Bubbles */}
                <div className="flex flex-col gap-3.5">
                  {agentFlow.steps.map((step, idx) => {
                    const isStepExpanded = expandedStepId === step.id;
                    const isSamplePreview = Boolean(selectedFlowPreviewJob?.isSample);
                    return (
                      <div key={step.id} className="flex flex-col gap-1" data-tour={idx === 0 ? 'preview-step-0' : undefined}>
                        <span className="text-[11px] font-bold text-[#475569] uppercase tracking-[0.06em]">
                          {idx + 1} · {step.title}
                        </span>
                        <div
                          className={cn(
                            'rounded-tl-[4px] rounded-tr-[14px] rounded-br-[14px] rounded-bl-[14px] p-2.5 px-3.5 text-[14px] leading-relaxed transition-all bg-white border',
                            isStepExpanded
                              ? 'border-[#0F172A] shadow-xs'
                              : 'border-[#E2E8F0]'
                          )}
                        >
                          {interpolateLine(step.line || '(No script entered)').map(
                            (seg, si) =>
                              seg.isVar ? (
                                <span
                                  key={si}
                                  className={cn(
                                    'bg-[#FEF3C7] text-[#78350F] rounded-[4px] px-[3px] font-semibold mx-0.5',
                                    isSamplePreview && 'border border-dashed border-[#D97706]'
                                  )}
                                >
                                  {seg.text}
                                </span>
                              ) : (
                                <span key={si}>{seg.text}</span>
                              )
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Flow Check Panel */}
                <div className="border border-[#E2E8F0] bg-white rounded-[12px] p-3.5 px-4 flex flex-col gap-2.5">
                  <span className="text-[13px] font-extrabold text-[#0F172A]">Flow check</span>
                  {flowIssues.length === 0 ? (
                    <>
                      <div className="flex gap-2.5 items-start text-[13px] leading-[1.45] text-[#0F172A]">
                        <span className="shrink-0 w-5 h-5 rounded-full bg-[#DCFCE7] text-[#166534] text-[12px] font-extrabold inline-flex items-center justify-center">
                          ✓
                        </span>
                        <span>
                          All details used in the script exist in your job and customer data.
                        </span>
                      </div>
                      <div className="flex gap-2.5 items-start text-[13px] leading-[1.45] text-[#0F172A]">
                        <span className="shrink-0 w-5 h-5 rounded-full bg-[#DCFCE7] text-[#166534] text-[12px] font-extrabold inline-flex items-center justify-center">
                          ✓
                        </span>
                        <span>
                          Every answer leads to a step, an action or the end of the call.
                        </span>
                      </div>
                    </>
                  ) : (
                    flowIssues.map((issue, ii) => (
                      <div
                        key={ii}
                        className="flex gap-2.5 items-start text-[13px] leading-[1.45] text-[#0F172A]"
                      >
                        <span
                          className={cn(
                            'shrink-0 w-5 h-5 rounded-full text-[12px] font-extrabold inline-flex items-center justify-center',
                            issue.level === 'error'
                              ? 'bg-[#FEE2E2] text-[#991B1B]'
                              : 'bg-[#FEF3C7] text-[#92400E]'
                          )}
                        >
                          !
                        </span>
                        <span>
                          <strong>{issue.where}:</strong> {issue.message}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Step 3: Test & launch */}
          {activeWizardStep === 'launch' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                    Phone number to test
                  </Label>
                  <Input
                    value={testToNumber}
                    onChange={(e) => setTestToNumber(formatPhoneInput(e.target.value))}
                    placeholder="(555) 000-0000"
                    className="h-10 text-xs rounded-lg border-slate-200"
                  />
                </div>

                <div>
                  <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                    Outbound line
                  </Label>
                  <Select value={testFromNumber} onValueChange={setTestFromNumber}>
                    <SelectTrigger className="h-10 text-xs rounded-lg border-slate-200">
                      <SelectValue placeholder="Select caller ID" />
                    </SelectTrigger>
                    <SelectContent>
                      {availableNumbers.length > 0 ? (
                        availableNumbers.map((num) => (
                          <SelectItem
                            key={num.id}
                            value={num.phoneNumber}
                            className="text-xs"
                          >
                            {num.friendlyName || formatPhone(num.phoneNumber)}
                          </SelectItem>
                        ))
                      ) : (
                        <SelectItem value="none" disabled className="text-xs text-muted-foreground">
                          No phone numbers configured (Setup &rarr; Phone system)
                        </SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                    Sample job context
                  </Label>
                  <PreviewJobPicker
                    jobTypes={previewJobTypes}
                    defaultRealJobs={defaultPreviewRealJobs}
                    selectedJob={
                      (selectedTestCallPreviewJob && selectedTestCallPreviewJob.id === testJobId
                        ? selectedTestCallPreviewJob
                        : defaultPreviewRealJobs.find((j) => j.id === testJobId)) || null
                    }
                    onSelect={(job) => {
                      if (job.isSample) return;
                      setSelectedTestCallPreviewJob(job);
                      setTestJobId(job.id);
                      const matchedSample = sampleJobs.find((sj) => sj.id === job.id);
                      if (matchedSample) {
                        setActivePreviewJob(matchedSample);
                      }
                    }}
                    isLoadingInitial={isLoadingPreviewJobs}
                    includeSamples={false}
                  />
                </div>
              </div>

              {availableNumbers.length === 0 && (
                <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-xs flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
                  <span>
                    Bee Phone system is not configured. Please configure or buy a phone number in <b>Setup &rarr; Phone system</b> before testing calls.
                  </span>
                </div>
              )}

              {testCallResponse && (
                <div
                  className={cn(
                    'p-3.5 rounded-xl text-xs border flex items-center gap-2.5',
                    testCallResponse.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  )}
                >
                  {testCallResponse.ok ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                  )}
                  <div>
                    <div className="font-bold">
                      {testCallResponse.ok ? 'Call initiated' : 'Test call failed'}
                    </div>
                    {!testCallResponse.ok && (
                      <div className="mt-0.5">
                        {testCallResponse.error || testCallResponse.message}
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    handleTriggerTestCall(testToNumber, testFromNumber, editingAgentId || undefined)
                  }
                  disabled={isTriggeringTestCall || !testToNumber.trim() || availableNumbers.length === 0}
                  className="gap-1.5 text-xs font-semibold"
                >
                  <Phone className="h-3.5 w-3.5 text-slate-600" />
                  {isTriggeringTestCall ? 'Dialing test call...' : 'Trigger Test Call'}
                </Button>
                <span className="text-[11px] text-slate-500">
                  Dial your personal phone to preview voice, persona, and conversation flow in real time.
                </span>
              </div>
            </div>
          )}

          </div>

          {/* Modal Footer Navigation (Pinned) */}
          <div className="shrink-0 px-6 py-3.5 border-t border-slate-100 bg-slate-50/80 flex items-center justify-between">
            <div className="flex items-center gap-2">
              {activeWizardStep !== 'basics' ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    handleSwitchWizardStep(activeWizardStep === 'launch' ? 'conversation_flow' : 'basics')
                  }
                  className="text-xs font-semibold gap-1 text-slate-700"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Back
                </Button>
              ) : <div />}
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleSaveAgent(false)}
                disabled={isSavingAgent}
                className="text-xs font-semibold text-slate-700"
              >
                Save Draft
              </Button>
              {activeWizardStep !== 'launch' ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleContinueStep}
                  className="bg-[#0c192c] hover:bg-slate-800 text-white font-semibold text-xs px-5 shadow-sm gap-1"
                >
                  Continue <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => handleSaveAgent(true)}
                  disabled={isSavingAgent}
                  className="bg-[#0c192c] hover:bg-slate-800 text-white font-semibold text-xs px-5 shadow-sm"
                >
                  {isSavingAgent ? 'Deploying agent...' : 'Deploy Agent'}
                </Button>
              )}
            </div>
          </div>

          {/* Call Flow Onboarding (Welcome + 5-stop interactive guide) */}
          <BeeCallFlowOnboarding
            mode={onboardingMode}
            stop={onboardingStop}
            hasSteps={agentFlow.steps.length > 0}
            openingGoalEmpty={!agentFlow.steps[0]?.goal.trim()}
            openingScriptEmpty={!agentFlow.steps[0]?.line.trim()}
            containerRef={editorDialogContentRef}
            returnFocusRef={guideMeButtonRef}
            onStartGuide={startCallFlowGuide}
            onDismissWelcome={() => setOnboardingMode('closed')}
            onStopChange={handleGuideStopChange}
            onSkipGuide={() => setOnboardingMode('closed')}
            onFinishToStep2={handleFinishGuideToStep2}
            onFillGoalExample={handleFillGoalExample}
            onFillScriptExample={handleFillScriptExample}
            onPickAnswerOption={handlePickAnswerOption}
          />
        </DialogContent>
      </Dialog>

      {/* Delete Agent Confirmation Dialog */}
      <Dialog open={Boolean(agentToDelete)} onOpenChange={(open) => !open && setAgentToDelete(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Trash2 className="h-4 w-4 text-rose-600" />
              Delete Agent
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Are you sure you want to delete <strong className="text-slate-900">{agentToDelete?.name}</strong>?
            </DialogDescription>
          </DialogHeader>

          <p className="text-xs text-slate-600 leading-relaxed">
            Any queued calls assigned to this agent will be assigned to default agent.
          </p>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setAgentToDelete(null)}
              disabled={isDeletingAgent}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="solid"
              tone="danger"
              size="sm"
              onClick={handleConfirmDelete}
              disabled={isDeletingAgent}
            >
              {isDeletingAgent ? 'Deleting...' : 'Delete Agent'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Standalone Quick Test Call Dialog */}
      <Dialog open={isQuickTestOpen} onOpenChange={setIsQuickTestOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <PhoneCall className="h-4 w-4 text-brand" />
              Test Call - {quickTestAgent?.name || 'Bee Voice Agent'}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Place a live outbound test call to verify audio, greeting, and conversation logic.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                Phone number to dial
              </Label>
              <Input
                value={testToNumber}
                onChange={(e) => setTestToNumber(formatPhoneInput(e.target.value))}
                placeholder="(555) 000-0000"
                className="h-10 text-xs rounded-lg border-slate-200"
              />
            </div>

            <div>
              <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                Outbound line (Caller ID)
              </Label>
              <Select value={testFromNumber} onValueChange={setTestFromNumber}>
                <SelectTrigger className="h-10 text-xs rounded-lg border-slate-200">
                  <SelectValue placeholder="Select caller ID" />
                </SelectTrigger>
                <SelectContent>
                  {availableNumbers.length > 0 ? (
                    availableNumbers.map((num) => (
                      <SelectItem
                        key={num.id}
                        value={num.phoneNumber}
                        className="text-xs"
                      >
                        {num.friendlyName || formatPhone(num.phoneNumber)}
                      </SelectItem>
                    ))
                  ) : (
                    <SelectItem value="none" disabled className="text-xs text-muted-foreground">
                      No phone numbers configured (Setup &rarr; Phone system)
                    </SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>

            {availableNumbers.length === 0 && (
              <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-xs flex items-center gap-2">
                <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
                <span>
                  Bee Phone system is not configured. Please configure or buy a phone number in <b>Setup &rarr; Phone system</b> before testing calls.
                </span>
              </div>
            )}

            {testCallResponse && (
              <div
                className={cn(
                  'p-3 rounded-lg text-xs border flex items-center gap-2',
                  testCallResponse.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                )}
              >
                {testCallResponse.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                )}
                <div>
                  <div className="font-bold">
                    {testCallResponse.ok ? 'Call initiated' : 'Call failed'}
                  </div>
                  {!testCallResponse.ok && (
                    <div className="mt-0.5">{testCallResponse.error || testCallResponse.message}</div>
                  )}
                </div>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsQuickTestOpen(false)}
            >
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() =>
                handleTriggerTestCall(
                  testToNumber,
                  testFromNumber,
                  quickTestAgent?.id || undefined
                )
              }
              disabled={isTriggeringTestCall || !testToNumber.trim() || availableNumbers.length === 0}
              className="bg-[#0c192c] hover:bg-slate-800 text-white font-semibold"
            >
              {isTriggeringTestCall ? 'Calling...' : 'Call Now'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Voice Engine Setup Modal */}
      <Dialog open={isEngineModalOpen} onOpenChange={setIsEngineModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Volume2 className="h-4 w-4 text-brand" />
              Configure Voice Calling Engine
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Manage API keys and active telephony providers for Bee automated voice calls.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveEngineConfig} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                Active Telephony Engine
              </Label>
              <Select value={engineProvider} onValueChange={setEngineProvider}>
                <SelectTrigger className="h-10 text-xs rounded-lg border-slate-200">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="vapi" className="text-xs">
                    Vapi (Recommended Production Engine)
                  </SelectItem>
                  <SelectItem value="cascade" className="text-xs">
                    Cascade Engine
                  </SelectItem>
                  <SelectItem value="speech_to_speech" className="text-xs">
                    Speech-to-Speech Streaming
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="text-xs font-bold text-slate-900 block mb-1.5">
                Vapi Private API Key
              </Label>
              <Input
                type="password"
                value={vapiApiKeyInput}
                onChange={(e) => setVapiApiKeyInput(e.target.value)}
                placeholder="sk_vapi_..."
                className="h-10 text-xs font-mono rounded-lg border-slate-200"
              />
              <p className="text-xs text-slate-400 mt-1">
                Used to trigger outbound calls and query active phone lines.
              </p>
            </div>

            {engineSaveFeedback && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
                <Check className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>{engineSaveFeedback}</span>
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsEngineModalOpen(false)}
              >
                Close
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={isSavingEngine}
                className="bg-[#0c192c] hover:bg-slate-800 text-white font-semibold"
              >
                {isSavingEngine ? 'Saving...' : 'Save Settings'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Agent Limit Exceeded Modal */}
      <Dialog open={isLimitModalOpen} onOpenChange={setIsLimitModalOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-slate-900">
              <AlertCircle className="h-5 w-5 text-amber-500 shrink-0" />
              <span>Agent limit reached</span>
            </DialogTitle>
            <DialogDescription className="text-slate-600 pt-1">
              Your organization can create up to {maxBeeAgents} Bee agents in total. If you&apos;d like to add more agents, please contact support by booking a call with our team.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsLimitModalOpen(false)}
            >
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setIsLimitModalOpen(false);
                setBookingTarget(BEE_BOOKING_TARGET);
              }}
              className="bg-[#0c192c] hover:bg-slate-800 text-white font-semibold"
            >
              Contact support
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Support Booking Modal (same modal as AI Center) */}
      <BookingModal
        target={bookingTarget}
        onOpenChange={(open) => {
          if (!open) setBookingTarget(null);
        }}
      />

      {/* Watermark badge as seen in bottom right of mockup */}
      <div className="fixed bottom-3 right-5 pointer-events-none z-10 select-none">
        <span className="text-[10px] font-bold tracking-wider text-amber-900 bg-amber-100/90 border border-amber-300 px-2.5 py-1 rounded shadow-xs uppercase">
          PREVIEW · DEMO DATA
        </span>
      </div>
    </div>
  );
};
