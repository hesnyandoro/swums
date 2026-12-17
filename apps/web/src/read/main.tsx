import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles.css'
import { Shell } from '../shell'
import { registerReaderServiceWorker } from './register-service-worker'

registerReaderServiceWorker()

const root = document.getElementById('root')
if (!root) {
  throw new Error('missing #root')
}

createRoot(root).render(
  <StrictMode>
    <Shell
      title="SWUMS reader"
      lede="Meter reader. Offline capture and the outbox land in F2.2. The service worker is registered only on this entry."
    />
  </StrictMode>,
)
