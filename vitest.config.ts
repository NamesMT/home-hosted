import type { Plugin } from 'vite'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { configDefaults, defineConfig } from 'vitest/config'

const root = fileURLToPath(new URL('.', import.meta.url))

/** Resolve `@/` from the importing UI, so a test never loads another UI's module. */
function perUiAlias(): Plugin {
  // .../uis/<name>/src/... or .../uis/<name>/test/...
  const fromUi = /[/\\]uis[/\\]([^/\\]+)[/\\]/
  return {
    name: 'hh:per-ui-alias',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!source.startsWith('@/') || !importer)
        return null
      const match = fromUi.exec(importer)
      if (match === null)
        return null
      const target = path.join(root, 'uis', match[1]!, 'src', source.slice(2))
      return await this.resolve(target, importer, { skipSelf: true })
    },
  }
}

export default defineConfig({
  // Each UI's own aliases, so its modules are testable from `uis/<name>/test/`: pure logic
  // directly, and a component with `// @vitest-environment happy-dom` at the top of the file
  // (the rest of the suite stays on node).
  plugins: [perUiAlias(), vue()],
  resolve: {
    alias: {
      '@shared': `${root}src/shared`,
      '@ui-shared': `${root}uis/shared`,
    },
  },
  test: {
    // Leave headroom for local editors; CI overrides this with --maxWorkers=100%.
    maxWorkers: '80%',
    // Only explicit concurrent suites overlap cases. Limit the number of real children per worker.
    maxConcurrency: 3,
    // Record imports so --sinceLastRun and HH_TEST_SINCE select by actual dependencies.
    experimental: {
      recordDependencies: true,
      ...(process.env.HH_TEST_SINCE ? { vcsProvider: './test/support/changed-since-commit.ts' } : {}),
    },
    // Real child processes and panel startup need a generous timeout on slow machines.
    testTimeout: 90000,
    hookTimeout: 90000,
    // paths.ts resolves dataRoot at import, so redirect HHOSTED_HOME before test modules load.
    // The global guard fails the run if the real home changes.
    setupFiles: ['./test/support/test-home.ts'],
    globalSetup: ['./test/support/real-home-guard.ts', './test/support/run-directory.ts'],
    // Nested worktrees duplicate tests and ports; keep the default exclusions spread below.
    exclude: [
      ...configDefaults.exclude,
      '**/.agents/**',
      '**/.claude/**',
      '**/.dev-state/**',
      // Benchmarks boot panels and spend credit; keep them out of check and CI.
      'test/bench/**',
    ],
    coverage: {
      // Floors catch an area silently leaving the suite, even when the global average does not move.
      thresholds: {
        'statements': 75,
        'branches': 63,
        'functions': 80,
        'lines': 75,
        'src/services/**': { statements: 80 },
        'src/config/**': { statements: 88 },
        'src/shared/**': { statements: 95 },
      },
      // Measure every source file so unused areas cannot leave coverage unnoticed.
      include: ['src/**/*.ts'],
      exclude: [
        ...configDefaults.coverage.exclude!,
        'src/helpers/logger.ts',
        'src/index.ts',
        'scripts/**',
        // The SPA is covered by behaviour tests in uis/*/test/ instead.
        'uis/**',
        // Process boundaries run outside the test runner; spawned-process suites pin their behavior.
        'src/cli.ts',
        'src/cli/down.ts',
        'src/cli/init.ts',
        'src/cli/migrate.ts',
        'src/cli/nanny.ts',
        'src/cli/restart.ts',
        'src/cli/server.ts',
        'src/cli/status.ts',
        'src/cli/ui-revert.ts',
        'src/cli/up.ts',
        'src/services/nanny.ts',
        // Best-effort browser launch: no return value and no assertion surface.
        'src/helpers/open.ts',
      ],
    },
  },
}) as ReturnType<typeof defineConfig>
