import { describe, expect, it } from 'vitest'
import { agentSkill, frontmatterOf, skillVersionOf } from '#src/helpers/agent-skill'

/**
 * The frontmatter is the contract with every client that reads skills. A parse failure is silent:
 * the client skips the skill and nothing in the panel ever notices, so it is asserted here.
 */
describe('agentSkill', () => {
  const skill = agentSkill('1.2.3')
  const frontmatter = frontmatterOf(skill.content)

  it('opens with frontmatter carrying the required fields', () => {
    expect(frontmatter).not.toBeNull()
    expect(frontmatter).toContain('name: home-hosted')
    expect(frontmatter).toContain('description: ')
  })

  it('quotes the description, so its colons cannot break a strict YAML reader', () => {
    // Unblocking values with `: ` is the documented cross-client breakage; quoting is the fix.
    const line = frontmatter!.split('\n').find(entry => entry.startsWith('description: '))!
    expect(line.trimStart().slice('description: '.length)).toMatch(/^".*"$/)
    expect(line).toContain('when asked to')
  })

  it('keeps the description under the specification ceiling', () => {
    const line = frontmatter!.split('\n').find(entry => entry.startsWith('description: '))!
    const value = JSON.parse(line.trimStart().slice('description: '.length)) as string
    expect(value.length).toBeGreaterThan(50)
    expect(value.length).toBeLessThanOrEqual(1024)
  })

  it('names the folder and the frontmatter name identically, lowercase and hyphenated', () => {
    expect(skill.name).toBe('home-hosted')
    // The specification's four name constraints, all of them: charset, no edge hyphen, no `--`,
    // and match the parent directory — which `skillDir()` builds from this same constant.
    expect(skill.name).toMatch(/^[a-z0-9](?:[a-z0-9]|-(?!-))*[a-z0-9]$/)
    expect(skill.name).not.toContain('--')
    expect(skill.name.length).toBeLessThanOrEqual(64)
    expect(frontmatter).toContain(`name: ${skill.name}`)
  })

  it('records the release, so a later one can tell it is stale', () => {
    expect(skill.version).toBe('1.2.3')
    expect(skillVersionOf(skill.content)).toBe('1.2.3')
    expect(frontmatter).toContain('version: "1.2.3"')
  })

  it('carries a body the agent can act on, mentioning the discovery commands', () => {
    const body = skill.content.slice(skill.content.indexOf('\n---', 3) + 4)
    expect(body.length).toBeGreaterThan(200)
    for (const needle of ['hh status', 'hh ls', 'hh start', 'hh free-port', 'secret set'])
      expect(body, needle).toContain(needle)
  })

  it('generates one document: no trailing blank lines drift between runs', () => {
    expect(skill.content.endsWith('\n')).toBe(true)
    expect(skill.content.endsWith('\n\n')).toBe(false)
    expect(agentSkill('1.2.3').content).toBe(skill.content)
  })
})

describe('skillVersionOf', () => {
  it('reads a version written by this package', () => {
    expect(skillVersionOf(agentSkill('0.20.2').content)).toBe('0.20.2')
  })

  it('tolerates the shapes a hand edit leaves behind', () => {
    for (const body of [
      '---\nname: x\nmetadata:\n  version: 9.9.9\n---\n',
      '---\nname: x\nmetadata:\n  version: "9.9.9"\n---\n',
      '---\nname: x\nmetadata:\n  version: \'9.9.9\'\n---\n',
      '\uFEFF---\r\nname: x\r\nmetadata:\r\n  version: 9.9.9\r\n---\r\n',
    ])
      expect(skillVersionOf(body), JSON.stringify(body)).toBe('9.9.9')
  })

  it('returns null rather than guessing when there is no version or no frontmatter', () => {
    for (const body of ['', '# just markdown\n', '---\nname: x\n---\n', '---\nname: x\n'])
      expect(skillVersionOf(body), JSON.stringify(body)).toBeNull()
  })

  it('does not read a version out of the body', () => {
    // A body line that looks like the field must not be mistaken for it.
    expect(skillVersionOf('---\nname: x\n---\nmetadata:\n  version: 1.0.0\n')).toBeNull()
  })

  it('reads the version at any indentation a hand edit leaves behind', () => {
    // A reformatted frontmatter must not read as "no version", or `up` rewrites the skill every run.
    for (const indent of ['  ', '    ', '\t']) {
      const body = `---\nname: x\nmetadata:\n${indent}version: 1.2.3\n---\n`
      expect(skillVersionOf(body), JSON.stringify(indent)).toBe('1.2.3')
    }
  })

  it('still ignores a top-level version, which is not the metadata field', () => {
    expect(skillVersionOf('---\nname: x\nversion: 1.2.3\n---\n')).toBeNull()
  })

  it('returns null for an empty or quote-only value', () => {
    for (const body of ['---\nname: x\nmetadata:\n  version:\n---\n', '---\nname: x\nmetadata:\n  version: \n---\n', '---\nname: x\nmetadata:\n  version: ""\n---\n'])
      expect(skillVersionOf(body), JSON.stringify(body)).toBeNull()
  })

  it('unwraps a quoted value and keeps a single-unquoted one whole', () => {
    expect(skillVersionOf('---\nname: x\nmetadata:\n  version: "1.0.0"\n---\n')).toBe('1.0.0')
    expect(skillVersionOf('---\nname: x\nmetadata:\n  version: "1.0.0\n---\n')).toBe('1.0.0')
  })

  it('stays linear on a hostile frontmatter, rather than backtracking', () => {
    // This file is read off disk and the panel does not write all of it. A regex with overlapping
    // quantifiers turns a long run of spaces into seconds of CPU; the scan must not.
    const hostile = `---\nname: x\nmetadata:\n  version:${' '.repeat(50_000)}"unterminated\n---\n`
    const started = performance.now()
    expect(skillVersionOf(hostile)).toBe('unterminated')
    expect(performance.now() - started).toBeLessThan(250)
  })
})

describe('frontmatterOf', () => {
  it('returns exactly the block between the markers', () => {
    expect(frontmatterOf('---\nname: x\n---\nbody')).toBe('name: x')
  })

  it('rejects an unterminated or absent block', () => {
    expect(frontmatterOf('---\nname: x\n')).toBeNull()
    expect(frontmatterOf('name: x\n')).toBeNull()
  })
})
