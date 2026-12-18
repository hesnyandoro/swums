# Day-1 verification record (B3.06)

Evidence log for every **§15 “Verify on day 1”** item in `spec_r4.txt` and every **Phase 1 exit check** in the consolidated build plan.  
**Public repo rule:** never paste real secrets, API keys, tokens, or resident PII. Use placeholders and synthetic/masked data only.

Date (Africa/Nairobi): _______________  
Environment: ☐ local Docker ☐ test Worker / Neon ☐ `swums-prod` (team phones / synthetic only)  
Operator: _______________

---

## A. Spec §15 — Verify on day 1

### A1. Production Postgres version and extensions

- [ ] Pass · [ ] Fail · [ ] N/A  
**Command / evidence**

```sh
# From a deployed Worker or session-pooler client (no secrets in git):
psql "$DATABASE_URL" -c "SHOW server_version;"
psql "$DATABASE_URL" -c "SELECT extname, extversion FROM pg_extension ORDER BY 1;"
```

**Record:** server_version = _______________ · pinned image / Neon major = _______________  
**Evidence link / path:** _______________  
**Notes:** Write results into `docs/environments.md` (already started in B1.04).

### A2. Hyperdrive → Supabase IPv6 direct host (or session-pooler fallback)

- [ ] Pass · [ ] Fail · [ ] N/A  
**Command / evidence**

```sh
# After Hyperdrive config points at db.<ref>.supabase.co:5432 (direct) or session pooler:
curl -sS -H "CF-Access-Jwt-Assertion: $STAFF_ACCESS_TOKEN" \
  "$BASE_URL/admin/me"
# Confirm Worker log shows a successful SQL round-trip (request id _______________).
```

**Outcome:** ☐ direct host OK · ☐ switched to session-pooler · ☐ TLS verify-full set  
**Evidence:** _______________

### A3. Supabase Data API off (or RLS deny-all) with Auth still working

- [ ] Pass · [ ] Fail · [ ] N/A  
**Checks**

- [ ] Data API toggle off (or RLS deny-all on every public table; `anon`/`authenticated` revoked)  
- [ ] Supabase Auth phone OTP still works for **team phones only**  

**Dashboard URL (no secrets):** _______________  
**Evidence:** _______________

### A4. First nightly dump (session pooler → encrypted EU R2) + local `pg_restore`

- [ ] Pass · [ ] Fail · [ ] N/A  
**Commands**

```sh
# After the GitHub Actions dump workflow runs (private secrets on the runner):
# 1) Confirm object key under the EU backup bucket (name not committed).
# 2) Restore drill:
./scripts/restore-drill   # or follow docs/restore.md when present
```

**Dump object key (redacted):** `backups/…/________.dump.age`  
**Restore drill result file:** _______________  
**Evidence:** _______________

### A5. Send SMS Hook round trip (≤ 5 s Frankfurt) + OTP / rate-limit / JWT signing mode

- [ ] Pass · [ ] Fail · [ ] N/A  
**Endpoints**

- `POST /hooks/send-sms`  
- `POST /hooks/before-user-created`  
- `POST /hooks/custom-access-token`  

**Record:** round-trip ms = _______________ · JWT mode = ☐ shared secret · ☐ public keys  
**OTP expiry / rate limits verified:** ☐ yes · ☐ no  
**Evidence (request ids only):** _______________

### A6. Safaricom default-sender delivery (logged) + shortcode / template notes

- [ ] Pass · [ ] Fail · [ ] N/A (Phase 1: logged attempt is enough)  
**Record:** send status code = _______________ · DLR status / failureReason = _______________  
**Evidence (Notification id, no phone):** _______________

### A7. Daraja approval timing / Go Live field names / C2B URL re-registration

- [ ] Pass · [ ] Fail · [ ] N/A  
**Record:** sandbox app id (non-secret) = _______________ · Go Live submitted = ☐ yes · ☐ no  
**Notes on field names / URL re-registration:** _______________

### A8. Late-fee job `mpesa-inbox` backlogCount (Queues metrics vs binding)

- [ ] Pass · [ ] Fail · [ ] N/A  
**Outcome:** ☐ Worker `metrics()` backlog_count · ☐ Queues REST with read token · ☐ fallback raw-callback-without-Payment  
**Delayed messages counted?** ☐ yes · ☐ no · ☐ unknown  
**Evidence:** _______________

### A9. Access session length (fixed month from sign-in)

- [ ] Pass · [ ] Fail · [ ] N/A  
**Recorded session policy:** _______________  
**Evidence:** _______________

### A10. Current Supabase Pro / compute price check (budget awareness)

- [ ] Pass · [ ] Fail · [ ] N/A  
**Recorded prices (date _______________):** _______________  
**Evidence:** _______________

---

## B. Phase 1 exit checks (build plan)

### B1. Full masked dry run — zero ledger / allocation / invoice / ingestion defects

- [ ] Pass · [ ] Fail  
**Commands**

```sh
export DATABASE_URL=postgresql://swums@127.0.0.1:5432/swums
pnpm db:migrate
pnpm rehearsal:dry-run
# Artifacts: artifacts/rehearsal/rehearsal-report.{json,md}
```

**Report overall:** ☐ pass · ☐ fail  
**Evidence path:** `artifacts/rehearsal/rehearsal-report.md`  
**CI:** `tests/b3-06-rehearsal-dry-run.test.ts` (runs under `pnpm check` when `DATABASE_URL` is set)

### B2. Golden tariff tests green

- [ ] Pass · [ ] Fail  
**Commands**

```sh
pnpm test -- tests/billing-tariff.test.ts tests/billing-catchup.test.ts tests/seed.test.ts
# or full: pnpm check
```

**Evidence:** CI run URL _______________

### B3. 14 consecutive clean nightly dumps

- [ ] Pass · [ ] Fail · [ ] In progress  
**First clean dump date (EAT):** _______________ · **14th night date:** _______________  
**Misses:** _______________  
**Evidence (redacted object list):** _______________

### B4. One real restore drill

- [ ] Pass · [ ] Fail  
**Commands:** follow `docs/restore.md` / `scripts/restore-drill`  
**Result:** _______________  
**Evidence:** _______________

### B5. Daraja sandbox C2B & STK Push round trip

- [ ] Pass · [ ] Fail  
**Endpoints**

- `POST /cb/daraja/c2b/{token}`  
- `POST /cb/daraja/stk/{token}`  

**Sandbox TransIDs / CheckoutRequestIDs (synthetic only):** _______________  
**Evidence:** _______________

### B6. SMS / OTP proof: Airtel DELIVERED + logged Safaricom attempt + signed-link fallback E2E

- [ ] Pass · [ ] Fail  
**Airtel DELIVERED Notification id:** _______________  
**Safaricom attempt outcome (any logged result OK):** _______________  
**Signed-link URL path tested:** `/s/{token}` · request id _______________  
**Evidence:** _______________

### B7. Supporting evidence (not extra exit bars)

| Item | Done | Evidence slot |
| --- | --- | --- |
| `swums-prod` verified (Data API, roles, secrets, Access) | ☐ | _______________ |
| Nightly dump running + `docs/restore.md` | ☐ | _______________ |
| Statement CSV import ready as fallback | ☐ | _______________ |
| DPIA written | ☐ | _______________ |
| ODPC position checked | ☐ | _______________ |
| Processor DPAs filed | ☐ | _______________ |
| Reg. 41 cross-border transfer record | ☐ | _______________ |
| Privacy notice + cross-border consent line ready | ☐ | _______________ |
| Import rehearsed on masked data (`pnpm rehearsal:dry-run`) | ☐ | _______________ |
| Reader training sign-off (test env) | ☐ | Name / date: _______________ |
| Clerk training sign-off (test env) | ☐ | Name / date: _______________ |
| Auth hooks & KV rate limits verified (B2.05) | ☐ | _______________ |

---

## C. Sign-off

| Role | Name | Date (EAT) | Signature / initials |
| --- | --- | --- | --- |
| Operator | | | |
| System owner (Bonface) | | | |
| Reviewer (optional) | | | |

**Phase 1 exit ready to declare?** ☐ yes · ☐ no · **Blockers:** _______________
