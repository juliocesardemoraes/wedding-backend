import { describe, expect, test } from 'bun:test'
import { call } from './helpers'

// No database needed: every case is rejected before the first query.
describe('auth guards', () => {
	test('no token → 401', async () => {
		expect(await call('GET', '/auth/me')).toEqual({ status: 401, body: { error: 'Não autenticado.' } })
	})

	test('garbage token → 401', async () => {
		const r = await call('GET', '/auth/me', { token: 'not-a-jwt' })
		expect(r).toEqual({ status: 401, body: { error: 'Token inválido ou expirado.' } })
	})

	test('login without fields → 400 with the old message', async () => {
		expect(await call('POST', '/auth/login', { body: {} })).toEqual({
			status: 400,
			body: { error: 'Informe e-mail e senha.' },
		})
	})

	test('malformed JSON → 400', async () => {
		const { app } = await import('../src/app')
		const res = await app.handle(
			new Request('http://localhost/api/auth/login', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{nope',
			}),
		)
		expect(res.status).toBe(400)
		expect(await res.json()).toEqual({ error: 'Dados enviados em formato inválido.' })
	})

	test('wrong body type → 400 { error }', async () => {
		const r = await call('POST', '/auth/login', { body: { email: 1, password: 2 } })
		expect(r.status).toBe(400)
		expect(r.body.error).toBe('Dados inválidos no pedido.')
	})
})
