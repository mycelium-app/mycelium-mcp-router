import { actual } from './actual/actual.js'
import { calendar } from './calendar/calendar.js'
import { discord } from './discord/discord.js'
import { email } from './email/email.js'
import { freeagent } from './freeagent.js'
import { lastfm } from './lastfm.js'
import { paperless } from './paperless.js'
import type { Service } from './service.js'
import { stoat } from './stoat/stoat.js'
import { tandoor } from './tandoor/tandoor.js'
import { zulip } from './zulip.js'

export const SERVICES = Symbol('SERVICES')

export const services: Service[] = [
  zulip,
  discord,
  stoat,
  email,
  calendar,
  paperless,
  tandoor,
  actual,
  freeagent,
  lastfm,
]
