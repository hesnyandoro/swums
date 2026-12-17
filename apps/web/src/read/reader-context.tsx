import { Suspense, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Outlet } from 'react-router'
import { LOCALES, LOCALE_LABELS, isLocale, useI18n } from '../i18n'
import { Banner, Toast } from '../ui/feedback'
import { SyncBar, type OutboxLabelState } from '../ui/sync-bar'
import { LoadingState } from '../ui/states'
import { nairobiTimestamp } from './clock'
import { fillReader, readerText, type ReaderKey } from './copy'
import type { ReaderGeolocation } from './gps'
import {
  createClientReadingId,
  deleteQueued,
  editQueued,
  newQueuedReading,
  recoverStuckSync,
  requeueRejected,
  unsentCount,
  type MutationResult,
  type OutboxReading,
  type OutboxStore,
  type ReadingDraft,
  type StoredRoute,
} from './outbox'
import { indexedDbAvailable, requestPersistentStorage } from './persist'
import type { SyncTransport } from './sync'

export interface ReaderServices {
  baseUrl: string
  openStore: () => Promise<OutboxStore>
  indexedDbAvailable: () => boolean
  fetch: typeof fetch
  persist: () => Promise<boolean>
  now: () => Date
  randomUUID: () => string
  geolocation: ReaderGeolocation | null
  compress: (file: Blob) => Promise<Blob>
  online: () => boolean
}

export function defaultReaderServices(): ReaderServices {
  return {
    baseUrl: import.meta.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:8787',
    openStore: async () => {
      const { IdbOutboxStore } = await import('./outbox-db')
      return new IdbOutboxStore('swums-reader')
    },
    indexedDbAvailable,
    fetch: globalThis.fetch.bind(globalThis),
    persist: () => requestPersistentStorage(),
    now: () => new Date(),
    randomUUID: () => crypto.randomUUID(),
    geolocation: typeof navigator === 'undefined' ? null : navigator.geolocation,
    compress: async (file) => {
      const { compressPhoto } = await import('./compress')
      return compressPhoto(file)
    },
    online: () => (typeof navigator === 'undefined' ? true : navigator.onLine),
  }
}

async function onlineClient(services: ReaderServices): Promise<{
  transport: SyncTransport
  cacheReaderRoute: typeof import('./sync').cacheReaderRoute
  fetchReaderJson: typeof import('./sync').fetchReaderJson
  syncOutbox: typeof import('./sync').syncOutbox
}> {
  const [{ createHcSyncTransport }, sync] = await Promise.all([import('./live'), import('./sync')])
  return {
    transport: createHcSyncTransport({ baseUrl: services.baseUrl, fetch: services.fetch }),
    cacheReaderRoute: sync.cacheReaderRoute,
    fetchReaderJson: sync.fetchReaderJson,
    syncOutbox: sync.syncOutbox,
  }
}

interface ReaderModel {
  ready: boolean
  unsupported: boolean
  persisted: boolean | null
  session: 'unknown' | 'ok' | 'expired'
  online: boolean
  syncing: boolean
  syncError: boolean
  route: StoredRoute | null
  readings: OutboxReading[]
  toast: string | null
  dismissToast: () => void
  syncNow: () => Promise<void>
  refreshRoute: () => Promise<void>
  saveNew: (draft: ReadingDraft) => Promise<{ ok: true; id: string } | { ok: false; reason: 'photo' }>
  saveEdit: (id: string, draft: ReadingDraft) => Promise<MutationResult | 'photo'>
  remove: (id: string) => Promise<MutationResult>
  requeue: (id: string) => Promise<MutationResult>
  text: (key: ReaderKey) => string
  fill: (key: ReaderKey, values: Record<string, string | number>) => string
  services: ReaderServices
}

const ReaderContext = createContext<ReaderModel | null>(null)

export function useReader(): ReaderModel {
  const value = useContext(ReaderContext)
  if (!value) throw new Error('useReader must be used within ReaderLayout')
  return value
}

function summaryState(readings: readonly OutboxReading[], syncing: boolean): OutboxLabelState {
  if (syncing || readings.some((reading) => reading.state === 'SYNCING')) return 'SYNCING'
  if (readings.some((reading) => reading.state === 'REJECTED')) return 'REJECTED'
  if (readings.some((reading) => reading.state === 'QUEUED')) return 'QUEUED'
  if (readings.some((reading) => reading.state === 'CONFLICT')) return 'CONFLICT'
  return 'SYNCED'
}

async function withPhoto(draft: ReadingDraft, compress: ReaderServices['compress']): Promise<ReadingDraft | 'photo'> {
  if (!draft.photo) return draft
  try {
    return { ...draft, photo: await compress(draft.photo) }
  } catch {
    return 'photo'
  }
}

export function ReaderLayout({ services = defaultReaderServices() }: { services?: ReaderServices }) {
  const { locale, setLocale, t } = useI18n()
  const servicesRef = useRef(services)
  servicesRef.current = services
  const storeRef = useRef<Promise<OutboxStore> | null>(null)
  const syncingRef = useRef(false)

  const [ready, setReady] = useState(false)
  const [unsupported, setUnsupported] = useState(false)
  const [persisted, setPersisted] = useState<boolean | null>(null)
  const [session, setSession] = useState<'unknown' | 'ok' | 'expired'>('unknown')
  const [online, setOnline] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState(false)
  const [route, setRoute] = useState<StoredRoute | null>(null)
  const [readings, setReadings] = useState<OutboxReading[]>([])
  const [toast, setToast] = useState<string | null>(null)

  const text = useCallback((key: ReaderKey) => readerText(locale, key), [locale])
  const fill = useCallback((key: ReaderKey, values: Record<string, string | number>) => fillReader(text(key), values), [text])

  const openStore = useCallback(() => {
    if (!storeRef.current) storeRef.current = servicesRef.current.openStore()
    return storeRef.current
  }, [])

  const reload = useCallback(async () => {
    const store = await openStore()
    const [nextRoute, nextReadings] = await Promise.all([store.getRoute(), store.listReadings()])
    setRoute(nextRoute ?? null)
    setReadings(nextReadings)
  }, [openStore])

  const syncNow = useCallback(async () => {
    const current = servicesRef.current
    if (syncingRef.current) return
    if (!current.online()) {
      setOnline(false)
      setSyncError(true)
      return
    }
    syncingRef.current = true
    setSyncing(true)
    setSyncError(false)
    try {
      const store = await openStore()
      const { syncOutbox, transport } = await onlineClient(current)
      const report = await syncOutbox(store, transport, current.baseUrl)
      if (report.sessionExpired) setSession('expired')
      else if (report.synced === 0 && report.rejected === 0 && report.conflict === 0 && report.remaining > 0) setSyncError(true)
      else setSession('ok')
      await reload()
    } catch {
      setSyncError(true)
    } finally {
      syncingRef.current = false
      setSyncing(false)
    }
  }, [openStore, reload])

  const syncNowRef = useRef(syncNow)
  syncNowRef.current = syncNow

  useEffect(() => {
    let active = true
    const current = servicesRef.current
    void (async () => {
      if (!current.indexedDbAvailable()) {
        if (active) {
          setUnsupported(true)
          setReady(true)
        }
        return
      }
      try {
        const persistedStorage = await current.persist()
        const store = await openStore()
        await recoverStuckSync(store)
        let nextRoute = (await store.getRoute()) ?? null
        let nextSession: 'ok' | 'expired' = 'ok'
        if (current.online()) {
          const { fetchReaderJson, cacheReaderRoute, transport } = await onlineClient(current)
          const me = await fetchReaderJson(transport, `${current.baseUrl}/read/api/me`)
          if (me.kind === 'session') nextSession = 'expired'
          else if (me.kind === 'ok') {
            const cached = await cacheReaderRoute(store, transport, current.baseUrl)
            if (cached.kind === 'session') nextSession = 'expired'
            else if (cached.kind === 'cached') nextRoute = cached.route
          }
        }
        if (!active) return
        setPersisted(persistedStorage)
        setSession(nextSession)
        setOnline(current.online())
        setRoute(nextRoute)
        setReadings(await store.listReadings())
        setReady(true)
        if (nextSession === 'ok' && current.online()) await syncNowRef.current()
      } catch {
        if (!active) return
        setUnsupported(true)
        setReady(true)
      }
    })()
    return () => {
      active = false
    }
  }, [openStore])

  useEffect(() => {
    const update = () => {
      const next = servicesRef.current.online()
      setOnline(next)
      if (next) void syncNowRef.current()
    }
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  const refreshRoute = useCallback(async () => {
    const current = servicesRef.current
    if (!current.online()) {
      setOnline(false)
      setSyncError(true)
      return
    }
    const { cacheReaderRoute, transport } = await onlineClient(current)
    const cached = await cacheReaderRoute(await openStore(), transport, current.baseUrl)
    if (cached.kind === 'session') {
      setSession('expired')
      return
    }
    if (cached.kind === 'offline') {
      setSyncError(true)
      return
    }
    if (cached.kind !== 'cached') return
    setRoute(cached.route)
    setSession('ok')
  }, [openStore])

  const saveNew = useCallback(
    async (draft: ReadingDraft) => {
      const prepared = await withPhoto(draft, servicesRef.current.compress)
      if (prepared === 'photo') return { ok: false as const, reason: 'photo' as const }
      const now = nairobiTimestamp(servicesRef.current.now())
      const id = createClientReadingId(servicesRef.current.randomUUID)
      const store = await openStore()
      await store.putReading(newQueuedReading(prepared, id, now))
      await reload()
      setToast(readerText(locale, 'savedToast'))
      if (servicesRef.current.online()) void syncNowRef.current()
      return { ok: true as const, id }
    },
    [locale, openStore, reload],
  )

  const saveEdit = useCallback(
    async (id: string, draft: ReadingDraft) => {
      const prepared = await withPhoto(draft, servicesRef.current.compress)
      if (prepared === 'photo') return 'photo' as const
      const now = nairobiTimestamp(servicesRef.current.now())
      const result = await editQueued(await openStore(), id, prepared, now)
      await reload()
      if (result === 'ok') {
        setToast(readerText(locale, 'savedToast'))
        if (servicesRef.current.online()) void syncNowRef.current()
      }
      return result
    },
    [locale, openStore, reload],
  )

  const remove = useCallback(
    async (id: string) => {
      const result = await deleteQueued(await openStore(), id)
      await reload()
      return result
    },
    [openStore, reload],
  )

  const requeue = useCallback(
    async (id: string) => {
      const now = nairobiTimestamp(servicesRef.current.now())
      const result = await requeueRejected(await openStore(), id, now)
      await reload()
      return result
    },
    [openStore, reload],
  )

  const model = useMemo<ReaderModel>(
    () => ({
      ready,
      unsupported,
      persisted,
      session,
      online,
      syncing,
      syncError,
      route,
      readings,
      toast,
      dismissToast: () => setToast(null),
      syncNow,
      refreshRoute,
      saveNew,
      saveEdit,
      remove,
      requeue,
      text,
      fill,
      services,
    }),
    [ready, unsupported, persisted, session, online, syncing, syncError, route, readings, toast, syncNow, refreshRoute, saveNew, saveEdit, remove, requeue, text, fill, services],
  )

  const connection = session === 'expired' ? 'sign-in' : syncing ? 'syncing' : online ? 'online' : 'offline'

  return (
    <ReaderContext.Provider value={model}>
      <main className="bg-surface text-text mx-auto min-h-screen w-full max-w-lg font-sans" data-surface="read">
        {unsupported ? (
          <Unsupported text={text} title={t('read.title')} />
        ) : !ready ? (
          <div className="p-4">
            <h1 className="text-title">{t('read.title')}</h1>
            <LoadingState label={text('loadingRoute')} />
          </div>
        ) : (
          <>
            {persisted === false ? <Banner tone="warning">{text('persistWarning')}</Banner> : null}
            {session === 'expired' ? (
              <Banner tone="error">
                <p>{text('signInBanner')}</p>
                <a href="/read/" className="mt-3 inline-flex min-h-tap items-center font-medium underline">
                  {text('signInAction')}
                </a>
              </Banner>
            ) : null}
            {syncError && session !== 'expired' ? <Banner tone="warning">{text('syncFailed')}</Banner> : null}
            <SyncBar
              state={summaryState(readings, syncing)}
              unsentCount={unsentCount(readings)}
              connection={connection}
              onSyncNow={() => void syncNow()}
            />
            <Suspense
              fallback={
                <div className="p-4">
                  <LoadingState label={text('loadingRoute')} />
                </div>
              }
            >
              <Outlet />
            </Suspense>
            {toast ? (
              <div className="fixed right-4 bottom-4 left-4 z-10 mx-auto max-w-sm">
                <Toast onDismiss={() => setToast(null)}>{toast}</Toast>
              </div>
            ) : null}
          </>
        )}
        <div className="px-4 pt-2 pb-6">
          <label className="block" htmlFor="reader-locale">
            {t('shell.locale')}
          </label>
          <select
            id="reader-locale"
            className="border-border bg-surface mt-1 block min-h-tap w-full rounded-md border px-3"
            value={locale}
            onChange={(event) => {
              if (isLocale(event.target.value)) setLocale(event.target.value)
            }}
          >
            {LOCALES.map((code) => (
              <option key={code} value={code}>
                {LOCALE_LABELS[code]}
              </option>
            ))}
          </select>
        </div>
      </main>
    </ReaderContext.Provider>
  )
}

function Unsupported({ text, title }: { text: (key: ReaderKey) => string; title: string }) {
  return (
    <div className="p-4">
      <h1 className="text-title">{title}</h1>
      <div role="alert" className="mt-4">
        <p className="text-title">{text('unsupportedTitle')}</p>
        <p className="mt-2 max-w-prose">{text('unsupportedBody')}</p>
      </div>
    </div>
  )
}
