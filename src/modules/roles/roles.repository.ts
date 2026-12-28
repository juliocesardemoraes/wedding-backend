import { currentManager } from '../../shared/database/transaction'
import { RolePermission } from './role-permission.entity'
import { Role } from './role.entity'

const roles = () => currentManager().getRepository(Role)

export const rolesRepository = {
	findById: (id: number) => roles().findOneBy({ id }),

	/** Roles that can be impersonated ("ver como"): every non-system role. */
	listNonSystem: () =>
		roles().find({ select: { id: true, name: true, description: true }, where: { isSystem: false }, order: { name: 'ASC' } }),

	async permissionKeys(roleId: number): Promise<string[]> {
		const rows = await currentManager()
			.getRepository(RolePermission)
			.find({ select: { permissionKey: true }, where: { roleId } })
		return rows.map((r) => r.permissionKey)
	},
}
