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

/**
 * Before a release, the MCP registry metadata must describe the package as it is now: a stale
 * `server.json` would be published under the previous release's name or entry point. Checked before
 * the bump, against the current `package.json`, and never repaired here — see `--sync-mcp`.
 */
function checkMcpMetadata() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const serverPath = path.join(root, 'server.json')
  if (!fs.existsSync(serverPath)) {
    console.error('[release] server.json is missing — the MCP registry entry ships with the package')
    process.exit(1)
  }
  let server
  try {
    server = JSON.parse(fs.readFileSync(serverPath, 'utf8'))
  }
  catch (error) {
    console.error(`[release] server.json is not JSON: ${error.message}`)
    process.exit(1)
  }
  const problems = []
  if (typeof pkg.mcpName !== 'string' || pkg.mcpName.length === 0)
    problems.push('package.json has no mcpName')
  else if (pkg.mcpName !== server.name)
    problems.push(`package.json#mcpName (${pkg.mcpName}) does not match server.json#name (${server.name})`)
  if (server.version !== pkg.version)
    problems.push(`server.json#version (${server.version}) is not package.json#version (${pkg.version})`)
  const entries = Array.isArray(server.packages) ? server.packages : []
  if (entries.length !== 1)
    problems.push(`server.json needs exactly one package, found ${entries.length}`)
  const [entry] = entries
  if (entry !== undefined) {
    if (entry.registryType !== 'npm')
      problems.push(`the package is published on npm, not ${entry.registryType}`)
    if (entry.identifier !== pkg.name)
      problems.push(`server.json#packages[0].identifier (${entry.identifier}) is not the package name (${pkg.name})`)
    if (entry.version !== pkg.version)
      problems.push(`server.json#packages[0].version (${entry.version}) is not package.json#version (${pkg.version})`)
    if (entry.transport?.type !== 'stdio')
      problems.push('the package speaks MCP over stdio (the CLI starts it as a subprocess)')
    const positional = (entry.packageArguments ?? []).filter(argument => argument.type === 'positional').map(argument => argument.value)
    if (positional[0] !== 'mcp')
      problems.push('the package argument must be the `mcp` command, which is what starts the server')
  }
  if (problems.length > 0) {
    console.error('[release] server.json and package.json disagree:')
    for (const problem of problems)
      console.error(`[release]   ${problem}`)
    console.error('[release] run `node scripts/check-release-version.mjs --sync-mcp` after bumping, or fix server.json by hand')
    process.exit(1)
  }
}

/**
 * `--sync-mcp`: after changelogen bumps `package.json`, copy that version into `server.json` so the two
 * can only agree. Writes nothing else, and refuses when the identities disagree — a sync must never
 * paper over a wrong name or entry point.
 */
function syncMcpVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const serverPath = path.join(root, 'server.json')
  const server = JSON.parse(fs.readFileSync(serverPath, 'utf8'))
  if (pkg.mcpName !== server.name) {
    console.error(`[release] refusing to sync: package.json#mcpName (${pkg.mcpName}) is not server.json#name (${server.name})`)
    process.exit(1)
  }
  if (!Array.isArray(server.packages) || server.packages.length !== 1 || server.packages[0].identifier !== pkg.name) {
    console.error('[release] refusing to sync: server.json must describe this package, alone')
    process.exit(1)
  }
  server.version = pkg.version
  server.packages[0].version = pkg.version
  fs.writeFileSync(serverPath, `${JSON.stringify(server, null, 2)}\n`)
  console.log(`[release] server.json -> ${pkg.version}`)
}

if (requested === '--sync-mcp') {
  syncMcpVersion()
  process.exit(0)
}

const { version: current } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

checkMcpMetadata()

/**
 * After the bump, the version the workflow was dispatched with is now in `package.json`. It must equal
 * the requested one, so a metadata sync cannot quietly make a stale `package.json` look released.
 */
function expectReleasedVersion(dispatched) {
  const { version: released } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  if (released !== dispatched) {
    console.error(`[release] package.json says ${released} after the bump, but ${dispatched} was dispatched`)
    process.exit(1)
  }
  checkMcpMetadata()
  console.log(`[release] ${released} is consistent across package.json and server.json`)
}

// `--verify-mcp <version>`: the bump landed, and it is the version the workflow was dispatched with.
if (requested === '--verify-mcp') {
  expectReleasedVersion(process.argv[3] ?? '')
  process.exit(0)
}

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
