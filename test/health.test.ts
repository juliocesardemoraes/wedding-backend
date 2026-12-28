import { describe, expect, test } from 'bun:test'
import { app } from '../src/app'

describe('GET /api/health', () => {
	test('returns the old contract without touching the database', async () => {
		const res = await app.handle(new Request('http://localhost/api/health'))
		expect(res.status).toBe(200)
		const body = (await res.json()) as { ok: boolean; service: string; time: string }
		expect(body).toMatchObject({ ok: true, service: 'mrcook-backend' })
		expect(Number.isNaN(Date.parse(body.time))).toBe(false)
	})

	test('unknown routes are 404', async () => {
		const res = await app.handle(new Request('http://localhost/api/nope'))
		expect(res.status).toBe(404)
	})
})
