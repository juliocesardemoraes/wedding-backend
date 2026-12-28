import { IsNull } from 'typeorm'
import { currentManager } from '../../shared/database/transaction'
import { User } from './user.entity'

const users = () => currentManager().getRepository(User)

/** Columns the session needs, user + role + default shift, in one query. */
export type UserSessionRow = {
	id: number
	name: string
	email: string
	active: boolean
	role_id: number | null
	role_name: string | null
	role_is_system: boolean | null
	turno_id: number | null
	turno_name: string | null
	turno_start: string | null
	turno_end: string | null
	unit_ids: number[]
	setor_ids: number[]
}

export const usersRepository = {
	/** Not deleted (active or not). Includes the password hash. */
	findForLogin: (email: string) =>
		users()
			.createQueryBuilder('u')
			.addSelect('u.passwordHash')
			.where('lower(u.email) = lower(:email)', { email })
			.andWhere('u.deletedAt IS NULL')
			.getOne(),

	findWithPassword: (id: number) =>
		users()
			.createQueryBuilder('u')
			.addSelect('u.passwordHash')
			.where('u.id = :id', { id })
			.andWhere('u.deletedAt IS NULL')
			.getOne(),

	async sessionRow(id: number): Promise<UserSessionRow | undefined> {
		const [row] = await currentManager().query(
			`SELECT u.id, u.name, u.email, u.active, u.role_id,
			        r.name AS role_name, r.is_system AS role_is_system,
			        u.turno_id, t.name AS turno_name, t.start_time AS turno_start, t.end_time AS turno_end,
			        COALESCE((SELECT array_agg(uu.unit_id ORDER BY uu.unit_id) FROM user_units uu WHERE uu.user_id = u.id), '{}') AS unit_ids,
			        COALESCE((SELECT array_agg(us.setor_id ORDER BY us.setor_id) FROM user_setores us WHERE us.user_id = u.id), '{}') AS setor_ids
			   FROM users u
			   LEFT JOIN roles r ON r.id = u.role_id
			   LEFT JOIN turnos t ON t.id = u.turno_id
			  WHERE u.id = $1 AND u.deleted_at IS NULL`,
			[id],
		)
		return row
	},

	update: (id: number, patch: Partial<Pick<User, 'name' | 'passwordHash'>>) =>
		users().update({ id, deletedAt: IsNull() }, patch),
}
