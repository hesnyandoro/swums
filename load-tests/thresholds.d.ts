/**
 * Type declarations for B3.06 k6 threshold helpers (plain JS for k6 runtime).
 */

export type ThresholdSpec = {
  p95: number
  p99?: number
  errorRate: number
}

export type LoadTestConfig = {
  baseUrl: string
  staffAccessToken: string
  portalBearerToken: string
  c2bPathToken: string
  stkPathToken: string
  vus: number
  duration: string
}

export declare const SCENARIO_THRESHOLDS: Record<string, ThresholdSpec>

export declare function buildK6Thresholds(
  specs?: typeof SCENARIO_THRESHOLDS,
): Record<string, string[]>

export declare function resolveLoadTestConfig(
  env?: Record<string, string | undefined>,
): LoadTestConfig

export declare function assertLoadTestConfig(
  config: LoadTestConfig,
  opts?: { requireAuth?: boolean },
): void
