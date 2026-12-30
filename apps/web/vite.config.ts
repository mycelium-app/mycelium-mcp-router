import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

const server = process.env['SERVER_URL'] ?? 'http://127.0.0.1:3000'

export default defineConfig({
  plugins: [svelte()],
  resolve: { conditions: ['router-source', 'svelte', 'module', 'browser', 'development|production'] },
  server: { proxy: { '/api': server, '/oauth/(register|token|revoke)': server } },
})
