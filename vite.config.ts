import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The site is served by Convex itself, from the static-hosting component, at
// the root of https://<deployment>.convex.site — so the build is based at '/'.
// It used to be based at '/interlock/' for GitHub Pages; that sub-path is gone
// along with the third-party host, and the backend now serves its own frontend.
export default defineConfig({
  base: '/',
  plugins: [react()],
})
