import { accountField, addressField, nameField, secretField } from '../form.js'
import type { Credentials, Service } from '../service.js'
import { discover } from './discovery.js'
import { Failure, failureError } from './requests.js'
import { callTool, tools } from './tools.js'

export const calendar: Service = {
  kind: 'caldav',
  title: 'Calendar',
  icon: [
    'M8 2v3',
    'M16 2v3',
    'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2z',
    'M3 9h18',
    'M8 13h.01',
    'M12 13h.01',
    'M16 13h.01',
    'M8 17h.01',
    'M12 17h.01',
    'M16 17h.01',
  ],
  rows: [
    [nameField()],
    [addressField('CalDAV server address')],
    [accountField('Username', 'Enter the username')],
    [secretField('App password', 'Enter the app password')],
  ],
  accountLabel: 'Username',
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
          facts: [],
          items: discovery.calendars.map((entry) => ({
            name: entry.name,
            note: entry.readOnly ? 'Read only' : null,
          })),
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
