import { Elysia } from 'elysia'
import { corsPlugin } from './config/cors'
import { openapiPlugin } from './config/openapi'
import { authController } from './modules/auth/auth.controller'
import { healthController } from './modules/health/health.controller'
import { errorPlugin } from './shared/plugins/error.plugin'

export const app = new Elysia({ prefix: '/api' })
	.use(corsPlugin)
	.use(errorPlugin)
	.use(openapiPlugin)
	.use(healthController)
	.use(authController)

export type App = typeof app
