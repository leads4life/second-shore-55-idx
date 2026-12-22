import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Render clone build: output into ../public so the existing Node server
// (server.js, SPA fallback to /index.html) serves the React app unchanged.
// emptyOutDir is false so public/assets and public/admin.html survive.
export default defineConfig({
  plugins: [react()],
  build: { outDir: '../public', emptyOutDir: false },
})
