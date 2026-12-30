import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const { createServer } = await import(createRequire(`${root}apps/web/package.json`).resolve('vite'))

const vite = await createServer({
  root: `${root}apps/server`,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, ws: false, watch: null },
  ssr: { resolve: { conditions: ['router-source', 'node'] } },
})

await vite.ssrLoadModule('/src/testing/test-server.ts')
