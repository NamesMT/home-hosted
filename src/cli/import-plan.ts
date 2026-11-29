/**
 * Another manager's declaration as this panel's entries — a pure mapping, no I/O. What cannot be
 * carried (a slug collision, `watch`, `cron_restart`) is reported, never dropped in silence.
 */

/** One pm2 `apps[]` element, as far as this importer reads it. */
export interface Pm2App {
  name?: unknown
  script?: unknown
  interpreter?: unknown
  args?: unknown
  cwd?: unknown
  env?: unknown
  autorestart?: unknown
  max_restarts?: unknown
  max_memory_restart?: unknown
  watch?: unknown
  cron_restart?: unknown
  instances?: unknown
  exec_mode?: unknown
}

export interface ImportPlan {
  entries: Array<Record<string, unknown>>
  warnings: string[]
  errors: string[]
}

/**
 * pm2's `--env <name>`: each app's `env_<name>` laid over its `env`. `null` when no app declares that
 * block — reading none of it would import the wrong environment without a word.
 */
export function withEnvBlock(apps: readonly Pm2App[], name: string): Pm2App[] | null {
  const key = `env_${name}`
  if (!apps.some(app => typeof (app as Record<string, unknown>)[key] === 'object' && (app as Record<string, unknown>)[key] !== null))
    return null
  return apps.map((app) => {
    const block = (app as Record<string, unknown>)[key]
    if (typeof block !== 'object' || block === null)
      return app
    const base = typeof app.env === 'object' && app.env !== null ? app.env : {}
    return { ...app, env: { ...base, ...block } }
  })
}

/** An id from a pm2 name: lowercase, anything outside `[a-z0-9_-]` collapsed to a dash. Can collide. */
export function slugifyId(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-')
  return slug.length === 0 ? 'app' : slug
}

/**
 * pm2's `args` string split on whitespace — deliberately not a shell parse. Quotes are reported, not
 * interpreted, so a wrong guess never silently changes a program's arguments.
 */
export function splitArgs(raw: string): { args: string[], quoted: boolean } {
  const args = raw.trim().length === 0 ? [] : raw.trim().split(/\s+/).filter(part => part.length > 0)
  return { args, quoted: /['"]/.test(raw) }
}

export function parseMemoryLimit(raw: unknown): number | null {
  if (typeof raw === 'number')
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : null
  if (typeof raw !== 'string')
    return null
  // Each quantifier on a distinct run of characters, to avoid polynomial backtracking.
  const match = /^(\d+(?:\.\d+)?)\s{0,4}([kmg])?b?$/i.exec(raw.trim())
  if (match === null)
    return null
  const value = Number.parseFloat(match[1]!)
  const unit = (match[2] ?? '').toLowerCase()
  const factor = unit === 'k' ? 1024 : unit === 'm' ? 1024 ** 2 : unit === 'g' ? 1024 ** 3 : 1
  const bytes = Math.round(value * factor)
  return Number.isFinite(bytes) && bytes > 0 ? bytes : null
}

/** The `env` keys whose names read as secrets, sorted so the plan is stable. */
const SECRET_NAME = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE)(?:$|_)/i
function envOfSecretNames(env: Record<string, string>): string[] {
  return Object.keys(env).filter(key => SECRET_NAME.test(key)).sort()
}

function envOf(raw: unknown): Record<string, string> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    return {}
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string')
      env[key] = value
    else if (typeof value === 'number' || typeof value === 'boolean')
      env[key] = String(value)
  }
  return env
}

/**
 * pm2 apps to entries:
 * - `interpreter` (default `node`) becomes `command`, and `script` its first argument;
 * - `autorestart: false` → `restart.enabled: false`; `max_restarts` → `maxRetries`;
 * - `max_memory_restart` → `resources.maxRssBytes`;
 * - `watch`, `cron_restart`, `instances`/cluster mode have no equivalent and are reported.
 */
export function planPm2Apps(apps: readonly Pm2App[]): ImportPlan {
  const entries: Array<Record<string, unknown>> = []
  const warnings: string[] = []
  const errors: string[] = []
  const taken = new Map<string, string>()

  for (const app of apps) {
    const name = typeof app.name === 'string' && app.name.trim().length > 0 ? app.name.trim() : null
    if (name === null) {
      errors.push('an app with no `name` cannot be imported — give it one and try again')
      continue
    }
    const id = slugifyId(name)
    const previous = taken.get(id)
    if (previous !== undefined) {
      errors.push(`id collision: "${name}" and "${previous}" both become "${id}" — rename one in the pm2 file, or add them one at a time`)
      continue
    }
    taken.set(id, name)

    const script = typeof app.script === 'string' ? app.script.trim() : ''
    if (script.length === 0) {
      errors.push(`"${name}" has no \`script\` — pm2 needs one too, so this is a broken app declaration`)
      continue
    }
    const interpreter = typeof app.interpreter === 'string' && app.interpreter.trim().length > 0
      ? app.interpreter.trim()
      : 'node'

    const split = typeof app.args === 'string' ? splitArgs(app.args) : { args: [], quoted: false }
    if (split.quoted)
      warnings.push(`"${name}": \`args\` contains quotes, which this importer splits on whitespace — check the arguments after importing`)

    const entry: Record<string, unknown> = {
      id,
      command: interpreter,
      args: [script, ...split.args],
    }
    if (typeof app.cwd === 'string' && app.cwd.trim().length > 0)
      entry.cwd = app.cwd.trim()
    const env = envOf(app.env)
    // Secrets never enter a config file: secret-looking values go to `secretEnv` (0600). Conservative by
    // name — a false positive costs nothing, a false negative leaks a credential.
    const secrets = envOfSecretNames(env)
    const plain = Object.fromEntries(Object.entries(env).filter(([key]) => !secrets.includes(key)))
    if (Object.keys(plain).length > 0)
      entry.env = plain
    if (secrets.length > 0)
      entry.secretEnv = secrets

    // `enabled` is written whenever pm2 states it, so the entry says what pm2 said.
    const restart: Record<string, unknown> = {}
    if (typeof app.autorestart === 'boolean')
      restart.enabled = app.autorestart
    if (typeof app.max_restarts === 'number' && Number.isInteger(app.max_restarts) && app.max_restarts >= 0)
      restart.maxRetries = app.max_restarts
    if (Object.keys(restart).length > 0)
      entry.restart = restart
    const maxRssBytes = parseMemoryLimit(app.max_memory_restart)
    if (maxRssBytes !== null)
      entry.resources = { maxRssBytes }

    if (app.watch === true)
      warnings.push(`"${name}": \`watch\` is not carried — this panel restarts on a crash, not on a file change (run a build watcher as its own entry)`)
    if (typeof app.cron_restart === 'string' && app.cron_restart.trim().length > 0)
      // No `invocation()`: this module has no runtime imports; the caller adds it.
      warnings.push(`"${name}": \`cron_restart "${app.cron_restart}"\` is not carried — this release has no scheduled restart; use a cron job that runs the restart command`)
    if (app.exec_mode === 'cluster' || (typeof app.instances === 'number' && app.instances > 1))
      warnings.push(`"${name}": \`instances\`/\`exec_mode: cluster\` is not carried — this panel supervises one process per entry, so importing would run a single instance`)

    entries.push(entry)
  }

  return { entries, warnings, errors }
}

/**
 * A compose file as one entry: the panel already supervises a stack from its `docker compose` argv.
 * `--id` defaults to the directory name, compose's own default project name.
 */
export function composeEntry(file: string, id: string, cwd?: string): Record<string, unknown> {
  return {
    id,
    command: 'docker',
    args: ['compose', '-f', file, 'up'],
    ...(cwd === undefined ? {} : { cwd }),
    autostart: true,
  }
}

export function looksLikeCompose(parsed: unknown): boolean {
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    && typeof (parsed as { services?: unknown }).services === 'object'
    && (parsed as { services?: unknown }).services !== null
}
