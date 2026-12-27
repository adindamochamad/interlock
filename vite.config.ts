import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The production bundle is served from GitHub Pages at
// https://adindamochamad.github.io/interlock/, so the build MUST be based at
// /interlock/ or every asset 404s. Pinned here (not passed on the CLI) so a
// plain `npm run build` can never deploy a broken site again.
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/interlock/' : '/',
  plugins: [react()],
}))
