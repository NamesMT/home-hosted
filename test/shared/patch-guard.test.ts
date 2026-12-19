import { describe, expect, it } from 'vitest'
import {
  authSchema,
  backupsSchema,
  controlSchema,
  defaultsSchema,
  hostSchema,
  jobPatchSchema,
  logsSchema,
  notificationsSchema,
  proxyConfigSchema,
  proxyPatchSchema,
  serverPatchSchema,
  settingsPatchSchema,
  tlsSchema,
  workspaceSettingsPatchSchema,
} from '#src/shared/contracts'

/** Compared by key set, never by value: a patch deliberately widens a type (`number?` for `number`). */
type Props = Record<string, { properties?: Props }>
function properties(schema: { toJsonSchema: () => unknown }): Props {
  return (schema.toJsonSchema() as { properties: Props }).properties
}
const keysOf = (schema: { toJsonSchema: () => unknown }): string[] => Object.keys(properties(schema)).sort()

describe('a nested patch group mirrors its base schema', () => {
  const pairs: Array<{
    name: string
    base: { toJsonSchema: () => unknown }
    container: { toJsonSchema: () => unknown }
    key: string
  }> = [
    { name: 'settings.control', base: controlSchema, container: settingsPatchSchema, key: 'control' },
    { name: 'settings.host', base: hostSchema, container: settingsPatchSchema, key: 'host' },
    { name: 'settings.backups', base: backupsSchema, container: settingsPatchSchema, key: 'backups' },
    { name: 'workspace.defaults', base: defaultsSchema, container: workspaceSettingsPatchSchema, key: 'defaults' },
    { name: 'workspace.logs', base: logsSchema, container: workspaceSettingsPatchSchema, key: 'logs' },
    { name: 'workspace.notifications', base: notificationsSchema, container: workspaceSettingsPatchSchema, key: 'notifications' },
    { name: 'proxy.dns01', base: proxyConfigSchema, container: proxyPatchSchema, key: 'dns01' },
  ]

  for (const { name, base, container, key } of pairs) {
    it(`${name}`, () => {
      // `dns01` is the one group whose base is itself inside a container, so it is resolved by name;
      // every other pair names the group schema directly.
      const baseGroup = key === 'dns01' ? properties(base)[key]?.properties : properties(base)
      expect(baseGroup, `${name}: the base has a nested group`).toBeDefined()
      const patchGroup = properties(container)[key]?.properties
      expect(patchGroup, `${name}: the patch declares ${key}`).toBeDefined()
      expect(Object.keys(patchGroup!).sort(), name).toEqual(Object.keys(baseGroup!).sort())
    })
  }

  /** `control.auth` and `control.tls` nest inside the control patch, so a flat key comparison never sees them. */
  const deep: Array<{ name: string, base: { toJsonSchema: () => unknown }, key: string }> = [
    { name: 'control.auth', base: authSchema, key: 'auth' },
    { name: 'control.tls', base: tlsSchema, key: 'tls' },
  ]

  for (const { name, base, key } of deep) {
    it(`${name} (nested under control)`, () => {
      const controlPatch = properties(settingsPatchSchema).control?.properties
      expect(controlPatch, 'settingsPatch has a control group').toBeDefined()
      const patchGroup = controlPatch![key]?.properties
      expect(patchGroup, `the control patch declares ${key}`).toBeDefined()
      expect(Object.keys(patchGroup!).sort(), name).toEqual(keysOf(base))
    })
  }

  it('the pair list covers every nested patch group', () => {
    const covered = new Set(pairs.filter(pair => pair.key !== 'dns01').map(pair => pair.key))
    for (const [container, schema] of [['settingsPatch', settingsPatchSchema], ['workspaceSettingsPatch', workspaceSettingsPatchSchema]] as const) {
      const props = properties(schema)
      const nested = Object.entries(props)
        .filter(([, value]) => typeof value === 'object' && value !== null && 'properties' in (value as object))
        .map(([key]) => key)
      expect(nested.length, `${container} must have nested groups to check`).toBeGreaterThan(0)
      for (const key of nested)
        expect(covered.has(key), `${container}.${key} has no pair in the list above, so nothing checks it against its base schema`).toBe(true)
    }
  })

  /**
   * ArkType keeps a default through `.partial()`, so a patch field declared `= value` would overwrite
   * a stored setting nobody sent. Comparing key sets does not see that; the JSON schema does.
   */
  it.each([
    ['server', serverPatchSchema],
    ['job', jobPatchSchema],
    ['settings', settingsPatchSchema],
    ['workspace settings', workspaceSettingsPatchSchema],
  ])('no %s patch field carries a default', (_name, schema) => {
    const defaulted: string[] = []
    const walk = (props: Props | undefined, path: string): void => {
      for (const [key, value] of Object.entries(props ?? {})) {
        if (value === undefined || typeof value !== 'object')
          continue
        if ('default' in value)
          defaulted.push(`${path}${key}`)
        walk(value.properties, `${path}${key}.`)
      }
    }
    walk(properties(schema), '')
    expect(defaulted).toEqual([])
  })

  it('the proxy patch covers every proxy config field', () => {
    expect(keysOf(proxyPatchSchema)).toEqual(keysOf(proxyConfigSchema))
  })
})
