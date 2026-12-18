/** B3.06 masked dry-run / rehearsal public surface. */
export {
  REHEARSAL_ACCOUNT_COUNT,
  REHEARSAL_BILLING_PERIOD,
  REHEARSAL_DEFAULT_SEED,
  REHEARSAL_OPENING_DATE,
  REHEARSAL_READING_DATE,
  REHEARSAL_READING_ROUND,
  MULTI_ACCOUNT_PHONE,
  MULTI_ACCOUNT_PRIMARY,
  MULTI_ACCOUNT_SECONDARY,
  assertFixtureIsFullySynthetic,
  buildMaskedAccountRow,
  buildMaskedFiftyAccountFixture,
  rowsToAccountImportCsv,
  syntheticRehearsalPhone,
  type MaskedAccountRow,
  type MaskedFiftyAccountFixture,
  type OpeningBalanceKind,
} from './fixture'

export {
  buildReport,
  reportToJson,
  reportToMarkdown,
  type DefectCategory,
  type RehearsalDefect,
  type RehearsalReport,
  type RehearsalStepResult,
  type StepStatus,
} from './report'

export {
  runMaskedDryRunRehearsal,
  type RunRehearsalOptions,
  type RunRehearsalResult,
} from './runner'
