import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: {
    'import.meta.TEST': 'true',
  },
  test: {
    setupFiles: './tests/setup.ts',
    testTimeout: 10_000,
  },
  server: {
    watch: {
      ignored: ['**/temp/**'],
    },
  },
})
