import { AuditLog } from '../modules/audit/audit-log.entity'
import { RolePermission } from '../modules/roles/role-permission.entity'
import { Role } from '../modules/roles/role.entity'
import { Setor } from '../modules/setores/setor.entity'
import { Turno } from '../modules/turnos/turno.entity'
import { Unit } from '../modules/units/unit.entity'
import { User } from '../modules/users/user.entity'

// Explicit list, not a glob: a compiled binary (bun build --compile) has no .ts files on disk to scan.
// Add each new *.entity.ts here.
export const entities = [Role, RolePermission, Turno, Unit, Setor, User, AuditLog]
