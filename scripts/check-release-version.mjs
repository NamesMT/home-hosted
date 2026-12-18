#!/usr/bin/env node
/** Validates the version a release workflow was dispatched with. */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const root = fileURLToPath(new URL('..', import.meta.url))
const requested = process.argv[2] ?? ''
const { version: current } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

if (semver.valid(requested) !== requested) {
  console.error(`[release] "${requested}" is not a version — expected 1.2.3 or 1.2.3-rc.1`)
  process.exit(1)
}

if (!semver.gt(requested, current)) {
  console.error(`[release] "${requested}" is not greater than the current ${current}`)
  process.exit(1)
}

/**
 * The subjects of the breaking commits (`!` or `BREAKING CHANGE`) since the last tag. Below 1.0 the
 * minor is the breaking channel, so a patch must carry none.
 */
function breakingCommits() {
  let range = 'HEAD'
  try {
    const lastTag = execFileSync('git', ['describe', '--tags', '--abbrev=0'], { cwd: root, encoding: 'utf8' }).trim()
    if (lastTag.length > 0)
      range = `${lastTag}..HEAD`
  }
  catch {
    // No tag yet: every commit counts as pending.
  }

  let log = ''
  try {
    log = execFileSync('git', ['log', range, '--format=%s%x00%b%x01'], { cwd: root, encoding: 'utf8' })
  }
  catch {
    return []
  }

  const subjects = []
  for (const entry of log.split('\x01')) {
    const [subject = '', body = ''] = entry.split('\x00')
    if (subject.trim().length === 0)
      continue
    if (/^[a-z]+(?:\([^)]*\))?!:/.test(subject) || /^BREAKING[ -]CHANGE:/m.test(body))
      subjects.push(subject.trim())
  }
  return subjects
}

const [requestedMajor, requestedMinor] = requested.split('-')[0].split('.').map(Number)
const [currentMajor, currentMinor] = current.split('-')[0].split('.').map(Number)
const breaking = breakingCommits()
const isPatch = requestedMajor === currentMajor && requestedMinor === currentMinor

// A breaking patch must be asked for by name (`HHOSTED_ALLOW_BREAKING_PATCH=1`), and is printed either way.
if (isPatch && breaking.length > 0) {
  const allowed = process.env.HHOSTED_ALLOW_BREAKING_PATCH === '1'
  const log = allowed ? console.warn : console.error
  log(`[release] "${requested}" is a patch, but ${breaking.length} breaking commit(s) are pending:`)
  for (const subject of breaking)
    log(`[release]   ${subject}`)
  if (!allowed) {
    log('[release] below 1.0 the minor is the breaking channel — dispatch a 0.Y.0 release instead')
    log('[release] to ship it as a patch anyway, set HHOSTED_ALLOW_BREAKING_PATCH=1')
    process.exit(1)
  }
  log('[release] HHOSTED_ALLOW_BREAKING_PATCH=1 — publishing a breaking change as a patch, deliberately')
}

if (!isPatch && requestedMajor === 0 && breaking.length === 0) {
  console.warn(`[release] "${requested}" is a minor with no breaking commit pending; below 1.0 that channel means "read the release notes" — a patch may be what you meant`)
}

console.log(`[release] ${current} -> ${requested}`)
