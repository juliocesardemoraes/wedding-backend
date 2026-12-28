import { Check, Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, type Relation } from 'typeorm'
import { SETOR_TIPOS, type SetorTipo } from '../../shared/enums'
import type { Unit } from '../units/unit.entity'

// Also created by the migration: UNIQUE (unit_id, lower(name)), and one recebe_producao / recebe_caixas per unit.
@Entity('setores')
@Index('uq_setores_unit_name', { synchronize: false })
@Index('uq_setores_recebe_producao', { synchronize: false })
@Index('uq_setores_recebe_caixas', { synchronize: false })
@Check('ck_setores_recebe_producao', `NOT recebe_producao OR tipo = 'processo'`)
@Check('ck_setores_recebe_caixas', `NOT recebe_caixas OR tipo = 'residuos'`)
export class Setor {
	@PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
	id: number

	@Column({ name: 'unit_id', type: 'int' })
	unitId: number

	@ManyToOne('Unit', { onDelete: 'RESTRICT' })
	@JoinColumn({ name: 'unit_id' })
	unit: Relation<Unit>

	@Column({ type: 'varchar', length: 80 })
	name: string

	@Column({ type: 'enum', enum: SETOR_TIPOS, enumName: 'setor_tipo' })
	tipo: SetorTipo

	@Column({ type: 'boolean', default: true })
	active: boolean

	/** false = "locked" stock: destination only. */
	@Column({ type: 'boolean', default: true })
	registra: boolean

	@Column({ name: 'recebe_producao', type: 'boolean', default: false })
	recebeProducao: boolean

	@Column({ name: 'recebe_caixas', type: 'boolean', default: false })
	recebeCaixas: boolean

	/** Entrada/saída field modes, pontas, released units/setores/fornecedores. */
	@Column({ type: 'jsonb', default: () => `'{}'::jsonb` })
	config: Record<string, unknown>
}
