import { lazy, Suspense, type ReactNode } from 'react'
import { createBrowserRouter, type RouteObject } from 'react-router'
import { useI18n } from '../i18n'
import type { ReaderServices } from './reader-context'

const ReaderLayout = lazy(() => import('./reader-context').then((module) => ({ default: module.ReaderLayout })))
const RouteHome = lazy(() => import('./screens').then((module) => ({ default: module.RouteHome })))
const CapturePage = lazy(() => import('./screens').then((module) => ({ default: module.CapturePage })))
const ExceptionPage = lazy(() => import('./screens').then((module) => ({ default: module.ExceptionPage })))
const OutboxPage = lazy(() => import('./screens').then((module) => ({ default: module.OutboxPage })))
const ReadingPage = lazy(() => import('./screens').then((module) => ({ default: module.ReadingPage })))
const EditPage = lazy(() => import('./screens').then((module) => ({ default: module.EditPage })))
const EndOfDayPage = lazy(() => import('./screens').then((module) => ({ default: module.EndOfDayPage })))

function Shell({ children }: { children: ReactNode }) {
  const { locale } = useI18n()
  return (
    <Suspense
      fallback={
        <p className="sr-only" role="status">
          {locale === 'sw-KE' ? 'Inapakia' : 'Loading'}
        </p>
      }
    >
      {children}
    </Suspense>
  )
}

export function createReadRoutes(services?: ReaderServices): RouteObject[] {
  return [
    {
      path: '/',
      element: (
        <Shell>
          <ReaderLayout services={services} />
        </Shell>
      ),
      children: [
        { index: true, element: <RouteHome /> },
        { path: 'stop/:meterId', element: <CapturePage /> },
        { path: 'stop/:meterId/exception', element: <ExceptionPage /> },
        { path: 'outbox', element: <OutboxPage /> },
        { path: 'reading/:clientReadingId', element: <ReadingPage /> },
        { path: 'reading/:clientReadingId/edit', element: <EditPage /> },
        { path: 'end', element: <EndOfDayPage /> },
      ],
    },
  ]
}

export const readRoutes = createReadRoutes()

export const readRouter = createBrowserRouter(readRoutes, { basename: '/read' })
