import { app } from './app'
import { AppDataSource } from './config/database'
import { env } from './config/env'

await AppDataSource.initialize()
app.listen(env.PORT)

console.log(`Wedding API on http://localhost:${env.PORT}/api`)

async function shutdown() {
	await app.stop()
	await AppDataSource.destroy()
	process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
