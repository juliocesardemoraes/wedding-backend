import './config/timezone' // must stay first
import { env } from './config/env'
import { closeDatabase, initDatabase } from './config/database'
import { app } from './app'

await initDatabase()
app.listen(env.PORT)

console.log(`Mr.Cook Produção API v2 on http://localhost:${env.PORT}/api/health`)

async function shutdown(signal: string) {
	console.log(`${signal} received, shutting down`)
	await app.stop()
	await closeDatabase()
	process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
