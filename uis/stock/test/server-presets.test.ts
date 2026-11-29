import { serverCreateSchema } from '@shared/contracts'
import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { addServerPayload } from '../src/components/server/addServerForm'
import { applyPreset, SERVER_PRESETS } from '../src/components/server/serverPresets'
import { SCHEMA_HEALTH, SCHEMA_RESTART, SCHEMA_STOP } from '../src/components/settings/settingsForm'
import { t } from '../src/i18n'

const DEFAULTS = {
  enabled: true,
  autostart: false,
  bind: 'local' as const,
  onPortConflict: 'block' as const,
  restart: SCHEMA_RESTART,
  health: SCHEMA_HEALTH,
  stop: SCHEMA_STOP,
  logBufferLines: 500,
}

describe('server presets', () => {
  it('fills a form that the panel schema accepts, as-is', () => {
    for (const preset of SERVER_PRESETS) {
      const payload = addServerPayload(applyPreset(preset, { defaults: DEFAULTS }), DEFAULTS)
      const parsed = serverCreateSchema(payload)
      expect(parsed instanceof type.errors, `${preset.id}: ${parsed instanceof type.errors ? parsed.summary : ''}`).toBe(false)
    }
  })

  it('never puts a whole command line in `command`', () => {
    // `java -jar server.jar` as a command spawns ENOENT: the program goes in `command`, the rest in `args`.
    for (const preset of SERVER_PRESETS) {
      expect(preset.command, preset.id).not.toContain(' ')
      expect(preset.command.trim().length).toBeGreaterThan(0)
    }
  })

  it('gives every preset an id the schema accepts, and a name a person reads', () => {
    const ids = new Set<string>()
    for (const preset of SERVER_PRESETS) {
      expect(preset.id).toMatch(/^[a-z0-9][a-z0-9_-]*$/)
      expect(ids.has(preset.id), `duplicate preset id ${preset.id}`).toBe(false)
      ids.add(preset.id)
      expect(t(preset.nameKey), preset.nameKey).not.toBe(preset.nameKey)
      expect(t(preset.descriptionKey), preset.descriptionKey).not.toBe(preset.descriptionKey)
    }
  })

  it('keeps an id and label the person already typed', () => {
    const form = applyPreset(SERVER_PRESETS[0]!, { id: 'my-mc', label: 'For the kid' })
    expect(form.id).toBe('my-mc')
    expect(form.label).toBe('For the kid')
    expect(form.command).toBe(SERVER_PRESETS[0]!.command)
    expect(form.port).toBe(SERVER_PRESETS[0]!.port)
  })

  it('puts each argument on its own line, which is how the form stores them', () => {
    const form = applyPreset(SERVER_PRESETS[0]!)
    expect(form.args.split('\n')).toEqual(SERVER_PRESETS[0]!.args)
  })

  it('carries the environment into the form, one KEY=value per line', () => {
    const gitea = SERVER_PRESETS.find(preset => preset.id === 'gitea')
    expect(gitea, 'the rootless Gitea preset must exist').toBeDefined()
    expect(gitea!.env?.length, 'it needs its ports set, or it listens where the form says it does not').toBeGreaterThan(0)

    const form = applyPreset(gitea!)
    expect(form.env.split('\n')).toEqual(gitea!.env)
    const payload = addServerPayload(form, DEFAULTS)
    // The value is the placeholder, which the supervisor substitutes at spawn time.
    expect(payload.env).toMatchObject({ GITEA__server__HTTP_PORT: '{port}' })
  })

  it('never hardcodes the port a preset also declares', () => {
    const offenders: string[] = []
    for (const preset of SERVER_PRESETS) {
      if (preset.port === null)
        continue
      const declared = String(preset.port)
      for (const line of preset.env ?? []) {
        const [key, value] = line.split('=')
        if (/PORT/i.test(key ?? '') && value === declared)
          offenders.push(`${preset.id}: ${line}`)
      }
      for (const arg of preset.args) {
        if (arg === declared)
          offenders.push(`${preset.id}: arg "${arg}" should be {port}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('passes {port} through to whatever carries the port', () => {
    const byId = new Map(SERVER_PRESETS.map(preset => [preset.id, preset]))

    expect(byId.get('python')!.args).toContain('{port}')
    expect(byId.get('mongodb')!.args).toContain('{port}')

    expect(byId.get('gitea')!.env).toContain('GITEA__server__HTTP_PORT={port}')
    expect(byId.get('node')!.env).toContain('PORT={port}')

    // Where the program owns its port (a properties/xml file), there is deliberately none.
    expect(byId.get('minecraft')!.args.join(' ')).not.toContain('{port}')
    expect(byId.get('jellyfin')!.args.join(' ')).not.toContain('{port}')
  })

  it('offers the three that were asked for, and no Plex', () => {
    const ids = SERVER_PRESETS.map(preset => preset.id)
    expect(ids).toEqual(expect.arrayContaining(['jellyfin', 'gitea', 'mongodb']))
    expect(ids).not.toContain('plex')
  })
})
