import { t } from '@/i18n'

/**
 * Text the panel formatted itself, rendered in the reader's language: the panel sends a catalog key
 * beside the English. The English is the fallback, because an older panel sends only the text.
 */
export interface PanelText {
  label: string
  labelKey?: string
  labelParams?: Record<string, string>
}

export interface PanelNote {
  note: string | null
  noteKey?: string
  noteParams?: Record<string, string>
}

/** The panel's text, in the reader's language when it named the string, else as it wrote it. */
export function panelText(source: PanelText): string {
  if (source.labelKey === undefined)
    return source.label
  return t(source.labelKey, source.labelParams, source.label)
}

/** The same for a note: `null` stays `null`, so "no note" never becomes an empty line. */
export function panelNote(source: PanelNote): string | null {
  if (source.note === null)
    return null
  if (source.noteKey === undefined)
    return source.note
  return t(source.noteKey, source.noteParams, source.note)
}

/** The badge word for an archive root's kind. An unknown kind reads as itself. */
const KIND_KEY: Record<string, string> = {
  settings: 'settings.backups.kindSettings',
  servers: 'settings.backups.kindServers',
  jobs: 'settings.backups.kindJobs',
  secrets: 'settings.backups.kindSecrets',
  tls: 'settings.backups.kindTls',
  data: 'settings.backups.kindData',
  workspace: 'settings.backups.kindWorkspace',
}

export function kindLabel(kind: string): string {
  const key = KIND_KEY[kind]
  return key === undefined ? kind : t(key)
}

/**
 * The *extra* line under a capture item, or `null` when there is nothing to add. The row's badge
 * already says included/skipped, so this carries only where an item came from, why it is not
 * captured, or that generated directories are skipped.
 */
export function captureItemDetail(item: PanelNote & { included: boolean, origin?: string, ignoreGenerated?: boolean }): string | null {
  if (item.included) {
    const detail = item.origin !== undefined
      ? t('settings.backups.fromOrigin', { origin: item.origin })
      : panelNote(item)
    if (!item.ignoreGenerated)
      return detail
    const generated = t('settings.backups.generatedSkipped')
    return detail === null ? generated : `${detail} · ${generated}`
  }
  return panelNote(item) ?? t('settings.backups.notCaptured')
}
