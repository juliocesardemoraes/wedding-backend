// Reads and validates process.env once. Bun loads .env on its own.
// Boot fails here when something required is missing or malformed.

const errors: string[] = []

function str(name: string, fallback?: string): string {
	const value = process.env[name]?.trim()
	if (value) return value
	if (fallback !== undefined) return fallback
	errors.push(`${name} is required`)
	return ''
}

function bool(name: string, fallback: boolean): boolean {
	const value = process.env[name]?.trim().toLowerCase()
	if (!value) return fallback
	if (value === 'true' || value === '1') return true
	if (value === 'false' || value === '0') return false
	errors.push(`${name} must be true or false`)
	return fallback
}

function int(name: string, fallback: number): number {
	const value = process.env[name]?.trim()
	if (!value) return fallback
	const n = Number(value)
	if (!Number.isInteger(n) || n <= 0) {
		errors.push(`${name} must be a positive integer`)
		return fallback
	}
	return n
}

/** `*` or empty → any origin; otherwise a comma-separated list, trailing slash removed. */
function origins(name: string): true | string[] {
	const list = str(name, '*')
		.split(',')
		.map((s) => s.trim().replace(/\/$/, ''))
		.filter(Boolean)
	return list.length === 0 || list.includes('*') ? true : list
}

const NODE_ENV = str('NODE_ENV', 'development')
const isProduction = NODE_ENV === 'production'

export const env = {
	NODE_ENV,
	isProduction,
	isTest: NODE_ENV === 'test',
	PORT: int('PORT', 3001),

	DATABASE_URL: str('DATABASE_URL'),
	PGSSL: bool('PGSSL', false),
	DB_LOGGING: bool('DB_LOGGING', false),
	/** Apply pending migrations at boot (the compiled image has no TypeORM CLI). */
	MIGRATIONS_RUN: bool('MIGRATIONS_RUN', false),

	JWT_SECRET: str('JWT_SECRET'),
	JWT_EXPIRES: str('JWT_EXPIRES', '8h'),

	CORS_ORIGIN: origins('CORS_ORIGIN'),
	OPENAPI: bool('OPENAPI', !isProduction),

	SEED_DEMO: bool('SEED_DEMO', false),
	ADMIN_NAME: str('ADMIN_NAME', 'Administrador'),
	ADMIN_EMAIL: str('ADMIN_EMAIL', 'admin@mrcook.com.br').toLowerCase(),
	/** Only the seed uses it ('' = not set; the seed refuses to create the admin without it in production). */
	ADMIN_PASSWORD: str('ADMIN_PASSWORD', isProduction ? '' : 'mrcook123'),
} as const

if (isProduction && env.JWT_SECRET.length < 32)
	errors.push('JWT_SECRET must have at least 32 characters in production')

if (errors.length) {
	throw new Error(`Invalid environment:\n  - ${errors.join('\n  - ')}`)
}

export type Env = typeof env
