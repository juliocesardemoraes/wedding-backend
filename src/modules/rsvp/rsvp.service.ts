import { AppDataSource } from '../../config/database'
import { BadRequest } from '../../shared/errors/bad-request'
import { Rsvp } from './rsvp.entity'
import type { RsvpBody } from './rsvp.schema'

const cleanName = (name: string) => name.trim().replace(/\s+/g, ' ')

function toAnswer(body: RsvpBody) {
	const name = cleanName(body.name)
	if (!body.attending) return { name, attending: false, companions: [], diets: {}, drinkers: 0 }

	const { diets, drinkers } = body
	const companions = body.companions.map(cleanName)
	const party = companions.length + 1
	const fed = Object.values(diets).reduce((total, count) => total + count, 0)

	if (fed !== party) throw new BadRequest('A soma dos perfis de alimentação deve ser igual ao número de pessoas.')
	if (drinkers > party) throw new BadRequest('A bebida alcoólica não pode ser para mais pessoas do que o grupo.')

	return { name, attending: true, companions, diets, drinkers }
}

export const rsvpService = {
	/** Creates the answer, or replaces it when the guest comes back to change it. */
	async save(id: string, body: RsvpBody): Promise<void> {
		await AppDataSource.getRepository(Rsvp).upsert({ id, ...toAnswer(body) }, ['id'])
	},
}
