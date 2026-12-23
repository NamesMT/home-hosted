import type { UpdateView } from '#src/shared/contracts'
import fs from 'node:fs'
import { readStateFile } from '#src/helpers/config-text'
import { globalSettingsPath, updateCheckPath } from '#src/helpers/paths'
import { compareTags } from '#src/providers/ui-release'
import { isRecord } from '#src/shared/shape'

/**
 * What the update check knows and what it may say. Everything here comes from the registry, or from a
 * file holding what it said, so it is treated as untrusted: a strict version, and plain text with a
 * length limit. No ArkType: `status` reads the cached answer and must not load it.
 */

export interface UpgradeNote {
  /** The release that needs the action. */
  version: string
  text: string
}

/** The last answer, as `.hh/update-check.json` keeps it. */
export interface UpdateRecord {
  /** When the registry may be asked again. */
  nextAt: number
  /** The last successful answer; a failure after it keeps the answer. */
  checkedAt: number | null
  latest: string | null
  notes: UpgradeNote[]
  error: string | null
}

/** `scripts/upgrade-notes.mjs` refuses to release a longer note. */
export const MAX_NOTE_LENGTH = 300
/** Notes shown at once; the rest are counted, and the release notes carry them all. */
export const MAX_NOTES_SHOWN = 40

const RELEASE = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/
const VERSION = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})(?:-[0-9A-Z.-]{1,64})?$/i

/** `x.y.z` exactly: no prerelease, build, range or `v`. */
export function isReleaseVersion(value: unknown): value is string {
  return typeof value === 'string' && RELEASE.test(value)
}

export function isVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION.test(value)
}

/** Only a stable release above the running one; never a prerelease or a downgrade. */
export function isUpdate(candidate: string | null, running: string): boolean {
  return isReleaseVersion(candidate) && isVersion(running) && compareTags(candidate, running) > 0
}

/** One line of plain text: no control or bidirectional characters, so a terminal and a page show it as is. */
function plainText(value: string): string {
  const line = value.replace(/\s+/g, ' ').replace(/\p{Cc}|\p{Cf}/gu, '').trim()
  const characters = [...line]
  return characters.length > MAX_NOTE_LENGTH ? `${characters.slice(0, MAX_NOTE_LENGTH).join('')}…` : line
}

/** `package.json#upgradeNotes`, `{ "<version>": ["…"] }`, oldest first. Anything of another shape is dropped. */
export function parseUpgradeNotes(raw: unknown): UpgradeNote[] {
  if (!isRecord(raw))
    return []
  return Object.entries(raw)
    .filter((entry): entry is [string, unknown[]] => isVersion(entry[0]) && Array.isArray(entry[1]))
    .sort(([a], [b]) => compareTags(a, b))
    .flatMap(([version, texts]) => texts
      .filter(text => typeof text === 'string')
      .map(text => ({ version, text: plainText(text) }))
      .filter(note => note.text.length > 0))
}

function timestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** The cached answer, or `null` when there is none this release can use. */
export function readUpdateRecord(file: string): UpdateRecord | null {
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  catch {
    return null
  }
  const nextAt = isRecord(raw) ? timestamp(raw.nextAt) : null
  if (!isRecord(raw) || nextAt === null)
    return null
  return {
    nextAt,
    checkedAt: timestamp(raw.checkedAt),
    latest: isReleaseVersion(raw.latest) ? raw.latest : null,
    notes: (Array.isArray(raw.notes) ? raw.notes : []).flatMap(note => isRecord(note) && typeof note.version === 'string' ? parseUpgradeNotes({ [note.version]: [note.text] }) : []),
    error: typeof raw.error === 'string' ? plainText(raw.error) : null,
  }
}

export function updateView(record: UpdateRecord | null, running: string): UpdateView {
  const latest = record?.latest ?? null
  const available = isUpdate(latest, running)
  const notes = !available || latest === null
    ? []
    : record!.notes.filter(note => compareTags(note.version, running) > 0 && compareTags(note.version, latest) <= 0)
  return {
    available,
    latest,
    // Built here from the checked version, never taken from the answer.
    releaseUrl: available ? `https://github.com/NamesMT/home-hosted/releases/tag/v${latest}` : null,
    checkedAt: record?.checkedAt ?? null,
    error: record?.error ?? null,
    notes: notes.slice(0, MAX_NOTES_SHOWN),
    notesOmitted: Math.max(0, notes.length - MAX_NOTES_SHOWN),
  }
}

/** What the panel last learned, from disk and without a request; `null` while the check is off. */
export function cachedUpdate(running: string): UpdateView | null {
  try {
    const settings: unknown = JSON.parse(readStateFile(globalSettingsPath))
    if (!isRecord(settings) || !isRecord(settings.control) || settings.control.updateCheck !== true)
      return null
  }
  catch {
    return null
  }
  return updateView(readUpdateRecord(updateCheckPath), running)
}
