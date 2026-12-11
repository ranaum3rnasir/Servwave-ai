# ServWave Bee — Complete System & Business Documentation

> **Document Scope:** End-to-end product, business value, architecture, activation lifecycle, call queue, skipped/archived handling, call logs & AI classification, and agent authoring guide for **Bee** (ServWave AI Farm's outbound voice agent platform).
> **Codebase Grounding:** Every behavior, status, endpoint, and rule documented here reflects the current implementation in `backend/src/services/bee/`, `backend/src/controllers/bee.controller.ts`, `backend/src/routes/bee.routes.ts`, and `frontend/src/pages/v2/bee/`.

---

## Table of Contents

1. [What Bee Achieves](#1-what-bee-achieves)
2. [How Businesses Benefit from Bee](#2-how-businesses-benefit-from-bee)
3. [Access Control & Feature Gating](#3-access-control--feature-gating)
4. [Bee Activation Logic](#4-bee-activation-logic)
5. [How Bee Works (End-to-End Architecture)](#5-how-bee-works-end-to-end-architecture)
6. [Call Queue](#6-call-queue)
7. [Skipped & Archived Records](#7-skipped--archived-records)
8. [Call Logs & Two-Stage AI Classification](#8-call-logs--two-stage-ai-classification)
9. [Developing a New Bee Agent](#9-developing-a-new-bee-agent)
10. [Warranty Plans, DNC Compliance & Usage Billing](#10-warranty-plans-dnc-compliance--usage-billing)
11. [API Reference Summary](#11-api-reference-summary)

---

## 1. What Bee Achieves

**Bee** is ServWave's automated outbound AI voice platform designed for home-service and field-service businesses (HVAC, plumbing, electrical, garage doors, etc.). Its primary mission is to turn completed jobs and expiring service warranties into **recurring warranty revenue** and **new repeat-service jobs** without requiring manual cold-calling from office staff.

Specifically, Bee automates the full post-job customer outreach loop:

1. **Tracks Warranty Lifecycles:** Automatically creates warranty records (`bee_warranty_records`) from completed jobs or sent/paid invoices and calculates when each customer enters the pre-expiration outreach window (e.g., 30 days before expiration).
2. **Schedules Compliant Outbound Calls:** Resolves each customer's local timezone and enforces TCPA-safe calling hours (default `10:00`–`19:00` local time, Mon–Fri) and Do-Not-Call (DNC) rules before dialing.
3. **Conducts Natural Voice Conversations:** Uses customizable AI voice agents (ElevenLabs voices via Vapi, with modular support for Cascade and Speech-to-Speech engines) that follow a structured, guardrail-enforced call flow, pitch approved warranty plans, and handle objections.
4. **Captures Leads, Tasks & Escalations Automatically:** Classifies every answered call into canonical business outcomes (`INTERESTED_WARRANTY`, `INTERESTED_NEW_WORK`, `CALLBACK_REQUESTED`, `HANDOFF_HUMAN`, `COMPLAINT`, `DNC_REQUESTED`, etc.), creates CRM `Lead`s (`BEE-...`) and follow-up `Task`s for dispatchers/sellers, and alerts the office when a human needs to step in.
5. **Measures ROI & Performance:** Surfaces pipeline value vs. calling spend, outcome breakdowns, best-time-to-call heatmaps, objection reasons, job-type conversion rates, and upcoming 30/60/90-day warranty expirations on the **Bee Home** dashboard.

---

## 2. How Businesses Benefit from Bee

| Business Area | Concrete Benefit | How Bee Delivers It |
| :--- | :--- | :--- |
| **Recurring Revenue (Warranty Renewals)** | Captures renewals before coverage lapses instead of letting warranties expire silently. | Tracks `30 / 60 / 90`-day expiring warranties, pitches exact approved `BeeWarrantyPlan` pricing (including optional 10% early-renewal discount), and logs `INTERESTED_WARRANTY` leads. |
| **Repeat & Upsell Work** | Uncovers new repair/maintenance needs during check-in calls. | Agents ask about current equipment/service needs (`INTERESTED_NEW_WORK`), creating CRM leads linked to `Estimate` pipeline values. |
| **Office Staff Time Savings** | Eliminates hundreds of manual follow-up dials per month. | Automates dialing, voicemail/no-answer retries (configurable `max_retries` and `retry_interval_hours`), and post-missed-call SMS follow-ups. |
| **Focused Human Handoff** | Staff only spend time on warm leads, callbacks, and complaints. | **Needs a human** alerts and auto-assigned CRM `Task`s (to Job Dispatcher, Job Seller, or Assigned Technician) trigger In-App, SMS, and Email notifications. |
| **Compliance & Brand Safety** | Protects the business from TCPA and DNC violations or off-script pricing. | 5-level customer timezone resolution, local calling-window enforcement, automatic `DNC_REQUESTED` opt-out (`BeeDncEntry`), and `only_linked_prices` / `honor_stop` guardrails. |
| **Transparent Cost & ROI Control** | Prevents surprise telephony bills while proving return on spend. | **Value generated vs. call cost** chart (`Nx ROI`), prepaid minute tiers, rollover extra-minute packs, configurable PAYG spend caps (`$0.15/min`), and auto-pause protection. |

---

## 3. Access Control & Feature Gating

Bee is gated at both the API and organization levels (`backend/src/services/bee/gate.ts`, `backend/src/routes/bee.routes.ts`):

- **Organization Access (`beeAvailable`):** An organization can access Bee only if **at least one** of the following holds (fails closed otherwise):
  1. `is_demo === true` (demo companies).
  2. `'bee'` is present in the organization's `features` entitlement list.
  3. The organization ID is listed in the `BEE_ALLOWED_ORG_IDS` environment variable.
- **Route Protection:**
  - Webhook endpoints (`POST /api/ai-farm/bee/webhook` and `POST /api/ai-farm/bee/webhooks/voice-engine`) are authenticated via `beeWebhookAuth`.
  - All other endpoints require `authenticate` + `requireBee`.
  - Mutating/admin actions (activating Bee, managing agents/plans/settings/phone numbers/DNC, `Call Now`, `Skip`, `Reschedule`, `Sync`, outcome/task updates) additionally require `requireBeeAdmin`.

---

## 4. Bee Activation Logic

Bee enforces a strict **7-step setup readiness check** and an **Activation Review** flow so an organization cannot go live with missing telephony, missing agents, or unintended backlog calls.

### 4.1 Prerequisites (`BeeService.isBeeSetUp`)

In `backend/src/services/bee/beeService.ts` (`isBeeSetUp`), Bee is considered ready to activate only when **all** of the following are true:

1. A `BeeSetting` record exists for the organization.
2. At least **1 active voice agent** exists (`beeVoiceAgent` with `is_active: true`).
3. At least **1 outbound phone number** is available (`getAvailablePhoneNumbers(orgId).length > 0`).
4. At least **1 active job-type warranty rule** exists in `setting.job_type_warranties` (`r.is_active !== false`).

In the UI (`BeeSetupTab.tsx`), all 7 setup steps must be completed and all readiness checks green before the **Activate Bee** button in Step 7 (**Test & go live**) is enabled:
1. **Phone system** (outbound number & default Caller ID)
2. **Calling window** (active days, TCPA hours, retry limits, concurrent calls, missed-call SMS)
3. **Warranty terms** (plans, per-job-type warranty durations, start trigger)
4. **Agent selection** (default agent/phone + per-job-type routing)
5. **Who to skip** (unpaid balance, minimum job amount, excluded customer tags)
6. **Job follow-up tasks** (outcome triggers, assignee roles, notification channels)
7. **Test & go live** (optional test call, launch mode: *Start now* vs *Schedule a start date*, and activation)

### 4.2 Activation Flow (`GET /activation-preview` & `PUT /status`)

```mermaid
flowchart TD
    A["Admin clicks Activate Bee"] --> B["GET /api/ai-farm/bee/activation-preview"]
    B --> C["Syncs warranty records & queue\nReturns eligible, excluded, backlog, activeNumbers, firstCallAt"]
    C --> D["Admin chooses backlog mode:\n'call' (Call them now) OR 'skip' (Start fresh)"]
    D --> E["PUT /api/ai-farm/bee/status\n{ isActive: true, backlog, settingsVersion }"]
    E --> F{"isBeeSetUp && settingsVersion matches?"}
    F -- No --> G["409 Conflict (setup incomplete or settings changed)"]
    F -- Yes --> H["Atomic updateMany: is_active = true\nStore activatedAt, activatedBy, backlogMode"]
    H --> I["BeeService.applyBacklogOnActivate(orgId, backlog, now)"]
    I -- "backlog = 'skip'" --> J["Mark due items (scheduled_for <= now) as 'skipped'\n(skip_reason: 'Skipped existing backlog on activation')"]
    I -- "backlog = 'call'" --> K["Restore 'cancelled' / 'queued' items to 'scheduled'"]
```

- **Optimistic Concurrency (`settingsVersion`):** `setBeeActive` compares `existing.updated_at.toISOString()` against `body.settingsVersion` and uses an atomic `updateMany` where `is_active: false` and `updated_at` match, preventing stale activations if another admin modified settings while the modal was open.
- **Deactivation (`isActive: false`):**
  - Sets `is_active: false`, resets any future `'Schedule a start date'` launch mode to `'Start now'`, records `lastDeactivatedAt` / `lastDeactivatedBy`, and calls `BeeService.cancelScheduledOnDeactivate(orgId)`.
  - `cancelScheduledOnDeactivate` moves all `scheduled` / `queued` items to `status: 'cancelled'` (`skip_reason: 'Bee deactivated'`) **without deleting records or wiping setup**. Any call currently `in_progress` is left to finish naturally.

---

## 5. How Bee Works (End-to-End Architecture)

### 5.1 Warranty Record Creation & Sync

Warranty records (`bee_warranty_records`) are created and maintained by two `BeeService` methods:

1. **`BeeService.processInvoiceSent(invoiceId, orgId, actorId?)`**
   - Validates that the invoice has `status` in `['SENT', 'PAID']`, a linked `job`, a `customer`, and a non-empty `customer.email`.
   - Idempotent per `(organization_id, job_id)`.
   - Resolves **Warranty starts on** from `setup_config`: `'Invoice Sent'`, `'Payment Received'`, or `'Done'`/`'Job Complete'` (default `'Done'`).
   - Computes `warrantyEndDate = warrantyStartDate + rule.warranty_days * 86,400,000` (default 365 days).
   - Assigns record status: `'expired'` (`now >= warrantyEndDate`), `'expiring_soon'` (`<= 30 days`), or `'active'`.
   - Sends the warranty certificate email (`sendWarrantyEmail`) and aborts record creation if delivery does not succeed (`status !== 'sent'`).
   - Creates `beeWarrantyRecord` and logs a `WARRANTY_ISSUED` `timelineEvent`.

2. **`BeeService.syncWarrantyRecordsAndQueue(orgId)`**
   - Queries organization invoices with `job_id != null` matching the configured `warrantyStartsOn` criteria (`Payment Received` → `PAID`/`paid_at`; `Invoice Sent` → `SENT`/`PAID`/`sent_at`; `Done` → `SENT`/`PAID` or job `DONE`/`COMPLETED`/`closed_at`/`completed_at`).
   - Filters to jobs whose `jobType` exists in `getJobTypeWarranties(orgId)`.
   - Updates existing `beeWarrantyRecord` statuses (preserving stored start/end dates) or inserts missing records, and creates corresponding `beeQueueItem`s.

> **Current Runtime Trigger Note:** In `backend/src`, `BeeService.processDueQueueItems`, `BeeService.recoverStaleQueueItems`, and `BeeService.processInvoiceSent` are implemented and covered by unit/integration tests, but **no background cron worker currently invokes `processDueQueueItems` or `processInvoiceSent` automatically**. In live operation today, warranty/queue syncing runs on `POST /warranties/sync`, `GET /activation-preview`, and `PUT /status`; outbound calls are initiated via `POST /queue/call-now` or `POST /agents/test-call`; and call results are ingested via webhooks (`POST /webhook`, `POST /webhooks/voice-engine`), per-call post-call polling (`BeeVoiceAdapter.schedulePostCallResultDelivery`: 40 polls at 5s/10s intervals), and `reconcilePendingCallLogs` (on `GET /calls` and `POST /calls/sync`).

### 5.2 Timezone Resolution & Calling Window

Before scheduling or placing calls, `backend/src/services/bee/timezoneService.ts` (`resolveCustomerTimezone`) determines the customer's local IANA timezone using a 5-level fallback hierarchy (with in-memory caching):

1. `customer_address` (`is_estimated: false`): US Census Geocoder (`geocoding.geo.census.gov`, 1.8s timeout) when street + city/state or ZIP exist.
2. `zip_code` (`is_estimated: false`): 5-digit US ZIP prefix/range lookup.
3. `city_state` (`is_estimated: false`): `SPLIT_STATE_CITIES` map or single-timezone `US_STATES`.
4. `state` / `state_estimate` (`is_estimated: true` for split states).
5. `system_default` (`America/New_York`).

`BeeService.isWithinCallWindow` checks the organization's `call_window_start` / `call_window_end` (default `10:00`–`19:00`) and active `call_days` (default `Mon–Fri`) in the **customer's local timezone**.

### 5.3 Modular Voice Engines

`VoiceEngineFactory` (`backend/src/services/bee/engines/voiceEngineFactory.ts`) abstracts telephony/AI voice providers behind `IVoiceEngine`:

| Provider Key | Engine Class | Notes |
| :--- | :--- | :--- |
| `'vapi'` *(default)* | `VapiVoiceEngine` | Creates/updates Vapi assistants (`gpt-4o-mini`, Deepgram `nova-2`, ElevenLabs `eleven_turbo_v2_5` / Vapi / OpenAI voices) and places outbound calls via `POST https://api.vapi.ai/call`. |
| `'cascade'` | `CascadeVoiceEngine` | Connects to `CASCADE_VOICE_ENGINE_URL`. |
| `'speech_to_speech'` | `SpeechToSpeechVoiceEngine` | Connects to `S2S_VOICE_ENGINE_URL`. |
| `'retell'` / `'bland'` / `'simulated'` | Stub guard | Fails `initiateCall` safely unless configured. |

**Agent & Phone Routing (`resolveAgentAndPhoneNumberForJob`):**
- **Agent priority:** Job-type rule `agent_id` → `preferredAgentId` → `setup_config.defaultAgentId` → agent matching `eligible_job_types` / `trade_focus` → first active agent.
- **Outbound phone priority:** `agent.default_from_number` → `preferredPhone` → job-type rule `phone_number` → `setup_config.callerId` / `defaultPhoneNumber` → default engine number.

---

## 6. Call Queue

The **Call Queue** (`frontend/src/pages/v2/bee/tabs/BeeQueueTab.tsx`, `GET /api/ai-farm/bee/queue`) manages customers scheduled to be dialed by Bee. Both **Call Queue** and **Skipped & Archived** poll `useBeeStore.loadQueue()` every **4 seconds** (and on window focus/visibility change).

### 6.1 Queue Item Statuses (`bee_queue_items`)

| Status | Meaning |
| :--- | :--- |
| `scheduled` | Eligible and waiting for `scheduled_for` (or retry gap) to be dialed. |
| `in_progress` | Outbound call has been initiated and is awaiting completion/webhook. |
| `completed` | Customer was reached/answered; removed from active queue. |
| `skipped` | Excluded by eligibility rules, manual admin skip, DNC match, or `WRONG_NUMBER`. |
| `archived` | Reached `max_retries` (`attempt_count >= max_retries`, default `2`) without completion (`skip_reason: 'Retry limit reached'`). |
| `failed` | Immediate dialer initiation failure (e.g., transport/provider error on `Call Now`). |
| `cancelled` | Active `scheduled`/`queued` items paused when Bee is deactivated (`skip_reason: 'Bee deactivated'`). |
| `queued` | Legacy initial status; restored to `scheduled` on activation with `backlog: 'call'`. |

### 6.2 Dynamic Re-Evaluation & Screening (`getBeeQueue`)

When `GET /api/ai-farm/bee/queue` runs, `BeeService.enrichQueueItemsWithJobContext` dynamically re-evaluates every item before returning it:
- **Screening:** Items must have a valid `job_id`, a `jobType` present in `getJobTypeWarranties`, and either a completed job (`DONE`/`COMPLETED`/`closed_at`/`completed_at`) or a `SENT`/`PAID` invoice.
- **Retry Limit Promotion:** Any non-completed item with `attempt_count >= max_retries` is promoted to `effectiveStatus = 'archived'` (`Retry limit reached`).
- **Live Eligibility Re-Check:** Unless `completed` or `in_progress`, the 4 skip rules are re-evaluated on current CRM data. Previously auto-skipped items automatically return to `scheduled` if the underlying condition clears (e.g., tag removed or DNC entry deleted).

### 6.3 Queue Actions & UI Controls

- **Call Now (`POST /queue/call-now`):** Disabled in UI when usage is paused. Re-checks DNC (if matched, marks `skipped` with `'Do Not Call list match'` and returns `400`), initiates the call via `BeeVoiceAdapter.initiateCall`, increments `attempt_count`, sets `last_attempted_at`, and creates an initial `CALL_INITIATED` (or `FAILED`) `BeeCallLog`.
- **Reschedule (`PATCH /queue/:id/reschedule` or `POST /queue/reschedule`):** Updates `scheduled_for`, preserves `original_scheduled_for`, marks `is_rescheduled: true`, and restores non-DNC `skipped` items back to `scheduled`. (Rejected if `completed` or `in_progress`.)
- **Skip (`POST /queue/skip`):** Marks item `skipped` with optional reason (default `'Manually skipped by admin'`).
- **UI Filters (`BeeQueueTab`):** Search, scheduled date range, attempt filter (`1st Dial` vs `Retries`), job type, and schedule status (`Rescheduled` vs `Original Schedule`).

---

## 7. Skipped & Archived Records

Managed in `frontend/src/pages/v2/bee/tabs/BeeSkippedArchivedTab.tsx`, this view separates records that were **filtered/skipped** from those that **exhausted retries**.

### 7.1 Skipped Jobs (`status === 'skipped'`)

Triggered automatically by `evaluateJobCallEligibility`, webhook ingestion, or manually by an admin:

1. **Customer to Skip Tag:** Customer has a tag matching `setup_config.excludedTags` (e.g., `VIP`).
2. **Job Below Minimum Amount:** Job amount is below `setup_config.skipMinJobAmount`.
3. **Do Not Call (DNC):** Last 10 digits of customer phone match `BeeDncEntry`.
4. **Job Type Disabled:** The job's `job_type` rule has `is_active === false`.
5. **Wrong Number (`ingestCallResultStageOne`):** Call ended with `WRONG_NUMBER` (`skip_reason: 'Wrong number — flagged for office'`).
6. **Manual / Backlog Skip:** Admin clicked **Skip** or chose *Start fresh (skip backlog)* during activation.

- **UI Display & Actions:** Displays `Job Amount`, color-coded `Skip Reason` badge, and a **Call Now** override button.

### 7.2 Archived Jobs (`status === 'archived'`)

Triggered when `attempt_count >= max_retries` (default `2`) without an answered/completed call (`skip_reason: 'Retry limit reached'`), either during `processDueQueueItems`, `ingestCallResultStageOne`, or dynamic evaluation in `enrichQueueItemsWithJobContext`.

- **UI Display & Actions:** Displays `Retry Attempts` (`N dials made`), `Archive Reason` (`Retry limit reached`), `Archived At`, and actions **Call Now** and **Reschedule**.

---

## 8. Call Logs & Two-Stage AI Classification

**Call Logs** (`frontend/src/pages/v2/bee/tabs/BeeCallLogTab.tsx`, `GET /api/ai-farm/bee/calls`) provides a searchable audit trail of every call attempt, recording, timestamped transcript, AI outcome tags, sentiment, and linked CRM entities.

### 8.1 Two-Stage Processing Pipeline

```mermaid
sequenceDiagram
    participant VE as Voice Engine (Vapi/Cascade/S2S)
    participant API as Bee Webhook / Poller
    participant S1 as Stage 1: ingestCallResultStageOne
    participant S2 as Stage 2: JevCallClassifier
    participant CRM as CRM (Lead / Task / DNC)

    VE->>API: end-of-call-report (or poll result)
    API->>S1: deriveStageOneCallFacts(result)
    S1->>S1: Record duration, transcript, audio_url, vapi_cost
    S1->>S1: Assign factual outcome (WRONG_NUMBER, FAILED, NO_ANSWER, VOICEMAIL, OTHER, NEEDS_REVIEW)
    S1->>S1: Update beeQueueItem (completed / skipped / archived / scheduled)
    alt isAnswered === true
        S1->>S2: classifyCallStageTwo(callId, orgId)
        S2->>S2: Evaluate primary_outcome, 9 multi-outcome booleans, customer_sentiment
        S2->>S2: Filter MEANINGFUL_BUSINESS_OUTCOMES & accumulate jev_cost into total_cost
        S2->>CRM: Create Lead (if INTERESTED_WARRANTY / INTERESTED_NEW_WORK)
        S2->>CRM: Create Task + Staff Alerts (if follow-up outcome / needs_human_alert)
        S2->>CRM: Upsert BeeDncEntry (if DNC_REQUESTED)
    else isAnswered === false
        S1->>S1: Set jev_status = 'NOT_REQUIRED'
    end
```

### 8.2 Stage 1: Factual Ingestion (`deriveStageOneCallFacts`)

| Stage 1 Outcome | `isAnswered` | Trigger Condition |
| :--- | :--- | :--- |
| `WRONG_NUMBER` | `false` | SIP 404/484, unallocated, invalid, or disconnected number (`needsHumanAlert: true`). |
| `FAILED` | `false` | `status === 'failed'`, `call.start.error*`, `pipeline-error*`, or transport errors. |
| `NO_ANSWER,VOICEMAIL` | `false` | Voicemail / answering machine detected. |
| `NO_ANSWER` | `false` | No answer, busy, rejected, canceled, or `0s` / silence timeout with 0 customer turns. |
| `NEEDS_REVIEW` | `false` | Ultra-short call (`< 5s`) with 0 customer turns. |
| `OTHER` | `true` | Connected call with `>= 1` customer turn or `durationSeconds >= 5`. |

### 8.3 Stage 2: Semantic Classification (`JevCallClassifier`)

For answered calls (`isAnswered === true`), `BeeService.classifyCallStageTwo` (guarded by an in-memory `activeClassifications` mutex) calls `JevCallClassifier` (`TYPESAFE_API_ENDPOINT`, model `jev-latest`, 15s timeout):

- **Canonical Business Outcomes** (sorted by priority):
  1. `DNC_REQUESTED` (threshold `>= 0.45`)
  2. `COMPLAINT` (threshold `>= 0.50`)
  3. `HANDOFF_HUMAN`
  4. `INTERESTED_NEW_WORK`
  5. `INTERESTED_WARRANTY`
  6. `CALLBACK_REQUESTED`
  7. `ALREADY_COVERED`
  8. `NOT_INTERESTED`
  9. `WRONG_NUMBER`
- **Sentiment:** `POSITIVE`, `NEUTRAL`, `HESITANT`, or `ANGRY_OR_FRUSTRATED`.
- **Classification Status (`jev_status`):** `'SUCCESS'`, `'SUCCESS_NO_MATCH'` (falls back to `OTHER`), `'NOT_REQUIRED'` (unanswered), `'INVALID_RESPONSE'`, `'TIMEOUT'`, or `'FAILED'`. Re-classifiable manually via `POST /calls/:id/classify`.

### 8.4 Audio Refresh, Leads, Needs-Human Alerts & Tasks

- **Audio Refresh (`getBeeCallDetail`):** Automatically refreshes `audio_url` from the Voice Engine if the stored R2 presigned URL is unsigned or expiring (`isAudioUrlUnsignedOrExpired`), and reconciles `CALL_INITIATED`/`IN_PROGRESS` calls synchronously.
- **CRM Lead Creation (`createLeadFromCall`):** Automatically creates `prisma.lead` (`status: 'NEW'`, `lead_number: BEE-...`) and links `beeCallLog.lead_id` on `INTERESTED_WARRANTY` or `INTERESTED_NEW_WORK`.
- **Needs-Human Alerts (`needs_human_alert`):** Set `true` for `COMPLAINT`, `HANDOFF_HUMAN`, `CALLBACK_REQUESTED`, and `WRONG_NUMBER`; surfaced in the **Needs a human** action card on the Home tab.
- **Follow-up Tasks (`createTaskFromCall` & `PATCH /calls/:id/task`):** Creates a `Task` (`TODO`, `HIGH` priority, category `'Bee Follow-up'`, linked to the `Job`), assigns configured roles (`Job Dispatcher`, `Job Seller`, `Assigned Technician`, with fallback dispatcher & admin watcher), and dispatches **In-App**, **SMS**, and **Email** notifications.
- **Manual Outcome Override (`PATCH /calls/:id`):** Admins can override outcome tags directly; `parseOutcomeTags` recalculates `is_answered` and `needs_human_alert`.

---

## 9. Developing a New Bee Agent

Agents are created and edited in `frontend/src/pages/v2/bee/tabs/BeeAgentsTab.tsx` via a **3-step wizard** (capped at `bee_agent_limit`, default `5` per organization):

### 9.1 The 3-Step Agent Wizard

1. **Step 1 — Voice & Persona (`basics`)**
   - **Agent Name** (header) & **Persona Name** (in-call name, defaults to selected voice).
   - **Voice (`ELEVENLABS_VAPI_VOICES`):** 6 curated presets — Female (*Ashley*, *Monique*, *Hope*) and Male (*Brady*, *Daniel*, *Rich*) — with instant audio preview (`previewUrl` + `speechSynthesis` fallback).
   - **Language & Tone:** Currently `English (United States)`; 4 tone presets (*Warm, consultative, empathetic*; *Professional, direct, concise*; *Friendly, energetic, proactive*; *Supportive, reassuring, patient*).

2. **Step 2 — Call Flow (`conversation_flow`)**
   - Split-pane **Call Flow Builder** (`frontend/src/lib/bee/agentFlow.ts`, `AgentFlow` `v1` schema):
     - **Call Steps (`Step[]`):** Ordered nodes with `title`, `goal`, `line`, `mode` (`"exact"` = *Say it exactly* vs `"guide"` = *Use as a guide*), and optional `attachPlans` (lets the admin select which `BeeWarrantyPlan`s and whether the `10%` early-renewal discount can be offered in that step).
     - **Quick Step Templates:** One-click insertion for **Warranty offer** (`attachPlans: true`), **Renewal**, **Win-back**, and **Maintenance reminder**.
     - **Branches (`Branch[]`):** Edge transitions from any step: `next`, `goto` (jump to step), `objection` (jump to objection handler), `callback`, `transfer` (promise office follow-up & log task), `do_not_call`, or `end_call`.
     - **Objections (`Objection[]`):** Named objection handlers with customer example phrases, reply script, and `after` transition (defaults to `RETURN` = `"__return__"` = *Back to current step*).
     - **Guardrails & Rules:** 6 toggles (`short_replies`, `only_linked_prices`, `honor_stop`, `disclose_ai`, `handoff_upset`, `hide_internal`) plus `customRules`.
     - **18 Canonical Variables (`{{...}}`):** Autocompleted via `{` in `BeeScriptEditor` (`customer.*`, `agent.name`, `company.name`, `job.*`, `warranty.*`, `offer.early_discount`, `invoice.*`).
     - **Live Preview (`PreviewJobPicker`) & Validator (`validateFlow`):** Left/right live **"How it sounds"** preview populated from real company jobs (`GET /preview-jobs`, `GET /jobs/search`) or deterministic sample templates, plus BFS reachability and token validation.

3. **Step 3 — Test & Launch (`launch`)**
   - Pick a destination phone number (`testToNumber`), outbound line (`testFromNumber`), and a real company job (`includeSamples={false}`) to run a live **Trigger Test Call** (`POST /api/ai-farm/bee/agents/test-call`).
   - Save as **Save Draft** (`is_active: false`) or **Deploy Agent** (`is_active: true`).

### 9.2 Prompt Compilation & Voice-Engine Sync

On create/update (`POST /agents`, `PUT /agents/:id`):
1. Backend `compilePrompt(flow, plans)` (`backend/src/services/bee/agentFlow.ts`) compiles the structured flow and active `BeeWarrantyPlan`s into a deterministic system prompt (`# ROLE`, `# HOW TO USE THE CALL FLOW`, `# CALL FLOW`, `# OBJECTIONS`, `# RULES`, `# CUSTOMER CONTEXT`).
2. `BeeVoiceAdapter.syncAgentCreate` / `syncAgentUpdate` provisions or updates the assistant on the active voice engine (e.g., Vapi `POST /assistant` or `PATCH /assistant/:id`) and stores `vapi_assistant_id` and `voice_engine` on `beeVoiceAgent`.
3. At call time, `BeeVoiceAdapter.buildMergedMasterPrompt` injects live customer/job/warranty context (`# CUSTOMER CONTEXT`) and interpolates `steps[0].line` as the call's `firstMessage`. (Legacy agents without `flow.steps` fall back to `BEE_MASTER_PROMPT_TEMPLATE`.)

---

## 10. Warranty Plans, DNC Compliance & Usage Billing

- **Warranty Plans (`BeeWarrantyPlansTab.tsx`):** CRUD for approved `BeeWarrantyPlan` offerings (`name`, `price`, `unit`, `billing`, `len`, `covered`, `for`, `is_active`, and <=2 MB attachments) plus per-job-type included warranty durations and `call_threshold_days` (`PUT /job-type-warranties`).
- **DNC Registry (`BeeDncTab.tsx`):** Searchable registry (`GET/POST/DELETE /dnc`) storing blocked phone numbers, reason, and source (`manual` or automatic `DNC_REQUESTED` call opt-out).
- **Usage & Spend Caps (`BeeUsageMeterCard.tsx`, `BeeUsageModal.tsx`, `beeUsageConfig.ts`):**
  - Minutes are consumed in order: **Plan minutes** (Starter 200 min `$49/mo`, Growth 400 min `$99/mo`, Pro 600 min `$149/mo`, Scale 800 min `$249/mo`) → **Extra minute packs** (`250 min/$30`, `500 min/$55`, `1,000 min/$100`, rollover while active) → **Pay-as-you-go** (`$0.15/min` up to configurable spend cap `$25–$250` or custom `>= $5`).
  - Automatically pauses outbound dialing when prepaid minutes or the spend cap are exhausted (`paused_no_minutes` / `paused_cap_reached`). *(Note: `frontend/src/lib/api/beeUsage.ts` currently serves fixture data via `?beeUsage=...` pending live billing backend wiring.)*

---

## 11. API Reference Summary

All authenticated routes below are mounted under `/api/ai-farm/bee` (and `/api/bee`):

| Area | Method & Path | Purpose |
| :--- | :--- | :--- |
| **Activation & Home** | `GET /status`, `GET /activation-preview`, `PUT /status`, `GET /metrics` | Check readiness, preview backlog, activate/deactivate Bee, fetch KPIs & analytics (`range`: `7d`, `30d`, `60d`, `90d`, `today`, `yesterday`, `custom:YYYY-MM-DD:YYYY-MM-DD`). |
| **Call Queue** | `GET /queue`, `POST /queue/call-now`, `POST /queue/skip`, `PATCH /queue/:id/reschedule` | List screened queue (`scheduled`, `skipped`, `archived`, `all`), trigger immediate dial, skip, or reschedule. |
| **Call Logs** | `GET /calls`, `POST /calls/sync`, `GET /calls/:id`, `PATCH /calls/:id`, `POST /calls/:id/classify`, `PATCH /calls/:id/task` | Search/filter logs, reconcile pending calls, inspect transcript/audio, override outcome, re-run Stage 2 classifier, link follow-up task. |
| **Agents** | `GET /agents`, `POST /agents`, `PUT /agents/:id`, `DELETE /agents/:id`, `POST /agents/test-call`, `GET /preview-jobs`, `GET /jobs/search` | CRUD agents, sync to voice engine, run live test calls, fetch real/sample preview jobs. |
| **Plans & Warranties** | `GET/POST/PUT/DELETE /plans`, `GET/PUT /job-type-warranties`, `POST /warranties/sync` | Manage approved warranty plans, job-type rules, and manual warranty/queue sync. |
| **Settings, DNC & Telephony** | `GET/PUT /settings`, `GET/POST/DELETE /dnc`, `GET /phone-numbers`, `POST /phone-numbers/buy`, `DELETE /phone-numbers/:id` | Configure calling windows/skips/tasks, manage DNC registry, buy/release outbound numbers. |
| **Webhooks** | `POST /webhook`, `POST /webhooks/voice-engine` | Ingest voice engine `end-of-call-report` and inbound test payloads. |
