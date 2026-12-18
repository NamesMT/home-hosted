import { defineConfig } from 'vitest/config'

/**
 * The agent benchmark's matrix, on its own config so no ordinary run can reach it.
 *
 * It boots panels, listens on ports and spends API credit per task, so it must never be part of
 * `check`, `check:fast` or CI. `vitest.config.ts` excludes `test/bench/**` unconditionally, and
 * this file is the only way in: `pnpm run bench:matrix` names it.
 */
export default defineConfig({
  test: {
    include: ['test/bench/matrix.test.ts'],
  },
})
