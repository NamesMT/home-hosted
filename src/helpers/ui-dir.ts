import fs from 'node:fs'
import path from 'node:path'
import { readStateFile } from '#src/helpers/config-text'

/** Where an installed UI lives — free of the schema module, so `status` does not compile every contract. */
export function uiDirectory(dataRoot: string): string {
  return path.join(dataRoot, '.ui')
}

export function customUiInstalled(dataRoot: string): boolean {
  return fs.existsSync(path.join(uiDirectory(dataRoot), 'index.html'))
}

export function uiIdentity(dataRoot: string): { name: string | null, version: string | null } {
  try {
    const raw = JSON.parse(readStateFile(path.join(uiDirectory(dataRoot), 'ui.json'))) as Record<string, unknown>
    return {
      name: typeof raw.name === 'string' ? raw.name : null,
      version: typeof raw.version === 'string' ? raw.version : null,
    }
  }
  catch {
    return { name: null, version: null }
  }
}
