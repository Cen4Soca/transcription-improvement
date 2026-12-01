import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const base = env.VITE_BASE_PATH ? `/${env.VITE_BASE_PATH}/` : '/'

  return {
    base,
    plugins: [react(), tailwindcss()],
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: ['./src/test-setup.ts'],
      include: ['src/**/*.{test,spec}.{ts,tsx}'],
      // Property-based tests with many component renders can exceed the default 5 s when the
      // whole suite runs in parallel; give them room so they do not fail only under load.
      testTimeout: 20_000,
    },
  }
})
