-- Restrict Bee plans to Scale only with 300 included minutes per cycle

INSERT INTO "bee_plans" ("id", "name", "tier", "monthly_minutes", "price_label", "active")
VALUES ('scale', 'Scale', 4, 300, '$249 / mo', TRUE)
ON CONFLICT ("id") DO UPDATE SET
  "name" = 'Scale',
  "tier" = 4,
  "monthly_minutes" = 300,
  "price_label" = '$249 / mo',
  "active" = TRUE,
  "updated_at" = NOW();

UPDATE "bee_minute_accounts"
SET
  "plan_id" = 'scale',
  "plan_minutes_total" = 300,
  "payg_rate_cents_per_min" = 20,
  "updated_at" = NOW();

DELETE FROM "bee_plans"
WHERE "id" IN ('starter', 'growth', 'pro');

ALTER TABLE "bee_minute_accounts"
  ALTER COLUMN "plan_id" SET DEFAULT 'scale',
  ALTER COLUMN "plan_minutes_total" SET DEFAULT 300,
  ALTER COLUMN "payg_rate_cents_per_min" SET DEFAULT 20;

CREATE OR REPLACE FUNCTION "bee_debit_call"(
  p_org_id UUID,
  p_call_id UUID,
  p_duration_seconds INTEGER
)
RETURNS TABLE (
  plan_used NUMERIC,
  bulk_used NUMERIC,
  payg_minutes NUMERIC,
  payg_cents INTEGER,
  remaining_total NUMERIC,
  exhausted BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_min_billable_seconds CONSTANT INTEGER := 1;
  v_billable_minutes NUMERIC := 0;
  v_acct "bee_minute_accounts"%ROWTYPE;
  v_plan_monthly INTEGER := 300;
  v_plan_left NUMERIC := 0;
  v_bulk_left NUMERIC := 0;
  v_take_plan NUMERIC := 0;
  v_take_bulk NUMERIC := 0;
  v_take_payg NUMERIC := 0;
  v_payg_cents INTEGER := 0;
  v_remaining_to_bill NUMERIC := 0;
  v_cap_headroom_cents INTEGER := 0;
  v_max_payg_mins NUMERIC := 0;
  v_exhausted BOOLEAN := FALSE;
  v_existing_count INTEGER := 0;
BEGIN
  IF p_duration_seconds IS NULL OR p_duration_seconds < c_min_billable_seconds THEN
    v_billable_minutes := 0;
  ELSE
    v_billable_minutes := CEIL(p_duration_seconds::NUMERIC / 60.0);
  END IF;

  -- Ensure account row exists and lock it
  INSERT INTO "bee_minute_accounts" (
    "organization_id", "plan_id", "period_start", "period_end",
    "plan_minutes_total", "plan_minutes_used", "bulk_minutes_balance",
    "payg_enabled", "payg_rate_cents_per_min", "payg_cap_cents", "payg_used_cents_this_period"
  )
  VALUES (
    p_org_id,
    'scale',
    date_trunc('month', NOW()),
    (date_trunc('month', NOW()) + INTERVAL '1 month' - INTERVAL '1 millisecond'),
    300, 0, 0, FALSE, 20, NULL, 0
  )
  ON CONFLICT ("organization_id") DO NOTHING;

  SELECT * INTO v_acct
  FROM "bee_minute_accounts"
  WHERE "organization_id" = p_org_id
  FOR UPDATE;

  -- Lazy period reset if current period has elapsed
  IF NOW() > v_acct."period_end" THEN
    SELECT COALESCE("monthly_minutes", v_acct."plan_minutes_total")
      INTO v_plan_monthly
    FROM "bee_plans"
    WHERE "id" = v_acct."plan_id";

    INSERT INTO "bee_minute_ledger" (
      "organization_id", "type", "bucket", "minutes_delta", "cents_delta", "actor", "reason"
    ) VALUES (
      p_org_id, 'plan_reset', 'plan', v_plan_monthly, 0, 'system', 'Automatic billing period reset'
    );

    UPDATE "bee_minute_accounts"
    SET
      "period_start" = date_trunc('month', NOW()),
      "period_end" = (date_trunc('month', NOW()) + INTERVAL '1 month' - INTERVAL '1 millisecond'),
      "plan_minutes_total" = v_plan_monthly,
      "plan_minutes_used" = 0,
      "payg_used_cents_this_period" = 0,
      "updated_at" = NOW()
    WHERE "organization_id" = p_org_id
    RETURNING * INTO v_acct;
  END IF;

  -- Idempotency check by call_id
  IF p_call_id IS NOT NULL THEN
    SELECT COUNT(*) INTO v_existing_count
    FROM "bee_minute_ledger"
    WHERE "call_id" = p_call_id;

    IF v_existing_count > 0 THEN
      RETURN QUERY
      SELECT
        COALESCE(SUM(CASE WHEN "bucket" = 'plan' THEN ABS("minutes_delta") ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN "bucket" = 'bulk' THEN ABS("minutes_delta") ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN "bucket" = 'payg' THEN ABS("minutes_delta") ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN "bucket" = 'payg' THEN "cents_delta" ELSE 0 END), 0)::INTEGER,
        GREATEST(0, v_acct."plan_minutes_total"::NUMERIC - v_acct."plan_minutes_used") + GREATEST(0, v_acct."bulk_minutes_balance"),
        FALSE
      FROM "bee_minute_ledger"
      WHERE "call_id" = p_call_id;
      RETURN;
    END IF;
  END IF;

  IF v_billable_minutes <= 0 THEN
    RETURN QUERY SELECT
      0::NUMERIC, 0::NUMERIC, 0::NUMERIC, 0::INTEGER,
      GREATEST(0, v_acct."plan_minutes_total"::NUMERIC - v_acct."plan_minutes_used") + GREATEST(0, v_acct."bulk_minutes_balance"),
      FALSE;
    RETURN;
  END IF;

  v_remaining_to_bill := v_billable_minutes;
  v_plan_left := GREATEST(0, v_acct."plan_minutes_total"::NUMERIC - v_acct."plan_minutes_used");
  v_bulk_left := GREATEST(0, v_acct."bulk_minutes_balance");

  -- 1. Plan minutes
  IF v_plan_left > 0 AND v_remaining_to_bill > 0 THEN
    v_take_plan := LEAST(v_plan_left, v_remaining_to_bill);
    v_remaining_to_bill := v_remaining_to_bill - v_take_plan;
  END IF;

  -- 2. Bulk minutes
  IF v_bulk_left > 0 AND v_remaining_to_bill > 0 THEN
    v_take_bulk := LEAST(v_bulk_left, v_remaining_to_bill);
    v_remaining_to_bill := v_remaining_to_bill - v_take_bulk;
  END IF;

  -- 3. Pay-as-you-go
  IF v_remaining_to_bill > 0 THEN
    IF v_acct."payg_enabled" AND v_acct."payg_rate_cents_per_min" > 0 THEN
      IF v_acct."payg_cap_cents" IS NULL THEN
        v_take_payg := v_remaining_to_bill;
      ELSE
        v_cap_headroom_cents := GREATEST(0, v_acct."payg_cap_cents" - v_acct."payg_used_cents_this_period");
        v_max_payg_mins := FLOOR(v_cap_headroom_cents::NUMERIC / v_acct."payg_rate_cents_per_min"::NUMERIC);
        v_take_payg := LEAST(v_remaining_to_bill, v_max_payg_mins);
      END IF;
      v_payg_cents := ROUND(v_take_payg * v_acct."payg_rate_cents_per_min")::INTEGER;
      v_remaining_to_bill := v_remaining_to_bill - v_take_payg;
      IF v_remaining_to_bill > 0 THEN
        v_exhausted := TRUE;
      END IF;
    ELSE
      v_exhausted := TRUE;
    END IF;
  END IF;

  -- Write ledger rows
  IF v_take_plan > 0 THEN
    INSERT INTO "bee_minute_ledger" (
      "organization_id", "type", "bucket", "minutes_delta", "cents_delta", "call_id", "actor", "reason"
    ) VALUES (
      p_org_id, 'call_debit', 'plan', -v_take_plan, 0, p_call_id, 'system', 'Bee call debit (plan)'
    );
  END IF;

  IF v_take_bulk > 0 THEN
    INSERT INTO "bee_minute_ledger" (
      "organization_id", "type", "bucket", "minutes_delta", "cents_delta", "call_id", "actor", "reason"
    ) VALUES (
      p_org_id, 'call_debit', 'bulk', -v_take_bulk, 0, p_call_id, 'system', 'Bee call debit (bulk)'
    );
  END IF;

  IF v_take_payg > 0 THEN
    INSERT INTO "bee_minute_ledger" (
      "organization_id", "type", "bucket", "minutes_delta", "cents_delta", "call_id", "actor", "reason"
    ) VALUES (
      p_org_id, 'payg_charge', 'payg', -v_take_payg, v_payg_cents, p_call_id, 'system', 'Bee call debit (payg)'
    );
  END IF;

  UPDATE "bee_minute_accounts"
  SET
    "plan_minutes_used" = "plan_minutes_used" + v_take_plan,
    "bulk_minutes_balance" = GREATEST(0, "bulk_minutes_balance" - v_take_bulk),
    "payg_used_cents_this_period" = "payg_used_cents_this_period" + v_payg_cents,
    "updated_at" = NOW()
  WHERE "organization_id" = p_org_id
  RETURNING * INTO v_acct;

  RETURN QUERY SELECT
    v_take_plan,
    v_take_bulk,
    v_take_payg,
    v_payg_cents,
    GREATEST(0, v_acct."plan_minutes_total"::NUMERIC - v_acct."plan_minutes_used") + GREATEST(0, v_acct."bulk_minutes_balance"),
    v_exhausted;
END;
$$;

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
