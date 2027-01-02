import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { daymarkPwa } from './build/pwa.ts'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), daymarkPwa()],
  base: '/Daymark-organiser/',
})
