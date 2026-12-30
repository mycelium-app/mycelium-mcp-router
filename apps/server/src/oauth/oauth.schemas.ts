import { z } from 'zod'

import { MOST_MACHINE_CHARACTERS, MOST_MACHINES, MOST_NETWORK_CHARACTERS } from '../constants.js'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

function isAllowed(address: string): boolean {
  const url = URL.parse(address)

  return (
    url !== null &&
    !url.hash &&
    !url.username &&
    !url.password &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)))
  )
}

const redirectUri = z
  .string()
  .max(2000)
  .refine(isAllowed, 'Use an https address, or http on localhost, without a fragment.')
const challenge = z.string().regex(/^[\w-]{43}$/, 'Send an S256 code challenge.')

const machines = z
  .string()
  .transform((value, context): unknown => {
    try {
      return JSON.parse(value)
    } catch {
      context.addIssue('Send the machines as a JSON list of names.')

      return z.NEVER
    }
  })
  .pipe(z.array(z.string().trim().min(1).max(MOST_MACHINE_CHARACTERS)).max(MOST_MACHINES))
  .optional()

export const registration = z.object({
  client_name: z.string().trim().min(1).max(100).default('Connected app'),
  redirect_uris: z.array(redirectUri).min(1).max(10),
})

export const authorization = z.object({
  response_type: z.literal('code'),
  client_id: z.string().min(1),
  redirect_uri: redirectUri,
  code_challenge: challenge,
  code_challenge_method: z.literal('S256'),
  state: z.string().max(4000).optional(),
  resource: z.string().optional(),
  network: z.string().trim().min(1).max(MOST_NETWORK_CHARACTERS).optional(),
  machines,
})

export const authorizationAnswer = z.object({
  request: authorization,
  allow: z.boolean(),
})

export const tokenRequest = z.object({
  grant_type: z.string(),
  code: z.string().default(''),
  client_id: z.string().default(''),
  redirect_uri: z.string().default(''),
  code_verifier: z.string().default(''),
  refresh_token: z.string().default(''),
})

export const revocationRequest = z.object({ token: z.string().min(1) })

export type Registration = z.infer<typeof registration>
export type Authorization = z.infer<typeof authorization>
export type AuthorizationAnswer = z.infer<typeof authorizationAnswer>
export type TokenRequest = z.infer<typeof tokenRequest>

export type AuthorizationDetails = {
  appName: string
  isRuntime: boolean
  machines: string[]
  returnsTo: string
}
