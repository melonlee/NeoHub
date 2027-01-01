import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: process.env.NEOHUB_API_URL || process.env.FANTASY_API_URL || 'http://127.0.0.1:3001', changeOrigin: true, ws: true } },
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.neohub/**', '**/.fantasyai/**', '**/.runtimes/**', '**/.git/**'] },
    watch: { ignored: ['**/.neohub/**', '**/.fantasyai/**', '**/.runtimes/**'] },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    proxy: { '/api': { target: process.env.NEOHUB_API_URL || process.env.FANTASY_API_URL || 'http://127.0.0.1:3001', changeOrigin: true, ws: true } },
  },
})
