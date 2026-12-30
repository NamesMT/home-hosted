import type { Runtime } from '#src/helpers/runtime-record'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { writeFileAtomic } from '#src/helpers/atomic'
import { runtimeIsAlive } from '#src/helpers/daemon'
import { isStandalone } from '#src/helpers/runtime'
import { isRuntimeRecord } from '#src/helpers/runtime-record'
import { processBirth, processLiveness } from '#src/providers/port'

function discoveryDirectory(): string {
  const override = process.env.HHOSTED_DISCOVERY_DIR
  if (override && !path.isAbsolute(override))
    throw new Error('HHOSTED_DISCOVERY_DIR must be an absolute path')
  return override || path.join(os.homedir(), '.home-hosted', 'panels')
}

interface LaunchParent { home: string, workspaceId: string, serverId: string }

function launchParent(parent: Partial<LaunchParent> | null | undefined, home: string): LaunchParent | undefined {
  const valid = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(id)
  if (!parent || typeof parent.home !== 'string' || !path.isAbsolute(parent.home) || parent.home === home
    || !valid(parent.workspaceId) || !valid(parent.serverId)) {
    return undefined
  }
  return { home: parent.home, workspaceId: parent.workspaceId, serverId: parent.serverId }
}

export function registerPanel(runtime: Runtime, cli: string): void {
  const directory = discoveryDirectory()
  const file = path.join(directory, `${runtime.pid}.json`)
  const entry = {
    startedAt: runtime.startedAt,
    dataRoot: runtime.dataRoot,
    parent: process.env.HHOSTED_ENTRY_PORT === String(runtime.port)
      ? launchParent({ home: process.env.HHOSTED_PANEL_HOME, workspaceId: process.env.HHOSTED_PANEL_WORKSPACE, serverId: process.env.HHOSTED_SERVER_ID }, runtime.dataRoot)
      : undefined,
    // Never copy caller-supplied Node flags into the registry.
    launch: isStandalone()
      ? [process.execPath]
      : [
          process.execPath,
          ...(cli.endsWith('.ts') && !process.versions.bun ? [`--import=${import.meta.resolve('tsx')}`] : []),
          cli,
        ],
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileAtomic(file, JSON.stringify(entry), { mode: 0o600 })
  process.once('exit', () => {
    try {
      fs.rmSync(file, { force: true })
    }
    catch {}
  })
}

export async function discoverPanels(parentHome?: string) {
  const deadline = parentHome === undefined ? Infinity : Date.now() + 1500
  const panels: (Pick<Runtime, 'pid' | 'version' | 'url' | 'projectDir' | 'dataRoot'> & { argv: string[], parent?: LaunchParent })[] = []
  const directory = discoveryDirectory()
  if (!fs.existsSync(directory))
    return panels
  for (const file of fs.readdirSync(directory).sort()) {
    if (Date.now() >= deadline)
      break
    if (!/^\d+\.json$/.test(file))
      continue
    try {
      const { dataRoot, startedAt, launch, parent } = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'))
      if (!path.isAbsolute(dataRoot) || !Array.isArray(launch) || !launch.every(word => typeof word === 'string') || !path.isAbsolute(launch[0] ?? ''))
        continue
      const hint = launchParent(parent, dataRoot)
      if (parentHome !== undefined && hint?.home !== parentHome)
        continue
      const runtime: unknown = JSON.parse(fs.readFileSync(path.join(dataRoot, '.hh', 'run.json'), 'utf8'))
      if (!isRuntimeRecord(runtime) || runtime.dataRoot !== dataRoot || runtime.startedAt !== startedAt
        || file !== `${runtime.pid}.json`) {
        continue
      }
      const alive = parentHome === undefined
        ? await runtimeIsAlive(runtime)
        : await processLiveness(runtime.pid, runtime.startedAt, { readBirth: pid => processBirth(pid, Math.max(1, deadline - Date.now())) }) === 'live'
      if (!alive)
        continue
      const { pid, version, url, projectDir } = runtime
      panels.push({ pid, version, url, projectDir, dataRoot, parent: hint, argv: [...launch, '--home', dataRoot, '--project', projectDir] })
    }
    catch {
      // A panel may stop while its record is being read.
    }
  }
  const live = new Set(panels.map(panel => panel.dataRoot))
  if (parentHome !== undefined)
    live.add(parentHome)
  for (const panel of panels) {
    if (panel.parent && !live.has(panel.parent.home))
      delete panel.parent
  }
  return panels
}

/** Advisory launch context only. Never use these hints to choose a lifecycle target. */
export async function nestedEntries(home: string): Promise<Set<string>> {
  const entries = new Set<string>()
  try {
    for (const { parent } of await discoverPanels(home)) {
      if (parent?.home === home)
        entries.add(`${parent.workspaceId}/${parent.serverId}`)
    }
  }
  catch {
    // Registry access is optional for a preview.
  }
  return entries
}
