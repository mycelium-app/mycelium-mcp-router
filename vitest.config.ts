import { defineConfig } from 'vitest/config'

const source = { ssr: { resolve: { conditions: ['router-source', 'node'] } } }

export default defineConfig({
  test: {
    projects: [
      {
        ...source,
        test: {
          name: 'server',
          include: ['apps/server/src/**/*.spec.ts'],
          environment: 'node',
          globalSetup: ['apps/server/src/testing/global-setup.ts'],
          setupFiles: ['apps/server/src/testing/setup.ts'],
          hookTimeout: 20_000,
        },
      },
      {
        ...source,
        test: {
          name: 'browser',
          include: ['apps/web/e2e/**/*.spec.ts'],
          environment: 'node',
          globalSetup: ['apps/server/src/testing/global-setup.ts', 'apps/web/e2e/global-setup.ts'],
          setupFiles: ['apps/server/src/testing/setup.ts'],
          testTimeout: 20_000,
          hookTimeout: 40_000,
          expect: { poll: { timeout: 5000 } },
        },
      },
    ],
  },
})
