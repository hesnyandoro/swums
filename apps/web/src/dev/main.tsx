import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles.css'
import { Providers } from '../providers'
import { UiGallery } from './gallery'

const root = document.getElementById('root')
if (!root) throw new Error('missing root element')

createRoot(root).render(
  <StrictMode>
    <Providers>
      <UiGallery />
    </Providers>
  </StrictMode>,
)
