import type { Finding } from '#src/cli/doctor/finding'
import type { PanelProblem, StateWorkspace } from '#src/cli/panel-state'
import type { ServerConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { passed, problem, safeText, unchecked, warning } from '#src/cli/doctor/finding'
import { invocation } from '#src/cli/io'
import { panelProblems, reasonOf, serverNeedsAttention } from '#src/cli/panel-state'
import { sharedPorts } from '#src/config/parse'
import { loadEnvFile, resolveEnvFilePath } from '#src/helpers/env-file'
import { shellQuote } from '#src/helpers/shell'
import { describeSpawnError } from '#src/providers/nanny-runtime'
import { findProgram, resolveCommand, resolveCwd } from '#src/providers/process'

export interface WorkspaceServers {
  id: string
  servers: ServerConfig[]
  /** The names with a stored secret value, per server id; `null` when the secrets file cannot be read. */
  stored: Map<string, string[]> | null
}

/** ` --workspace <id>` for a command about an entry outside `default`. */
const at = (workspace: string): string => workspace === 'default' ? '' : ` --workspace ${workspace}`
const label = (workspace: string, id: string): string => workspace === 'default' ? id : `${workspace}/${id}`
const about = (workspace: string, server: string): { workspace: string, server: string } => ({ workspace, server })

export type CommandProbe
  = | { state: 'found' }
    | { state: 'missing', why: string }
    | { state: 'unknown', why: string }

/**
 * Whether the panel's spawn would find this program. `ownPath`: the entry brings its own `PATH`, which only
 * its process sees.
 */
export function probeCommand(command: string, cwd: string, projectDir: string, ownPath: boolean, platform: NodeJS.Platform = process.platform): CommandProbe {
  const resolved = resolveCommand(command, cwd, projectDir)
  const isPath = resolved.includes('/') || resolved.includes('\\')
  // Windows starts `tool.exe` for a path spelled `…\tool`.
  const spellings = platform === 'win32' && isPath && path.extname(resolved) === '' ? ['', '.exe', '.com'] : ['']
  if (spellings.some(extension => findProgram(`${resolved}${extension}`, cwd) !== null))
    return { state: 'found' }
  if (ownPath && !isPath)
    return { state: 'unknown', why: `the entry sets its own PATH, so \`${command}\` cannot be looked up from here` }
  const code = isPath && fs.existsSync(path.resolve(cwd, resolved)) ? 'EACCES' : 'ENOENT'
  const why = describeSpawnError(Object.assign(new Error(code), { code }), command, cwd)
  return { state: 'missing', why: maskCommand(why, command) }
}

/** A command line pasted into `command` can carry a token in its arguments. */
function maskCommand(text: string, command: string): string {
  const [first, ...rest] = command.trim().split(/\s+/)
  // `KEY=value program` keeps nothing.
  return rest.length === 0 && !first!.includes('=') ? text : text.replaceAll(command, first!.includes('=') ? '…' : `${first} …`)
}

export interface EntryProbe {
  workspace: string
  id: string
  cwd: { path: string, state: 'found' | 'missing' | 'unknown' }
  /** Absent for a running entry (it resolved) and for one whose directory is not there to resolve in. */
  command?: CommandProbe
}

export function probeEntry(
  workspace: string,
  config: ServerConfig,
  options: { projectDir: string, projectKnown: boolean, running: boolean },
): EntryProbe {
  const cwd = resolveCwd(config.cwd, options.projectDir)
  const there = fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory() === true
  // A relative directory depends on where `up` runs, which only a record or `--project` says.
  const unsure = !there && !path.isAbsolute(config.cwd) && !options.projectKnown
  const probe: EntryProbe = { workspace, id: config.id, cwd: { path: cwd, state: there ? 'found' : unsure ? 'unknown' : 'missing' } }
  if (!there || options.running)
    return probe
  const fileEnv = config.envFile.length > 0 ? loadEnvFile(resolveEnvFilePath(config.envFile, cwd)).env : {}
  const ownPath = [config.env, fileEnv].some(env => Object.keys(env).some(name => name.toUpperCase() === 'PATH'))
  const command = probeCommand(config.command, cwd, options.projectDir, ownPath)
  // A bare name is also looked up in the project's `node_modules/.bin`.
  if (command.state === 'missing' && !options.projectKnown && (!path.isAbsolute(config.cwd) || !/[\\/]/.test(config.command)))
    return { ...probe, command: { state: 'unknown', why: 'it may be in the project, which no run.json names; pass --project <dir>' } }
  if (command.state === 'missing' && config.bootstrap != null)
    return { ...probe, command: { state: 'unknown', why: `not there yet, and its bootstrap step may install it` } }
  return { ...probe, command }
}

export function commandFindings(probes: readonly EntryProbe[]): Finding[] {
  const findings = probes.flatMap((probe): Finding[] => {
    const name = label(probe.workspace, probe.id)
    const edit = `${invocation()} edit ${probe.id}${at(probe.workspace)}`
    const extra = about(probe.workspace, probe.id)
    if (probe.cwd.state === 'missing')
      return [problem('servers.cwd', `${name}: its working directory is not there`, { detail: probe.cwd.path, fix: `create it, or ${edit} --set cwd=<dir>`, ...extra })]
    if (probe.cwd.state === 'unknown')
      return [unchecked('servers.cwd', `${name}: its relative working directory`, { detail: `not under this folder, and no run.json names the project; pass --project <dir>`, ...extra })]
    if (probe.command?.state === 'missing')
      return [problem('servers.command', `${name}: its command cannot be resolved`, { detail: probe.command.why, fix: `install it, or ${edit} --set command=<program or full path>`, ...extra })]
    if (probe.command?.state === 'unknown')
      return [unchecked('servers.command', `${name}: its command`, { detail: probe.command.why, ...extra })]
    return []
  })
  return findings.length > 0 ? findings : [passed('servers.command', probes.length === 0 ? 'no enabled servers' : `every enabled server's command and working directory are there (${probes.length})`)]
}

export function portFindings(workspaces: readonly WorkspaceServers[]): Finding[] {
  const entries = workspaces.flatMap(workspace => workspace.servers.map(server => ({ workspace: workspace.id, id: server.id, port: server.port, enabled: server.enabled, autostart: server.autostart })))
  const findings = [...sharedPorts(entries)].map(([port, sharing]) => {
    const second = sharing[1]!
    // Two entries that only ever run by hand may be alternatives; two started with the panel cannot both bind.
    const status = sharing.filter(entry => entry.autostart).length > 1 ? problem : warning
    return status('servers.ports', `port ${port} is declared by ${sharing.map(entry => label(entry.workspace, entry.id)).join(' and ')}`, {
      fix: `${invocation()} edit ${second.id}${at(second.workspace)} --set port=<free port>, or disable one`,
      ...about(second.workspace, second.id),
    })
  })
  return findings.length > 0 ? findings : [passed('servers.ports', 'no two enabled servers declare one port')]
}

export function dependencyFindings(workspaces: readonly WorkspaceServers[]): Finding[] {
  const findings = workspaces.flatMap(workspace => workspace.servers.filter(server => server.enabled).flatMap(server =>
    server.dependsOn.filter(id => id !== server.id).flatMap((dependency): Finding[] => {
      const target = workspace.servers.find(entry => entry.id === dependency)
      const name = label(workspace.id, server.id)
      const extra = about(workspace.id, server.id)
      const fix = `${invocation()} edit ${server.id}${at(workspace.id)} --set 'dependsOn=[…]'`
      if (target === undefined)
        return [warning('servers.dependencies', `${name} depends on "${dependency}", which is not declared`, { detail: 'it starts without waiting for it', fix, ...extra })]
      if (!target.enabled)
        return [problem('servers.dependencies', `${name} depends on "${dependency}", which is disabled, so it will not start`, { fix: `${invocation()} edit ${dependency}${at(workspace.id)} --set enabled=true, or ${fix}`, ...extra })]
      return []
    })))
  return findings.length > 0 ? findings : [passed('servers.dependencies', 'every `dependsOn` names a server that can start')]
}

export function secretFindings(workspaces: readonly WorkspaceServers[], envNames: (workspace: string, server: ServerConfig) => readonly string[] | null): Finding[] {
  const findings = workspaces.flatMap(workspace => workspace.servers.filter(server => server.enabled && server.secretEnv.length > 0).flatMap((server): Finding[] => {
    const name = label(workspace.id, server.id)
    if (workspace.stored === null)
      return [unchecked('servers.secrets', `${name}: its secret values`, { detail: 'the secrets file cannot be read', ...about(workspace.id, server.id) })]
    // `env` or the env file may supply a declared name.
    const declared = envNames(workspace.id, server)
    const supplied = new Set([...workspace.stored.get(server.id) ?? [], ...declared ?? []])
    if (declared === null)
      return server.secretEnv.every(variable => supplied.has(variable)) ? [] : [unchecked('servers.secrets', `${name}: its secret values`, { detail: 'its env file is relative, and no run.json names the project; pass --project <dir>', ...about(workspace.id, server.id) })]
    return server.secretEnv.filter(variable => !supplied.has(variable)).map(variable => warning('servers.secrets', `${name}: no stored value for ${variable}`, {
      fix: `${invocation()} secret set ${server.id} ${variable}${at(workspace.id)}`,
      ...about(workspace.id, server.id),
    }))
  }))
  return findings.length > 0 ? findings : [passed('servers.secrets', 'every declared secret has a value')]
}

/** The entries the running panel flags, by the rule `/healthz` and the UIs use, then its orphans and jobs. */
export function attentionFindings(workspaces: readonly StateWorkspace[]): Finding[] {
  const flagged = workspaces.flatMap(workspace => workspace.servers.filter(serverNeedsAttention).map((server): Finding => {
    const state = server.status === 'running' ? 'unhealthy' : server.status ?? 'unknown'
    // Masked before `reasonOf` cuts the line short.
    const command = server.config?.command
    const reason = reasonOf(command === undefined || typeof server.lastError !== 'string' ? server : { ...server, lastError: maskCommand(server.lastError, command) })
    const where = at(workspace.id)
    const port = server.config?.port
    return problem('servers.attention', `${label(workspace.id, server.id)} is ${state}`, {
      ...(reason === null ? {} : { detail: safeText(reason) }),
      fix: server.status === 'conflict' && typeof port === 'number'
        ? `${invocation()} ls --port ${port} names what holds it; then ${invocation()} start ${shellQuote(server.id)}${where}`
        : `${invocation()} logs ${server.id} --search error --since 2h${where}, then ${invocation()} restart ${server.id}${where}`,
      ...about(workspace.id, server.id),
    })
  }))
  const other = panelProblems(workspaces).flatMap(entry => otherProblem(entry))
  const findings = [...flagged, ...other]
  return findings.length > 0 ? findings : [passed('servers.attention', 'no running server, job or process needs attention')]
}

function otherProblem({ kind, workspaceId, id, message }: PanelProblem): Finding[] {
  const extra = { detail: safeText(message), workspace: workspaceId }
  const where = at(workspaceId)
  switch (kind) {
    case 'orphan':
      return [warning('servers.orphans', `a process of the removed entry "${id}" still runs`, { ...extra, fix: 'stop it from the Servers page' })]
    case 'job-failed':
      return [warning('servers.jobs', `job ${label(workspaceId, id!)} did not succeed`, { ...extra, fix: `${invocation()} job log ${id}${where}` })]
    case 'job-broken':
      return [problem('servers.jobs', `job ${label(workspaceId, id!)} cannot run`, { ...extra, fix: `${invocation()} job edit ${id}${where} --set <key>=<value>` })]
    // The config files have their own check.
    default:
      return []
  }
}
