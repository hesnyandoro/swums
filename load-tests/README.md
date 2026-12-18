# SWUMS k6 load tests (B3.06)

Load coverage for Phase 1 traffic patterns against a staging/test Worker. **Never hardcode secrets** — `BASE_URL` and all tokens come from the environment.

## Scenarios

| Scenario | Pattern | p95 target |
| --- | --- | --- |
| `reader_sync_batch` | Reader route list + Idempotency-Key reading posts | &lt; 800 ms |
| `mpesa_callback_burst` | C2B / STK callback burst (queue-first) | &lt; 1000 ms |
| `portal_reads` | Resident `/portal/me` and `/portal/accounts` | &lt; 800 ms |
| `admin_reports` | Five admin reports + CSV export | &lt; 1500 ms |

Shared threshold builders live in `thresholds.js` and are unit-tested under Vitest so `pnpm check` stays green **without** the `k6` binary.

## Local / staging

```sh
# Install k6: https://grafana.com/docs/k6/latest/set-up/install-k6/
export BASE_URL=https://your-test-worker.example
export STAFF_ACCESS_TOKEN=…          # Cloudflare Access JWT (staff/reader)
export PORTAL_BEARER_TOKEN=…         # Fake/test Supabase JWT for portal
export DARAJA_C2B_CALLBACK_TOKEN=…   # Path token (not a Daraja secret)
export DARAJA_STK_CALLBACK_TOKEN=…
export K6_VUS=5
export K6_DURATION=30s

k6 run load-tests/swums-load.js
```

## Notes

- Callback scenarios skip path-token POSTs when `DARAJA_*_CALLBACK_TOKEN` is unset (falls back to `/admin/me` so the scenario still exercises latency).
- Auth failures (401/403) are expected when tokens are missing; 5xx counts as failure.
- Do not point this suite at production with real resident data.
