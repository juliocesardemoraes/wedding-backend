import 'reflect-metadata'
import pg from 'pg'
import { DataSource } from 'typeorm'
import { CreateRsvps1798416000000 } from '../database/migrations/1798416000000-CreateRsvps'
import { Rsvp } from '../modules/rsvp/rsvp.entity'
import { env } from './env'

export const AppDataSource = new DataSource({
	type: 'postgres',
	driver: pg,
	url: env.DATABASE_URL,
	// Explicit lists, not globs: the compiled binary has no .ts files on disk to scan.
	entities: [Rsvp],
	migrations: [CreateRsvps1798416000000],
	migrationsRun: true,
})
