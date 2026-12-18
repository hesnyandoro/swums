/**
 * B3.06 k6 thresholds (shared with Node unit tests so CI does not need the k6 binary).
 *
 * Spec §2.3: API p95 under 800 ms for reads (database awake); callback ack p95 under 1 s.
 * Launch scale is 50 accounts / 1 reader — thresholds stay conservative for staging.
 */

/** @typedef {{ p95: number, p99?: number, errorRate: number }} ThresholdSpec */

/** @type {Record<string, ThresholdSpec>} */
export const SCENARIO_THRESHOLDS = {
  reader_sync_batch: {
    p95: 800,
    p99: 1500,
    errorRate: 0.01,
  },
  mpesa_callback_burst: {
    p95: 1000,
    p99: 2000,
    errorRate: 0.01,
  },
  portal_reads: {
    p95: 800,
    p99: 1500,
    errorRate: 0.01,
  },
  admin_reports: {
    p95: 1500,
    p99: 3000,
    errorRate: 0.01,
  },
}

/**
 * Build k6 `thresholds` object from scenario specs.
 * @param {typeof SCENARIO_THRESHOLDS} [specs]
 */
export function buildK6Thresholds(specs = SCENARIO_THRESHOLDS) {
  /** @type {Record<string, string[]>} */
  const thresholds = {
    checks: ['rate>0.99'],
  }
  for (const [name, spec] of Object.entries(specs)) {
    thresholds[`http_req_duration{scenario:${name}}`] = [
      `p(95)<${spec.p95}`,
      ...(spec.p99 !== undefined ? [`p(99)<${spec.p99}`] : []),
    ]
    thresholds[`http_req_failed{scenario:${name}}`] = [`rate<${spec.errorRate}`]
  }
  return thresholds
}

/**
 * Read runtime config from environment (never hardcode tokens).
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveLoadTestConfig(env = typeof process !== 'undefined' ? process.env : {}) {
  const baseUrl = (env.BASE_URL || env.SWUMS_BASE_URL || '').replace(/\/+$/, '')
  return {
    baseUrl,
    staffAccessToken: env.STAFF_ACCESS_TOKEN || env.CF_ACCESS_TOKEN || '',
    portalBearerToken: env.PORTAL_BEARER_TOKEN || '',
    c2bPathToken: env.DARAJA_C2B_CALLBACK_TOKEN || '',
    stkPathToken: env.DARAJA_STK_CALLBACK_TOKEN || '',
    vus: Number(env.K6_VUS || '5'),
    duration: env.K6_DURATION || '30s',
  }
}

/**
 * @param {ReturnType<typeof resolveLoadTestConfig>} config
 * @param {{ requireAuth?: boolean }} [opts]
 */
export function assertLoadTestConfig(config, opts = {}) {
  if (!config.baseUrl) {
    throw new Error('BASE_URL (or SWUMS_BASE_URL) is required')
  }
  if (opts.requireAuth !== false && !config.staffAccessToken && !config.portalBearerToken) {
    throw new Error('Provide STAFF_ACCESS_TOKEN and/or PORTAL_BEARER_TOKEN from the environment')
  }
}
