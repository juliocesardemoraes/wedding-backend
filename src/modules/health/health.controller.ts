import { Elysia } from 'elysia'
import { HealthSchema } from './health.schema'

// Public liveness check, same contract as the old backend: { ok, service, time }.
export const healthController = new Elysia({ name: 'health.controller' }).get(
	'/health',
	{ response: HealthSchema.Get.Response, detail: { tags: ['health'], summary: 'Liveness check' } },
	() => ({ ok: true, service: 'mrcook-backend', time: new Date().toISOString() }),
)
