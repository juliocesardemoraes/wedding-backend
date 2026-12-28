import {
	Column,
	CreateDateColumn,
	Entity,
	Index,
	JoinColumn,
	JoinTable,
	ManyToMany,
	ManyToOne,
	PrimaryGeneratedColumn,
	type Relation,
} from 'typeorm'
import type { Role } from '../roles/role.entity'
import type { Setor } from '../setores/setor.entity'
import type { Turno } from '../turnos/turno.entity'
import type { Unit } from '../units/unit.entity'

@Entity('users')
@Index('uq_users_email', { synchronize: false }) // UNIQUE (lower(email)) WHERE deleted_at IS NULL
export class User {
	@PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
	id: number

	@Column({ type: 'varchar', length: 120 })
	name: string

	/** Stored lower-cased. */
	@Column({ type: 'varchar', length: 160 })
	email: string

	@Column({ name: 'password_hash', type: 'text', select: false })
	passwordHash: string

	@Column({ name: 'role_id', type: 'int', nullable: true })
	roleId: number | null

	@ManyToOne('Role', { onDelete: 'RESTRICT', nullable: true })
	@JoinColumn({ name: 'role_id' })
	role: Relation<Role> | null

	/** Default shift. */
	@Column({ name: 'turno_id', type: 'int', nullable: true })
	turnoId: number | null

	@ManyToOne('Turno', { onDelete: 'SET NULL', nullable: true })
	@JoinColumn({ name: 'turno_id' })
	turno: Relation<Turno> | null

	@Column({ type: 'boolean', default: true })
	active: boolean

	/** Soft delete. Replaces the old `deleted` flag + e-mail rename. */
	@Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
	deletedAt: Date | null

	@CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
	createdAt: Date

	/** Empty = every unit. */
	@ManyToMany('Unit')
	@JoinTable({ name: 'user_units', joinColumn: { name: 'user_id' }, inverseJoinColumn: { name: 'unit_id' } })
	units: Relation<Unit[]>

	/** Empty = every stock of the user's units. */
	@ManyToMany('Setor')
	@JoinTable({ name: 'user_setores', joinColumn: { name: 'user_id' }, inverseJoinColumn: { name: 'setor_id' } })
	setores: Relation<Setor[]>
}
