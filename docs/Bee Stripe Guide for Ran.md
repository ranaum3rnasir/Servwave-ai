# Bee Minutes — Stripe Setup Guide (Collaborator Handoff)

This guide covers **everything needed on the Stripe Dashboard and environment variable side** to enable live payments for **Bee** (ServWave's AI calling agent):
1. **One-time Bulk Minute Pack purchases** (via Stripe Checkout)
2. **Pay-As-You-Go (PAYG) card saving & automatic off-session billing** (via Stripe SetupIntent + PaymentIntent)
3. **Self-serve card management** (via Stripe Customer Portal)

> **All application code (backend APIs, database migrations, webhooks, and frontend UI) is already implemented.**  
> You do **not** need to write or modify any application code. Once you complete the Stripe Dashboard steps below and share/configure the environment variables, Bee billing will work immediately.

---

## Important Rules Before You Start

1. **Platform Stripe Account vs. Stripe Connect:**
   - ServWave already uses Stripe Connect for *contractor-to-homeowner* invoicing (`STRIPE_WEBHOOK_SECRET_CONNECT`).
   - **Bee billing is ServWave-to-Organization (Platform billing).** Everything in this guide must be created on **Your account** (the main ServWave Stripe platform account), **not** on Connected accounts.
2. **Test Mode vs. Live Mode:**
   - Stripe keeps **Test Mode** and **Live Mode** completely separate (`sk_test_...` vs `sk_live_...`, `price_...`, `whsec_...`).
   - Do **not** mix Test keys with Live Price IDs or Test webhook secrets with Live keys.
   - Complete all steps in **Test Mode** first for staging/local QA, then repeat Steps 1–3 in **Live Mode** for production.

---

## Pricing & Billing Model Overview

| Item | Price | Rate | Stripe Mechanism |
|---|---:|---:|---|
| **250 Extra Minutes** (`p250`) | **$45.00** | $0.18 / min | One-time Checkout Session using `STRIPE_BEE_PRICE_P250` |
| **500 Extra Minutes** (`p500`) | **$80.00** | $0.16 / min | One-time Checkout Session using `STRIPE_BEE_PRICE_P500` |
| **1,000 Extra Minutes** (`p1000`) | **$140.00** | $0.14 / min | One-time Checkout Session using `STRIPE_BEE_PRICE_P1000` |
| **Pay-As-You-Go (PAYG)** | **$0.20 / min** | $0.20 / min | Off-session `PaymentIntent` (`amount` computed by backend) |

- **How PAYG charges are triggered (no Stripe Product required):**
  - Organizations save a card via Stripe Checkout in `setup` mode (creating a `SetupIntent`).
  - As calls occur after plan + bulk minutes are exhausted, the backend tracks unbilled PAYG spend.
  - The backend automatically charges the saved card off-session via `PaymentIntent` when unbilled PAYG reaches **$25.00 (`2500` cents)** mid-cycle, or at billing cycle end if unbilled PAYG is **≥ $0.50 (`50` cents)**.

---

## Step 1: Create the 3 Bulk Minute Products & Prices

In the Stripe Dashboard, go to **Product catalog → + Create product** and create **3 separate Products**, each with **one-time** USD pricing.

### Product 1 — 250 Minutes
- **Name:** `Bee Extra Minutes — 250 min`
- **Pricing model:** Standard pricing, **One-off** (not recurring)
- **Amount:** `$45.00` USD
- **Product Metadata (recommended):**
  - `pack_id`: `p250`
  - `minutes`: `250`
- Copy the generated **Price ID** (`price_...`) → this goes into `STRIPE_BEE_PRICE_P250`.

### Product 2 — 500 Minutes
- **Name:** `Bee Extra Minutes — 500 min`
- **Pricing model:** Standard pricing, **One-off**
- **Amount:** `$80.00` USD
- **Product Metadata (recommended):**
  - `pack_id`: `p500`
  - `minutes`: `500`
- Copy the generated **Price ID** (`price_...`) → this goes into `STRIPE_BEE_PRICE_P500`.

### Product 3 — 1,000 Minutes
- **Name:** `Bee Extra Minutes — 1,000 min`
- **Pricing model:** Standard pricing, **One-off**
- **Amount:** `$140.00` USD
- **Product Metadata (recommended):**
  - `pack_id`: `p1000`
  - `minutes`: `1000`
- Copy the generated **Price ID** (`price_...`) → this goes into `STRIPE_BEE_PRICE_P1000`.

> **Note:** Do **not** create a product or price for Pay-As-You-Go (`$0.20/min`). The backend calculates usage and creates `PaymentIntent` charges directly.

---

## Step 2: Enable Stripe Customer Portal

Users with a saved card can click **Manage card** in Bee to update/replace their payment method or view past payments via Stripe's hosted Customer Portal.

1. In Stripe Dashboard, go to **Settings → Billing → Customer portal** (direct link: `https://dashboard.stripe.com/settings/billing/portal` or `/test/settings/billing/portal`).
2. Click **Activate link** / **Save** to enable the default portal configuration.
3. Under **Payment methods**, ensure **Customers can update payment methods** is **enabled**.
4. Under **Invoice history** (optional but recommended), allow customers to view payment/invoice history.
5. Make sure a **Business name** and **Privacy policy / Terms URL** are filled in under **Settings → Business** if Stripe requires them before activating the portal.

---

## Step 3: Create the Platform Webhook Endpoint

The backend listens for Stripe events at:

```text
POST https://<YOUR_BACKEND_DOMAIN>/api/webhooks/stripe
```

*(For example, on Render: `https://your-servwave-backend.onrender.com/api/webhooks/stripe`)*

1. In Stripe Dashboard, go to **Developers → Webhooks → + Add endpoint**.
2. **Endpoint URL:** `https://<YOUR_BACKEND_DOMAIN>/api/webhooks/stripe`
3. **Listen to:** Select **Events on Your account** (Platform events — **do not** select "Events on Connected accounts").
4. **Select events to listen to** — subscribe to these **exact 4 events**:
   - `checkout.session.completed` — credits bulk minute packs after Checkout finishes, and attaches the saved payment method when a card is added in setup mode.
   - `setup_intent.succeeded` — saves/updates the organization's default card (`brand` and `last4`) for off-session PAYG charges.
   - `payment_intent.succeeded` — clears any failed-payment lock and confirms PAYG settlement.
   - `payment_intent.payment_failed` — flags the organization (`payg_payment_failed = true`) so Bee pauses PAYG dialing until the card is updated.
5. Click **Add endpoint**.
6. Reveal the **Signing secret** (`whsec_...`) → this goes into `STRIPE_WEBHOOK_SECRET`.

### What each webhook event updates in Bee

| Event | Trigger | Backend Action |
|---|---|---|
| `checkout.session.completed` (`mode=payment`) | Org buys 250 / 500 / 1,000 min pack | Credits `bulk_minutes_balance` + writes `bulk_add` row to `bee_minute_ledger` (idempotent on session ID) |
| `checkout.session.completed` (`mode=setup`) | Org completes "Add card" Checkout | Attaches payment method to customer as default + stores `bee_card_brand` / `bee_card_last4` |
| `setup_intent.succeeded` | Card setup succeeds | Persists `stripe_default_payment_method_id`, `bee_card_brand`, `bee_card_last4`, clears `payg_payment_failed` |
| `payment_intent.succeeded` | Off-session PAYG charge succeeds | Clears `payg_payment_failed` and confirms settlement |
| `payment_intent.payment_failed` | Off-session PAYG charge fails | Sets `payg_payment_failed = true` and blocks further PAYG dialing until card is updated |

---

## Step 4: Environment Variables to Configure (`backend/.env` & Render)

Add or update these **6 environment variables** in the backend environment (Render Dashboard → Environment, and `backend/.env` for local dev):

```env
# Stripe Platform API Key (sk_test_... for staging/local, sk_live_... for production)
STRIPE_SECRET_KEY=sk_...

# Platform Webhook Signing Secret from Step 3 (whsec_...)
STRIPE_WEBHOOK_SECRET=whsec_...

# One-time Price IDs from Step 1
STRIPE_BEE_PRICE_P250=price_...    # $45.00 (250 min)
STRIPE_BEE_PRICE_P500=price_...    # $80.00 (500 min)
STRIPE_BEE_PRICE_P1000=price_...   # $140.00 (1,000 min)

# Public URL of the frontend app (used for Stripe Checkout & Portal redirect URLs)
FRONTEND_APP_URL=https://app.servwave.ai
```

### Redirect URLs Used Automatically by the Backend
You do **not** need to configure these in Stripe — the backend passes them dynamically using `FRONTEND_APP_URL`:
- Pack purchase success: `${FRONTEND_APP_URL}/bee?usage=pack_success`
- Pack purchase cancelled: `${FRONTEND_APP_URL}/bee?usage=pack_cancelled`
- Card setup success: `${FRONTEND_APP_URL}/bee?usage=card_saved`
- Card setup cancelled: `${FRONTEND_APP_URL}/bee?usage=card_cancelled`
- Customer Portal return: `${FRONTEND_APP_URL}/bee`

> **Important:** `FRONTEND_APP_URL` must include `https://` (or `http://localhost:5173` locally) with **no trailing slash**.

---

## Step 5: Verification Checklist

### A. Local Testing with Stripe CLI
If testing against a local backend (`http://localhost:3000`):

```bash
stripe login
stripe listen --forward-to localhost:3000/api/webhooks/stripe
```

Copy the `whsec_...` printed by `stripe listen` into `backend/.env` as `STRIPE_WEBHOOK_SECRET`, set `FRONTEND_APP_URL=http://localhost:5173`, and restart the backend server.

### B. End-to-End Test Flow (in Test Mode)
1. **Bulk Minute Pack Purchase:**
   - Open Bee (`/bee`) → click **Bee minutes** → **Buy minutes** tab → select **500 min ($80)** → click **Buy 500 minutes · $80**.
   - Complete payment on Stripe Checkout using test card `4242 4242 4242 4242` (any future expiry + CVC).
   - **Expected:** Redirects to `/bee?usage=pack_success`; bulk balance increases by `+500 min`; `bee_minute_ledger` records a `bulk_add` entry.
2. **Add Card & Enable PAYG:**
   - Open **Bee minutes** → **Pay-as-you-go & cap** tab → click **Add card** (or **Enable PAYG**).
   - Complete Stripe Checkout (`setup` mode) with test card `4242 4242 4242 4242`.
   - **Expected:** Redirects to `/bee?usage=card_saved`; UI shows `•••• 4242` and allows toggling PAYG on and setting a spending cap.
3. **Manage Card (Customer Portal):**
   - Click **Manage card** in the PAYG tab.
   - **Expected:** Opens Stripe Customer Portal; clicking **Return** redirects back to `/bee`.
4. **PAYG Failure Handling (Optional):**
   - Trigger `payment_intent.payment_failed` via Stripe CLI (`stripe trigger payment_intent.payment_failed`) or use a declined test card.
   - **Expected:** UI displays a payment-failed warning banner prompting the org to update their card, and dialing is paused until resolved.

---

## Handoff Checklist for Collaborator

Once done, confirm the following values are set in Render / `.env`:
- [ ] `STRIPE_SECRET_KEY` set (Test key for staging, Live key for prod)
- [ ] `STRIPE_WEBHOOK_SECRET` set from the `/api/webhooks/stripe` platform endpoint
- [ ] `STRIPE_BEE_PRICE_P250` (`$45.00` one-time)
- [ ] `STRIPE_BEE_PRICE_P500` (`$80.00` one-time)
- [ ] `STRIPE_BEE_PRICE_P1000` (`$140.00` one-time)
- [ ] `FRONTEND_APP_URL` set to the deployed frontend origin (no trailing slash)
- [ ] Stripe Customer Portal activated in the corresponding mode (Test / Live)
- [ ] Webhook endpoint subscribed to all 4 events on **Your account**
