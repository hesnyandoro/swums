import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react'
import { createBrowserRouter, type RouteObject } from 'react-router'
import { LoadingState } from '../ui/states'
import { ReaderLayout, useReader, type ReaderServices } from './reader-context'

const RouteHome = lazy(() => import('./screens').then((module) => ({ default: module.RouteHome })))
const CapturePage = lazy(() => import('./screens').then((module) => ({ default: module.CapturePage })))
const ExceptionPage = lazy(() => import('./screens').then((module) => ({ default: module.ExceptionPage })))
const OutboxPage = lazy(() => import('./screens').then((module) => ({ default: module.OutboxPage })))
const ReadingPage = lazy(() => import('./screens').then((module) => ({ default: module.ReadingPage })))
const EditPage = lazy(() => import('./screens').then((module) => ({ default: module.EditPage })))
const EndOfDayPage = lazy(() => import('./screens').then((module) => ({ default: module.EndOfDayPage })))

function ReaderScreen({ screen: Screen }: { screen: LazyExoticComponent<ComponentType> }) {
  const reader = useReader()
  return (
    <Suspense
      fallback={
        <div className="p-4">
          <LoadingState label={reader.text('loadingRoute')} />
        </div>
      }
    >
      <Screen />
    </Suspense>
  )
}

export function createReadRoutes(services?: ReaderServices): RouteObject[] {
  return [
    {
      path: '/',
      element: <ReaderLayout services={services} />,
      children: [
        { index: true, element: <ReaderScreen screen={RouteHome} /> },
        { path: 'stop/:meterId', element: <ReaderScreen screen={CapturePage} /> },
        { path: 'stop/:meterId/exception', element: <ReaderScreen screen={ExceptionPage} /> },
        { path: 'outbox', element: <ReaderScreen screen={OutboxPage} /> },
        { path: 'reading/:clientReadingId', element: <ReaderScreen screen={ReadingPage} /> },
        { path: 'reading/:clientReadingId/edit', element: <ReaderScreen screen={EditPage} /> },
        { path: 'end', element: <ReaderScreen screen={EndOfDayPage} /> },
      ],
    },
  ]
}

export const readRoutes = createReadRoutes()

export const readRouter = createBrowserRouter(readRoutes, { basename: '/read' })
