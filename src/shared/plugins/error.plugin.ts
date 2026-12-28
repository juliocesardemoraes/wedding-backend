import { Elysia, NotFound, ParseError, ValidationError } from 'elysia'
import { BadRequest } from '../errors/bad-request'

/** Every failure becomes `{ error: '<pt-BR message>' }`. */
export const errorPlugin = new Elysia({ name: 'error.plugin' }).onError('global', ({ error, status }) => {
	if (error instanceof BadRequest) return status(400, { error: error.message })
	if (error instanceof ParseError) return status(400, { error: 'Dados inválidos.' })
	if (error instanceof ValidationError && error.status !== 500) return status(400, { error: 'Dados inválidos.' })
	if (error instanceof NotFound) return status(404, { error: 'Rota não encontrada.' })

	console.error(error)
	return status(500, { error: 'Erro interno no servidor.' })
})
