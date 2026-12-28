import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm'
import type { Diets } from './rsvp.schema'

@Entity('rsvps')
export class Rsvp {
	/** Whoever holds the id can change the answer, so it must stay unguessable. */
	@PrimaryColumn({ type: 'uuid' })
	id: string

	@Column({ type: 'varchar', length: 120 })
	name: string

	@Column({ type: 'boolean' })
	attending: boolean

	@Column({ type: 'text', array: true })
	companions: string[]

	/** How many people follow each diet. */
	@Column({ type: 'jsonb' })
	diets: Diets

	/** How many people will drink alcohol. */
	@Column({ type: 'int' })
	drinkers: number

	@CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
	createdAt: Date

	@UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
	updatedAt: Date
}
