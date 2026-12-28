import { t, type UnwrapModels } from 'elysia'

const MAX_COMPANIONS = 20
const MAX_PARTY = MAX_COMPANIONS + 1

/** Guests are matched against the invitation list, so a surname is required. */
const FullName = t.String({ maxLength: 120, pattern: '\\S\\s+\\S' })
const Count = t.Integer({ minimum: 0, maximum: MAX_PARTY })

const Diets = t.Object({
	tudo: t.Optional(Count),
	semCarneVermelha: t.Optional(Count),
	vegetariano: t.Optional(Count),
	vegano: t.Optional(Count),
})

export const RsvpSchema = {
	Diets,
	Params: t.Object({ id: t.String({ format: 'uuid' }) }),
	Body: t.Union([
		t.Object({ name: FullName, attending: t.Literal(false) }),
		t.Object({
			name: FullName,
			attending: t.Literal(true),
			companions: t.Array(FullName, { maxItems: MAX_COMPANIONS }),
			diets: Diets,
			drinkers: Count,
		}),
	]),
	Response: t.Object({ id: t.String() }),
}

type RsvpSchema = UnwrapModels<typeof RsvpSchema>
export type Diets = RsvpSchema['Diets']
export type RsvpBody = RsvpSchema['Body']
