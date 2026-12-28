import { AsyncLocalStorage } from 'node:async_hooks'
import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'

const store = new AsyncLocalStorage<EntityManager>()

/** The manager of the current tx(), or the default one outside a transaction. Repositories use only this. */
export function currentManager(): EntityManager {
	return store.getStore() ?? AppDataSource.manager
}

/** Runs fn in one transaction. Nested calls join the outer one. Any throw rolls back. */
export function tx<T>(fn: () => Promise<T>): Promise<T> {
	if (store.getStore()) return fn()
	return AppDataSource.transaction((manager) => store.run(manager, fn))
}
