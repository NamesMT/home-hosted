import type { Finding } from '#src/cli/doctor/finding'
import fs from 'node:fs'
import process from 'node:process'
import { passed, problem, warning } from '#src/cli/doctor/finding'
import { invocation } from '#src/cli/io'
import { shellQuote } from '#src/helpers/shell'

export interface PathMode {
  path: string
  mode: number
}

export interface StateFolderFacts {
  dir: string
  exists: boolean
  isDirectory: boolean
  writable: boolean
  mode: number
  /** The secret files that exist. */
  secrets: PathMode[]
  platform: NodeJS.Platform
}

export function readStateFolder(dir: string, secretFiles: readonly string[], platform: NodeJS.Platform = process.platform): StateFolderFacts {
  const stat = (file: string): fs.Stats | null => fs.statSync(file, { throwIfNoEntry: false }) ?? null
  const folder = stat(dir)
  let writable = false
  try {
    fs.accessSync(dir, fs.constants.W_OK)
    writable = true
  }
  catch {
  }
  return {
    dir,
    exists: folder !== null,
    isDirectory: folder?.isDirectory() === true,
    writable,
    mode: (folder?.mode ?? 0) & 0o777,
    secrets: secretFiles.flatMap((file) => {
      const found = stat(file)
      return found === null ? [] : [{ path: file, mode: found.mode & 0o777 }]
    }),
    platform,
  }
}

export function stateFolderFindings(facts: StateFolderFacts): Finding[] {
  if (!facts.exists) {
    return [warning('state.folder', 'nothing is set up in this home', {
      detail: `there is no ${facts.dir}`,
      fix: `\`${invocation()} up\` creates it; if the panel uses another home, pass --home <dir>`,
    })]
  }
  if (!facts.isDirectory)
    return [problem('state.folder', 'the state folder is not a folder', { detail: facts.dir, fix: `move ${facts.dir} out of the way` })]

  const findings: Finding[] = [facts.writable
    ? passed('state.folder', 'the state folder exists and is writable')
    : problem('state.folder', 'the state folder is not writable by this user', {
        detail: facts.dir,
        fix: facts.platform === 'win32'
          ? `give your account write access to ${facts.dir}`
          : `sudo chown -R "$(id -un)" ${shellQuote(facts.dir)}`,
      })]

  // Windows has no owner-only mode bits to read.
  if (facts.platform === 'win32')
    return findings

  const open = (mode: number): boolean => (mode & 0o077) !== 0
  const octal = (mode: number): string => mode.toString(8).padStart(3, '0')
  if (open(facts.mode))
    findings.push(warning('state.permissions', 'other users can open the state folder', { detail: `${facts.dir} is ${octal(facts.mode)}`, fix: `chmod 700 ${shellQuote(facts.dir)}` }))
  for (const file of facts.secrets.filter(entry => open(entry.mode)))
    findings.push(problem('state.permissions', 'other users can read or change a secret file', { detail: `${file.path} is ${octal(file.mode)}`, fix: `chmod 600 ${shellQuote(file.path)}` }))
  if (findings.every(entry => entry.id !== 'state.permissions'))
    findings.push(passed('state.permissions', 'the state folder and secret files are owner-only'))
  return findings
}
