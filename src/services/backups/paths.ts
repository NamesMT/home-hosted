import type { TemplateVars } from '#src/helpers/template'
import type { ServerConfig } from '#src/shared/contracts'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { expandEnv } from '#src/helpers/env-file'
import { isInside } from '#src/helpers/path-inside'
import { projectDir, resolveUserPath } from '#src/helpers/paths'
import { resolveTemplate } from '#src/helpers/template'
import { serverTemplateVars } from '#src/providers/server-vars'

/** One declared data path, with the verdict the UI shows. */
export interface BackupPath {
  path: string
  origin: string
  included: boolean
  note: string | null
  /** The verdict as a catalog key; `note` stays for older UIs and `noc-console`. */
  noteKey?: string
  noteParams?: Record<string, string>
  ignoreGenerated: boolean
}

/** The `{…}` placeholders a *global* declared path may use. */
export interface BackupVars {
  projectDir: string
  dataRoot: string
  home: string
}

/** Where the archives live and the state root (`.hh`) they belong to. */
export interface ArchivePlace {
  readonly dataRoot: string
  /** Read on every use: a settings save moves it. */
  readonly directory: string
}

interface DeclaredPath {
  path: string
  origin: string
  depth: number
  order: number
  ignoreGenerated: boolean
}

/**
 * Every path a backup should capture: the global list, then each server's `backupPaths` and
 * `dataEnvs` values. A path covered by a declared parent is reported but not captured.
 * `vars` only feeds the global list.
 */
export function resolveBackupPaths(servers: ServerConfig[], includePaths: string[] = [], vars?: Partial<BackupVars>): BackupPath[] {
  const declared: DeclaredPath[] = []
  const globalVars: TemplateVars = {
    projectDir: vars?.projectDir ?? projectDir,
    dataRoot: vars?.dataRoot ?? (servers[0] === undefined ? projectDir : String(serverTemplateVars(servers[0]).dataRoot ?? projectDir)),
    home: vars?.home ?? os.homedir(),
  }

  const add = (value: string, origin: string, templateVars: TemplateVars, ignoreGenerated: boolean): void => {
    if (value.trim().length === 0)
      return
    // Normalized, so a trailing or doubled slash cannot defeat the parent/child comparison.
    const resolved = path.normalize(resolveUserPath(expandEnv(resolveTemplate(value, templateVars), process.env)))
    declared.push({
      path: resolved,
      origin,
      depth: path.normalize(resolved).split(path.sep).filter(Boolean).length,
      order: declared.length,
      ignoreGenerated,
    })
  }

  // A global extra path is named by hand, so it is captured as it stands.
  for (const value of includePaths) add(value, 'global', globalVars, false)

  for (const config of servers) {
    const templateVars = serverTemplateVars(config)
    const ignoreGenerated = config.backupIgnoreGenerated !== false
    for (const [name, value] of Object.entries(config.dataEnvs)) add(value, `${config.id}:${name}`, templateVars, ignoreGenerated)
    for (const value of config.backupPaths) add(value, `${config.id}:backupPaths`, templateVars, ignoreGenerated)
  }

  // Shallowest first, so a parent absorbs its descendants; ties keep declaration order.
  const sorted = [...declared].sort((a, b) => a.depth - b.depth || a.order - b.order)

  return sorted.map((entry, index) => {
    const parent = sorted.slice(0, index).find(candidate => isInside(candidate.path, entry.path))
    if (parent === undefined)
      return { path: entry.path, origin: entry.origin, included: true, note: null, ignoreGenerated: entry.ignoreGenerated }
    const note = parent.path === entry.path
      ? `already declared by ${parent.origin}`
      : `covered by ${parent.path}`
    const noteKey = parent.path === entry.path
      ? 'settings.backup.noteAlreadyDeclared'
      : 'settings.backup.noteCovered'
    const noteParams: Record<string, string> = parent.path === entry.path
      ? { origin: parent.origin }
      : { path: parent.path }
    return { path: entry.path, origin: entry.origin, included: false, note, noteKey, noteParams, ignoreGenerated: entry.ignoreGenerated }
  })
}

/** Declared data paths, vetoing any that contains the archive directory (it would contain itself). */
export function declaredData(servers: ServerConfig[], includePaths: string[], place: ArchivePlace): BackupPath[] {
  const archiveDir = path.resolve(place.directory)
  return resolveBackupPaths(servers, includePaths, backupVars(servers, place.dataRoot)).map((entry) => {
    if (entry.included && isInside(entry.path, archiveDir))
      return { ...entry, included: false, note: 'contains the backup directory', noteKey: 'settings.backup.noteContainsBackupDir' }
    return entry
  })
}

/** The `{dataRoot}` a config expands to, without a module-level state root. */
function backupVars(servers: ServerConfig[], dataRoot: string): BackupVars {
  const first = servers[0]
  return {
    projectDir,
    // The `.hh` directory the panel passes sits directly under the real `dataRoot`.
    dataRoot: first === undefined
      ? path.dirname(path.resolve(dataRoot))
      : String(serverTemplateVars(first).dataRoot ?? projectDir),
    home: os.homedir(),
  }
}

/**
 * Stable, filesystem-safe name for a data path inside the archive. The hash keeps paths whose
 * readable parts collide apart; a restore reads the slug from the manifest.
 */
export function slugifyPath(target: string): string {
  const hash = createHash('sha256').update(path.resolve(target)).digest('hex').slice(0, 8)
  return `${legacySlug(target).slice(-71)}-${hash}`
}

/** The hashless slug archives were written with before; only a manifest without a slug falls back to it. */
export function legacySlug(target: string): string {
  const cleaned = target.replace(/[^A-Z0-9]+/gi, '-').replace(/^-+|-+$/g, '')
  return cleaned.length > 0 ? cleaned.slice(-80) : 'path'
}
