import { Entity, JoinColumn, ManyToOne, PrimaryColumn, type Relation } from 'typeorm'
import type { Role } from './role.entity'

@Entity('role_permissions')
export class RolePermission {
	@PrimaryColumn({ name: 'role_id', type: 'int' })
	roleId: number

	/** A key of permissions.catalog.ts. */
	@PrimaryColumn({ name: 'permission_key', type: 'varchar', length: 60 })
	permissionKey: string

	@ManyToOne('Role', (r: Role) => r.permissions, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'role_id' })
	role: Relation<Role>
}
