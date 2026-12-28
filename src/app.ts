import { Elysia } from 'elysia'
import { rsvpController } from './modules/rsvp/rsvp.controller'
import { errorPlugin } from './shared/plugins/error.plugin'

export const app = new Elysia({ prefix: '/api' }).use(errorPlugin).use(rsvpController)
