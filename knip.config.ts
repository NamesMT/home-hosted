import type { KnipConfig } from 'knip'

/**
 * Dead-code and unused-dependency detection for `pnpm knip`. Run after refactors;
 * every suppression needs a reviewed reason; unverified entries are marked.
 */
const config: KnipConfig = {
  // The CLI dispatches through lazy `import()`s in `src/cli.ts`, and citty command modules export
  // `*Args` objects that only `defineCommand` reads. Both look unused to a static graph.
  ignoreExportsUsedInFile: true,

  entry: [
    'scripts/*.mjs',
    'test/**/*.test.ts',
    'uis/*/src/main.ts',
    'uis/*/vite.config.ts',
    // Shared by both UIs, imported as `./vite.shared` from each vite config.
    'uis/vite.shared.ts',
    // Selected by `vitest --sinceLastRun`; never imported.
    'test/support/changed-since-commit.ts',
    // Run by `pnpm run brand`.
    'scripts/build-social-preview.mjs',
  ],

  project: ['src/**/*.ts', 'test/**/*.ts', 'uis/*/src/**/*.{ts,vue}'],

  // CSS @import and binary-only vue-tsc are invisible to the module graph.
  ignoreDependencies: ['tailwindcss', 'vue-tsc'],

  /**
   * UI lib barrels re-export @shared/* for local views; composable refs and types are read by
   * Vue views and tests. Unverified suppressions are marked beside the entry.
   */
  ignoreIssues: {
    // UI lib barrels and contract types used by local views.
    'uis/noc-console/src/lib/fields.ts': ['exports', 'types'],
    'uis/noc-console/src/lib/format.ts': ['exports', 'types'],
    'uis/noc-console/src/lib/proxy.ts': ['exports', 'types'],
    'uis/stock/src/lib/fields.ts': ['exports'],
    'uis/noc-console/src/lib/api.ts': ['types'],
    // Composable state and result types read by Vue views and tests.
    'uis/noc-console/src/composables/useUi.ts': ['exports'],
    'uis/noc-console/src/composables/useControlPlane.ts': ['exports', 'types'],
    'uis/stock/src/composables/useControlPlane.ts': ['exports', 'types'],
    // Unverified: no in-repo consumer found for LoginSession.
    'uis/stock/src/lib/login-redirect.ts': ['types'],
    // `ResolvedServersFile` is the return type of a public store method; callers name the shape.
    'src/config/store.ts': ['types'],
    // `requestIp` is re-exported here and imported from `#src/middleware/loopback` by `api/auth`.
    'src/middleware/auth.ts': ['exports'],
    // citty `*Args`, read by `defineCommand`, and the prompt helper they share.
    'src/cli/secret.ts': ['exports'],
    'src/cli/io.ts': ['exports'],
    // Test helpers reached only through a template string or a dynamic path.
    'test/helpers/stock-copy.ts': ['exports'],
    'test/support/capabilities.ts': ['exports'],
    'test/support/uis.ts': ['exports'],
  },
}

export default config
