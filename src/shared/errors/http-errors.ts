// Expected failures thrown by services. error.plugin turns them into `status(status, body)`.
// Throwing (not returning) is deliberate: inside tx() it also rolls the transaction back.

export type ErrorBody = { error: string } & Record<string, unknown>

export class Refused extends Error {
	readonly body: ErrorBody

	constructor(
		readonly status: number,
		body: string | ErrorBody,
	) {
		const value = typeof body === 'string' ? { error: body } : body
		super(value.error)
		this.body = value
	}
}

export class BadRequest extends Refused {
	constructor(body: string | ErrorBody) {
		super(400, body)
	}
}

export class Unauthorized extends Refused {
	constructor(body: string | ErrorBody = 'Não autenticado.') {
		super(401, body)
	}
}

export class Forbidden extends Refused {
	constructor(body: string | ErrorBody = 'Sem permissão para esta ação.') {
		super(403, body)
	}
}

export class NotFound extends Refused {
	constructor(body: string | ErrorBody = 'Registro não encontrado.') {
		super(404, body)
	}
}

export class Conflict extends Refused {
	constructor(body: string | ErrorBody) {
		super(409, body)
	}
}
