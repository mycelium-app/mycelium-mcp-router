import type { Credentials, Service } from '../service.js'
import { discover } from './discovery.js'
import { Failure, failureError } from './requests.js'
import { callTool, tools } from './tools.js'

export const calendar: Service = {
  kind: 'caldav',
  title: 'Calendar',
  needsAddress: true,
  accountPrompt: 'Enter your calendar username.',
  secretPrompt: 'Enter an app password for your calendar account.',
  secretSettings: [],
  tools,
  readSettings: () => ({}),
  verify: async (credentials: Credentials) => {
    try {
      const discovery = await discover(credentials)

      return {
        settings: { principal: discovery.principal, calendar_home: discovery.home },
        found: {
          username: credentials.account,
          calendars: discovery.calendars.map((entry) => ({ name: entry.name, read_only: entry.readOnly })),
        },
      }
    } catch (error) {
      if (error instanceof Failure) {
        throw failureError(error, credentials)
      }

      throw error
    }
  },
  call: (context, tool, args) => callTool(context, tool, args),
}
