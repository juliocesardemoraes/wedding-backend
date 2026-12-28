import type { MigrationInterface, QueryRunner } from 'typeorm'

export class CreateRsvps1798416000000 implements MigrationInterface {
	name = 'CreateRsvps1798416000000'

	async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`
			CREATE TABLE rsvps (
				id         uuid PRIMARY KEY,
				name       varchar(120) NOT NULL,
				attending  boolean NOT NULL,
				companions text[] NOT NULL,
				diets      jsonb NOT NULL,
				drinkers   int NOT NULL,
				created_at timestamptz NOT NULL DEFAULT now(),
				updated_at timestamptz NOT NULL DEFAULT now()
			)
		`)
	}

	async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query('DROP TABLE rsvps')
	}
}
