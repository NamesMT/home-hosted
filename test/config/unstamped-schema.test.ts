import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CONFIG_SCHEMA, planConfigMigrations, UNSTAMPED_SCHEMA } from '#src/config/migrations'
import { parseServersFile } from '#src/config/parse'

const root = fileURLToPath(new URL('../..', import.meta.url))

describe('an unstamped config file', () => {
  it('reports the pre-stamp schema, and that schema is a literal', () => {
    expect(UNSTAMPED_SCHEMA).toBe(1)
    expect(parseServersFile({ servers: [] }, {}).schemaVersion).toBe(UNSTAMPED_SCHEMA)
  })

  it('would still be migrated after a schema bump', () => {
    const lift = { to: CONFIG_SCHEMA + 1, describe: 'a future step', apply: (config: Record<string, unknown>) => config }
    const plan = planConfigMigrations(UNSTAMPED_SCHEMA, { to: CONFIG_SCHEMA + 1, migrations: [lift] })
    expect(plan.steps, 'an unstamped file must not look already-current').toHaveLength(1)
    expect(plan.tooNew).toBe(false)
  })

  it('keeps the readers using the constant rather than the current schema', () => {
    // A source check: a reader defaulting to CONFIG_SCHEMA is correct today and wrong once that number changes.
    for (const file of ['src/config/parse.ts', 'src/config/store.ts', 'src/config/settings.ts', 'src/cli/migrate.ts']) {
      const source = fs.readFileSync(path.join(root, file), 'utf8')
      if (file === 'src/cli/migrate.ts')
        expect(source, `${file} must read the stamp through readConfigStamp`).toContain('readConfigStamp')
      else
        expect(source, `${file} must import UNSTAMPED_SCHEMA`).toContain('UNSTAMPED_SCHEMA')
      expect(source, `${file} must not fall back to CONFIG_SCHEMA for a missing stamp`)
        .not
        .toMatch(/meta\.schema : CONFIG_SCHEMA/)
      expect(source, `${file} must not default a result's schemaVersion to CONFIG_SCHEMA`)
        .not
        .toMatch(/schemaVersion: CONFIG_SCHEMA/)
      // Case-insensitive: the field is `schemaVersion`, so a capital S in the pattern matches nothing.
      expect(source, `${file} must not initialise a version field to CONFIG_SCHEMA`)
        .not
        .toMatch(/schemaVersion = CONFIG_SCHEMA/i)
    }
  })
})

describe('a migration chain with a gap', () => {
  it('reports where it actually reached, so the stamp cannot lie', () => {
    const only12 = [{ to: 2, describe: 'lifts 1 to 2', apply: (config: Record<string, unknown>) => config }]

    const broken = planConfigMigrations(1, { to: 3, migrations: only12 })
    expect(broken.to).toBe(3)
    expect(broken.reached, 'the chain stops at 2, not 3').toBe(2)

    const whole = planConfigMigrations(1, {
      to: 3,
      migrations: [...only12, { to: 3, describe: 'lifts 2 to 3', apply: (config: Record<string, unknown>) => config }],
    })
    expect(whole.reached).toBe(3)
  })

  it('and migrate refuses rather than stamping a shape it did not reach', () => {
    const source = fs.readFileSync(path.join(root, 'src/cli/migrate.ts'), 'utf8')
    expect(source, 'migrate must compare reached against to').toContain('plan.reached !== plan.to')
  })
})
