# Bee Minutes & PAYG — Step-by-Step Stripe Integration Guide

This guide splits the work cleanly into:
- **Part 1 (Stripe Collaborator):** Everything to configure in the **Stripe Dashboard** and add to **`backend/.env`** (no app code required).
- **Part 2 (App Codebase — Backend & Frontend):** The exact code changes needed in this repository so that once the `.env` keys are added, **Bulk Minute Purchases** and **Pay-As-You-Go (PAYG)** work end-to-end.

> **Current Bee Setup:** Bee is offered on the **Scale** plan (`300` monthly minutes included). The **Bee minutes & spending** modal (`BeeUsageModal.tsx`) has two tabs: **Buy minutes** (`250 min / $45`, `500 min / $80`, `1,000 min / $140`) and **Pay-as-you-go & cap** (`$0.20/min`).
>
> **Important:** ServWave already has **Stripe Connect** (`Organization.stripe_account_id`) for contractors charging *their* customers. Bee billing is **Platform billing** (ServWave charging the *organization* itself), so it must use a **Platform Stripe Customer (`cus_...`)** — never `stripeAccount` (Connect).

---

## Part 1 — Collaborator Checklist (Stripe Dashboard + `.env` Only)

Complete Steps 1–4 in **Stripe Test Mode** first, then repeat in **Live Mode** for production.

### Step 1: Create the 3 Bulk Minute Products in Stripe
Go to **Stripe Dashboard → Product catalog → + Add product** and create these **3 one-time** products:

| Pack ID | Product Name | Price (USD) | Billing | Metadata (on Price/Product) | Save the Price ID as |
|---|---|---|---|---|---|
| `p250` | `Bee Extra Minutes — 250 min` | `$45.00` | One-time | `pack_id=p250`, `minutes=250` | `STRIPE_BEE_PRICE_P250` |
| `p500` | `Bee Extra Minutes — 500 min` | `$80.00` | One-time | `pack_id=p500`, `minutes=500` | `STRIPE_BEE_PRICE_P500` |
| `p1000` | `Bee Extra Minutes — 1,000 min` | `$140.00` | One-time | `pack_id=p1000`, `minutes=1000` | `STRIPE_BEE_PRICE_P1000` |

*(No separate Stripe Price is required for PAYG — the backend charges the exact accumulated unbilled cents off-session via `PaymentIntent`.)*

### Step 2: Enable Stripe Customer Portal
Go to **Stripe Dashboard → Settings → Billing → Customer portal**:
- Activate the portal link/settings so organization admins can update or replace their saved payment method (`card`).
- Allow customers to **update payment methods** and **view invoice/payment history**.

### Step 3: Create the Platform Webhook Endpoint
Go to **Stripe Dashboard → Developers → Webhooks → + Add endpoint**:
- **Endpoint URL:**
  - Production / Staging: `https://<your-backend-domain>/api/webhooks/stripe`
  - Local testing: use `stripe listen --forward-to localhost:3000/api/webhooks/stripe`
- **Listen to events on:** **Your account** (Platform events, **not** Connected accounts).
- **Select these 4 events:**
  1. `checkout.session.completed` — credits bulk minute packs & saves card from `setup` mode
  2. `setup_intent.succeeded` — confirms saved card for off-session PAYG
  3. `payment_intent.succeeded` — confirms off-session PAYG settlement charge
  4. `payment_intent.payment_failed` — pauses Bee dialing if a PAYG charge fails
- Copy the **Signing secret** (`whsec_...`).

### Step 4: Add These Variables to `backend/.env` (and Render)
Once Steps 1–3 are done, add (or share) these exact environment variables:

```env
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_BEE_PRICE_P250=price_...
STRIPE_BEE_PRICE_P500=price_...
STRIPE_BEE_PRICE_P1000=price_...
FRONTEND_APP_URL=http://localhost:5173
```
*(In production on Render, set `FRONTEND_APP_URL=https://<your-vercel-app-domain>` and use `sk_live_...`, `whsec_...`, and live `price_...` IDs.)*

---

## Part 2 — Codebase Changes Needed (Backend & Frontend)

Once the `.env` variables from Part 1 are ready, the following changes wire Stripe into Bee:

### Step 1: Database Schema & Migration (`backend/prisma/schema.prisma`)
Add platform billing columns (kept separate from Connect `stripe_account_id`):
1. **`Organization`:**
   - `stripe_customer_id String? @unique` (`cus_...`)
   - `stripe_default_payment_method_id String?` (`pm_...`)
   - `bee_card_brand String?` (e.g. `"visa"`)
   - `bee_card_last4 String?` (e.g. `"4242"`)
2. **`BeeMinuteAccount`:**
   - `payg_billed_cents_this_period Int @default(0)` (prevents double-billing PAYG)
   - `payg_payment_failed Boolean @default(false)` (blocks `bee_can_dial` until card is updated)
3. **`BeeMinuteLedger`:**
   - `stripe_checkout_session_id String? @unique` (idempotency for bulk pack webhooks)
   - `stripe_payment_intent_id String?`

Run `npx prisma migrate dev --name bee_stripe_billing` and `npx prisma generate`.

### Step 2: Env Validation (`backend/src/config/env.ts`)
`STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are already in `env.ts`. Add:
- `STRIPE_BEE_PRICE_P250: z.string().trim().optional()`
- `STRIPE_BEE_PRICE_P500: z.string().trim().optional()`
- `STRIPE_BEE_PRICE_P1000: z.string().trim().optional()`
- `FRONTEND_APP_URL: z.string().trim().optional()`

### Step 3: Backend Stripe Service (`backend/src/services/bee/beeStripeService.ts`)
Create a service using the platform `Stripe` client (`env.STRIPE_SECRET_KEY`, without `stripeAccount`):
- **`ensureStripeCustomerForOrg(orgId)`:** Creates `stripe.customers.create(...)` if `Organization.stripe_customer_id` is null and saves it.
- **`createBulkPackCheckoutSession(orgId, packId)`:** Maps `'p250' | 'p500' | 'p1000'` to `env.STRIPE_BEE_PRICE_*`, creates a `stripe.checkout.sessions.create({ mode: 'payment', customer, line_items: [{ price, quantity: 1 }], payment_intent_data: { setup_future_usage: 'off_session' }, metadata: { kind: 'bee_minute_pack', organizationId, packId, minutes } })`, and returns `session.url`.
- **`createCardSetupCheckoutSession(orgId)`:** Creates `stripe.checkout.sessions.create({ mode: 'setup', customer, payment_method_types: ['card'], metadata: { kind: 'bee_card_setup', organizationId } })` and returns `session.url`.
- **`createBillingPortalSession(orgId)`:** Calls `stripe.billingPortal.sessions.create({ customer, return_url })` and returns `session.url`.
- **`settleUnbilledPayg(orgId)`:** Computes `unbilledCents = payg_used_cents_this_period - payg_billed_cents_this_period`. If `unbilledCents >= 2500` (`$25` mid-cycle threshold) — or `>= 50` (`$0.50` Stripe minimum) during `resetPeriod` — charges `stripe.paymentIntents.create({ amount: unbilledCents, currency: 'usd', customer, payment_method, off_session: true, confirm: true, metadata: { kind: 'bee_payg_settlement', organizationId } })` and increments `payg_billed_cents_this_period`.

### Step 4: Backend Routes & Controller (`backend/src/routes/bee.routes.ts`, `backend/src/controllers/bee.controller.ts`)
- Add admin-only routes (`requireBeeAdmin`):
  - `POST /api/ai-farm/bee/usage/checkout-pack` → returns `{ ok: true, checkoutUrl }`
  - `POST /api/ai-farm/bee/usage/setup-card` → returns `{ ok: true, checkoutUrl }`
  - `POST /api/ai-farm/bee/usage/portal` → returns `{ ok: true, portalUrl }`
- Update `PUT /api/ai-farm/bee/usage/payg` (`updateBeePayg`):
  - Reject `enabled: true` with `400` if `Organization.stripe_default_payment_method_id` is null (`"Add a payment method before enabling Pay-as-you-go."`).
- Update `BeeMinutesService.getUsageSummary`:
  - Include `paymentMethod: { hasCard, brand, last4 }` and `paygPaymentFailed` in the `usage` response.
- Update `BeeMinutesService.debitCall` & `resetPeriod`:
  - Trigger `settleUnbilledPayg(orgId)` asynchronously when `unbilledCents >= 2500` after a PAYG debit, and settle any remaining `unbilledCents >= 50` before resetting `payg_used_cents_this_period` at cycle end.

### Step 5: Webhook Handler (`backend/src/controllers/webhook.controller.ts`)
Add a platform Bee branch in `resolveOrgFromEvent` / `processStripeEvent` (remember: platform events have no `event.account`):
- **`checkout.session.completed` (`metadata.kind === 'bee_minute_pack'`):**
  - Verify `payment_status === 'paid'`.
  - In a Prisma `$transaction`, check `beeMinuteLedger` for `stripe_checkout_session_id === session.id` (idempotency), increment `bee_minute_accounts.bulk_minutes_balance` by `minutes`, and insert a `bulk_add` ledger row (`actor: 'stripe'`).
- **`checkout.session.completed` (`metadata.kind === 'bee_card_setup'`):**
  - Fetch the `SetupIntent` (`expand: ['payment_method']`), set it as the customer's `invoice_settings.default_payment_method`, save `stripe_default_payment_method_id`, `bee_card_brand`, `bee_card_last4` on `Organization`, and reset `payg_payment_failed = false`.
- **`payment_intent.payment_failed` (`metadata.kind === 'bee_payg_settlement'`):**
  - Set `bee_minute_accounts.payg_payment_failed = true` so `bee_can_dial` pauses dialing until the card is updated.

### Step 6: Frontend Updates (`frontend/src/lib/api/beeUsage.ts`, `frontend/src/pages/v2/bee/components/BeeUsageModal.tsx`, `BeeAgentView.tsx`)
- **`beeUsage.ts`:**
  - Update `usePurchaseBeePackMutation` to call `POST /api/ai-farm/bee/usage/checkout-pack` and redirect `window.location.href = res.checkoutUrl`.
  - Add `useSetupBeeCardMutation` (`POST /usage/setup-card`) and `useBeeBillingPortalMutation` (`POST /usage/portal`).
- **`BeeUsageModal.tsx`:**
  - In **Pay-as-you-go & cap**, show the saved card (`Visa •••• 4242` + **Manage card** button) or an **Add card** button if no card is saved.
  - Disable turning PAYG **On** until `usage.paymentMethod?.hasCard` is `true`.
  - If `usage.paygPaymentFailed` is `true`, show a warning banner prompting the admin to update their card.
- **`BeeAgentView.tsx`:**
  - On return from Stripe (`?usage=pack_success` or `?usage=card_saved`), invalidate `BEE_USAGE_QUERY_KEY`, show a success toast, and clean the URL query param.

---

## Part 3 — Verification Checklist

- [ ] Forward webhooks locally: `stripe listen --forward-to localhost:3000/api/webhooks/stripe`.
- [ ] Buy each pack (`p250`, `p500`, `p1000`) in Stripe Test Mode → verify `bulk_minutes_balance` increases and the header meter updates.
- [ ] Replay the same `checkout.session.completed` webhook twice → verify minutes are credited only once.
- [ ] Try enabling PAYG without a saved card → verify `400` error / disabled toggle.
- [ ] Save a test card (`4242...`), enable PAYG with a `$25+` cap, simulate PAYG usage crossing `$25` → verify off-session `PaymentIntent` succeeds and `payg_billed_cents_this_period` updates.
- [ ] Test a declined card (`pm_card_chargeDeclined`) → verify `payg_payment_failed = true` and `bee_can_dial` pauses dialing.
