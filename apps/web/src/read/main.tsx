import '../styles.css'
import { bootstrap } from '../bootstrap'
import { enableReaderMocks } from './mocks'
import { registerReaderServiceWorker } from './register-service-worker'
import { readRouter } from './routes'

registerReaderServiceWorker()
await enableReaderMocks()
await bootstrap(readRouter)
