import type { ServerConfig } from '#src/shared/contracts'
import path from 'node:path'
import { type } from 'arktype'
import { jobProblems, liftJobsDocument } from '#src/config/jobs'
import { applyConfigMigrations, planConfigMigrations } from '#src/config/migrations'
import { parseGlobalSettings, parseServersFile, parseWorkspaceSettings, stampConfig } from '#src/config/parse'
import { parseWorkspacesFile } from '#src/config/workspaces'
import { readText } from '#src/services/backups/sources'
import { jobsFileSchema } from '#src/shared/contracts'
import { isRecord } from '#src/shared/shape'

/** An archive's configs, read by this release: lifted when they are older, `null` when it cannot. */

/**
 * The servers an archive carries for one workspace, from its staged config — the live config is
 * the old one at this point. An unparseable config yields no servers.
 */
export function readArchivedServers(staging: string, workspaceId: string, defaults: Record<string, unknown> = {}): ServerConfig[] {
  const text = readText(path.join(staging, 'workspaces', workspaceId, 'servers.config.json'))
  if (text === null)
    return []
  try {
    // `parseServersFile`, not `JSON.parse`: the template vars need the defaults it fills in.
    return parseServersFile(JSON.parse(text), defaults).servers
  }
  catch {
    return []
  }
}

/** One workspace the registry names, whether or not this host has it. */
export interface ArchivedWorkspace {
  id: string
  label: string
}

/**
 * An archived config, lifted to the schema this release reads (an archive is often older than the
 * release restoring it). Lifting needs an explicit numeric `meta.schema`: an unstamped file is a seed
 * or damage, not an older release. `null` means this release cannot read it.
 */
export function liftArchived(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw))
    return null
  const meta = isRecord(raw.meta) ? raw.meta as { schema?: unknown } : {}
  if (typeof meta.schema !== 'number')
    return null
  const plan = planConfigMigrations(meta.schema)
  if (plan.tooNew || plan.reached !== plan.to)
    return null
  if (plan.steps.length === 0)
    return raw
  const lifted = applyConfigMigrations(raw, meta.schema).config
  // Stamped, so the file records the release that actually wrote this shape.
  return isRecord(lifted) ? stampConfig(lifted as { $schema?: string, meta?: unknown }) : null
}

/**
 * A restored settings file is accepted when this release can read it through the stores' tolerant
 * parser. The lifted value is returned, so the caller writes a config this release can load.
 */
export function readableGlobalSettings(text: string | null): Record<string, unknown> | null {
  if (text === null)
    return null
  try {
    const lifted = liftArchived(JSON.parse(text))
    return lifted !== null && parseGlobalSettings(lifted).config !== null ? lifted : null
  }
  catch {
    return null
  }
}

/** The workspaces an archive's registry names. Tolerant: the registry only contributes labels. */
export function readArchivedRegistry(file: string): ArchivedWorkspace[] {
  const text = readText(file)
  if (text === null)
    return []
  try {
    return parseWorkspacesFile(JSON.parse(text)).workspaces ?? []
  }
  catch {
    return []
  }
}

/**
 * `servers.config.json` as a readability gate, lifted first when older; the store applies the
 * workspace's own defaults on the next load. `null` means unreadable.
 */
export function readableServersFile(text: string): ServerConfig[] | null {
  try {
    const lifted = liftArchived(JSON.parse(text))
    if (lifted === null)
      return null
    const result = parseServersFile(lifted, {})
    return result.errors.length === 0 ? result.servers : null
  }
  catch {
    return null
  }
}

/** A workspace settings file is adopted only when this release can read it, lifted when older. */
export function readableWorkspaceSettings(text: string): Record<string, unknown> | null {
  try {
    const lifted = liftArchived(JSON.parse(text))
    return lifted !== null && parseWorkspaceSettings(lifted).config !== null ? lifted : null
  }
  catch {
    return null
  }
}

/**
 * `jobs.config.json` under the same gate as the servers file. One unrunnable job refuses the file:
 * a half-applied schedule fires some jobs and says nothing about the rest.
 */
export function readableJobsFile(text: string): Record<string, unknown> | null {
  try {
    const lifted = liftArchived(JSON.parse(text))
    if (lifted === null)
      return null
    // An archive from before 0.20 says `timeoutMs`; the store would lift it on read, so lift it here.
    const document = liftJobsDocument(lifted).document
    const parsed = jobsFileSchema(document)
    if (parsed instanceof type.errors)
      return null
    for (const job of parsed.jobs) {
      if (jobProblems(job).length > 0)
        return null
    }
    return document
  }
  catch {
    return null
  }
}
