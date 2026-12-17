import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useI18n } from '../i18n'
import { Button } from '../ui/button'
import { controlClass } from '../ui/field'
import { PhotoCapture } from '../ui/photo-capture'
import { StatusBadge, type BadgeStatus } from '../ui/status-badge'
import { EmptyState } from '../ui/states'
import { nairobiDate, nairobiTimestamp, routeIsStale } from './clock'
import { GPS_WARN_METRES, distanceMetres, readGps, type GeoPoint } from './gps'
import { ReaderIcon } from './icons'
import type { FieldException, OutboxReading, OutboxState, ReadingDraft, RouteStop } from './outbox'
import { useReader } from './reader-context'
import { ReadingInput } from './reading-input'
import { classifyMovement, formatVolume, readingFromDials, type VolumeIssue } from './volume'

const BADGE: Record<OutboxState, BadgeStatus> = {
  QUEUED: 'QUEUED',
  SYNCING: 'SYNCING',
  SYNCED: 'SYNCED',
  REJECTED: 'FIX_NEEDED',
  CONFLICT: 'CONFLICT',
}

function useStop(meterId: string | undefined): RouteStop | null {
  const { route } = useReader()
  return route?.stops.find((stop) => stop.meter_id === meterId) ?? null
}

function latestForMeter(readings: readonly OutboxReading[], meterId: string): OutboxReading | undefined {
  return readings.filter((reading) => reading.meterId === meterId).at(-1)
}

function BackLink() {
  const reader = useReader()
  return (
    <Link to="/" className="inline-flex size-12 items-center justify-center" aria-label={reader.text('back')}>
      <ReaderIcon name="back" size={24} />
    </Link>
  )
}

export function RouteHome() {
  const reader = useReader()
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const stops = reader.route?.stops ?? []
  const needle = query.trim().toLowerCase()
  const visible = stops.filter((stop) => {
    if (!needle) return true
    return `${stop.account_number} ${stop.property_address} ${stop.serial_number}`.toLowerCase().includes(needle)
  })
  const stale = reader.route ? routeIsStale(reader.route.generated_at, reader.services.now()) : false
  const done = stops.filter((stop) => {
    const reading = latestForMeter(reader.readings, stop.meter_id)
    return reading?.state === 'SYNCED' || reading?.state === 'CONFLICT'
  }).length

  return (
    <div className="flex flex-col gap-4 p-4">
      <h1 className="text-title">{t('read.title')}</h1>
      {reader.session === 'expired' ? (
        <section>
          <h2 className="text-title">{reader.text('signInTitle')}</h2>
          <p className="mt-2">{reader.text('signInBody')}</p>
        </section>
      ) : null}
      {stale ? (
        <div role="status" className="bg-pending-bg text-pending-fg rounded-md px-3 py-3">
          <p>{reader.text('staleRoute')}</p>
          <Button variant="secondary" className="mt-3 w-full" onClick={() => void reader.refreshRoute()}>
            {reader.text('refreshRoute')}
          </Button>
        </div>
      ) : null}
      <p>
        {reader.text('routeCount')}: {done}/{stops.length}
      </p>
      <div>
        <label htmlFor="route-search">{reader.text('searchLabel')}</label>
        <input
          id="route-search"
          className={`${controlClass(false)} mt-1`}
          value={query}
          placeholder={reader.text('searchPlaceholder')}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {visible.length === 0 ? <EmptyState title={reader.text('emptyRoute')} /> : null}
      <ul className="border-divider divide-divider divide-y rounded-lg border">
        {visible.map((stop) => {
          const reading = latestForMeter(reader.readings, stop.meter_id)
          return (
            <li key={stop.meter_id}>
              <Link to={`/stop/${stop.meter_id}`} className="flex min-h-tap items-center gap-3 px-3 py-3">
                <ReaderIcon name="gauge" className="text-primary-field" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">
                    {stop.account_number} · {stop.property_address}
                  </span>
                  <span className="text-caption text-muted block">
                    {stop.serial_number} · {reader.fill('dials', { digits: stop.dial_digits })}
                  </span>
                </span>
                {reading ? <StatusBadge status={BADGE[reading.state]} /> : null}
              </Link>
            </li>
          )
        })}
      </ul>
      <Link to="/outbox" className="border-border inline-flex min-h-tap items-center justify-center rounded-md border px-4 font-medium">
        {reader.text('outboxLink')}
      </Link>
      <Link to="/end" className="border-border inline-flex min-h-tap items-center justify-center rounded-md border px-4 font-medium">
        {reader.text('endLink')}
      </Link>
    </div>
  )
}

export function CapturePage() {
  const { meterId } = useParams()
  const stop = useStop(meterId)
  const reader = useReader()
  const existing = meterId ? latestForMeter(reader.readings, meterId) : undefined
  const editing = existing?.state === 'QUEUED' ? existing : undefined
  if (!stop) return <Missing />
  return <CaptureForm stop={stop} existing={editing} />
}

export function EditPage() {
  const { clientReadingId } = useParams()
  const reader = useReader()
  const reading = reader.readings.find((item) => item.clientReadingId === clientReadingId)
  const stop = useStop(reading?.meterId)
  if (!reading || !stop) return <Missing />
  if (reading.state !== 'QUEUED') return <ReadingPage />
  return <CaptureForm stop={stop} existing={reading} />
}

function Missing() {
  const reader = useReader()
  return (
    <div className="p-4">
      <BackLink />
      <p className="mt-4">{reader.text('emptyRoute')}</p>
    </div>
  )
}

function CaptureForm({ stop, existing }: { stop: RouteStop; existing?: OutboxReading }) {
  const reader = useReader()
  const navigate = useNavigate()
  const [whole, setWhole] = useState(existing?.readingValue?.split('.')[0] ?? '')
  const [decimal, setDecimal] = useState(existing?.readingValue?.split('.')[1] ?? '')
  const [photo, setPhoto] = useState<File | null>(null)
  const [gps, setGps] = useState<GeoPoint | null>(existing?.gps ?? null)
  const [issue, setIssue] = useState<VolumeIssue | null>(null)
  const [photoError, setPhotoError] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    void readGps(reader.services.geolocation).then((point) => {
      if (active && point) setGps(point)
    })
    return () => {
      active = false
    }
  }, [reader.services.geolocation])

  const parsed = readingFromDials(whole, decimal, stop.dial_digits)
  const movement = parsed.ok ? classifyMovement(parsed.value, stop.previous_reading?.value ?? null, stop.dial_digits) : 'ok'
  const distance =
    gps && stop.geo ? Math.round(distanceMetres(stop.geo, gps)) : null

  async function save() {
    const next = readingFromDials(whole, decimal, stop.dial_digits)
    if (!next.ok) {
      setIssue(next.issue)
      return
    }
    if (movement === 'high' && !photo && !existing?.photo) {
      setPhotoError(true)
      return
    }
    setSaving(true)
    const draft = draftFrom(stop, next.value, 'NONE', photo ?? existing?.photo ?? null, gps, reader.services.now())
    const result = existing ? await reader.saveEdit(existing.clientReadingId, draft) : await reader.saveNew(draft)
    setSaving(false)
    if (result === 'photo' || (typeof result === 'object' && !result.ok)) {
      setPhotoError(true)
      return
    }
    if (result === 'denied') return
    void navigate('/')
  }

  const issueText =
    issue === 'empty' ? reader.text('readingEmpty')
    : issue === 'whole' || issue === 'precision' ? reader.text('readingWhole')
    : issue === 'decimal' ? reader.text('readingDecimal')
    : null

  return (
    <div className="flex flex-col gap-4 p-4 pb-8">
      <div className="flex items-center gap-1">
        <BackLink />
        <h1 className="text-title min-w-0 flex-1">
          {stop.account_number} · {stop.serial_number}
        </h1>
      </div>
      <section className="border-divider rounded-lg border p-4">
        <p className="flex items-center gap-2 font-medium">
          <ReaderIcon name="gauge" className="text-primary-field" />
          {stop.account_number} · {stop.property_address}
        </p>
        <p className="text-caption text-muted mt-1">{reader.fill('dials', { digits: stop.dial_digits })}</p>
        {stop.previous_reading ? (
          <p className="mt-3 flex justify-between gap-3">
            <span className="text-muted">
              {reader.text('previous')} ({stop.previous_reading.reading_date})
            </span>
            <span className="tabular-nums">{formatVolume(stop.previous_reading.value, stop.dial_digits)}</span>
          </p>
        ) : null}
      </section>
      <ReadingInput
        whole={whole}
        decimal={decimal}
        dialDigits={stop.dial_digits}
        onWhole={(value) => {
          setWhole(value)
          setIssue(null)
        }}
        onDecimal={(value) => {
          setDecimal(value)
          setIssue(null)
        }}
        label={reader.text('readingLabel')}
        wholeLabel={reader.text('wholeLabel')}
        decimalLabel={reader.text('decimalLabel')}
        help={reader.text('readingHelp')}
        issue={issue}
        issueText={issueText}
      />
      {movement === 'high' ? (
        <p role="status" className="bg-pending-bg text-pending-fg rounded-md px-3 py-3">
          {reader.text('highUse')}
        </p>
      ) : null}
      {movement === 'rollover' ? <p role="status">{reader.text('rollover')}</p> : null}
      {movement === 'negative' ? <p role="status">{reader.text('negative')}</p> : null}
      {photoError ? (
        <p role="alert" className="text-failed-fg">
          {reader.text('photoRequired')}
        </p>
      ) : null}
      <PhotoCapture
        onChange={(file) => {
          setPhoto(file)
          setPhotoError(false)
        }}
      />
      <p className="text-caption text-muted flex items-center gap-2">
        <ReaderIcon name="pin" />
        {gps && distance !== null ? (
          <span>
            {reader.text('locationCaptured')} · {reader.fill('locationDistance', { metres: distance })}
            {distance > GPS_WARN_METRES ? ` ${reader.text('locationFar')}` : ''}
          </span>
        ) : (
          <span>{reader.text('locationMissing')}</span>
        )}
      </p>
      <Button variant="field" className="w-full" onClick={() => void save()} loading={saving}>
        {reader.text('save')}
      </Button>
      <Link
        to={`/stop/${stop.meter_id}/exception`}
        className="border-border inline-flex min-h-tap w-full items-center justify-center gap-2 rounded-md border px-4 font-medium"
      >
        <ReaderIcon name="ban" />
        {reader.text('cannotRead')}
      </Link>
    </div>
  )
}

function draftFrom(
  stop: RouteStop,
  readingValue: string | null,
  exceptionCode: FieldException,
  photo: Blob | null,
  gps: GeoPoint | null,
  now: Date,
): ReadingDraft {
  return {
    meterId: stop.meter_id,
    accountNumber: stop.account_number,
    serialNumber: stop.serial_number,
    propertyAddress: stop.property_address,
    dialDigits: stop.dial_digits,
    readingValue,
    exceptionCode,
    readingDate: nairobiDate(now),
    capturedAtDevice: nairobiTimestamp(now),
    gps,
    devicePreviousValue: stop.previous_reading?.value ?? null,
    photo,
  }
}

export function ExceptionPage() {
  const { meterId } = useParams()
  const stop = useStop(meterId)
  const reader = useReader()
  const navigate = useNavigate()
  const [code, setCode] = useState<Exclude<FieldException, 'NONE'>>('NO_ACCESS')
  const [saving, setSaving] = useState(false)
  if (!stop) return <Missing />

  async function save() {
    setSaving(true)
    const gps = await readGps(reader.services.geolocation)
    const draft = draftFrom(stop!, null, code, null, gps, reader.services.now())
    const result = await reader.saveNew(draft)
    setSaving(false)
    if (typeof result === 'object' && result.ok) void navigate('/')
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-1">
        <BackLink />
        <h1 className="text-title">{reader.text('exceptionTitle')}</h1>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">{reader.text('exceptionTitle')}</legend>
        <ExceptionOption
          name="exception"
          value="NO_ACCESS"
          checked={code === 'NO_ACCESS'}
          label={reader.text('noAccess')}
          help={reader.text('noAccessHelp')}
          onChange={() => setCode('NO_ACCESS')}
        />
        <ExceptionOption
          name="exception"
          value="METER_FAULTY"
          checked={code === 'METER_FAULTY'}
          label={reader.text('faulty')}
          help={reader.text('faultyHelp')}
          onChange={() => setCode('METER_FAULTY')}
        />
      </fieldset>
      <Button variant="field" className="w-full" onClick={() => void save()} loading={saving}>
        {reader.text('saveException')}
      </Button>
    </div>
  )
}

function ExceptionOption({
  name,
  value,
  checked,
  label,
  help,
  onChange,
}: {
  name: string
  value: string
  checked: boolean
  label: string
  help: string
  onChange: () => void
}) {
  return (
    <label className="border-border flex min-h-tap items-start gap-3 rounded-md border px-3 py-3">
      <input className="mt-1 size-6" type="radio" name={name} value={value} checked={checked} onChange={onChange} />
      <span>
        <span className="block font-medium">{label}</span>
        <span className="text-caption text-muted block">{help}</span>
      </span>
    </label>
  )
}

export function OutboxPage() {
  const reader = useReader()
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-1">
        <BackLink />
        <h1 className="text-title">{reader.text('outboxLink')}</h1>
      </div>
      {reader.readings.length === 0 ? <EmptyState title={reader.text('noReadings')} /> : null}
      <ul className="border-divider divide-divider divide-y rounded-lg border">
        {reader.readings.map((reading) => (
          <li key={reading.clientReadingId}>
            <Link to={`/reading/${reading.clientReadingId}`} className="flex min-h-tap items-center gap-3 px-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="block font-medium">
                  {reading.accountNumber} · {reading.serialNumber}
                </span>
                <span className="text-caption text-muted block tabular-nums">
                  {reading.readingValue ?? reading.exceptionCode}
                </span>
              </span>
              <StatusBadge status={BADGE[reading.state]} />
            </Link>
          </li>
        ))}
      </ul>
      <Link to="/end" className="border-border inline-flex min-h-tap items-center justify-center rounded-md border font-medium">
        {reader.text('endLink')}
      </Link>
    </div>
  )
}

export function ReadingPage() {
  const { clientReadingId } = useParams()
  const reader = useReader()
  const navigate = useNavigate()
  const reading = reader.readings.find((item) => item.clientReadingId === clientReadingId)
  const [confirming, setConfirming] = useState(false)
  if (!reading) return <Missing />
  const editable = reading.state === 'QUEUED'

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-1">
        <BackLink />
        <h1 className="text-title">
          {reading.accountNumber} · {reading.serialNumber}
        </h1>
      </div>
      <StatusBadge status={BADGE[reading.state]} />
      <dl className="flex flex-col gap-3">
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{reader.text('readingLabel')}</dt>
          <dd className="tabular-nums">{reading.readingValue ? formatVolume(reading.readingValue, reading.dialDigits) : reading.exceptionCode}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{reader.text('previous')}</dt>
          <dd className="tabular-nums">{reading.devicePreviousValue ? formatVolume(reading.devicePreviousValue) : '—'}</dd>
        </div>
      </dl>
      <p>
        {reading.state === 'QUEUED' ? reader.text('queuedHelp')
        : reading.state === 'REJECTED' ? reader.text('fixHelp')
        : reading.state === 'CONFLICT' ? reader.text('conflictHelp')
        : reading.state === 'SYNCING' ? reader.text('sendingHelp')
        : reader.text('sentHelp')}
      </p>
      {editable ? (
        <Link
          to={`/reading/${reading.clientReadingId}/edit`}
          className="bg-primary-field text-surface inline-flex min-h-tap items-center justify-center rounded-md px-4 font-medium"
        >
          {reader.text('edit')}
        </Link>
      ) : null}
      {reading.state === 'REJECTED' ? (
        <Button
          variant="field"
          className="w-full"
          onClick={() => {
            void reader.requeue(reading.clientReadingId).then((result) => {
              if (result === 'ok') void navigate(`/reading/${reading.clientReadingId}/edit`)
            })
          }}
        >
          {reader.text('fix')}
        </Button>
      ) : null}
      {editable && !confirming ? (
        <Button variant="danger" className="w-full" onClick={() => setConfirming(true)}>
          {reader.text('delete')}
        </Button>
      ) : null}
      {editable && confirming ? (
        <div role="alertdialog" aria-label={reader.text('deleteAsk')} className="border-border rounded-md border p-3">
          <p>{reader.text('deleteAsk')}</p>
          <div className="mt-3 flex gap-2">
            <Button
              variant="danger"
              onClick={() => {
                void reader.remove(reading.clientReadingId).then((result) => {
                  if (result === 'ok') void navigate('/outbox')
                })
              }}
            >
              {reader.text('delete')}
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              {reader.text('cancel')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function EndOfDayPage() {
  const reader = useReader()
  const unsent = reader.readings.filter((reading) => reading.state === 'QUEUED' || reading.state === 'SYNCING' || reading.state === 'REJECTED').length
  const clear = unsent === 0
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-1">
        <BackLink />
        <h1 className="text-title">{reader.text('endTitle')}</h1>
      </div>
      <p role={clear ? 'status' : 'alert'} className={clear ? 'bg-paid-bg text-paid-fg rounded-md px-3 py-3' : 'bg-pending-bg text-pending-fg rounded-md px-3 py-3'}>
        {clear ? reader.text('endClear') : reader.text('endUnsent')} {unsent}
      </p>
      <ul className="flex flex-col gap-2">
        {reader.readings.map((reading) => (
          <li key={reading.clientReadingId} className="flex min-h-tap items-center justify-between gap-3">
            <span>
              {reading.accountNumber} · {reading.readingValue ?? reading.exceptionCode}
            </span>
            <StatusBadge status={BADGE[reading.state]} />
          </li>
        ))}
      </ul>
    </div>
  )
}
