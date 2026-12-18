import type { Account, LateFee, Payment } from '@swums/api-contract'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Alert, Button, ErrorState, Select, Skeleton, TextInput } from '../../ui'
import { listPayments } from '../api'
import { staffErrorKey } from '../errors'
import { isUuid, ledgerAmount } from '../rules'
import { useM3Text } from '../m3-copy'
import {
  createCreditNote,
  createDebitNote,
  createPaymentCorrection,
  listAccounts,
  listLateFees,
  waiveLateFee,
} from '../m3-api'

type ActionKind = 'CREDIT_NOTE' | 'DEBIT_NOTE' | 'REVERSE' | 'REASSIGN' | 'WAIVE'

export type CorrectionResult =
  | { type: 'note'; approval_status: 'PENDING' | 'APPROVED' | 'REJECTED' }
  | { type: 'correction'; approval_status: 'PENDING' | 'APPROVED' | 'REJECTED' }
  | { type: 'waiver'; status: string }

export interface CorrectionsViewProps {
  phase: 'loading' | 'error' | 'ready'
  onRetry?: () => void
  accounts: readonly Account[]
  payments: readonly Payment[]
  lateFees: readonly LateFee[]
  result: CorrectionResult | null
  errorMessage: string | null
  busy?: boolean
  onCredit: (input: { accountId: string; amount_kes: string; reason: string; original_invoice_id?: string }) => void
  onDebit: (input: { accountId: string; amount_kes: string; reason: string; original_invoice_id?: string }) => void
  onCorrection: (input: { paymentId: string; kind: 'REVERSE' | 'REASSIGN'; reason: string; to_account_id?: string }) => void
  onWaive: (input: { lateFeeId: string; reason: string }) => void
}

export function CorrectionsView({
  phase,
  onRetry,
  accounts,
  payments,
  lateFees,
  result,
  errorMessage,
  busy = false,
  onCredit,
  onDebit,
  onCorrection,
  onWaive,
}: CorrectionsViewProps) {
  const t = useM3Text()
  const [action, setAction] = useState<ActionKind>('CREDIT_NOTE')
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [invoiceId, setInvoiceId] = useState('')
  const [paymentId, setPaymentId] = useState(payments[0]?.id ?? '')
  const [toAccountId, setToAccountId] = useState(accounts[1]?.id ?? accounts[0]?.id ?? '')
  const [lateFeeId, setLateFeeId] = useState(lateFees[0]?.id ?? '')
  if (phase === 'loading') return <Skeleton lines={6} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />

  const chosenAccount = accountId || accounts[0]?.id || ''
  const chosenPayment = paymentId || payments[0]?.id || ''
  const chosenFee = lateFeeId || lateFees[0]?.id || ''
  const chosenTo = toAccountId || accounts[0]?.id || ''
  const money = ledgerAmount(amount)
  const reasonOk = reason.trim().length >= 3
  const needsMoney = action === 'CREDIT_NOTE' || action === 'DEBIT_NOTE'
  const amountError = needsMoney && amount.trim() && !money ? t('corrections.amountError') : undefined
  const invoiceOk = !invoiceId.trim() || isUuid(invoiceId)
  const ready =
    reasonOk &&
    (action === 'CREDIT_NOTE' || action === 'DEBIT_NOTE'
      ? Boolean(chosenAccount && money && invoiceOk)
      : action === 'REVERSE'
        ? Boolean(chosenPayment)
        : action === 'REASSIGN'
          ? Boolean(chosenPayment && chosenTo)
          : Boolean(chosenFee))

  const accountOptions = accounts.map((account) => ({ value: account.id, label: account.account_number }))
  const none = [{ value: '', label: t('corrections.none'), disabled: true }]

  return (
    <section className="flex max-w-xl flex-col gap-4">
      <header>
        <h2 className="text-title">{t('corrections.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('corrections.lede')}</p>
      </header>
      {errorMessage ? <Alert tone="error">{errorMessage}</Alert> : null}
      {result && result.type !== 'waiver' && result.approval_status === 'PENDING' ? (
        <Alert tone="warning">{t('corrections.pending')}</Alert>
      ) : null}
      {result && result.type !== 'waiver' && result.approval_status === 'APPROVED' ? (
        <Alert tone="success">{t('corrections.posted')}</Alert>
      ) : null}
      {result?.type === 'waiver' ? <Alert tone="success">{result.status}</Alert> : null}
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready) return
          const trimmed = reason.trim()
          if (action === 'CREDIT_NOTE' && money) {
            onCredit({
              accountId: chosenAccount,
              amount_kes: money,
              reason: trimmed,
              original_invoice_id: invoiceId.trim() || undefined,
            })
          } else if (action === 'DEBIT_NOTE' && money) {
            onDebit({
              accountId: chosenAccount,
              amount_kes: money,
              reason: trimmed,
              original_invoice_id: invoiceId.trim() || undefined,
            })
          } else if (action === 'REVERSE') {
            onCorrection({ paymentId: chosenPayment, kind: 'REVERSE', reason: trimmed })
          } else if (action === 'REASSIGN') {
            onCorrection({ paymentId: chosenPayment, kind: 'REASSIGN', reason: trimmed, to_account_id: chosenTo })
          } else {
            onWaive({ lateFeeId: chosenFee, reason: trimmed })
          }
        }}
      >
        <Select
          label={t('corrections.action')}
          value={action}
          onChange={(next) => {
            if (next === 'CREDIT_NOTE' || next === 'DEBIT_NOTE' || next === 'REVERSE' || next === 'REASSIGN' || next === 'WAIVE') {
              setAction(next)
            }
          }}
          options={[
            { value: 'CREDIT_NOTE', label: t('corrections.credit') },
            { value: 'DEBIT_NOTE', label: t('corrections.debit') },
            { value: 'REVERSE', label: t('corrections.reverse') },
            { value: 'REASSIGN', label: t('corrections.reassign') },
            { value: 'WAIVE', label: t('corrections.waive') },
          ]}
        />
        {needsMoney ? (
          <>
            <Select label={t('corrections.account')} value={chosenAccount} onChange={setAccountId} options={accountOptions.length ? accountOptions : none} />
            <TextInput label={t('corrections.amount')} value={amount} onChange={setAmount} error={amountError} name="amount" />
            <TextInput label={t('corrections.invoice')} value={invoiceId} onChange={setInvoiceId} name="invoice" />
          </>
        ) : null}
        {action === 'REVERSE' || action === 'REASSIGN' ? (
          <Select
            label={t('corrections.payment')}
            value={chosenPayment}
            onChange={setPaymentId}
            options={
              payments.length
                ? payments.map((payment) => ({
                    value: payment.id,
                    label: `${payment.transaction_ref ?? payment.id} · ${payment.amount_kes}`,
                  }))
                : none
            }
          />
        ) : null}
        {action === 'REASSIGN' ? (
          <Select label={t('corrections.toAccount')} value={chosenTo} onChange={setToAccountId} options={accountOptions.length ? accountOptions : none} />
        ) : null}
        {action === 'WAIVE' ? (
          <Select
            label={t('corrections.lateFee')}
            value={chosenFee}
            onChange={setLateFeeId}
            options={
              lateFees.length
                ? lateFees.map((fee) => ({ value: fee.id, label: `${fee.amount_kes} · ${fee.status}` }))
                : none
            }
          />
        ) : null}
        <TextInput label={t('corrections.reason')} value={reason} onChange={setReason} name="reason" />
        <Button type="submit" disabled={!ready || busy}>
          {t('corrections.submit')}
        </Button>
      </form>
    </section>
  )
}

async function loadSources() {
  const [accounts, payments, lateFees] = await Promise.all([listAccounts(), listPayments(), listLateFees()])
  return { accounts: accounts.items, payments: payments.items, lateFees: lateFees.items }
}

export default function CorrectionsPage() {
  const t = useM3Text()
  const sources = useQuery({ queryKey: ['admin', 'corrections', 'sources'], queryFn: loadSources })
  const [result, setResult] = useState<CorrectionResult | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const credit = useMutation({
    mutationFn: (input: { accountId: string; amount_kes: string; reason: string; original_invoice_id?: string }) =>
      createCreditNote(input.accountId, input),
    onSuccess: (note) => {
      setResult({ type: 'note', approval_status: note.approval_status })
      setErrorMessage(null)
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const debit = useMutation({
    mutationFn: (input: { accountId: string; amount_kes: string; reason: string; original_invoice_id?: string }) =>
      createDebitNote(input.accountId, input),
    onSuccess: (note) => {
      setResult({ type: 'note', approval_status: note.approval_status })
      setErrorMessage(null)
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const correction = useMutation({
    mutationFn: (input: { paymentId: string; kind: 'REVERSE' | 'REASSIGN'; reason: string; to_account_id?: string }) =>
      createPaymentCorrection(input.paymentId, input),
    onSuccess: (row) => {
      setResult({ type: 'correction', approval_status: row.approval_status })
      setErrorMessage(null)
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const waive = useMutation({
    mutationFn: (input: { lateFeeId: string; reason: string }) => waiveLateFee(input.lateFeeId, input.reason),
    onSuccess: (fee) => {
      setResult({ type: 'waiver', status: fee.status })
      setErrorMessage(null)
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const phase = sources.isError ? 'error' : !sources.data ? 'loading' : 'ready'

  return (
    <CorrectionsView
      phase={phase}
      onRetry={() => void sources.refetch()}
      accounts={sources.data?.accounts ?? []}
      payments={sources.data?.payments ?? []}
      lateFees={sources.data?.lateFees ?? []}
      result={result}
      errorMessage={errorMessage}
      busy={credit.isPending || debit.isPending || correction.isPending || waive.isPending}
      onCredit={(input) => credit.mutate(input)}
      onDebit={(input) => debit.mutate(input)}
      onCorrection={(input) => correction.mutate(input)}
      onWaive={(input) => waive.mutate(input)}
    />
  )
}
