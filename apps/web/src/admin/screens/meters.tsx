import type { Meter } from '@swums/api-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Alert, Button, DataTable, EmptyState, ErrorState, NumericInput, Skeleton, TextInput } from '../../ui'
import { staffErrorKey } from '../errors'
import { formatVolumeM3, isIsoDate, isUuid, parseDialDigits, parseStaffVolume } from '../rules'
import { useM3Text } from '../m3-copy'
import { StaffBadge } from '../badge'
import { createMeter, createMeterSwap, listMeters } from '../m3-api'

export interface MeterCreateInput {
  serial_number: string
  installation_date: string
  property_id: string
  dial_digits: number
  initial_reading_m3: string
}

export interface MeterSwapInput {
  account_id: string
  old_meter_id: string
  new_meter_id: string
  old_final_reading_m3: string
  new_initial_reading_m3: string
  swap_date: string
}

export interface MetersViewProps {
  phase: 'loading' | 'error' | 'ready'
  onRetry?: () => void
  meters: readonly Meter[]
  errorMessage: string | null
  busy?: boolean
  onCreate: (input: MeterCreateInput) => void
  onSwap: (input: MeterSwapInput) => void
}

export function MetersView({ phase, onRetry, meters, errorMessage, busy = false, onCreate, onSwap }: MetersViewProps) {
  const t = useM3Text()
  if (phase === 'loading') return <Skeleton lines={6} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />

  return (
    <section className="flex flex-col gap-8">
      <header>
        <h2 className="text-title">{t('meters.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('meters.lede')}</p>
      </header>
      {errorMessage ? <Alert tone="error">{errorMessage}</Alert> : null}
      {meters.length === 0 ? <EmptyState title={t('meters.empty')} /> : (
        <DataTable
          rows={meters}
          getRowKey={(row) => row.id}
          filename="meters.csv"
          emptyTitle={t('meters.empty')}
          columns={[
            { id: 'serial', header: t('meters.col.serial'), text: (row) => row.serial_number, cell: (row) => row.serial_number },
            { id: 'dials', header: t('meters.col.dials'), text: (row) => String(row.dial_digits), cell: (row) => row.dial_digits },
            {
              id: 'initial',
              header: t('meters.col.initial'),
              text: (row) => formatVolumeM3(row.initial_reading_m3) ?? '',
              cell: (row) => <span className="tabular-nums">{formatVolumeM3(row.initial_reading_m3)}</span>,
            },
            {
              id: 'status',
              header: t('meters.col.status'),
              text: (row) => row.status,
              cell: (row) => <StaffBadge status={row.status} />,
            },
          ]}
        />
      )}
      <CreateMeterForm busy={busy} onCreate={onCreate} />
      <SwapMeterForm busy={busy} onSwap={onSwap} />
    </section>
  )
}

function CreateMeterForm({ busy, onCreate }: { busy: boolean; onCreate: (input: MeterCreateInput) => void }) {
  const t = useM3Text()
  const [serial, setSerial] = useState('')
  const [dials, setDials] = useState('5')
  const [initial, setInitial] = useState('')
  const [propertyId, setPropertyId] = useState('')
  const [installed, setInstalled] = useState('')
  const parsed = parseStaffVolume(initial)
  const decimalError = initial.trim() && !parsed.ok && parsed.issue === 'decimal' ? t('meters.decimalError') : undefined
  const dialDigits = parseDialDigits(dials)
  const ready = Boolean(serial.trim() && dialDigits && parsed.ok && isUuid(propertyId) && isIsoDate(installed))

  return (
    <form
      aria-label={t('meters.create')}
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready || !parsed.ok || !dialDigits) return
        onCreate({
          serial_number: serial.trim(),
          dial_digits: dialDigits,
          initial_reading_m3: parsed.value,
          property_id: propertyId.trim(),
          installation_date: installed,
        })
      }}
    >
      <h3 className="text-title">{t('meters.create')}</h3>
      <TextInput label={t('meters.serial')} value={serial} onChange={setSerial} name="serial" />
      <TextInput label={t('meters.dials')} value={dials} onChange={setDials} name="dials" />
      <NumericInput
        label={t('meters.initial')}
        value={initial}
        onChange={setInitial}
        helper={t('meters.initialHelp')}
        error={decimalError}
        variant="meter"
        suffix="m³"
        name="initial"
      />
      <TextInput label={t('meters.property')} value={propertyId} onChange={setPropertyId} name="property" />
      <TextInput label={t('meters.installed')} value={installed} onChange={setInstalled} helper="YYYY-MM-DD" name="installed" />
      <Button type="submit" disabled={!ready || busy}>
        {t('meters.submitCreate')}
      </Button>
    </form>
  )
}

function SwapMeterForm({ busy, onSwap }: { busy: boolean; onSwap: (input: MeterSwapInput) => void }) {
  const t = useM3Text()
  const [accountId, setAccountId] = useState('')
  const [oldMeter, setOldMeter] = useState('')
  const [newMeter, setNewMeter] = useState('')
  const [oldFinal, setOldFinal] = useState('')
  const [newInitial, setNewInitial] = useState('')
  const [swapDate, setSwapDate] = useState('')
  const oldParsed = parseStaffVolume(oldFinal)
  const newParsed = parseStaffVolume(newInitial)
  const oldError = oldFinal.trim() && !oldParsed.ok && oldParsed.issue === 'decimal' ? t('meters.decimalError') : undefined
  const newError = newInitial.trim() && !newParsed.ok && newParsed.issue === 'decimal' ? t('meters.decimalError') : undefined
  const ready = Boolean(
    isUuid(accountId) && isUuid(oldMeter) && isUuid(newMeter) && oldParsed.ok && newParsed.ok && isIsoDate(swapDate),
  )

  return (
    <form
      aria-label={t('meters.swap')}
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready || !oldParsed.ok || !newParsed.ok) return
        onSwap({
          account_id: accountId.trim(),
          old_meter_id: oldMeter.trim(),
          new_meter_id: newMeter.trim(),
          old_final_reading_m3: oldParsed.value,
          new_initial_reading_m3: newParsed.value,
          swap_date: swapDate,
        })
      }}
    >
      <h3 className="text-title">{t('meters.swap')}</h3>
      <TextInput label={t('meters.account')} value={accountId} onChange={setAccountId} name="account" />
      <TextInput label={t('meters.oldMeter')} value={oldMeter} onChange={setOldMeter} name="old-meter" />
      <TextInput label={t('meters.newMeter')} value={newMeter} onChange={setNewMeter} name="new-meter" />
      <NumericInput
        label={t('meters.oldFinal')}
        value={oldFinal}
        onChange={setOldFinal}
        error={oldError}
        variant="meter"
        suffix="m³"
        name="old-final"
      />
      <NumericInput
        label={t('meters.newInitial')}
        value={newInitial}
        onChange={setNewInitial}
        error={newError}
        helper={t('meters.initialHelp')}
        variant="meter"
        suffix="m³"
        name="new-initial"
      />
      <TextInput label={t('meters.swapDate')} value={swapDate} onChange={setSwapDate} helper="YYYY-MM-DD" name="swap-date" />
      <Button type="submit" disabled={!ready || busy}>
        {t('meters.submitSwap')}
      </Button>
    </form>
  )
}

export default function MetersPage() {
  const t = useM3Text()
  const queryClient = useQueryClient()
  const meters = useQuery({ queryKey: ['admin', 'meters'], queryFn: listMeters })
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const create = useMutation({
    mutationFn: (input: MeterCreateInput) => createMeter(input),
    onSuccess: () => {
      setErrorMessage(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'meters'] })
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const swap = useMutation({
    mutationFn: (input: MeterSwapInput) =>
      createMeterSwap(input.account_id, {
        old_meter_id: input.old_meter_id,
        new_meter_id: input.new_meter_id,
        old_final_reading_m3: input.old_final_reading_m3,
        new_initial_reading_m3: input.new_initial_reading_m3,
        swap_date: input.swap_date,
      }),
    onSuccess: () => {
      setErrorMessage(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'meters'] })
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const phase = meters.isError ? 'error' : !meters.data ? 'loading' : 'ready'

  return (
    <MetersView
      phase={phase}
      onRetry={() => void meters.refetch()}
      meters={meters.data?.items ?? []}
      errorMessage={errorMessage}
      busy={create.isPending || swap.isPending}
      onCreate={(input) => create.mutate(input)}
      onSwap={(input) => swap.mutate(input)}
    />
  )
}
