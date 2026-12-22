-- Add platform Stripe billing columns for Bee minutes & PAYG

ALTER TABLE "organizations"
  ADD COLUMN IF NOT EXISTS "stripe_customer_id" TEXT,
  ADD COLUMN IF NOT EXISTS "stripe_default_payment_method_id" TEXT,
  ADD COLUMN IF NOT EXISTS "bee_card_brand" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "bee_card_last4" VARCHAR(4);

CREATE UNIQUE INDEX IF NOT EXISTS "organizations_stripe_customer_id_key"
  ON "organizations"("stripe_customer_id");

ALTER TABLE "bee_minute_accounts"
  ADD COLUMN IF NOT EXISTS "payg_billed_cents_this_period" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "payg_payment_failed" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "bee_minute_ledger"
  ADD COLUMN IF NOT EXISTS "stripe_checkout_session_id" TEXT,
  ADD COLUMN IF NOT EXISTS "stripe_payment_intent_id" VARCHAR(128);

CREATE UNIQUE INDEX IF NOT EXISTS "bee_minute_ledger_stripe_checkout_session_id_key"
  ON "bee_minute_ledger"("stripe_checkout_session_id");

CREATE OR REPLACE FUNCTION "bee_can_dial"(p_org_id UUID)
RETURNS TABLE (
  can_dial BOOLEAN,
  reason TEXT,
  plan_left NUMERIC,
  bulk_balance NUMERIC,
  payg_headroom_cents INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_acct "bee_minute_accounts"%ROWTYPE;
  v_plan_left NUMERIC := 0;
  v_bulk NUMERIC := 0;
  v_headroom INTEGER := 0;
BEGIN
  SELECT * INTO v_acct
  FROM "bee_minute_accounts"
  WHERE "organization_id" = p_org_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT TRUE, 'OK'::TEXT, 300::NUMERIC, 0::NUMERIC, 0::INTEGER;
    RETURN;
  END IF;

  IF NOW() > v_acct."period_end" THEN
    IF v_acct."payg_payment_failed" THEN
      RETURN QUERY SELECT FALSE, 'PAYG payment failed — update card'::TEXT, 0::NUMERIC, 0::NUMERIC, 0::INTEGER;
      RETURN;
    END IF;
    RETURN QUERY SELECT TRUE, 'OK (new period)'::TEXT, v_acct."plan_minutes_total"::NUMERIC, GREATEST(0, v_acct."bulk_minutes_balance"), 0::INTEGER;
    RETURN;
  END IF;

  v_plan_left := GREATEST(0, v_acct."plan_minutes_total"::NUMERIC - v_acct."plan_minutes_used");
  v_bulk := GREATEST(0, v_acct."bulk_minutes_balance");

  IF v_plan_left > 0 OR v_bulk > 0 THEN
    RETURN QUERY SELECT TRUE, 'OK'::TEXT, v_plan_left, v_bulk, 0::INTEGER;
    RETURN;
  END IF;

  IF v_acct."payg_enabled" THEN
    IF v_acct."payg_payment_failed" THEN
      RETURN QUERY SELECT FALSE, 'PAYG payment failed — update card'::TEXT, 0::NUMERIC, 0::NUMERIC, 0::INTEGER;
      RETURN;
    END IF;
    IF v_acct."payg_cap_cents" IS NULL THEN
      RETURN QUERY SELECT TRUE, 'OK (PAYG uncapped)'::TEXT, 0::NUMERIC, 0::NUMERIC, 999999999::INTEGER;
      RETURN;
    END IF;
    v_headroom := GREATEST(0, v_acct."payg_cap_cents" - v_acct."payg_used_cents_this_period");
    IF v_headroom >= v_acct."payg_rate_cents_per_min" THEN
      RETURN QUERY SELECT TRUE, 'OK (PAYG)'::TEXT, 0::NUMERIC, 0::NUMERIC, v_headroom;
      RETURN;
    END IF;
    RETURN QUERY SELECT FALSE, 'PAYG spend cap reached'::TEXT, 0::NUMERIC, 0::NUMERIC, 0::INTEGER;
    RETURN;
  END IF;

  RETURN QUERY SELECT FALSE, 'Out of Bee minutes'::TEXT, 0::NUMERIC, 0::NUMERIC, 0::INTEGER;
END;
$$;
