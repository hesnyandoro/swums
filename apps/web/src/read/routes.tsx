import { createBrowserRouter, type RouteObject } from 'react-router'
import { Shell } from '../shell'

export const readRoutes = [
  {
    path: '/',
    element: <Shell surface="read" />,
  },
] satisfies RouteObject[]

export const readRouter = createBrowserRouter(readRoutes, { basename: '/read' })
