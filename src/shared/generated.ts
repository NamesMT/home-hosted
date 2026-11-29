/**
 * Names that only hold build output or installed dependencies, skipped by `backupIgnoreGenerated`.
 * Matched by exact name on any segment. `.git` is deliberately absent: an unpushed commit is not regenerable.
 */

/** Whole directories that are regenerated, never authored. */
export const GENERATED_DIRS: readonly string[] = [
  // Installed dependencies and package-manager stores.
  'node_modules',
  'bower_components',
  'jspm_packages',
  '.yarn',
  '.pnpm',
  '.pnpm-store',
  '.npm',
  // Framework and bundler output.
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.astro',
  '.output',
  '.vercel',
  '.netlify',
  '.angular',
  'dist',
  'build',
  'out',
  // Caches.
  '.cache',
  '.parcel-cache',
  '.turbo',
  '.vite',
  '.rollup.cache',
  '.swc',
  // Test and coverage output.
  'coverage',
  '.nyc_output',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  // Other language toolchains.
  'target',
  '.gradle',
  '.dart_tool',
]

/** One-off files worth skipping, by exact name. */
export const GENERATED_FILES: readonly string[] = [
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '.eslintcache',
  '.stylelintcache',
  'npm-debug.log',
  'yarn-error.log',
  'pnpm-debug.log',
]

const DIR_NAME_SET = new Set(GENERATED_DIRS)
const FILE_NAME_SET = new Set(GENERATED_FILES)

/** `relative` is to the declared root; either separator. */
export function isGeneratedPath(relative: string): boolean {
  const segments = relative.split(/[\\/]+/).filter(segment => segment.length > 0 && segment !== '.')
  if (segments.length === 0)
    return false
  if (FILE_NAME_SET.has(segments[segments.length - 1]!))
    return true
  return segments.some(segment => DIR_NAME_SET.has(segment))
}
