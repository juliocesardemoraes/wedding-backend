import { Elysia, NotFound as RouteNotFound, ParseError, ValidationError } from 'elysia'
import { Refused } from '../errors/http-errors'

// PG codes for a bad number / date reaching the DB.
const INVALID_INPUT_CODES = new Set(['22P02', '22003', '22007', '22008'])

const pgCode = (e: unknown): string | undefined =>
	typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' ? e.code : undefined

/** Every failure becomes `{ error: '<pt-BR message>', ...extra }` (SPEC §2). */
export const errorPlugin = new Elysia({ name: 'error.plugin' }).onError('global', ({ error, status, request }) => {
	if (error instanceof Refused) return status(error.status, error.body)

	if (error instanceof ValidationError) {
		if (error.status === 500) {
			console.error(`Response validation failed (${request.method} ${request.url}):`, error.all)
			return status(500, { error: 'Erro interno no servidor.' })
		}
		const first = error.all[0]
		return status(400, {
			error: 'Dados inválidos no pedido.',
			...(first ? { field: first.path || undefined } : {}),
		})
	}

	if (error instanceof ParseError) return status(400, { error: 'Dados enviados em formato inválido.' })
	if (error instanceof RouteNotFound) return status(404, { error: 'Rota não encontrada.' })

	const code = pgCode(error)
	if (code && INVALID_INPUT_CODES.has(code)) {
		console.warn(`Invalid request (${request.method} ${request.url}): ${(error as Error).message}`)
		return status(400, { error: 'Dado inválido no pedido (número ou data).' })
	}
	if (code === '23505') return status(409, { error: 'Já existe um registro com esses dados.' })

	console.error(error)
	return status(500, { error: 'Erro interno no servidor.' })
})
