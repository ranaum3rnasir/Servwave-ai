# Bee Minutes & Admin CLI

Bee call minutes are tracked per organization in PostgreSQL (`bee_plans`, `bee_minute_accounts`, `bee_minute_ledger`) and deducted atomically when each Bee call finishes.

## Rounding & Deduction Order
- **Rounding rule (`MIN_BILLABLE_SECONDS = 1`)**: Calls with `duration_seconds <= 0` are billed `0` minutes. Calls `>= 1` second round **up** to the nearest whole minute (`Math.ceil(duration_seconds / 60)`).
- **Bucket order**: `plan` minutes -> `bulk` (extra) minutes -> `payg` (only when `payg_enabled = true` and within `payg_cap_cents`).
- **Idempotency**: `bee_minute_ledger` enforces `UNIQUE (call_id, bucket)`, so replayed call-completion webhooks never double-charge a call.
- **Dial gate**: `bee_can_dial(org_id)` checks whether plan, bulk, or PAYG headroom remains before dialing Expiring Jobs.

## Admin CLI Commands

Run from `backend/` using the service role / database credentials in `.env`:

```bash
npm run bee:minutes -- show --org <org_id|name>
npm run bee:minutes -- set-plan --org <org> --plan <starter|growth|pro|scale> [--minutes 600]
npm run bee:minutes -- add --org <org> --minutes 500 --reason "Bought 500 pack"
npm run bee:minutes -- remove --org <org> --minutes 100 --reason "Correction" [--force]
npm run bee:minutes -- payg --org <org> --enable|--disable [--rate-cents 15] [--cap-cents 5000]
npm run bee:minutes -- ledger --org <org> [--limit 50]
npm run bee:minutes -- reset-period --org <org>
```

All mutating commands support `--dry-run` and `--by <admin_name>` (default `cli:$USER`), print a before/after summary, and append an immutable row to `bee_minute_ledger`.

## Backfill Existing Completed Calls

To debit existing completed calls in the current billing period (idempotent, safe to re-run):

```bash
npm run bee:minutes:backfill -- [--org <org_id>] [--dry-run]
```
