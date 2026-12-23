import { defineConfig } from 'vitest/config'

/**
 * The agent benchmark's matrix. It boots panels and spends API credit per task, so `vitest.config.ts`
 * excludes `test/bench/**` and only `pnpm run bench:matrix` names this config.
 */
export default defineConfig({
  test: {
    include: ['test/bench/matrix.test.ts'],
  },
})
