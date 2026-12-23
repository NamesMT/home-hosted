import { describe, expect, it } from 'vitest'
import { supervisorSources } from '../helpers/supervisor-source'

/** A unit test cannot see the next path that assigns the field directly, so this scans the supervisor sources. */
describe('the supervisor writes health through one helper', () => {
  const source = supervisorSources()
  // Split on either ending: a CRLF checkout would otherwise find no method body.
  const lines = source.split(/\r?\n/)

  /** A line range, not line text: two methods can hold byte-identical lines, so text matching misattributes them. */
  function methodRange(name: string): { start: number, end: number } {
    // The brace, because a call inside a top-level function has a method's indent.
    const member = new RegExp(`^ {2}(?:private |async )*${name}\\(.*\\{$`)
    const fn = new RegExp(`^(?:export )?(?:async )?function ${name}\\(`)
    const start = lines.findIndex(line => member.test(line) || fn.test(line))
    expect(start, `${name} must exist for this scan to guard anything`).toBeGreaterThan(-1)
    const close = lines[start]!.startsWith('  ') ? '  }' : '}'
    const end = lines.findIndex((line, index) => index > start && line === close)
    expect(end, `${name} must have a body`).toBeGreaterThan(start)
    return { start, end }
  }

  function methodBody(name: string): string[] {
    const { start, end } = methodRange(name)
    return lines.slice(start, end + 1)
  }

  it('assigns entry.health nowhere but inside setHealth', () => {
    const writes = [...source.matchAll(/entry\.health = /g)].length
    expect(writes, 'exactly one assignment, in `setHealth`').toBe(1)
    expect(methodBody('setHealth').join('\n'), 'and it is the helper’s own line').toMatch(/^\s+entry\.health = health$/m)
  })

  it('clears the streak only in setHealth, and starts one only in the probe', () => {
    // Legitimate streak starts: the probe, and the readiness timeout that gave up waiting.
    const allowed = new Set(['setHealth', 'endHealthStreak', 'enterUnhealthy', 'probeEntry', 'probeEntryHealth', 'awaitReadiness'])
    const methods = ['setHealth', 'endHealthStreak', 'resetHealth', 'enterUnhealthy', 'probeEntry', 'probeEntryHealth', 'awaitReadiness', 'createEntry']
    const offenders: string[] = []
    for (const [index, line] of lines.entries()) {
      if (!/entry\.(?:unhealthySince|healthFailures) = /.test(line))
        continue
      const owner = methods.find(name => methodBody(name).includes(line))
      if (owner === undefined || !allowed.has(owner))
        offenders.push(`line ${index + 1} (${owner ?? 'unknown method'}): ${line.trim()}`)
    }
    expect(offenders, 'a health streak written without going through the helper').toEqual([])
  })

  it('drops a process’s measurements only in endProcessReadings', () => {
    const helper = methodBody('endProcessReadings').join('\n')
    for (const field of ['pid', 'responseMs', 'resources', 'adopted'])
      expect(helper, `endProcessReadings must clear ${field}`).toMatch(new RegExp(`^\\s+entry\\.${field} = `, 'm'))

    // Only clearing is policed: a spawn or adoption sets pid, and a probe sets responseMs.
    const helperRange = methodRange('endProcessReadings')
    const offenders: string[] = []
    for (const [index, line] of lines.entries()) {
      if (!/^\s+entry\.(?:pid|adopted|responseMs|resources) = (?:null|false)$/.test(line))
        continue
      if (index < helperRange.start || index > helperRange.end)
        offenders.push(`line ${index + 1}: ${line.trim()}`)
    }
    expect(offenders, 'a reading cleared outside the helper is the defect this rule exists for').toEqual([])
  })
})
