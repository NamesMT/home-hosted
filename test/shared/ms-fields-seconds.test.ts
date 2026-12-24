import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { shownInSeconds } from '#src/shared/ui-format'
import { contractsSource, uiNames } from '../support/uis'

/**
 * A field whose schema floor is >= 1000 ms is edited in seconds; below that it stays ms.
 * `intervalMs` names several fields, so a binding is matched by the object it reads through.
 */
const root = fileURLToPath(new URL('../..', import.meta.url))

const IN_SECONDS = [
  'settings.auth.sessionLifetime',
  'settings.auth.lockout',
  'settings.host.interval',
  'settings.telegram.cooldown',
  'settings.ddns.interval',
]

const IN_MS = ['settings.host.tempCommandTimeout', 'lifecycle.timeout', 'lifecycle.interval']

/** `cooldownMs` floors at 0 (its off sentinel), yet every value a person means is whole seconds. */
const FIELDS: Array<{ pattern: RegExp, unit: 's' | 'ms', why: string }> = [
  { pattern: /\bsessionTtlMs\b/, unit: 's', why: 'floor 60 s' },
  { pattern: /\blockoutMs\b/, unit: 's', why: 'floor 1 s' },
  { pattern: /\bcooldownMs\b/, unit: 's', why: 'the off sentinel is 0; every other value is whole seconds' },
  { pattern: /\bdraft\.intervalMs\b/, unit: 's', why: 'DDNS, floor 60 s' },
  { pattern: /\bhost\.intervalMs\b/, unit: 's', why: 'vitals, floor 5 s' },
  { pattern: /\b(?:form|health)\.intervalMs\b/, unit: 'ms', why: 'health probe, floor 500 ms' },
  { pattern: /\b(?:form|health)\.timeoutMs\b/, unit: 'ms', why: 'probe timeout, floor 100 ms' },
  { pattern: /\b(?:form\.)?(?:baseDelayMs|maxDelayMs|resetAfterMs)\b/, unit: 'ms', why: 'backoff, floor 0' },
  { pattern: /\b(?:form\.)?(?:forceRestartAfterMs|startTimeoutMs|graceMs)\b/, unit: 'ms', why: 'floor 0' },
]

const BOTH_UIS: Array<{ key: string, seen: RegExp }> = [
  { key: 'sessionTtlMs', seen: /\bsessionTtlMs\b|\bsessionTtl\b/ },
  { key: 'lockoutMs', seen: /\blockoutMs\b|\blockout\b/ },
  { key: 'cooldownMs', seen: /\bcooldownMs\b/ },
  { key: 'draft.intervalMs', seen: /\bdraft\.intervalMs\b/ },
  { key: 'host.intervalMs', seen: /\bhost\.intervalMs\b|\bintervalSeconds\b/ },
]

/** Keyed by declaring schema: `intervalMs` is declared four times with four different floors. */
function schemaFloors(): Map<string, number> {
  // The barrel and every submodule: a scan over one file stops covering what moved out of it.
  const contracts = contractsSource(root)
  const found = new Map<string, number>()
  for (const declared of contracts.matchAll(/^export const (\w+)Schema = lazy\(\(\) => type\(\{/gm)) {
    const open = declared.index + declared[0].length - 1
    // Balanced braces, because a schema body nests (`health.http`, `ddns.ipv4`, …).
    let depth = 0
    let close = open
    for (; close < contracts.length; close++) {
      if (contracts[close] === '{')
        depth += 1
      else if (contracts[close] === '}' && --depth === 0)
        break
    }
    const body = contracts.slice(open, close)
    for (const field of body.matchAll(/^\s{2}(\w+Ms)\s*:\s*'number(?:\.integer)? >= (\d+)/gm)) {
      const key = `${declared[1]!}Schema.${field[1]!}`
      found.set(key, Math.min(found.get(key) ?? Number.POSITIVE_INFINITY, Number(field[2])))
    }
  }
  return found
}

function uiFiles(ui: string): Array<{ rel: string, body: string }> {
  const found: Array<{ rel: string, body: string }> = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist')
          continue
        walk(full)
      }
      else if (entry.name.endsWith('.vue')) {
        found.push({ rel: path.relative(root, full).replaceAll('\\', '/'), body: readFileSync(full, 'utf8') })
      }
    }
  }
  walk(path.join(root, 'uis', ui, 'src'))
  return found
}

/** The sheets, not the generated JSON: that output is git-ignored and absent on a clean checkout. */
function english(): Record<string, string> {
  const dir = path.join(root, 'uis/stock/i18n/sheets')
  const out: Record<string, string> = {}
  for (const name of readdirSync(dir).filter(entry => entry.endsWith('.csv'))) {
    const text = readFileSync(path.join(dir, name), 'utf8')
    for (const line of text.split('\n').slice(1)) {
      // A sheet is `KEY,en,vi,…`; the English cell is the second column, and may be quoted.
      const match = /^([^,]+),("(?:[^"]|"")*"|[^,]*)/.exec(line)
      if (match === null)
        continue
      const cell = match[2]!.startsWith('"') ? match[2]!.slice(1, -1).replaceAll('""', '"') : match[2]!
      out[match[1]!] = cell
    }
  }
  return out
}

function fieldBlocks(source: string): string[] {
  const blocks = [...source.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g)].map(match => match[1] ?? '')
  // A `NumberField` states its unit in the catalog, not here; it is scanned for its binding only.
  blocks.push(...[...source.matchAll(/<NumberField\b[\s\S]*?\/>/g)].map(match => match[0]))
  return blocks
}

function statedUnit(block: string): 's' | 'ms' | null {
  const match = /\(\s*(ms|s|sec)\s*\)/i.exec(block)
  if (match === null)
    return null
  return match[1]!.toLowerCase() === 'ms' ? 'ms' : 's'
}

describe('duration fields are labelled in the unit they are edited in', () => {
  it('names seconds for the fields converted', () => {
    const strings = english()
    for (const key of IN_SECONDS) {
      const value = strings[key]
      expect(value, `${key} must exist`).toBeTruthy()
      expect(value, `${key} is edited in seconds, so its label must say (s)`).toMatch(/\((?:s|sec)\)/i)
      expect(value, `${key} must not still claim ms`).not.toMatch(/\(ms\)/i)
    }
  })

  it('leaves the sub-second fields in ms', () => {
    const strings = english()
    for (const key of IN_MS) {
      const value = strings[key]
      if (value === undefined)
        continue
      expect(value, `${key} has a sub-second floor, so it stays in ms`).toMatch(/\(ms\)/i)
    }
  })
})

describe('the unit is decided by the schema floor, not by the page', () => {
  it('quotes that floor instead of restating the list', () => {
    const floors = schemaFloors()
    for (const [key, floor] of [
      ['authSchema.sessionTtlMs', 60_000],
      ['authSchema.lockoutMs', 1_000],
      ['hostSchema.intervalMs', 5_000],
      ['ddnsConfigSchema.intervalMs', 60_000],
      ['healthSchema.timeoutMs', 100],
      ['healthSchema.intervalMs', 500],
    ] as const) {
      expect(floors.get(key), `${key} must be declared in src/shared/contracts/core.ts`).toBe(floor)
    }
    expect(shownInSeconds(floors.get('healthSchema.intervalMs')!), 'the 500 ms probe floor rounds to nothing in seconds').toBe(false)
    expect(shownInSeconds(floors.get('healthSchema.timeoutMs')!), 'the 100 ms probe floor rounds to nothing in seconds').toBe(false)
    expect(shownInSeconds(floors.get('authSchema.lockoutMs')!), 'a 1 s floor is the first with no sub-second value').toBe(true)
    expect(new Set([...floors].filter(([key]) => key.endsWith('.intervalMs')).map(([, floor]) => floor)).size)
      .toBeGreaterThan(1)
  })
})

describe('every UI states the unit its binding is in', () => {
  it('binds no seconds field as a raw millisecond count', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      for (const file of uiFiles(ui)) {
        for (const block of fieldBlocks(file.body)) {
          const stated = statedUnit(block)
          if (stated === null)
            continue
          for (const field of FIELDS) {
            if (!field.pattern.test(block))
              continue
            if (stated !== field.unit)
              offenders.push(`${file.rel}: a ${field.unit} field (${field.why}) is labelled (${stated})`)
          }
        }
      }
    }
    expect(offenders, 'the same setting read in two units on two pages').toEqual([])
  })

  it('binds a seconds field only through the shared conversion', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      for (const file of uiFiles(ui)) {
        for (const match of file.body.matchAll(/v-model(?:\.number)?="([^"]*)"/g)) {
          const expression = match[1] ?? ''
          for (const field of FIELDS) {
            if (field.unit !== 's' || !field.pattern.test(expression))
              continue
            offenders.push(`${file.rel}: v-model on ${expression} — ${field.why}, so the box must convert`)
          }
        }
      }
    }
    expect(offenders, 'a v-model is a millisecond count in a box that is read as seconds').toEqual([])
  })

  it('still reaches the shape it forbids, so the matcher cannot silently rot', () => {
    const cooldown = 'cooldown (ms)</span><input v-model.number="form.notifications.policy.cooldownMs" inputmode="numeric">'
    const ddns = 'check every (ms)</span><input v-model.number="draft.intervalMs" inputmode="numeric" min="60000" step="60000">'
    expect(statedUnit(cooldown)).toBe('ms')
    expect(FIELDS.find(field => field.pattern.test(cooldown))?.unit).toBe('s')
    expect(statedUnit(ddns)).toBe('ms')
    expect(FIELDS.find(field => field.pattern.test(ddns))?.unit).toBe('s')
    const converted = 'cooldown (s)</span><input :value="msToSeconds(policy.cooldownMs)" @input="policy.cooldownMs = secondsToMs(Number($event.target.value))">'
    expect(statedUnit(converted)).toBe('s')
    expect(FIELDS.find(field => field.pattern.test(converted))?.unit).toBe('s')
    expect(FIELDS.find(field => field.pattern.test('interval (ms)</span><input v-model="form.intervalMs">'))?.unit).toBe('ms')
  })

  it('finds every field in both UIs, so a broken walk cannot pass for free', () => {
    for (const { key, seen } of BOTH_UIS) {
      for (const ui of uiNames()) {
        const hit = uiFiles(ui).some(file => seen.test(file.body))
        expect(hit, `${key} must be editable in ${ui}`).toBe(true)
      }
    }
    // And the walk must reach the files, not an empty list.
    expect(uiFiles('stock').length).toBeGreaterThan(20)
    expect(uiFiles('noc-console').length).toBeGreaterThan(20)
  })
})

/** Matches the coerce shapes that turn a cleared seconds box into a stored `0` instead of "nothing decided". */
const COERCED_READ = /secondsToMs\(\s*Number\(/g

/** A guard against `null` only, while the control it reads reports `NaN` for a cleared box. */
const NULL_ONLY_READ = /===\s*null\s*\?\s*0\s*:\s*secondsToMs\(/g

describe('a cleared seconds box is never a stored zero', () => {
  it('reads no seconds field back through a coercion', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      for (const file of uiFiles(ui)) {
        for (const match of file.body.matchAll(COERCED_READ))
          offenders.push(`${file.rel}: ${match[0]}…) — \`Number('')\` is 0, not "nothing decided"`)
        for (const match of file.body.matchAll(NULL_ONLY_READ))
          offenders.push(`${file.rel}: ${match[0]}…) — the box reports NaN when cleared, so the null branch never runs`)
      }
    }
    expect(offenders, 'an emptied box stored a number, refusing the whole save').toEqual([])
  })

  it('still reaches the shape it forbids, and leaves the guarded form alone', () => {
    expect([...'form.auth.sessionTtlMs = secondsToMs(Number(($event.target as HTMLInputElement).value))'.matchAll(COERCED_READ)]).toHaveLength(1)
    expect([...'policy.cooldownMs = $event === null ? 0 : secondsToMs($event)'.matchAll(NULL_ONLY_READ)]).toHaveLength(1)
    const guarded = 'form.auth.sessionTtlMs = secondsToMs(secondsOf($event))'
    expect([...guarded.matchAll(COERCED_READ)]).toHaveLength(0)
    expect([...guarded.matchAll(NULL_ONLY_READ)]).toHaveLength(0)

    for (const ui of uiNames())
      expect(uiFiles(ui).some(file => file.body.includes('msToSeconds(')), `${ui} must still edit a duration in seconds`).toBe(true)
  })
})
