import { Elysia } from 'elysia'
import { RsvpSchema } from './rsvp.schema'
import { rsvpService } from './rsvp.service'

export const rsvpController = new Elysia({ name: 'rsvp.controller' }).put(
	'/presenca/:id',
	{ params: RsvpSchema.Params, body: RsvpSchema.Body, response: RsvpSchema.Response },
	async ({ params: { id }, body }) => {
		await rsvpService.save(id, body)
		return { id }
	},
)
