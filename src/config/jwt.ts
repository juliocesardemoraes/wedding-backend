import { jwt } from '@elysia/jwt'
import { env } from './env'

/** Lifetime of a "ver como" (view as another role) token. */
export const VER_COMO_EXP = '1h'

// One signer for both tokens: login tokens use JWT_EXPIRES; "ver como" tokens
// pass `exp: VER_COMO_EXP` and carry the chosen role in `perfil`.
export const jwtPlugin = jwt({
	name: 'jwt',
	secret: env.JWT_SECRET,
	exp: env.JWT_EXPIRES,
})
