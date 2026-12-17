/**
 * Deterministic seed & fixtures entry (B1.05).
 *
 * Schema A only for now. When B1.08 (Schema B) lands, add `schema-b/` that
 * builds on `buildSchemaADataset` / account ids without rewriting Schema A keys.
 */

export {
  GN2703_DOMESTIC_SLABS,
  GN2703_EFFECTIVE_DATE,
  GN2703_SOURCE,
  GN2703_TARIFFS,
  GN2703_WATER_CHARGE_GOLDEN,
  LAUNCH_BILLING_SETTINGS,
  type GoldenSlab,
  type GoldenTariff,
} from './golden/gn2703'
export { createRng, uuidFromKey } from './rng'
export {
  applySchemaADataset,
  assertSeedEnvironmentAllowed,
  clearSchemaASeed,
  type SeedApplyReport,
  type SeedEnv,
} from './schema-a/apply'
export {
  ACCOUNT_COUNT,
  DEFAULT_SEED,
  OPENING_BALANCE_DATE,
  buildSchemaADataset,
  type SchemaADataset,
} from './schema-a/dataset'
