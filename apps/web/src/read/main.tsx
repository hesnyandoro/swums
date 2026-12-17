import '../styles.css'
import { bootstrap } from '../bootstrap'
import { registerReaderServiceWorker } from './register-service-worker'
import { readRouter } from './routes'

registerReaderServiceWorker()
await bootstrap(readRouter)
