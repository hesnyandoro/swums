import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider, type RouterProviderProps } from 'react-router'
import { enableMocks } from './mocks/enable'
import { Providers } from './providers'

export async function bootstrap(router: RouterProviderProps['router']): Promise<void> {
  await enableMocks()
  const root = document.getElementById('root')
  if (!root) throw new Error('missing #root')
  createRoot(root).render(
    <StrictMode>
      <Providers>
        <RouterProvider router={router} />
      </Providers>
    </StrictMode>,
  )
}
