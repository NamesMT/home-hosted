import type { ConfigKind, MigrationPlan } from '#src/config/migrations'
import fs from 'node:fs'
import process from 'node:process'
import { defineCommand } from 'citty'
import { agreed, dim, fail, green } from '#src/cli/io'
import { liftJobsDocument } from '#src/config/jobs'
import { applyConfigMigrations, CONFIG_SCHEMA, planConfigMigrations } from '#src/config/migrations'
import { parseGlobalSettings, parseServersFile, parseWorkspaceSettings, readConfigStamp, stampConfig } from '#src/config/parse'
import { WorkspaceRegistry } from '#src/config/workspaces'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { globalSettingsPath, workspaceJobsPath, workspaceServersPath, workspaceSettingsPath } from '#src/helpers/paths'
import { appVersion } from '#src/helpers/version'
import { jobSchema } from '#src/shared/contracts'
import { errorMessage } from '#src/shared/error-message'
import { isRecord } from '#src/shared/shape'

/**
 * `migrate` lifts a state directory to the config schema this release understands. It prints every
 * step first, backs a file up before writing it, refuses one it cannot read, and never runs on its
 * own: consent comes from `--yes`, `HHOSTED_MIGRATE=allow`, or a person at a terminal.
 */

export const migrateArgs = {
  dryRun: { type: 'boolean', description: 'print what would change, write nothing' },
  yes: { type: 'boolean', alias: 'y', description: 'apply without asking (or set HHOSTED_MIGRATE=allow)' },
} as const

interface Target {
  file: string
  label: string
  kind: ConfigKind
  validate: (raw: unknown) => string | null
}

function targets(): Target[] {
  const list: Target[] = [
    {
      file: globalSettingsPath,
      label: 'global settings',
      kind: 'global-settings',
      validate: raw => parseGlobalSettings(raw).errors[0] ?? null,
    },
  ]

  const registry = new WorkspaceRegistry()
  // `{ write: false }`: a dry run must not create the state it inspects.
  registry.load({ write: false })
  if (registry.configError !== null)
    fail(`cannot read ${registry.path}: ${registry.configError}`)

  for (const workspace of registry.all()) {
    list.push({
      file: workspaceSettingsPath(workspace.id),
      label: `workspace ${workspace.id} settings`,
      kind: 'workspace-settings',
      validate: raw => parseWorkspaceSettings(raw).errors[0] ?? null,
    })
    list.push({
      file: workspaceServersPath(workspace.id),
      label: `workspace ${workspace.id} servers`,
      kind: 'servers',
      validate: (raw) => {
        // Read from the lifted settings: the reader refuses a file with a pending migration.
        let defaults: Record<string, unknown> = {}
        try {
          const settingsRaw = JSON.parse(readStateFile(workspaceSettingsPath(workspace.id))) as Record<string, unknown>
          const lifted = applyConfigMigrations(settingsRaw, readConfigStamp(settingsRaw).schemaVersion, { kind: 'workspace-settings' }).config
          defaults = (lifted.defaults ?? {}) as Record<string, unknown>
        }
        catch {
        }
        return parseServersFile(raw, defaults).errors[0] ?? null
      },
    })
  }
  return list
}

interface PlannedFile {
  target: Target
  from: number
  plan: MigrationPlan
  next: Record<string, unknown>
}

/** Reads and checks one file. `null` means it is already exactly what this release would write. */
function planFile(target: Target, replacement?: Record<string, unknown>): PlannedFile | null {
  let raw: Record<string, unknown>
  try {
    // A planned move supplies the post-move shape; the file on disk still holds the jobs.
    raw = replacement ?? JSON.parse(readStateFile(target.file)) as Record<string, unknown>
  }
  catch (error) {
    fail(`cannot read ${target.file}: ${errorMessage(error)}`)
  }

  const { schemaVersion: from, writtenBy } = readConfigStamp(raw)
  const plan = planConfigMigrations(from, { kind: target.kind })

  if (plan.tooNew)
    fail(`${target.file} was written by home-hosted ${writtenBy ?? 'a newer release'} (config schema ${from});\n  this release understands schema ${plan.to}. Install that version, or edit the file yourself.`)

  // The reader refuses an older schema by design, so validate the migrated result when steps are pending.
  const migrated = plan.steps.length === 0 ? raw : applyConfigMigrations(raw, from, { kind: target.kind }).config
  if (!isRecord(migrated))
    fail(`${target.file} did not produce an object when migrated — refusing to write it`)
  const problem = target.validate(migrated)
  if (problem !== null)
    fail(`${target.file} is not a config this release can read: ${problem}`)

  // A chain with a gap would stamp a file with a shape it does not have.
  if (plan.reached !== plan.to) {
    fail(`${target.file} is schema ${from} and this release can only lift it to schema ${plan.reached} — the migration chain in configMigrations has a gap to schema ${plan.to}.
  That is a bug in this release: report it rather than editing the file.`)
  }

  const next = stampConfig(migrated)
  if (plan.steps.length === 0 && JSON.stringify(next) === JSON.stringify(raw))
    return null
  return { target, from, plan, next }
}

export async function runMigrate(dryRun: boolean, yes: boolean): Promise<void> {
  // First: a servers file holding a `job` cannot be parsed until the move.
  const moves = planJobMoves()
  const jobLifts = planJobLifts(moves)
  const files = targets()
  const existing = files.filter(target => fs.existsSync(target.file))
  if (existing.length === 0)
    fail(`no home-hosted state to migrate — nothing at ${globalSettingsPath} or any workspace`)

  // A job id both files declare is a real conflict; refuse rather than drop one silently.
  for (const move of moves) {
    if (move.collisions.length === 0)
      continue
    fail(`${move.serversFile} declares job(s) ${move.collisions.map(id => `"${id}"`).join(', ')}, which ${move.jobsFile} already has — renaming one is a decision only you can make.\n  Nothing was written. Rename the entry in one of the two files, then run this again.`)
  }

  // Every file is read and checked before any is written, so a refusal or a "no" leaves nothing half-done.
  const movedFrom = new Map(moves.map(move => [move.serversFile, move.servers]))
  const planned = existing
    .map(target => planFile(target, movedFrom.get(target.file)))
    .filter(entry => entry !== null)
  const lifts = planned.filter(entry => entry.plan.steps.length > 0)
  const restamps = planned.filter(entry => entry.plan.steps.length === 0)

  for (const move of moves) {
    process.stdout.write(`moving ${move.ids.length} job(s) out of workspace ${move.workspaceId} servers: ${move.ids.join(', ')} → jobs.config.json\n`)
    for (const { id, fields } of move.dropped)
      process.stdout.write(`  ${dim(`${id}: a job has no ${fields.join(', ')} — left out; ${move.serversFile}.bak keeps the entry as it was`)}\n`)
  }
  for (const lift of jobLifts)
    process.stdout.write(`migrating workspace ${lift.workspaceId} jobs: \`timeoutMs\` → \`timeoutSeconds\` on ${lift.ids.join(', ')}\n`)

  if (dryRun) {
    for (const entry of restamps)
      process.stdout.write(`stamping ${entry.target.label}: meta.writtenBy → home-hosted ${appVersion()} (schema ${entry.plan.to}, no steps)\n`)
  }
  for (const entry of lifts) {
    process.stdout.write(`migrating ${entry.target.label}: config schema ${entry.from} → ${entry.plan.to}\n`)
    for (const [index, step] of entry.plan.steps.entries())
      process.stdout.write(`  ${index + 1}. ${step.describe}\n`)
  }

  const done: string[] = []
  // A job move is a change, so the summary counts it.
  const jobCount = moves.reduce((sum, move) => sum + move.ids.length, 0)
  if (dryRun) {
    if (jobCount > 0)
      done.push(green(`${jobCount} job(s) would be moved`))
    if (jobLifts.length > 0)
      done.push(green(`${jobLifts.length} jobs file(s) would be migrated`))
    if (lifts.length > 0)
      done.push(green(`${lifts.length} file(s) would be migrated`))
    if (restamps.length > 0)
      done.push(green(`${restamps.length} file(s) would be stamped`))
    process.stdout.write(
      done.length === 0
        ? `every file is already what home-hosted ${appVersion()} understands — nothing to migrate\n`
        : `${done.join(', ')} to what home-hosted ${appVersion()} understands\n`,
    )
    process.stdout.write(`${dim('nothing was written (--dry-run)')}\n`)
    return
  }

  // Asked once for all schema steps; a restamp needs none but waits, so "no" writes nothing at all.
  const consented = yes || (process.env.HHOSTED_MIGRATE ?? '').toLowerCase() === 'allow'
  // A job move asks the same question: it is the same consent.
  if ((lifts.length > 0 || jobCount > 0 || jobLifts.length > 0) && !consented) {
    const steps = lifts.reduce((sum, entry) => sum + entry.plan.steps.length, 0)
    const wants = [
      steps > 0 ? `${steps} migration(s) to ${lifts.length} file(s)` : null,
      jobCount > 0 ? `move ${jobCount} job(s) into jobs.config.json` : null,
      jobLifts.length > 0 ? `rename \`timeoutMs\` in ${jobLifts.length} jobs file(s)` : null,
    ].filter(part => part !== null).join(' and ')
    if (process.stdin.isTTY !== true)
      fail(`${wants} and this session cannot ask.\n  re-run with --yes, or set HHOSTED_MIGRATE=allow for unattended runs`)
    if (!await agreed(`Apply ${wants}?`)) {
      process.stdout.write('cancelled — nothing was written\n')
      return
    }
  }

  for (const move of moves) {
    applyJobMove(move)
    process.stdout.write(`${green(`moved ${move.ids.length} job(s) to jobs.config.json`)} in workspace ${move.workspaceId}\n`)
  }

  for (const lift of jobLifts) {
    fs.copyFileSync(lift.jobsFile, `${lift.jobsFile}.bak`)
    writeFileAtomic(lift.jobsFile, `${JSON.stringify(lift.document, null, 2)}\n`)
    process.stdout.write(`${green('migrated workspace')} ${lift.workspaceId} jobs in ${lift.jobsFile}\n`)
    process.stdout.write(`  ${dim(`previous file kept at ${lift.jobsFile}.bak`)}\n`)
  }

  // A `.bak` beside each file this command rewrites, restamps included (docs promise it).
  for (const entry of [...restamps, ...lifts]) {
    // A move already kept this file as it was; a second copy would replace that with the moved one.
    if (!movedFrom.has(entry.target.file))
      fs.copyFileSync(entry.target.file, `${entry.target.file}.bak`)
    writeFileAtomic(entry.target.file, `${JSON.stringify(entry.next, null, 2)}\n`)
    if (entry.plan.steps.length > 0) {
      process.stdout.write(`${green(`migrated ${entry.target.label} to schema ${entry.plan.to}`)} in ${entry.target.file}\n`)
      process.stdout.write(`  ${dim(`previous file kept at ${entry.target.file}.bak`)}\n`)
    }
  }

  if (jobCount > 0)
    done.push(green(`${jobCount} job(s) moved`))
  if (jobLifts.length > 0)
    done.push(green(`${jobLifts.length} jobs file(s) migrated`))
  if (lifts.length > 0)
    done.push(green(`${lifts.length} file(s) migrated`))
  if (restamps.length > 0)
    done.push(green(`${restamps.length} file(s) stamped`))
  if (done.length > 0)
    await (await import('#src/cli/audit')).auditCli('migrate')
  if (done.length === 0)
    process.stdout.write(`every file is already what home-hosted ${appVersion()} understands — nothing to migrate\n`)
  else
    process.stdout.write(`${done.join(', ')} to what home-hosted ${appVersion()} understands\n`)
}

export const migrateCommand = defineCommand({
  meta: { name: 'migrate' },
  args: migrateArgs,
  run: async ({ args }) => {
    await runMigrate(args.dryRun === true, args.yes === true)
  },
})

/**
 * Moves `kind: "job"` entries out of `servers.config.json` into `jobs.config.json`. A job left in a
 * servers file is refused on read, so `migrate` has to do the move. Runs before the schema plan.
 */
export interface JobMove {
  workspaceId: string
  serversFile: string
  jobsFile: string
  ids: string[]
  /** Fields a job has no place for (`port`, `health`), by job id: a jobs entry holding one is refused on read. */
  dropped: Array<{ id: string, fields: string[] }>
  /** Ids `jobs.config.json` already declares; `runMigrate` refuses while this is non-empty. */
  collisions: string[]
  servers: Record<string, unknown>
  jobs: Record<string, unknown>
}

export function planJobMoves(): JobMove[] {
  // What a jobs entry may hold, plus `timeoutMs`, which `planJobLifts` renames.
  const jobFields = new Set<string>([...jobSchema.props.map(prop => String(prop.key)), 'timeoutMs'])
  const registry = new WorkspaceRegistry()
  registry.load({ write: false })
  const moves: JobMove[] = []
  for (const workspace of registry.all()) {
    const serversFile = workspaceServersPath(workspace.id)
    const jobsFile = workspaceJobsPath(workspace.id)
    let raw: unknown
    try {
      raw = JSON.parse(readStateFile(serversFile))
    }
    catch {
      continue
    }
    if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { servers?: unknown }).servers))
      continue
    const document = raw as { servers: Array<Record<string, unknown>> } & Record<string, unknown>
    const leaving = document.servers.filter(entry => entry.kind === 'job')
    const staying = document.servers.filter(entry => entry.kind !== 'job')
    // A service with a stray `schedule` is left for the refusal to name.
    if (leaving.length === 0)
      continue

    let existing: { jobs?: unknown[] } & Record<string, unknown> = {}
    try {
      existing = JSON.parse(readStateFile(jobsFile)) as typeof existing
    }
    catch {
    }
    const already = Array.isArray(existing.jobs) ? existing.jobs as Array<Record<string, unknown>> : []
    const incoming = leaving.map((entry) => {
      const job: Record<string, unknown> = {
        ...Object.fromEntries(Object.entries(entry).filter(([key]) => jobFields.has(key))),
        id: entry.id,
        enabled: entry.enabled ?? true,
        command: entry.command,
        args: entry.args ?? [],
        cwd: entry.cwd ?? '.',
        env: entry.env ?? {},
        secretEnv: entry.secretEnv ?? [],
        schedule: entry.schedule,
      }
      if (entry.label === '')
        delete job.label
      return job
    })
    // An existing id in the jobs file is not overwritten; `collisions` makes `runMigrate` refuse.
    const collisions = incoming.map(job => String(job.id)).filter(id => already.some(job => job.id === id))
    const ids = incoming.map(job => String(job.id)).filter(id => !already.some(job => job.id === id))
    moves.push({
      workspaceId: workspace.id,
      serversFile,
      jobsFile,
      ids,
      collisions,
      dropped: leaving
        .map(entry => ({ id: String(entry.id), fields: Object.keys(entry).filter(key => key !== 'kind' && !jobFields.has(key)) }))
        .filter(entry => entry.fields.length > 0),
      servers: { ...document, servers: staying },
      jobs: {
        meta: { writtenBy: `home-hosted ${appVersion()}`, schema: CONFIG_SCHEMA },
        jobs: [...already, ...incoming.filter(job => ids.includes(String(job.id)))],
      },
    })
  }
  return moves
}

/**
 * Jobs files that still say `timeoutMs` (before 0.20). The store lifts them on every read; this writes
 * the lift down. A workspace with a planned move has its lift folded into the move's document.
 */
export interface JobLift {
  workspaceId: string
  jobsFile: string
  ids: string[]
  document: Record<string, unknown>
}

export function planJobLifts(moves: JobMove[]): JobLift[] {
  const registry = new WorkspaceRegistry()
  registry.load({ write: false })
  const lifts: JobLift[] = []
  for (const workspace of registry.all()) {
    const move = moves.find(candidate => candidate.workspaceId === workspace.id)
    if (move !== undefined) {
      move.jobs = liftJobsDocument(move.jobs).document
      continue
    }
    const jobsFile = workspaceJobsPath(workspace.id)
    let raw: unknown
    try {
      raw = JSON.parse(readStateFile(jobsFile))
    }
    catch {
      // Absent, or unreadable: the panel reports a broken file itself.
      continue
    }
    if (!isRecord(raw))
      continue
    const { document, lifted } = liftJobsDocument(raw)
    if (lifted.length > 0)
      lifts.push({ workspaceId: workspace.id, jobsFile, ids: lifted, document })
  }
  return lifts
}

/** Writes a planned move, keeping a `.bak` of each file it touches. */
export function applyJobMove(move: JobMove): void {
  fs.copyFileSync(move.serversFile, `${move.serversFile}.bak`)
  writeFileAtomic(move.serversFile, `${JSON.stringify(move.servers, null, 2)}\n`)
  if (fs.existsSync(move.jobsFile))
    fs.copyFileSync(move.jobsFile, `${move.jobsFile}.bak`)
  writeFileAtomic(move.jobsFile, `${JSON.stringify(move.jobs, null, 2)}\n`)
}
