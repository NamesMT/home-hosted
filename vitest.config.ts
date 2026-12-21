import type { Plugin } from 'vite'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { configDefaults, defineConfig } from 'vitest/config'

const root = fileURLToPath(new URL('.', import.meta.url))

/**
 * `@/…` has to mean the UI that is asking, not one fixed UI.
 *
 * Each UI declares `@` → its own `src` (`uis/vite.shared.ts`), so a single hardcoded alias
 * can only ever be right for one of them. With `@` pinned to `uis/stock/src`, a `noc-console`
 * component could not be mounted by a test at all, and — worse — a `noc-console` test that
 * imported `@/lib/proxy` silently resolved to *stock's* copy of it, which differs. Tests are
 * the one place a wrong module is not caught by the build, so resolve from the importer.
 */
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
    },
  },
  test: {
    /*
     * Leave a core for the editor on a developer's machine.
     *
     * vitest defaults to `availableParallelism() - 1`, which is already every core but one; on a
     * 24-core box that is 23 busy cores and an editor that stutters. CI passes `--maxWorkers=100%`
     * on its own command line, because there the machine exists to run the suite; a CLI flag wins
     * over this value (vitest's `vitest:config:cli` plugin merges CLI options last).
     *
     * Measured here: 19 workers 61s, 23 workers 60s. The 1.7% is worth the quiet.
     */
    maxWorkers: '80%',
    /*
     * The modules each test file loads are recorded, so `--sinceLastRun` (local) and CI's
     * `HH_TEST_SINCE` run (`test/support/changed-since-commit.ts`) select tests by what they really
     * import. `--sinceLastRun` forces its own provider; the commit-based one is used only when asked.
     */
    experimental: {
      recordDependencies: true,
      ...(process.env.HH_TEST_SINCE ? { vcsProvider: './test/support/changed-since-commit.ts' } : {}),
    },
    // Many suites drive real child processes, and the CLI suites start whole panels — each spawn pays
    // for loading every schema (~1s) before it does anything. Under a full parallel run on a slow
    // machine (WSL2) 30s was not enough for a test that starts, queries and stops a panel.
    testTimeout: 90000,
    hookTimeout: 90000,
    /*
     * Each test file gets a throwaway `$HHOSTED_HOME` before it is imported, and the run fails if the
     * real one was touched.
     *
     * `src/helpers/paths.ts` resolves `dataRoot` once, at module load — and ESM hoists imports, so a
     * test that assigns `process.env.HHOSTED_HOME` in its own body is already too late: the paths
     * module has run and points at `~/.home-hosted`. `down-budget.test.ts` built a `WorkspaceStore`
     * to read a stop budget, `load()` seeds a missing config, and a suite run created
     * `~/.home-hosted` on the developer's machine. `setupFiles` is the only hook that runs early
     * enough, once per file.
     *
     * The second entry is the guard on the first: a file that *deletes* the variable (several reset
     * it to exercise the default) would reach the real directory again, so the run compares a
     * snapshot of it taken before the suite with one taken after.
     */
    setupFiles: ['./test/support/test-home.ts'],
    globalSetup: ['./test/support/real-home-guard.ts'],
    /*
     * A git worktree nested inside the repository is a second copy of every test file.
     *
     * Agent worktrees live under `.agents/worktrees/<branch>/`, so running the suite from the
     * main checkout discovered 679 files instead of 170 — each duplicate binding the same fixed
     * ports (6500, 6100+) as its original, so tests failed on `control port 6500 is already in
     * use` and named a port rather than the duplicate that caused it. `exclude` replaces the
     * defaults, so they are spread back in first.
     */
    exclude: [
      ...configDefaults.exclude,
      '**/.agents/**',
      '**/.claude/**',
      '**/.dev-state/**',
      /**
       * The agent benchmark's matrix boots panels, listens on ports and spends API credit per task.
       * Excluded unconditionally: a key in `.env.local` must never put it into `check`, `check:fast` or
       * CI. It has its own config (`vitest.bench.config.ts`) and its own script, `pnpm run bench:matrix`.
       */
      'test/bench/**',
    ],
    coverage: {
      // A floor, not a target: it fails the run when a change quietly drops a whole
      // area (a route factory, a provider) out of the suite.
      thresholds: {
        'statements': 75,
        'branches': 63,
        'functions': 80,
        'lines': 75,
        // Per-area floors on top of the global ones. The global statement floor sat
        // 9 points below the real number, so `src/services/panel.ts` — 201 statements,
        // the wiring `runControlPlane` depends on — stayed at 0% without moving it.
        // A floor just under each area's own level catches that: the area it belongs
        // to moves, even when the whole-suite average does not.
        'src/services/**': { statements: 80 },
        'src/config/**': { statements: 88 },
        'src/shared/**': { statements: 95 },
      },
      // v8 only reports files a test actually imported, so without this the gate is
      // blind to whatever nothing imports — and a whole area can leave the suite
      // without the number moving at all. Measure every source file instead.
      include: ['src/**/*.ts'],
      exclude: [
        ...configDefaults.coverage.exclude!,
        'src/helpers/logger.ts',
        'src/index.ts',
        'scripts/**',
        // The SPA is covered by behaviour tests in uis/*/test/ instead.
        'uis/**',
        // Process boundaries: these run as their own process, never inside the test
        // runner, so in-process coverage cannot attribute anything to them. Their
        // behaviour is pinned by the spawned-process suites (`test/cli/cli-smoke.test.ts`
        // for the CLI surface, `test/services/nanny.test.ts` for the nanny), which is the
        // same reason `src/index.ts` is excluded above.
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
