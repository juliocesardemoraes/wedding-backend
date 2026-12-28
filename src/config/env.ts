function required(name: string): string {
	const value = process.env[name]?.trim()
	if (!value) throw new Error(`${name} must be set (see .env.example)`)
	return value
}

function port(name: string, fallback: number): number {
	const value = Number(process.env[name]?.trim() || fallback)
	if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`)
	return value
}

export const env = {
	PORT: port('PORT', 3001),
	DATABASE_URL: required('DATABASE_URL'),
}
