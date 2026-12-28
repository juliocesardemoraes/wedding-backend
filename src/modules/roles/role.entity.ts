import { Column, CreateDateColumn, Entity, Index, OneToMany, PrimaryGeneratedColumn, type Relation } from 'typeorm'
import type { RolePermission } from './role-permission.entity'

@Entity('roles')
@Index('uq_roles_name', { synchronize: false }) // UNIQUE (lower(name)) — created by the migration
export class Role {
	@PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
	id: number

	@Column({ type: 'varchar', length: 80 })
	name: string

	@Column({ type: 'text', default: '' })
	description: string

	/** true = Administrador: every permission, cannot be restricted or deleted. */
	@Column({ name: 'is_system', type: 'boolean', default: false })
	isSystem: boolean

	@CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
	createdAt: Date

	@OneToMany('RolePermission', (rp: RolePermission) => rp.role)
	permissions: Relation<RolePermission[]>
}
