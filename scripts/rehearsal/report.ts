/**
 * B3.06 rehearsal pass/fail report (JSON + Markdown).
 * Never includes secrets or real resident PII.
 */

export type StepStatus = 'pass' | 'fail' | 'skip'

export type RehearsalStepResult = {
  id: string
  title: string
  status: StepStatus
  detail?: string
  metrics?: Record<string, string | number | boolean | null>
}

export type DefectCategory = 'ledger' | 'allocation' | 'invoice' | 'ingestion' | 'other'

export type RehearsalDefect = {
  category: DefectCategory
  message: string
}

export type RehearsalReport = {
  generatedAt: string
  mode: 'in-process' | 'http'
  seed: number
  accountCount: number
  billingPeriod: string
  overall: 'pass' | 'fail'
  steps: RehearsalStepResult[]
  defects: RehearsalDefect[]
  assertions: {
    zeroLedgerDefects: boolean
    zeroAllocationDefects: boolean
    zeroInvoiceDefects: boolean
    zeroIngestionDefects: boolean
  }
}

export function buildReport(input: {
  mode: 'in-process' | 'http'
  seed: number
  accountCount: number
  billingPeriod: string
  steps: RehearsalStepResult[]
  defects: RehearsalDefect[]
  now?: Date
}): RehearsalReport {
  const hasFail = input.steps.some((s) => s.status === 'fail') || input.defects.length > 0
  const by = (cat: DefectCategory) => input.defects.filter((d) => d.category === cat).length === 0
  return {
    generatedAt: (input.now ?? new Date()).toISOString(),
    mode: input.mode,
    seed: input.seed,
    accountCount: input.accountCount,
    billingPeriod: input.billingPeriod,
    overall: hasFail ? 'fail' : 'pass',
    steps: input.steps,
    defects: input.defects,
    assertions: {
      zeroLedgerDefects: by('ledger'),
      zeroAllocationDefects: by('allocation'),
      zeroInvoiceDefects: by('invoice'),
      zeroIngestionDefects: by('ingestion'),
    },
  }
}

export function reportToJson(report: RehearsalReport): string {
  return `${JSON.stringify(report, null, 2)}\n`
}

export function reportToMarkdown(report: RehearsalReport): string {
  const lines: string[] = [
    '# SWUMS masked dry-run rehearsal report',
    '',
    `- Generated: ${report.generatedAt}`,
    `- Mode: \`${report.mode}\``,
    `- Seed: ${report.seed}`,
    `- Accounts: ${report.accountCount}`,
    `- Billing period: ${report.billingPeriod}`,
    `- Overall: **${report.overall.toUpperCase()}**`,
    '',
    '## Phase 1 exit assertions',
    '',
    `| Assertion | Result |`,
    `| --- | --- |`,
    `| Zero ledger defects | ${report.assertions.zeroLedgerDefects ? 'PASS' : 'FAIL'} |`,
    `| Zero allocation defects | ${report.assertions.zeroAllocationDefects ? 'PASS' : 'FAIL'} |`,
    `| Zero invoice defects | ${report.assertions.zeroInvoiceDefects ? 'PASS' : 'FAIL'} |`,
    `| Zero ingestion defects | ${report.assertions.zeroIngestionDefects ? 'PASS' : 'FAIL'} |`,
    '',
    '## Steps',
    '',
  ]
  for (const step of report.steps) {
    const mark = step.status === 'pass' ? '[x]' : step.status === 'skip' ? '[-]' : '[ ]'
    lines.push(`- ${mark} **${step.id}** ${step.title} — ${step.status.toUpperCase()}`)
    if (step.detail) lines.push(`  - ${step.detail}`)
    if (step.metrics) {
      for (const [k, v] of Object.entries(step.metrics)) {
        lines.push(`  - ${k}: \`${String(v)}\``)
      }
    }
  }
  lines.push('', '## Defects', '')
  if (report.defects.length === 0) {
    lines.push('_None._')
  } else {
    for (const d of report.defects) {
      lines.push(`- **${d.category}**: ${d.message}`)
    }
  }
  lines.push('')
  return lines.join('\n')
}
