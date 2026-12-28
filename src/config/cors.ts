import { cors } from '@elysia/cors'
import { env } from './env'

// Auth uses a Bearer header, not cookies, so credentials are not needed.
export const corsPlugin = cors({
	origin: env.CORS_ORIGIN,
	credentials: false,
	allowedHeaders: ['Content-Type', 'Authorization'],
	maxAge: 600,
})
