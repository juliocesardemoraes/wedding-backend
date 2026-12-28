import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm'

@Entity('units')
@Index('uq_units_name', { synchronize: false }) // UNIQUE (lower(name))
export class Unit {
	@PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
	id: number

	@Column({ type: 'varchar', length: 120 })
	name: string

	@Column({ type: 'boolean', default: true })
	active: boolean

	/** Stock summary indicators; null = default set. */
	@Column({ name: 'resumo_estoque', type: 'jsonb', nullable: true })
	resumoEstoque: Record<string, unknown> | null
}
