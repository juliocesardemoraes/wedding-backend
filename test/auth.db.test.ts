import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { AppDataSource, closeDatabase, initDatabase } from '../src/config/database'
import { hashPassword } from '../src/shared/utils/password'
import { call, hasTestDb } from './helpers'

describe.skipIf(!hasTestDb)('auth (database)', () => {
	let adminToken = ''
	let encarregadoRoleId = 0

	beforeAll(async () => {
		await initDatabase()
		await AppDataSource.dropDatabase()
		await AppDataSource.runMigrations()

		const q = (sql: string, p: unknown[] = []) => AppDataSource.query(sql, p)
		const [admin] = await q(`INSERT INTO roles (name, is_system) VALUES ('Administrador', true) RETURNING id`)
		const [enc] = await q(`INSERT INTO roles (name, description) VALUES ('Encarregado', 'chão') RETURNING id`)
		encarregadoRoleId = enc.id
		await q(`INSERT INTO role_permissions (role_id, permission_key) VALUES ($1, 'lancamentos.view'), ($1, 'profile.view')`, [enc.id])
		const [turno] = await q(`INSERT INTO turnos (name, start_time, end_time) VALUES ('1º Turno', '06:00', '14:00') RETURNING id`)
		const [unit] = await q(`INSERT INTO units (name) VALUES ('Mr.Cook') RETURNING id`)
		await q(`INSERT INTO users (name, email, password_hash, role_id, turno_id) VALUES ('Admin', 'admin@test.dev', $1, $2, $3)`, [
			await hashPassword('secret1'),
			admin.id,
			turno.id,
		])
		const [enc1] = await q(
			`INSERT INTO users (name, email, password_hash, role_id) VALUES ('Enc', 'enc@test.dev', $1, $2) RETURNING id`,
			[await hashPassword('secret2'), enc.id],
		)
		await q(`INSERT INTO user_units (user_id, unit_id) VALUES ($1, $2)`, [enc1.id, unit.id])
		await q(`INSERT INTO users (name, email, password_hash, active) VALUES ('Off', 'off@test.dev', $1, false)`, [
			await hashPassword('secret3'),
		])
	})

	afterAll(closeDatabase)

	test('login: wrong password, inactive user → 401', async () => {
		expect((await call('POST', '/auth/login', { body: { email: 'admin@test.dev', password: 'x' } })).status).toBe(401)
		expect((await call('POST', '/auth/login', { body: { email: 'off@test.dev', password: 'secret3' } })).status).toBe(401)
		expect((await call('POST', '/auth/login', { body: { email: 'nobody@test.dev', password: 'x' } })).status).toBe(401)
	})

	test('login is case-insensitive and returns the session', async () => {
		const r = await call('POST', '/auth/login', { body: { email: 'ADMIN@test.dev', password: 'secret1' } })
		expect(r.status).toBe(200)
		adminToken = r.body.token
		expect(r.body.user).toMatchObject({
			name: 'Admin',
			is_admin: true,
			all_units: true,
			can_locked: true,
			turno_name: '1º Turno',
			turno_start: '06:00',
			turno_end: '14:00',
			allowed_lines: [],
		})
		expect(r.body.user.permissions).toContain('audit.view')
	})

	test('non-admin session: scoped units, role permissions', async () => {
		const login = await call('POST', '/auth/login', { body: { email: 'enc@test.dev', password: 'secret2' } })
		const me = await call('GET', '/auth/me', { token: login.body.token })
		expect(me.body.user).toMatchObject({ is_admin: false, all_units: false, can_locked: false, role_name: 'Encarregado' })
		expect(me.body.user.unit_ids).toHaveLength(1)
		expect(me.body.user.permissions.sort()).toEqual(['lancamentos.view', 'profile.view'])

		const denied = await call('GET', '/auth/ver-como/perfis', { token: login.body.token })
		expect(denied.status).toBe(403)
	})

	test('PUT /me: password rules, audit row', async () => {
		const short = await call('PUT', '/auth/me', { token: adminToken, body: { new_password: 'abc' } })
		expect(short).toEqual({ status: 400, body: { error: 'A nova senha deve ter ao menos 4 caracteres.' } })
		const wrong = await call('PUT', '/auth/me', { token: adminToken, body: { new_password: 'abcd', current_password: 'nope' } })
		expect(wrong).toEqual({ status: 400, body: { error: 'A senha atual está incorreta.' } })

		const ok = await call('PUT', '/auth/me', {
			token: adminToken,
			body: { name: 'Admin 2', new_password: 'secret9', current_password: 'secret1' },
		})
		expect(ok.status).toBe(200)
		expect(ok.body.user.name).toBe('Admin 2')
		expect((await call('POST', '/auth/login', { body: { email: 'admin@test.dev', password: 'secret9' } })).status).toBe(200)

		const [row] = await AppDataSource.query(`SELECT * FROM audit_logs WHERE entity = 'meu_perfil'`)
		expect(row).toMatchObject({ action: 'Edição', details: 'Nome: Admin → Admin 2 · Senha alterada', user_name: 'Admin' })
	})

	test('ver como: list, start, session, forbidden PUT /me, stop', async () => {
		const perfis = await call('GET', '/auth/ver-como/perfis', { token: adminToken })
		expect(perfis.body.perfis.map((p: { name: string }) => p.name)).toEqual(['Encarregado'])

		const admin = await call('GET', '/auth/ver-como/perfis', { token: adminToken })
		expect(admin.status).toBe(200)

		const [adminRole] = await AppDataSource.query(`SELECT id FROM roles WHERE is_system`)
		expect((await call('POST', `/auth/ver-como/perfil/${adminRole.id}`, { token: adminToken })).status).toBe(400)

		const start = await call('POST', `/auth/ver-como/perfil/${encarregadoRoleId}`, { token: adminToken })
		expect(start.status).toBe(200)
		const asRole = start.body.token

		const me = await call('GET', '/auth/me', { token: asRole })
		expect(me.body.user).toMatchObject({
			name: 'Admin 2 (como perfil Encarregado)',
			is_admin: false,
			role_name: 'Encarregado',
			ver_como: { perfil_nome: 'Encarregado', perfil_real: 'Administrador', nome_real: 'Admin 2' },
		})
		expect((await call('PUT', '/auth/me', { token: asRole, body: { name: 'x' } })).status).toBe(403)
		expect((await call('GET', '/auth/ver-como/perfis', { token: asRole })).status).toBe(403)

		expect((await call('POST', '/auth/ver-como/sair', { token: asRole })).body).toEqual({ ok: true })
		const rows = await AppDataSource.query(`SELECT details, user_name FROM audit_logs WHERE entity = 'perfil' ORDER BY id`)
		expect(rows.map((r: { user_name: string }) => r.user_name)).toEqual(['Admin 2', 'Admin 2'])
		expect(rows[1].details).toBe('Fim (voltou ao próprio perfil)')
	})

	test('deactivated user loses the session immediately', async () => {
		const login = await call('POST', '/auth/login', { body: { email: 'enc@test.dev', password: 'secret2' } })
		await AppDataSource.query(`UPDATE users SET active = false WHERE email = 'enc@test.dev'`)
		expect(await call('GET', '/auth/me', { token: login.body.token })).toEqual({ status: 401, body: { error: 'Sessão inválida.' } })
	})
})
