/**
 * B3.06 k6 load test — SWUMS key traffic patterns.
 *
 * Requires the k6 binary locally or in CI staging jobs (not required for `pnpm check`).
 *
 *   BASE_URL=https://test.example \
 *   STAFF_ACCESS_TOKEN=… \
 *   PORTAL_BEARER_TOKEN=… \
 *   DARAJA_C2B_CALLBACK_TOKEN=… \
 *   DARAJA_STK_CALLBACK_TOKEN=… \
 *   k6 run load-tests/swums-load.js
 *
 * Never hardcode secrets. Tokens and path tokens come only from environment.
 */

import http from 'k6/http'
import { check, group, sleep } from 'k6'
import { Rate } from 'k6/metrics'
import { buildK6Thresholds, SCENARIO_THRESHOLDS } from './thresholds.js'

const errorRate = new Rate('swums_errors')

const BASE_URL = (__ENV.BASE_URL || __ENV.SWUMS_BASE_URL || '').replace(/\/+$/, '')
const STAFF_TOKEN = __ENV.STAFF_ACCESS_TOKEN || __ENV.CF_ACCESS_TOKEN || ''
const PORTAL_TOKEN = __ENV.PORTAL_BEARER_TOKEN || ''
const C2B_TOKEN = __ENV.DARAJA_C2B_CALLBACK_TOKEN || ''
const STK_TOKEN = __ENV.DARAJA_STK_CALLBACK_TOKEN || ''
const VUS = Number(__ENV.K6_VUS || '5')
const DURATION = __ENV.K6_DURATION || '30s'

if (!BASE_URL) {
  throw new Error('BASE_URL is required (set in the environment; never hardcode)')
}

export const options = {
  scenarios: {
    reader_sync_batch: {
      executor: 'constant-vus',
      vus: Math.max(1, Math.floor(VUS / 2)),
      duration: DURATION,
      exec: 'readerSyncBatch',
      tags: { scenario: 'reader_sync_batch' },
    },
    mpesa_callback_burst: {
      executor: 'constant-arrival-rate',
      rate: 20,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: VUS,
      maxVUs: VUS * 4,
      exec: 'mpesaCallbackBurst',
      tags: { scenario: 'mpesa_callback_burst' },
      startTime: '0s',
    },
    portal_reads: {
      executor: 'constant-vus',
      vus: Math.max(1, Math.floor(VUS / 2)),
      duration: DURATION,
      exec: 'portalReads',
      tags: { scenario: 'portal_reads' },
      startTime: '2s',
    },
    admin_reports: {
      executor: 'constant-vus',
      vus: Math.max(1, Math.floor(VUS / 3)),
      duration: DURATION,
      exec: 'adminReports',
      tags: { scenario: 'admin_reports' },
      startTime: '4s',
    },
  },
  thresholds: buildK6Thresholds(SCENARIO_THRESHOLDS),
}

function staffHeaders() {
  const headers = { 'content-type': 'application/json' }
  if (STAFF_TOKEN) headers['cf-access-jwt-assertion'] = STAFF_TOKEN
  return headers
}

function portalHeaders() {
  const headers = { 'content-type': 'application/json' }
  if (PORTAL_TOKEN) headers.Authorization = `Bearer ${PORTAL_TOKEN}`
  return headers
}

/** Reader offline-sync style batch: route + idempotent reading posts. */
export function readerSyncBatch() {
  group('reader_sync_batch', () => {
    const route = http.get(`${BASE_URL}/read/api/readings?limit=50`, {
      headers: staffHeaders(),
      tags: { scenario: 'reader_sync_batch' },
    })
    const ok = check(route, {
      'reader list status is 2xx/401/403': (r) => r.status < 500,
    })
    errorRate.add(!ok)

    // Synthetic Idempotency-Key shaped body (server validates auth / schema).
    const clientReadingId = `00000000-0000-4000-8000-${String(Date.now()).slice(-12).padStart(12, '0')}`
    const body = JSON.stringify({
      client_reading_id: clientReadingId,
      meter_id: '00000000-0000-4000-8000-000000000001',
      reading_value: '1200.125',
      reading_date: '2026-12-25',
      captured_at_device: '2026-12-25T10:15:00+03:00',
      exception_code: 'NONE',
      gps: { lat: -1.3665, lng: 36.9442, accuracy_m: 10 },
      device_previous_value: '1190.000',
      has_photo: false,
    })
    const post = http.post(`${BASE_URL}/read/api/readings`, body, {
      headers: {
        ...staffHeaders(),
        'Idempotency-Key': clientReadingId,
      },
      tags: { scenario: 'reader_sync_batch' },
    })
    check(post, {
      'reader post not 5xx': (r) => r.status < 500,
    })
  })
  sleep(0.2)
}

/** M-Pesa C2B / STK callback burst (queue-first paths). */
export function mpesaCallbackBurst() {
  group('mpesa_callback_burst', () => {
    if (!C2B_TOKEN && !STK_TOKEN) {
      // Without path tokens we still hit a safe health-ish admin path under the same tag budget.
      const res = http.get(`${BASE_URL}/admin/me`, {
        headers: staffHeaders(),
        tags: { scenario: 'mpesa_callback_burst' },
      })
      check(res, { 'fallback not 5xx': (r) => r.status < 500 })
      return
    }

    if (C2B_TOKEN) {
      const transId = `K6C2B${String(Date.now()).slice(-8)}${__VU}`
      const payload = JSON.stringify({
        TransactionType: 'Pay Bill',
        TransID: transId,
        TransTime: '20270114100000',
        TransAmount: '100',
        BusinessShortCode: '123456',
        BillRefNumber: 'DRY-01',
        MSISDN: '254700000001',
      })
      const res = http.post(`${BASE_URL}/cb/daraja/c2b/${C2B_TOKEN}`, payload, {
        headers: { 'content-type': 'application/json' },
        tags: { scenario: 'mpesa_callback_burst' },
      })
      const ok = check(res, {
        'c2b ack under 5xx': (r) => r.status < 500,
      })
      errorRate.add(!ok)
    }

    if (STK_TOKEN) {
      const checkout = `ws_CO_k6_${__VU}_${Date.now()}`
      const payload = JSON.stringify({
        Body: {
          stkCallback: {
            MerchantRequestID: `mr-k6-${__VU}`,
            CheckoutRequestID: checkout,
            ResultCode: 0,
            ResultDesc: 'Success',
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: 100 },
                { Name: 'MpesaReceiptNumber', Value: `K6STK${Date.now()}${__VU}` },
                { Name: 'TransactionDate', Value: 20270114101500 },
                { Name: 'PhoneNumber', Value: 254700000001 },
              ],
            },
          },
        },
      })
      const res = http.post(`${BASE_URL}/cb/daraja/stk/${STK_TOKEN}`, payload, {
        headers: { 'content-type': 'application/json' },
        tags: { scenario: 'mpesa_callback_burst' },
      })
      check(res, { 'stk ack under 5xx': (r) => r.status < 500 })
    }
  })
}

/** Resident portal read path. */
export function portalReads() {
  group('portal_reads', () => {
    const me = http.get(`${BASE_URL}/portal/me`, {
      headers: portalHeaders(),
      tags: { scenario: 'portal_reads' },
    })
    check(me, { 'portal me not 5xx': (r) => r.status < 500 })
    const accounts = http.get(`${BASE_URL}/portal/accounts`, {
      headers: portalHeaders(),
      tags: { scenario: 'portal_reads' },
    })
    const ok = check(accounts, { 'portal accounts not 5xx': (r) => r.status < 500 })
    errorRate.add(!ok)
  })
  sleep(0.3)
}

/** Admin dashboard / reports + CSV. */
export function adminReports() {
  group('admin_reports', () => {
    const reports = [
      'collections-by-day',
      'aged-debtors',
      'unmatched-payments',
      'consumption-by-meter',
      'revenue-vs-collection',
    ]
    for (const id of reports) {
      const res = http.get(`${BASE_URL}/admin/reports/${id}`, {
        headers: staffHeaders(),
        tags: { scenario: 'admin_reports' },
      })
      check(res, { [`report ${id} not 5xx`]: (r) => r.status < 500 })
      const csv = http.get(`${BASE_URL}/admin/reports/${id}/csv`, {
        headers: staffHeaders(),
        tags: { scenario: 'admin_reports' },
      })
      check(csv, { [`csv ${id} not 5xx`]: (r) => r.status < 500 })
    }
  })
  sleep(0.5)
}
