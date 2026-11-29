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

const version = (process.argv[2] ?? '').trim().replace(/^v/, '')
// Validated, so the version is safe to build a RegExp from below.
if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Z.-]+)?$/i.test(version)) {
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

/**
 * Every `.agentDocs/UPGRADING.md` section at or below `version`, oldest first, compared numerically.
 * All of them, not just the matching one: a release may ship sections written for several versions.
 */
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

  const triples = text => text.split('.').slice(0, 3).map(part => Number.parseInt(part, 10))
  const target = triples(version)
  const earlier = headings.filter((heading) => {
    const candidate = triples(heading.version)
    for (let index = 0; index < 3; index += 1) {
      if (candidate[index] !== target[index])
        return candidate[index] < target[index]
    }
    // Equal triples: the version being released, whose own section belongs in the body.
    return true
  })

  return earlier
    .map((heading) => {
      const next = headings.find(other => other.index > heading.index)
      const body = source.slice(heading.index + 1, next === undefined ? source.length : next.index).join('\n').trim()
      return { version: heading.version, body }
    })
    .filter(entry => entry.body.length > 0)
    .sort((left, right) => {
      const a = triples(left.version)
      const b = triples(right.version)
      for (let index = 0; index < 3; index += 1) {
        if (a[index] !== b[index])
          return a[index] - b[index]
      }
      return 0
    })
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
