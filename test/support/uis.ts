import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

/**
 * Every UI in this repository, discovered rather than listed, so a new UI is guarded too.
 * Same predicate as `scripts/build-uis.mjs`: a directory under `uis/` holding a `vite.config.ts`.
 */
export function uiNames(): string[] {
  const root = path.join(process.cwd(), 'uis')
  const names = fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'vite.config.ts')))
    .map(entry => entry.name)
    .sort()
  if (names.length === 0)
    throw new Error(`no UIs found under ${root} — a guard over "every UI" would pass for free`)
  return names
}

export function uiSrcDir(name: string): string {
  return path.join(process.cwd(), 'uis', name, 'src')
}

export function uiTemplates(): Array<{ ui: string, file: string, body: string }> {
  const out: Array<{ ui: string, file: string, body: string }> = []
  for (const ui of uiNames()) {
    const src = uiSrcDir(ui)
    for (const entry of fs.readdirSync(src, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.vue'))
        continue
      const full = path.join(entry.parentPath, entry.name)
      out.push({
        ui,
        file: path.relative(process.cwd(), full).replaceAll('\\', '/'),
        body: fs.readFileSync(full, 'utf8'),
      })
    }
  }
  return out.sort((left, right) => left.file.localeCompare(right.file))
}

/** The barrel plus every module under `src/shared/contracts/`, so a split widens the scan. */
export function contractsSource(root: string): string {
  const dir = path.join(root, 'src', 'shared')
  const files = [path.join(dir, 'contracts.ts')]
  const sub = path.join(dir, 'contracts')
  if (fs.existsSync(sub)) {
    for (const entry of fs.readdirSync(sub)) {
      if (entry.endsWith('.ts'))
        files.push(path.join(sub, entry))
    }
  }
  return files.map(file => fs.readFileSync(file, 'utf8')).join('\n')
}
