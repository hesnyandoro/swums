# Spec invariants

Traceability catalog for the consolidated build plan, Section 6. CI checks that `INV-01` through `INV-21` each have a row, that every `implemented` row has a tagged test, and that every `INV-xx` tag in tests is a row in this file.

`INV-03` is implemented for the CI config guard (max retries, dead-letter queue, 14-day retention, production `workers.dev` and preview URLs off). B1.04 extends that guard so test and production do not share Hyperdrive configs, R2 buckets, or queues, and so the production as-of clock stays off. B1.13 adds the inbox retry delay sequence (`message.retry({ delaySeconds })` with 1, 2, 5, 10, 30 minutes then hourly) in `apps/api/src/modules/payments/retry.ts` and `inbox-consumer.ts`, tagged in `tests/ingestion-inv01-inv03.test.ts`. B1.14 adds the DLQ side in `apps/api/src/modules/payments/dlq.ts` (tagged in `tests/dead-letters-inv03-inv04.test.ts` and `tests/queue-policy.test.ts`): the DLQ consumer writes `dead-letter/<queue>/YYYY-MM-DD/<id>.json` to R2 and never touches Postgres.

`INV-04` is implemented by B1.14 in `apps/api/src/modules/payments/dead-letters.ts` and tagged in `tests/dead-letters-inv03-inv04.test.ts`: listing reads R2 only (works with Hyperdrive throwing), replay re-enqueues the original inbox message and writes a `dead-letter-handled/` marker, dismiss requires a reason and never rewrites the dead-letter object. Cleanup of handled objects after ~12 months remains B2.10.

`INV-09` is implemented by B1.06 in `apps/api/src/modules/billing/` and tagged in `tests/billing-tariff.test.ts`: the §7.1 golden water-charge table, §11 (1) and (2) rounding (720.135 → 720; 787.5 → 788), and the catch-up amounts 6,740, 4,748, 4,970, 10,110 and 1,200 priced from their slice day counts.

`INV-10` is implemented by B1.07 in `apps/api/src/modules/billing/catchup.ts` and tagged in `tests/billing-catchup.test.ts`: `round_date` (the 25th for readings on the 22nd–28th, otherwise the admin-assigned 25th), 25th-to-25th slicing with the first period starting at T, day counts (including short and leap February), and golden catch-up cases 1–5 from reading dates to billed totals (6,740 not 7,170; 4,748 not 5,042; 4,970; 10,110; 1,200).

`INV-02` is implemented by B1.12 in `apps/api/src/modules/payments/` and tagged in `tests/callbacks-inv02.test.ts`: constant-time path-token checks, raw body to R2 then `mpesa-inbox` (both awaited; R2 failure skips enqueue), queue payload references the R2 key, Daraja success with a throwing Hyperdrive binding and no Postgres on the request path, and no `ctx.waitUntil`.

`INV-01` is implemented by B1.13 in `apps/api/src/modules/payments/inbox-consumer.ts` and `ingest.ts`, tagged in `tests/ingestion-inv01-inv03.test.ts`: one transaction locks the account, inserts Payment `ON CONFLICT (transaction_ref) DO NOTHING`, posts the PAYMENT ledger entry, runs FIFO allocation, and inserts a RECEIPT notification unique per payment; duplicates and concurrent identical TransIDs create one payment and one ledger entry; a crash mid-transaction rolls back and a retry completes cleanly; unmatched BillRef and Till stay `UNMATCHED` with no ledger; STK amount/phone mismatches stay `UNMATCHED` with `INTENT_MISMATCH`; receipt SMS enqueue runs only after commit. B1.16 (`stk-push.ts`, `daraja-client.ts`, `stk-query-job.ts`, tagged in `tests/stk-push-b116.test.ts`) adds initiate + Query/EXPIRED and keeps late callbacks after `EXPIRED` on the same INV-01 ingest path so money is never lost.

`INV-05` and `INV-06` are implemented by B1.08 in `db/migrations/` (Schema B) and tagged in `tests/schema-b.test.ts`: `app_rw` has INSERT/SELECT only on ledger, allocations and payment corrections; append-only triggers block UPDATE/DELETE; posted invoices and lines are immutable by trigger; `InvoiceLine.amount_kes` is `NUMERIC(14,3)` so §11 water/rounding lines store exactly; ADJUSTMENT, DEPOSIT_OFFSET and REFUND ledger inserts fail; deposit stays 0.

`INV-07` is implemented by B1.11 in `apps/api/src/modules/ledger/` and tagged in `tests/ledger-allocation.test.ts`: append-only ledger posts with exact NUMERIC(14,2) arithmetic; balance is always `SUM(ledger)`; allocation is oldest-first (opening balance / invoice / debit note, then late fees) with account-row locking; no unallocated credit while a debit remains unpaid; overpayment credit carries forward and auto-allocates to a later invoice; concurrent and idempotent posts do not double-allocate. B1.17 extends INV-07 for payment moves in `apps/api/src/modules/payments/corrections.ts` (tagged in `tests/corrections-b117.test.ts`): REASSIGN locks both accounts in id order, reverses source allocations, posts PAYMENT_REVERSAL, and re-allocates on source and target without deadlock.

`INV-08` is implemented by B1.17 in `apps/api/src/modules/payments/corrections.ts` and tagged in `tests/corrections-b117.test.ts`: a waiver reverses allocations on the LATE_FEE debit, posts a CREDIT_NOTE with `late_fee_id`, allocates that credit only to the fee, sets `LateFee.status = WAIVED`, then re-runs FIFO so freed credit goes to the oldest unpaid debit; a second waiver is rejected. Credit and debit notes, payment REVERSE, and REASSIGN are append-only (INV-08 / INV-05): posted ledger and allocation rows are never updated or deleted.

`INV-16` is implemented for the pure `iat` check by B1.10 in `apps/api/src/auth/iat-check.ts` and tagged in `tests/auth-iat.test.ts` (and the portal middleware path in `tests/auth-principal.test.ts`): reject only when `iat < floor(epoch_seconds(linked_at)) − 2`. The end-to-end unlink/relink database test and `signOut({scope:'others'})` order remain B3.01 / F3.4.

`INV-17` is implemented by B1.10 in `apps/api/src/auth/middleware.ts` and `ownership.ts`, tagged in `tests/auth-principal.test.ts`: staff routes accept only the Access token, `/portal/*` accepts only the Supabase token, and object-level ownership returns 404/403 for another customer's resource.

`INV-19` is implemented by B2.01 in `apps/api/src/modules/readings/` and tagged in `tests/readings-inv19.test.ts`: `Idempotency-Key` / `client_reading_id` upserts return the stored record without duplicates; a second distinct key for the same meter and round is `PENDING` with `DUPLICATE`; approving supersedes peers and reread sets `REREAD_REQUESTED`; a billing run past `DRAFT` returns `PERIOD_LOCKED`; the server recomputes consumption with rollover `(10^dial_digits − previous) + current`, negative, and high-consumption flags; dial values keep up to 3 decimals (`NUMERIC(12,3)`, D5); photo upload uses an injectable R2 presign stub.

Every other invariant is pending its owning item.

| ID | Status | Owning item | Invariant |
| --- | --- | --- | --- |
| INV-01 | implemented | B1.13 | Atomic ingestion: one transaction locks the account, inserts Payment, posts the ledger entry, allocates, and writes the receipt row; SMS is enqueued only after commit. |
| INV-02 | implemented | B1.12 | Queue first: raw body to R2, then to mpesa-inbox, both awaited, before Daraja gets success. No Postgres on the request path. Never ctx.waitUntil. |
| INV-03 | implemented | B1.01, B1.04, B1.13, B1.14 | Queue retries and DLQ: max_retries 100, 14-day retention, env-separated DLQs. CI guard covers config and environment separation; B1.13 inbox consumer uses the 1/2/5/10/30 min then hourly delay sequence; B1.14 DLQ consumer writes R2 dead-letter objects (no Postgres). |
| INV-04 | implemented | B1.14 | Dead-letter handled state lives in R2 under dead-letter-handled/. The object is never rewritten. Listing uses R2 only. Cleanup of handled objects after about 12 months remains B2.10. |
| INV-05 | implemented | B1.08 | Append-only ledger, allocations, and posted invoices. app_rw has INSERT and SELECT only on the protected tables. |
| INV-06 | implemented | B1.08 | ADJUSTMENT, DEPOSIT_OFFSET, and REFUND are rejected at launch. No deposit. |
| INV-07 | implemented | B1.11, B1.17 | Allocation is oldest first, invoices then late fees, with the available-credit formula, locking accounts in id order. Payment moves lock both accounts in id order. |
| INV-08 | implemented | B1.17 | A waiver reverses allocations, posts the credit note, sets WAIVED, and re-runs allocation in one transaction. A second waiver is rejected. |
| INV-09 | implemented | B1.06 | Money is NUMERIC, never a float. The invoice total rounds half-up to whole shillings, with a ROUNDING line. |
| INV-10 | implemented | B1.07 | Catch-up billing: one invoice, one WATER line per 25th-to-25th slice, remainder on the last slice. |
| INV-11 | pending | B2.09 | Late-fee lateness uses the start of the day after the due date in Africa/Nairobi. Only the invoice counts. One fee per invoice. |
| INV-12 | pending | B2.09 | Late-fee safe-to-run gates: queue backlog or open dead letters, undismissed UNMATCHED, and statement coverage. Skip reason is logged. |
| INV-13 | pending | B2.04 | Reconciliation covers PAYBILL and STK_PUSH only. CASH, BANK, and TILL are never differences. covered_through is stored per import. |
| INV-14 | pending | B2.03 | delivered_at is set by the delivery-report HTTP handler on the first final Success and is never overwritten. |
| INV-15 | pending | B2.02 | Notification idempotency: bills and reminders unique per account and period; receipts unique per payment. The sweeper re-enqueues PENDING after 15 minutes. |
| INV-16 | implemented | B1.10 | Pure iat check: reject only when iat is below floor(linked_at) minus 2 seconds. Link/unlink and client signOut order remain B3.01 / F3.4. |
| INV-17 | implemented | B1.10 | Staff routes accept only the Access token. /portal/* accepts only the Supabase token. Object-level checks on every portal call. |
| INV-18 | pending | B2.06 | One non-cancelled billing run per period. Posting is one transaction per account and is blocked without a fresh dump. |
| INV-19 | implemented | B2.01 | Reading ingestion upserts on Idempotency-Key. A second reading is DUPLICATE. A locked period returns PERIOD_LOCKED. The server recomputes consumption. |
| INV-20 | pending | B2.09 | The disconnection list is a query: a late invoice still unpaid, with notice proof. Unpaid late fees or debit notes alone do not list an account. |
| INV-21 | pending | B2.10 | Nightly ledger check: balance equals the sum of the ledger; every CONFIRMED payment has a ledger entry; no unallocated credit while an invoice is unpaid. |
