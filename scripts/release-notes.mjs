#!/usr/bin/env node
/**
 * Prints the GitHub release body for one version: the `.agentDocs/UPGRADING.md` sections of its
 * breaking line up to it (0.25.3 starts at 0.25.0), then the version's CHANGELOG.md section (written earlier by changelogen).
 *
 *   node scripts/release-notes.mjs <version>
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { upgradingSections } from './upgrading.mjs'

const OLDER = 'Coming from an older release? See [every upgrade note](https://github.com/NamesMT/home-hosted/blob/main/.agentDocs/UPGRADING.md).'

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

/** Below 1.0 a minor may break; from 1.0 only a major. */
const breakingLine = value => semver.major(value) === 0 ? `0.${semver.minor(value)}` : `${semver.major(value)}`

const migrations = upgradingSections(version).filter(entry => breakingLine(entry.version) === breakingLine(version))
// Named, unless the only one is this release's own.
const migration = migrations.length === 0
  ? null
  : migrations
      .map(entry => (migrations.length === 1 && entry.version === version ? entry.body : `### ${entry.version}\n\n${entry.body}`))
      .join('\n\n')

process.stdout.write(migration === null
  ? `${changelog}\n`
  : `## Upgrading\n\n${migration}\n\n${OLDER}\n\n---\n\n${changelog}\n`)
