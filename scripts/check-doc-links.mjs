/**
 * Check that every relative link and `#anchor` in the docs resolves. Run by `quickcheck`.
 *
 * Shipped docs (derived from `package.json#files`) must also link only to files that ship: a link that
 * resolves in the working tree can still 404 for an npm user. Repo-only docs (`AGENTS.md`,
 * `.agentDocs/`) are checked but never published.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

/** The docs the package ships: every `files` entry naming a `.md`, plus the markdown in a named directory. */
function shippedDocs() {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
  const docs = []
  for (const entry of pkg.files ?? []) {
    if (!entry.endsWith('.md') && !entry.startsWith('docs/'))
      continue
    if (fs.existsSync(entry) && fs.statSync(entry).isFile()) {
      if (entry.endsWith('.md'))
        docs.push(entry)
      continue
    }
    // A directory in `files` ships everything under it, so name its markdown.
    if (fs.existsSync(entry) && fs.statSync(entry).isDirectory()) {
      for (const found of fs.readdirSync(entry, { recursive: true })) {
        const relative = path.posix.join(entry, String(found))
        if (relative.endsWith('.md') && fs.existsSync(relative))
          docs.push(relative)
      }
    }
  }
  return docs
}

const SHIPPED = shippedDocs()

/** Repo-only docs, discovered rather than listed so a new `.agentDocs/*.md` is checked too. */
function inRepoDocs() {
  const docs = ['AGENTS.md']
  const agentDocs = '.agentDocs'
  if (fs.existsSync(agentDocs)) {
    for (const found of fs.readdirSync(agentDocs, { recursive: true })) {
      const relative = path.posix.join(agentDocs, String(found))
      if (relative.endsWith('.md') && fs.statSync(relative).isFile())
        docs.push(relative)
    }
  }
  return docs.filter(file => fs.existsSync(file))
}

const IN_REPO = inRepoDocs()

/** A heading as GitHub slugs it. Not trimmed: an emoji heading keeps a leading hyphen (`## 🛠 CLI` → `#-cli`). */
const anchorOf = heading => heading.toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-')

const headingsIn = text => [...text.matchAll(/^#{1,6} (.+)$/gm)].map(match => anchorOf(match[1]))

const problems = []

for (const file of [...SHIPPED, ...IN_REPO]) {
  if (!fs.existsSync(file)) {
    problems.push(`missing file: ${file}`)
    continue
  }
  const text = fs.readFileSync(file, 'utf8')
  const ownHeadings = headingsIn(text)
  const dir = path.dirname(file)

  for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1]
    if (/^(?:https?:|mailto:)/.test(target))
      continue

    const [relative, anchor] = target.split('#')

    if (relative === '') {
      if (anchor !== undefined && !ownHeadings.includes(anchor))
        problems.push(`${file} -> #${anchor}`)
      continue
    }

    const resolved = path.posix.normalize(path.join(dir, relative).split(path.sep).join('/'))
    if (!fs.existsSync(resolved)) {
      problems.push(`${file} -> ${relative}`)
      continue
    }
    // A link out of a shipped doc must land on something the package ships.
    if (SHIPPED.includes(file) && !IN_REPO.includes(resolved) && !resolved.startsWith('.agentDocs/')) {
      const entries = JSON.parse(fs.readFileSync('package.json', 'utf8')).files ?? []
      // A `files` entry either names the file itself or a directory that ships its contents.
      const shipped = entries.some(entry => entry === resolved
        || (fs.existsSync(entry) && fs.statSync(entry).isDirectory() && resolved.startsWith(`${entry}/`)))
      // Allowed though unshipped: `docs/media/` (GitHub-rendered images, too large for the tarball) and
      // a directory (prose pointing at where something lives in the repo).
      const githubOnly = resolved.startsWith('docs/media/')
      const isDirectory = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()
      if (!shipped && !githubOnly && !isDirectory)
        problems.push(`${file} -> ${relative} (not in the package)`)
    }
    if (anchor !== undefined && !headingsIn(fs.readFileSync(resolved, 'utf8')).includes(anchor))
      problems.push(`${file} -> ${relative}#${anchor}`)
  }

  // Raw `<img src>` too: the README's logo is one.
  for (const match of text.matchAll(/<img\s[^>]*src="([^"]+)"/g)) {
    const target = match[1]
    if (/^(?:https?:|data:)/.test(target))
      continue
    if (!fs.existsSync(path.join(dir, target)))
      problems.push(`${file} -> ${target} (img)`)
  }
}

if (problems.length > 0) {
  for (const problem of problems)
    console.error(`broken link: ${problem}`)
  process.exit(1)
}

console.log(`all relative links resolve in ${SHIPPED.length} shipped and ${IN_REPO.length} in-repo docs`)
