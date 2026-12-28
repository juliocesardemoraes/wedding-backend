import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm'

@Entity('turnos')
@Index('uq_turnos_name', { synchronize: false }) // UNIQUE (lower(name))
export class Turno {
	@PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
	id: number

	@Column({ type: 'varchar', length: 80 })
	name: string

	/** 'HH:MM' (the pg parser trims the seconds). */
	@Column({ name: 'start_time', type: 'time' })
	startTime: string

	@Column({ name: 'end_time', type: 'time' })
	endTime: string

	@Column({ type: 'boolean', default: true })
	active: boolean
}
