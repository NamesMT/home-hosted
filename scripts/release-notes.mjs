#!/usr/bin/env node
/**
 * Prints the GitHub release body for one version: every `.agentDocs/UPGRADING.md` section up to it,
 * then the version's CHANGELOG.md section (written earlier by changelogen).
 *
 *   node scripts/release-notes.mjs <version>
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const version = (process.argv[2] ?? '').trim().replace(/^v/, '')
if (semver.valid(version) !== version) {
  console.error(`usage: release-notes.mjs <version>   (e.g. 0.7.18 or 0.7.18-rc.1)`)
  process.exit(1)
}

const file = path.join(fileURLToPath(new URL('..', import.meta.url)), 'CHANGELOG.md')
// Any line ending: with CR-only the anchored `^##` would never match.
const lines = fs.readFileSync(file, 'utf8').split(/\r\n|\r|\n/)
const heading = new RegExp(`^##\\s+v?${version.replace(/\./g, '\\.')}\\s*$`)
const nextHeading = /^##\s/
const start = lines.findIndex(line => heading.test(line))

if (start === -1) {
  console.error(
    `[release] no "## v${version}" section in CHANGELOG.md — the body cannot be built.\n`
    + `This script runs after changelogen in the release workflow, so an absent section means the`
    + ` changelog step did not write one for ${version}: check that its --release succeeded and that`
    + ` the tag it wrote is the version being published.`,
  )
  process.exit(1)
}

let end = lines.findIndex((line, index) => index > start && nextHeading.test(line))
if (end === -1)
  end = lines.length

const changelog = lines.slice(start + 1, end).join('\n').trim()

if (!changelog) {
  console.error(`[release] empty CHANGELOG.md section for ${version}`)
  process.exit(1)
}

function migrationsTo(version) {
  const upgrading = path.join(fileURLToPath(new URL('..', import.meta.url)), '.agentDocs', 'UPGRADING.md')
  if (!fs.existsSync(upgrading))
    return []
  const source = fs.readFileSync(upgrading, 'utf8').split(/\r\n|\r|\n/)
  const headings = source
    .map((line, index) => ({ line, index }))
    .map(({ line, index }) => ({ matched: /^##\s+v?(\d+(?:\.\d+){2}(?:-[0-9A-Za-z.-]+)?)\s*$/.exec(line), index }))
    .filter(entry => entry.matched !== null)
    .map(entry => ({ index: entry.index, version: entry.matched[1] }))

  return headings
    .map((heading, index) => ({
      version: heading.version,
      body: source.slice(heading.index + 1, headings[index + 1]?.index).join('\n').trim(),
    }))
    .filter(entry => entry.body && semver.valid(entry.version) && semver.lte(entry.version, version))
    .sort((left, right) => semver.compare(left.version, right.version))
}

const migrations = migrationsTo(version)
// Several sections get a sub-heading each, so a reader can tell which release each belongs to.
const migration = migrations.length === 0
  ? null
  : migrations
      .map(entry => (migrations.length === 1 ? entry.body : `### ${entry.version}\n\n${entry.body}`))
      .join('\n\n')

process.stdout.write(migration === null
  ? `${changelog}\n`
  : `## Upgrading\n\n${migration}\n\n---\n\n${changelog}\n`)
