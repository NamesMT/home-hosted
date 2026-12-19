import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'

const execFileAsync = promisify(execFile)

/**
 * CPU and memory of a compose project's containers, which the process-tree sampler cannot see
 * (`docker compose up` is only a wrapper).
 *
 * Detection is deliberately narrow: `command` must be `docker` (with `compose`) or `docker-compose`,
 * because a wrong guess attributes a stranger's containers to an entry. Attribution is by compose's
 * own labels, never "every container on this machine".
 */

const DOCKER_CACHE_MS = 10_000

/**
 * `docker stats --no-stream` samples for about a second, so it never runs inside the 1 s tick:
 * one batched call serves every docker-backed entry and its reading is reused for ten seconds.
 */

// Docker's own order: compose.yaml, compose.yml, then the legacy pair (yml before yaml).
const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml']

/** A compose global option before the subcommand, whose value is the next word. */
const COMPOSE_VALUE_FLAGS = new Set(['-p', '--project-name', '-f', '--file', '--project-directory', '--env-file', '--profile', '--ansi', '--progress', '--parallel'])

/** A compose global option before the subcommand that takes no value. */
const COMPOSE_VALUELESS_FLAGS = new Set(['--compatibility', '--dry-run', '--no-ansi', '--verbose', '-h', '--help'])

/** `docker`'s own options before `compose`, whose value is the next word. */
const DOCKER_VALUE_FLAGS = new Set(['-c', '--context', '-H', '--host', '-l', '--log-level', '--config'])

const PS_FORMAT = '{{.ID}}\t{{.Names}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.config_files"}}'

export interface ContainerRow {
  id: string
  name: string
  project: string | null
  configFiles: string[]
}

export interface ComposeReading {
  /** Summed CPU share, so 200 is two saturated cores. */
  cpuPercent: number
  rssBytes: number
  /** Processes inside the containers — the same question the tree sampler answers. */
  processes: number
  containers: number
}

export interface ComposeTarget {
  /** The project, else the compose files. */
  key: string
  project: string | null
  configFiles: string[]
}

const EMPTY: ReadonlyMap<string, ComposeReading> = new Map()

/** One `docker stats --format json` line. Unknown keys are normal. */
const statsLineSchema = lazy(() => type({
  'CPUPerc': 'string',
  'ID': 'string',
  'MemUsage': 'string',
  'PIDs': 'string',
  '+': 'ignore',
}))

const BYTE_SCALES: Record<string, number> = {
  b: 1,
  kb: 1000,
  kib: 1024,
  mb: 1000 ** 2,
  mib: 1024 ** 2,
  gb: 1000 ** 3,
  gib: 1024 ** 3,
  tb: 1000 ** 4,
  tib: 1024 ** 4,
}

/** `816KiB` -> bytes. Docker prints binary units, and `0B` for a container that is not running. */
export function parseHumanBytes(value: string): number | null {
  const match = /^([\d.]+)\s*([a-z]+)$/i.exec(value.trim())
  if (match === null)
    return null
  const amount = Number.parseFloat(match[1]!)
  const scale = BYTE_SCALES[match[2]!.toLowerCase()]
  if (scale === undefined || !Number.isFinite(amount))
    return null
  return amount * scale
}

/** `MemUsage` is `used / limit`; only the used part measures this stack. */
export function parseMemUsage(value: string): number | null {
  const [used = ''] = value.split('/')
  return parseHumanBytes(used)
}

/** `99.61%` -> 99.61. `--` is docker's "no reading", which must not become a zero. */
export function parsePercent(value: string): number | null {
  const match = /^([\d.]+)%$/.exec(value.trim())
  if (match === null)
    return null
  const parsed = Number.parseFloat(match[1]!)
  return Number.isFinite(parsed) ? parsed : null
}

export function parseDockerPs(text: string): ContainerRow[] {
  const rows: ContainerRow[] = []
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0)
      continue
    const [id = '', name = '', project = '', files = ''] = line.split('\t')
    if (id.trim().length === 0)
      continue
    rows.push({
      id: id.trim(),
      name: name.trim(),
      project: project.trim().length > 0 ? project.trim() : null,
      configFiles: files.split(',').map(entry => entry.trim()).filter(entry => entry.length > 0),
    })
  }
  return rows
}

export function parseDockerStats(text: string): Map<string, Omit<ComposeReading, 'containers'>> {
  const readings = new Map<string, Omit<ComposeReading, 'containers'>>()
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0)
      continue
    let raw: unknown
    try {
      raw = JSON.parse(line)
    }
    catch {
      continue
    }
    const parsed = statsLineSchema(raw)
    if (parsed instanceof type.errors)
      continue
    const cpuPercent = parsePercent(parsed.CPUPerc)
    const rssBytes = parseMemUsage(parsed.MemUsage)
    const processes = Number.parseInt(parsed.PIDs, 10)
    // One unreadable field makes the container unmeasured; a zero there would be invented.
    if (cpuPercent === null || rssBytes === null || !Number.isInteger(processes))
      continue
    // `docker stats` prints `0 PIDs` (and 0% / 0B) for a container in `Restarting`: that is not an idle
    // reading, so the container stays unmeasured. A live container always has at least one process.
    if (processes === 0)
      continue
    readings.set(parsed.ID, { cpuPercent, rssBytes: Math.round(rssBytes), processes })
  }
  return readings
}

function samePath(left: string, right: string): boolean {
  const a = path.resolve(left)
  const b = path.resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function composeArgv(command: string, args: string[]): string[] | null {
  const name = path.basename(command).toLowerCase().replace(/\.exe$/, '')
  if (name === 'docker-compose')
    return args
  if (name !== 'docker')
    return null

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === 'compose')
      return args.slice(index + 1)
    if (arg.startsWith('-')) {
      // `docker --context box compose up`: the flag's value is not the subcommand.
      if (DOCKER_VALUE_FLAGS.has(arg) && !arg.includes('='))
        index += 1
      continue
    }
    return null
  }
  return null
}

/**
 * The compose options before the subcommand, and where the subcommand starts. Compose requires its
 * global options before the subcommand, so only this leading run can carry the project or the file.
 */
export function parseComposeHead(args: string[]): {
  subcommandAt: number
  projectName: string | null
  files: string[]
  projectDirectory: string | null
} {
  const result = { subcommandAt: args.length, projectName: null as string | null, files: [] as string[], projectDirectory: null as string | null }

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (!arg.startsWith('-')) {
      result.subcommandAt = index
      return result
    }
    // `--file=compose.yml` and the short attached `-fcompose.yml` / `-pblog` forms.
    if (arg.startsWith('--') && arg.includes('=')) {
      const [flag, value = ''] = [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
      if (flag === '--project-name' || flag === '--file' || flag === '--project-directory') {
        if (flag === '--project-name')
          result.projectName = value
        else if (flag === '--file')
          result.files.push(value)
        else result.projectDirectory = value
      }
      continue
    }
    if (!arg.startsWith('--') && arg.length > 2 && COMPOSE_VALUE_FLAGS.has(arg.slice(0, 2))) {
      const value = arg.slice(2)
      if (arg.startsWith('-p'))
        result.projectName = value
      else if (arg.startsWith('-f'))
        result.files.push(value)
      continue
    }

    if (COMPOSE_VALUELESS_FLAGS.has(arg))
      continue
    if (!COMPOSE_VALUE_FLAGS.has(arg))
      continue

    const value = args[index + 1]
    if (value === undefined)
      return result
    index += 1
    if (arg === '-p' || arg === '--project-name')
      result.projectName = value
    else if (arg === '-f' || arg === '--file')
      result.files.push(value)
    else if (arg === '--project-directory')
      result.projectDirectory = value
  }

  return result
}

export function findComposeFile(from: string): string[] {
  let dir = path.resolve(from)
  for (;;) {
    for (const name of COMPOSE_FILES) {
      const candidate = path.join(dir, name)
      try {
        if (fs.statSync(candidate).isFile())
          return [candidate]
      }
      catch {
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir)
      return []
    dir = parent
  }
}

/** Whether this argv runs a compose stack, without resolving anything. */
export function isComposeCommand(command: string, args: string[]): boolean {
  return composeArgv(command, args) !== null
}

/**
 * The compose project an entry runs, from evidence in its own config. `null` means "sample the
 * process tree", the answer for every entry this cannot attribute honestly.
 */
export function composeTarget(input: {
  command: string
  args: string[]
  cwd: string
  env?: Record<string, string | undefined>
}): ComposeTarget | null {
  const composeArgs = composeArgv(input.command, input.args)
  if (composeArgs === null)
    return null

  const head = parseComposeHead(composeArgs)
  // The entry's own environment only, never `process.env`: the panel often runs under compose
  // itself, and its `COMPOSE_PROJECT_NAME` would become every entry's project.
  const project = head.projectName
    ?? (input.env?.COMPOSE_PROJECT_NAME !== undefined && input.env.COMPOSE_PROJECT_NAME.length > 0
      ? input.env.COMPOSE_PROJECT_NAME
      : null)

  const directory = head.projectDirectory === null ? input.cwd : path.resolve(input.cwd, head.projectDirectory)
  const configFiles = head.files.length > 0
    ? head.files.map(file => path.resolve(directory, file))
    : findComposeFile(directory)

  if (project === null && configFiles.length === 0)
    // Neither label to attribute by: these containers cannot be told from the rest of the box's.
    return null

  return { key: project === null ? `files:${configFiles.join('\u0000')}` : `project:${project}`, project, configFiles }
}

/**
 * The containers belonging to one target, or `null` when that cannot be decided: two projects
 * sharing a compose file can only be told apart by an explicit project name.
 */
export function attributeContainers(target: ComposeTarget, rows: ContainerRow[]): ContainerRow[] | null {
  if (target.project !== null)
    return rows.filter(row => row.project === target.project)

  const matched = rows.filter(row => row.configFiles.some(file => target.configFiles.some(own => samePath(file, own))))
  const projects = new Set(matched.map(row => row.project))
  return projects.size <= 1 ? matched : null
}

/**
 * The sum over one project's containers. `null` for no containers, and for a listed container
 * without a reading: an under-report is the one direction a memory ceiling must not miss.
 */
export function sumContainers(rows: ContainerRow[], readings: Map<string, Omit<ComposeReading, 'containers'>>): ComposeReading | null {
  if (rows.length === 0)
    return null
  let cpuPercent = 0
  let rssBytes = 0
  let processes = 0
  for (const row of rows) {
    const reading = readings.get(row.id)
    if (reading === undefined)
      return null
    cpuPercent += reading.cpuPercent
    rssBytes += reading.rssBytes
    processes += reading.processes
  }
  return {
    cpuPercent: Math.round(cpuPercent * 10) / 10,
    rssBytes: Math.round(rssBytes),
    processes,
    containers: rows.length,
  }
}

/** Whether a container publishing a port belongs to the stack this entry itself declares. */
export function isOwnStack(holder: { project: string | null, composeDir: string | null }, target: ComposeTarget | null): boolean {
  if (target === null)
    return false
  // A non-null project on both sides is the exact answer, and `null === null` must not read as one.
  if (holder.project !== null && target.project !== null)
    return holder.project === target.project
  // Otherwise the directory compose recorded must hold this entry's compose file: most entries never
  // pass `-p`, so the directory is the evidence that remains.
  if (holder.composeDir === null)
    return false
  return target.configFiles.some(file => samePath(path.dirname(file), holder.composeDir!))
}

async function composeContainers(target: ComposeTarget): Promise<ContainerRow[] | null> {
  try {
    const listing = await execFileAsync('docker', [
      'ps',
      '--filter',
      'label=com.docker.compose.project',
      '--format',
      PS_FORMAT,
    ], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 })
    return attributeContainers(target, parseDockerPs(listing.stdout))
  }
  catch {
    // Docker absent, down or not permissioned. "Cannot ask" is not "nothing is running".
    return null
  }
}

/**
 * Stops every container of one target and reports what is still running, from a fresh listing
 * rather than `docker stop`'s exit code. `null` means docker could not be asked.
 */
export async function stopComposeContainers(target: ComposeTarget): Promise<{ stopped: string[], survivors: string[] } | null> {
  const before = await composeContainers(target)
  if (before === null)
    return null
  if (before.length === 0)
    return { stopped: [], survivors: [] }

  try {
    await execFileAsync('docker', ['stop', ...before.map(row => row.name)], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 })
  }
  catch {
    // A non-zero exit only means one name failed; the relisting below is what decides.
  }

  const after = await composeContainers(target)
  if (after === null)
    return null
  const remaining = new Set(after.map(row => row.name))
  return {
    stopped: before.map(row => row.name).filter(name => !remaining.has(name)),
    survivors: after.map(row => row.name),
  }
}

/**
 * Container readings per compose project, refreshed out of band. When docker cannot be reached
 * the cache is emptied rather than filled with zeros; the caller keeps the process-tree sample.
 */
export class DockerMetrics {
  private cache: { at: number, covered: ReadonlySet<string>, byKey: Map<string, ComposeReading> } | null = null
  private refreshing: Promise<void> | null = null

  /**
   * The last completed readings, and a refresh started when they are stale. Synchronous: awaiting
   * the spawn would stretch the tick. Pass every live compose target — one the cache never asked
   * about counts as stale.
   */
  readings(targets: ComposeTarget[], now = Date.now()): ReadonlyMap<string, ComposeReading> {
    // A stamp in the future (a backwards clock step) counts as stale, so a reading cannot stick.
    const cache = this.cache
    const fresh = cache !== null && now >= cache.at && now - cache.at < DOCKER_CACHE_MS
      && targets.every(target => cache.covered.has(target.key))
    if (!fresh && targets.length > 0 && this.refreshing === null) {
      this.refreshing = this.refresh(targets, now).finally(() => {
        this.refreshing = null
      })
    }
    return this.cache?.byKey ?? EMPTY
  }

  async settle(): Promise<void> {
    await this.refreshing
  }

  async refresh(targets: ComposeTarget[], now = Date.now()): Promise<void> {
    const byKey = new Map<string, ComposeReading>()
    const covered = new Set(targets.map(target => target.key))
    try {
      const listing = await execFileAsync('docker', [
        'ps',
        // Only compose containers can be attributed; this also keeps `docker run` containers out.
        '--filter',
        'label=com.docker.compose.project',
        '--format',
        PS_FORMAT,
      ], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 })

      const rows = parseDockerPs(listing.stdout)
      const perTarget = new Map<string, ContainerRow[]>()
      const ids = new Set<string>()
      for (const target of targets) {
        const matched = attributeContainers(target, rows)
        // No running container of this project: the caller keeps its process-tree sample.
        if (matched === null || matched.length === 0)
          continue
        perTarget.set(target.key, matched)
        for (const row of matched) ids.add(row.id)
      }
      if (ids.size === 0) {
        this.cache = { at: now, covered, byKey }
        return
      }

      const stats = await execFileAsync('docker', ['stats', '--no-stream', '--format', 'json', ...ids], {
        timeout: 15_000,
        maxBuffer: 8 * 1024 * 1024,
      })
      const readings = parseDockerStats(stats.stdout)
      for (const [key, matched] of perTarget) {
        // A partial sum is not a smaller reading, it is a wrong one; only complete sums are kept.
        const summed = sumContainers(matched, readings)
        if (summed !== null)
          byKey.set(key, summed)
      }
    }
    catch {
      // docker absent, not running or not permissioned: no reading, never a zero.
      byKey.clear()
    }
    this.cache = { at: now, covered, byKey }
  }
}
