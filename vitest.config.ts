import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['apps/server/src/**/*.spec.ts'],
    environment: 'node',
    globalSetup: ['apps/server/src/testing/global-setup.ts'],
    setupFiles: ['apps/server/src/testing/setup.ts'],
    hookTimeout: 20_000,
  },
})
