import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { app } from '../src/app'
import { AppDataSource } from '../src/config/database'
import { Rsvp } from '../src/modules/rsvp/rsvp.entity'

const id = '3f2b8c1e-5d4a-4c6b-9e7f-1a2b3c4d5e6f'
const attending = {
	name: 'Ana Souza',
	attending: true,
	companions: ['Bruno Lima'],
	diets: { tudo: 1, vegano: 1 },
	drinkers: 1,
}

const put = (body: unknown, rsvpId = id) =>
	app.handle(
		new Request(`http://localhost/api/presenca/${rsvpId}`, {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: typeof body === 'string' ? body : JSON.stringify(body),
		}),
	)

const rsvps = () => AppDataSource.getRepository(Rsvp)

beforeAll(async () => {
	await AppDataSource.initialize()
})
beforeEach(() => rsvps().clear())
afterAll(() => AppDataSource.destroy())

describe('PUT /api/presenca/:id', () => {
	test('creates an answer', async () => {
		const response = await put({ ...attending, name: '  Ana   Souza ' })

		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ id })
		expect(await rsvps().findOneByOrFail({ id })).toMatchObject(attending)
	})

	test('updates the same answer and clears the party when the guest declines', async () => {
		await put(attending)
		const created = await rsvps().findOneByOrFail({ id })

		expect((await put({ name: 'Ana Souza', attending: false })).status).toBe(200)

		const [updated, ...others] = await rsvps().find()
		expect(others).toBeEmpty()
		expect(updated).toMatchObject({ attending: false, companions: [], diets: {}, drinkers: 0 })
		expect(updated!.createdAt).toEqual(created.createdAt)
		expect(updated!.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime())
	})

	test.each([
		['malformed JSON', '{nope'],
		['name without surname', { ...attending, name: 'Ana' }],
		['companion without surname', { ...attending, companions: ['Bruno'] }],
		['attending without the party', { name: 'Ana Souza', attending: true }],
		['too many companions', { ...attending, companions: Array(21).fill('Bruno Lima'), diets: { tudo: 21 } }],
		['diets that do not add up to the party', { ...attending, diets: { tudo: 1 } }],
		['unknown diet', { ...attending, diets: { tudo: 1, carnivoro: 1 } }],
		['more drinkers than people', { ...attending, drinkers: 3 }],
	])('rejects %s', async (_case, body) => {
		expect((await put(body)).status).toBe(400)
		expect(await rsvps().count()).toBe(0)
	})

	test('rejects an id that is not a uuid', async () => {
		expect((await put(attending, '1')).status).toBe(400)
	})
})
