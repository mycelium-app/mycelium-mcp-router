import { LoginRefused, type Service } from '../services/service.js'

export const refusedKeys = new Set<string>()

export const garden: Service = {
  kind: 'garden',
  title: 'Garden',
  icon: ['M4 12h16', 'M12 4v16'],
  rows: [],
  accountLabel: 'Gardener',
  needsAddress: false,
  secretPrompt: 'Enter the garden key.',
  secretSettings: [],
  tools: [
    { name: 'read', description: 'Read the beds.', inputSchema: { type: 'object' }, effect: 'read' },
    {
      name: 'weed',
      description: 'Pull a weed.',
      inputSchema: { type: 'object' },
      effect: 'write',
      otherAccounts: {
        arguments: ['other_garden'],
        refusal: 'Weeding another garden is not possible yet.',
      },
    },
  ],
  readSettings: (settings) => settings,
  async verify() {
    return {}
  },
  async call({ credentials }) {
    if (refusedKeys.has(credentials.secret)) {
      throw new LoginRefused('Garden did not accept this key.')
    }

    return { json: { tended: true } }
  },
}

export const login = { kind: 'garden', name: 'Home garden', secret: 'invented-garden-key' }
