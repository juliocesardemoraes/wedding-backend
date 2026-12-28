import { app } from '../src/app'

export const hasTestDb = !!process.env.TEST_DATABASE_URL

export async function call(method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
	const headers: Record<string, string> = {}
	if (opts.token) headers.authorization = `Bearer ${opts.token}`
	if (opts.body !== undefined) headers['content-type'] = 'application/json'
	const res = await app.handle(
		new Request(`http://localhost/api${path}`, {
			method,
			headers,
			body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
		}),
	)
	const text = await res.text()
	return { status: res.status, body: (text ? JSON.parse(text) : null) as any }
}
