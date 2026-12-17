import { createBrowserRouter, type RouteObject } from 'react-router'
import { Shell } from '../shell'

export const adminRoutes = [
  {
    path: '/',
    element: <Shell surface="admin" />,
  },
] satisfies RouteObject[]

export const adminRouter = createBrowserRouter(adminRoutes, { basename: '/admin' })
