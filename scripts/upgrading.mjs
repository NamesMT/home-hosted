/** Reads `.agentDocs/UPGRADING.md`, for the release body and for `package.json#upgradeNotes`. */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

/** Every `## <version>` section with a body, up to and including `version`, oldest first. */
export function upgradingSections(version) {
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
