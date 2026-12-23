import type { ImportPlan } from '#src/cli/import-plan'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { defineCommand } from 'citty'
import { bold, dim, fail, green, invocation, printJson } from '#src/cli/io'

/**
 * `import pm2 <file> | import compose <file>` — carry an existing setup into a workspace. Plan first;
 * write only with `--confirm` (no TTY and no `--confirm` exits 1). Writes go through `add`'s path.
 */

export const importArgs = {
  // Optional to citty, required by `run`, so the refusal is this command's wording, not citty's.
  'kind': { type: 'positional', required: false, description: 'pm2, or compose' },
  'file': { type: 'positional', required: false, description: 'the ecosystem file, or the compose file' },
  'workspace': { type: 'string', alias: 'w', description: 'the workspace to write into (default: the default workspace)' },
  'confirm': { type: 'boolean', description: 'write the plan (without it, nothing is written)' },
  'dry-run': { type: 'boolean', description: 'print the plan and write nothing, even with --confirm' },
  'allow-js': { type: 'boolean', description: 'evaluate a .js ecosystem file — it is code, and it runs in this process' },
  'env': { type: 'string', description: 'which pm2 env block to read: production, staging, …' },
  'id': { type: 'string', description: 'compose only: the server id (default: the directory name)' },
  'json': { type: 'boolean', description: 'print the plan as one document on stdout' },
} as const

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8')
  }
  catch (error) {
    fail(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Flags that belong to the other kind; given anyway, they would be read by nothing. */
const ONLY_FOR: Record<'pm2' | 'compose', ReadonlyArray<'env' | 'allow-js' | 'id'>> = {
  pm2: ['id'],
  compose: ['env', 'allow-js'],
}

/** A `.js` ecosystem is code, so evaluating it needs `--allow-js`; a `.json` one is parsed. */
async function readEcosystem(file: string, options: { allowJs: boolean }): Promise<unknown[]> {
  const resolved = path.resolve(file)
  if (!fs.existsSync(resolved))
    fail(`no such file: ${file}`)

  if (resolved.endsWith('.js') || resolved.endsWith('.cjs') || resolved.endsWith('.mjs')) {
    if (!options.allowJs) {
      fail(`${file} is JavaScript, and reading it means running it in this process — pass \`--allow-js\` if that is what you want, or export a JSON ecosystem file instead`)
    }
    // try/catch, not `.catch(fail(...))`: `fail()` exits and never returns a value.
    let loaded: unknown
    try {
      // A URL, not a bare path: `import()` reads a Windows path's drive letter as a protocol.
      loaded = await import(pathToFileURL(resolved).href)
    }
    catch (error) {
      fail(`could not evaluate ${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const value = (loaded as { default?: unknown } | null)?.default ?? loaded
    return appsOf(value, file)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(readText(resolved))
  }
  catch (error) {
    fail(`${file} is not readable JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  return appsOf(parsed, file)
}

function appsOf(value: unknown, file: string): unknown[] {
  const apps = (value as { apps?: unknown } | null)?.apps
  if (!Array.isArray(apps))
    fail(`${file} has no \`apps\` array — that is what makes it a pm2 ecosystem file`)
  return apps
}

function printPlan(plan: ImportPlan, kind: 'pm2' | 'compose', workspace: string, writing: boolean): void {
  const verb = writing ? 'adding' : 'would add'
  for (const entry of plan.entries) {
    const args = Array.isArray(entry.args) ? entry.args.join(' ') : ''
    process.stdout.write(`${verb} ${bold(String(entry.id))} in ${workspace}: ${dim(`${String(entry.command)} ${args}`.trim())}\n`)
  }
  for (const warning of plan.warnings)
    process.stdout.write(`  ${dim('not carried:')} ${warning}\n`)
  for (const error of plan.errors)
    process.stdout.write(`  ${dim('refused:')} ${error}\n`)

  if (plan.entries.length === 0 && plan.errors.length === 0)
    process.stdout.write(`nothing to import from this ${kind} file\n`)
}

/** Through the panel when it runs; every entry is validated before anything is written. */
async function writePlan(plan: ImportPlan, workspace: string | undefined): Promise<{ added: string[], failed: string[] }> {
  const [{ serverCreateSchema }, { type }] = await Promise.all([import('#src/shared/contracts'), import('arktype')])
  const added: string[] = []
  const failed: string[] = []

  for (const entry of plan.entries) {
    const checked = serverCreateSchema(entry)
    if (checked instanceof type.errors) {
      failed.push(`${String(entry.id)}: ${checked.summary}`)
      continue
    }
    try {
      const { addServerEntryOffline } = await import('#src/cli/import-write')
      await addServerEntryOffline(entry, workspace)
      added.push(String(entry.id))
    }
    catch (error) {
      failed.push(`${String(entry.id)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { added, failed }
}

export const importCommand = defineCommand({
  meta: { name: 'import' },
  args: importArgs,
  async run({ args }) {
    const kind = String(args.kind ?? '').toLowerCase()
    const file = typeof args.file === 'string' ? args.file : ''
    if (kind !== 'pm2' && kind !== 'compose')
      fail(`import takes \`pm2\` or \`compose\` — \`${invocation()} import pm2 ecosystem.config.json\``)
    if (file.length === 0)
      fail(`which file? \`${invocation()} import ${kind} <file>\``)
    const misplaced = ONLY_FOR[kind].find(flag => args[flag] !== undefined && args[flag] !== false)
    if (misplaced !== undefined)
      fail(`--${misplaced} is for \`import ${kind === 'pm2' ? 'compose' : 'pm2'}\` — \`import ${kind}\` has no use for it`)

    const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
    const { workspacesPath } = await import('#src/helpers/paths')
    const workspace = typeof args.workspace === 'string' && args.workspace.length > 0
      ? args.workspace
      : readDefaultWorkspaceId(workspacesPath)

    const plan: ImportPlan = { entries: [], warnings: [], errors: [] }
    if (kind === 'pm2') {
      const { planPm2Apps, withEnvBlock } = await import('#src/cli/import-plan')
      let apps = await readEcosystem(file, { allowJs: args['allow-js'] === true }) as never[]
      if (typeof args.env === 'string') {
        const env = args.env.trim()
        const layered = env.length === 0 ? null : withEnvBlock(apps, env)
        if (layered === null)
          fail(`no app in ${file} has an \`env_${env}\` block — drop --env, or name one the file declares`)
        apps = layered as never[]
      }
      const mapped = planPm2Apps(apps)
      plan.entries.push(...mapped.entries)
      plan.warnings.push(...mapped.warnings)
      plan.errors.push(...mapped.errors)
    }
    else {
      const { composeEntry, looksLikeCompose } = await import('#src/cli/import-plan')
      const text = readText(file)
      // Only the presence of `services` matters (docker parses the file itself), so no YAML parser.
      let asJson: unknown = null
      try {
        asJson = JSON.parse(text)
      }
      catch {
      }
      const isYamlCompose = /^services:\s*$/m.test(text)
      if (!isYamlCompose && !looksLikeCompose(asJson))
        fail(`${file} has no \`services\` — that is what makes it a compose file`)
      const id = typeof args.id === 'string' && args.id.length > 0
        ? args.id
        : (await import('#src/cli/import-plan')).slugifyId(path.basename(path.dirname(path.resolve(file))))
      plan.entries.push(composeEntry(path.resolve(file), id, path.dirname(path.resolve(file))))
    }

    const writing = args.confirm === true && args['dry-run'] !== true
    if (args.json === true) {
      // One document on stdout; a refusal still exits non-zero.
      const result = writing ? await writePlan(plan, workspace) : { added: [], failed: [] }
      printJson({ kind, workspace, plan, writing, ...result })
      if (plan.errors.length > 0 || result.failed.length > 0)
        process.exitCode = 1
      return
    }

    printPlan(plan, kind, workspace, writing)

    if (plan.errors.length > 0) {
      process.stdout.write(`\n${plan.errors.length} entr${plan.errors.length === 1 ? 'y is' : 'ies are'} refused — nothing was written for ${plan.errors.length === 1 ? 'it' : 'them'}\n`)
      process.exitCode = 1
      return
    }
    if (!writing) {
      process.stdout.write(`\n${dim(args.confirm === true ? 'nothing was written (--dry-run)' : `nothing was written — re-run with --confirm to add ${plan.entries.length === 1 ? 'it' : 'them'}`)}\n`)
      if (args.confirm !== true && process.stdin.isTTY !== true) {
        process.exitCode = 1
      }
      return
    }

    const result = await writePlan(plan, workspace)
    for (const id of result.added)
      process.stdout.write(`${green('added')} ${id}\n`)
    for (const line of result.failed)
      process.stdout.write(`${bold('failed')} ${line}\n`)
    if (result.failed.length > 0)
      process.exitCode = 1
    else
      // `invocation()` carries `--home`.
      process.stdout.write(`${dim(`not started — \`${invocation()} start <id>\` when you are ready`)}\n`)
  },
})
