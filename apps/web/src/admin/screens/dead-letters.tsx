import type { DeadLetter } from '@swums/api-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Alert, Button, ConfirmDialog, DataTable, EmptyState, ErrorState, Skeleton } from '../../ui'
import { staffErrorKey } from '../errors'
import { formatNairobiDate } from '../rules'
import { useI18n } from '../../i18n'
import { useM3Text } from '../m3-copy'
import { dismissDeadLetter, listDeadLetters, replayDeadLetter } from '../m3-api'

export interface DeadLettersViewProps {
  phase: 'loading' | 'error' | 'ready'
  onRetry?: () => void
  letters: readonly DeadLetter[]
  errorMessage: string | null
  busy?: boolean
  onReplay: (key: string) => void
  onDismiss: (key: string, reason: string) => void
}

export function DeadLettersView({
  phase,
  onRetry,
  letters,
  errorMessage,
  busy = false,
  onReplay,
  onDismiss,
}: DeadLettersViewProps) {
  const t = useM3Text()
  const { locale } = useI18n()
  const [dismissKey, setDismissKey] = useState<string | null>(null)
  const [reasonHint, setReasonHint] = useState<string | null>(null)
  if (phase === 'loading') return <Skeleton lines={5} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />

  return (
    <section className="flex flex-col gap-4">
      <header>
        <h2 className="text-title">{t('letters.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('letters.lede')}</p>
      </header>
      {errorMessage ? <Alert tone="error">{errorMessage}</Alert> : null}
      {reasonHint ? <Alert tone="warning">{reasonHint}</Alert> : null}
      {letters.length === 0 ? <EmptyState title={t('letters.empty')} /> : (
        <DataTable
          rows={letters}
          getRowKey={(row) => row.key}
          filename="dead-letters.csv"
          emptyTitle={t('letters.empty')}
          columns={[
            { id: 'queue', header: t('letters.col.queue'), text: (row) => row.queue, cell: (row) => row.queue },
            { id: 'key', header: t('letters.col.key'), text: (row) => row.key, cell: (row) => <span className="break-all">{row.key}</span> },
            {
              id: 'date',
              header: t('letters.col.date'),
              text: (row) => row.dead_lettered_on,
              cell: (row) => formatNairobiDate(row.dead_lettered_on, locale),
            },
            {
              id: 'handled',
              header: t('letters.col.handled'),
              text: (row) => row.handled?.action ?? t('letters.open'),
              cell: (row) => row.handled?.action ?? t('letters.open'),
            },
            {
              id: 'action',
              header: t('letters.replay'),
              sortable: false,
              text: () => '',
              cell: (row) =>
                row.handled ? (
                  '—'
                ) : (
                  <span className="flex flex-wrap gap-2">
                    <Button onClick={() => onReplay(row.key)} disabled={busy}>
                      {t('letters.replay')}
                    </Button>
                    <Button variant="secondary" onClick={() => setDismissKey(row.key)} disabled={busy}>
                      {t('letters.dismiss')}
                    </Button>
                  </span>
                ),
            },
          ]}
        />
      )}
      {dismissKey ? (
        <ConfirmDialog
          title={t('letters.dismissTitle')}
          confirmLabel={t('letters.dismiss')}
          tone="danger"
          onCancel={() => setDismissKey(null)}
          onConfirm={(reason) => {
            if (reason.trim().length < 3) {
              setDismissKey(null)
              setReasonHint(t('action.reasonShort'))
              return
            }
            const key = dismissKey
            setReasonHint(null)
            setDismissKey(null)
            onDismiss(key, reason.trim())
          }}
        />
      ) : null}
    </section>
  )
}

export default function DeadLettersPage() {
  const t = useM3Text()
  const queryClient = useQueryClient()
  const letters = useQuery({ queryKey: ['admin', 'dead-letters'], queryFn: listDeadLetters })
  const [overrides, setOverrides] = useState<Record<string, DeadLetter>>({})
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const replay = useMutation({
    mutationFn: (key: string) => replayDeadLetter(key),
    onSuccess: (letter) => {
      setOverrides((current) => ({ ...current, [letter.key]: letter }))
      setErrorMessage(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'dead-letters'] })
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const dismiss = useMutation({
    mutationFn: (input: { key: string; reason: string }) => dismissDeadLetter(input.key, input.reason),
    onSuccess: (letter) => {
      setOverrides((current) => ({ ...current, [letter.key]: letter }))
      setErrorMessage(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'dead-letters'] })
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const rows = (letters.data?.items ?? []).map((letter) => overrides[letter.key] ?? letter)
  const phase = letters.isError ? 'error' : !letters.data ? 'loading' : 'ready'

  return (
    <DeadLettersView
      phase={phase}
      onRetry={() => void letters.refetch()}
      letters={rows}
      errorMessage={errorMessage}
      busy={replay.isPending || dismiss.isPending}
      onReplay={(key) => replay.mutate(key)}
      onDismiss={(key, reason) => dismiss.mutate({ key, reason })}
    />
  )
}
