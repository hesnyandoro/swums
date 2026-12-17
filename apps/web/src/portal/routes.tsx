import { createBrowserRouter, type RouteObject } from 'react-router'
import { Shell } from '../shell'

export const portalRoutes = [
  {
    path: '/',
    element: <Shell surface="portal" />,
  },
] satisfies RouteObject[]

export const portalRouter = createBrowserRouter(portalRoutes)
