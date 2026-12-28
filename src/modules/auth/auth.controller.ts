import { Elysia } from 'elysia'
import { jwtPlugin, VER_COMO_EXP } from '../../config/jwt'
import { authPlugin } from '../../shared/plugins/auth.plugin'
import { AuthSchema } from './auth.schema'
import { authService } from './auth.service'

const detail = (summary: string, secured = true) => ({
	tags: ['auth'],
	summary,
	...(secured ? { security: [{ bearer: [] }] } : {}),
})

export const authController = new Elysia({ name: 'auth.controller', prefix: '/auth' })
	.use(jwtPlugin)
	.use(authPlugin)
	.post(
		'/login',
		{ body: AuthSchema.Login.Body, response: AuthSchema.Login.Response, detail: detail('Log in', false) },
		async ({ body, jwt }) => {
			const user = await authService.login(body)
			return { token: await jwt.sign({ sub: String(user.id) }), user }
		},
	)
	.get('/me', { auth: true, response: AuthSchema.MeGet.Response, detail: detail('Current session user') }, ({ user }) => ({
		user,
	}))
	.put(
		'/me',
		{ auth: true, body: AuthSchema.MePut.Body, response: AuthSchema.MePut.Response, detail: detail('Update own name / password') },
		async ({ user, body }) => ({ user: await authService.updateMe(user, body) }),
	)
	.get(
		'/ver-como/perfis',
		{ auth: true, response: AuthSchema.VerComoPerfis.Response, detail: detail('Roles that can be impersonated') },
		async ({ user }) => ({ perfis: await authService.listImpersonableRoles(user) }),
	)
	.post(
		'/ver-como/perfil/:id',
		{
			auth: true,
			params: AuthSchema.VerComoStart.Params,
			response: AuthSchema.VerComoStart.Response,
			detail: detail('Start viewing as a role (1h token)'),
		},
		async ({ user, params, jwt }) => {
			const perfil = await authService.startImpersonation(user, params.id)
			const token = await jwt.sign({ sub: String(user.id), perfil: perfil.id, exp: VER_COMO_EXP })
			return { token, perfil }
		},
	)
	.post(
		'/ver-como/sair',
		{ auth: true, response: AuthSchema.VerComoStop.Response, detail: detail('Stop viewing as a role') },
		({ user }) => authService.stopImpersonation(user),
	)
