import type { type } from 'arktype'
import { isRecord } from '#src/shared/shape'

/**
 * `run.json` is how `status`/`down` find the live control plane and stop it without a password:
 * the file is 0600, and its token is what `POST /_hh/shutdown` checks.
 */
export const runtimeFields = {
  version: 'string',
  pid: 'number.integer >= 1',
  url: 'string',
  /** Always a reachable loopback address, for probes (`lan` binds to 0.0.0.0). */
  probeUrl: 'string',
  protocol: 'string',
  port: '1 <= number.integer <= 65535',
  bindHost: 'string',
  startedAt: 'number',
  projectDir: 'string',
  dataRoot: 'string',
  configPath: 'string',
  logFile: 'string',
  token: 'string >= 1',
} as const

export type Runtime = type.infer<typeof runtimeFields>

// The panel validates its record with ArkType. A short-lived CLI can check the same
// flat JSON fields without loading the entire schema engine. Adding a rule requires
// a matching check here, and the reader is tested against runtimeSchema.allows.
const checks = {
  'string': value => typeof value === 'string',
  'string >= 1': value => typeof value === 'string' && value.length > 0,
  'number': value => typeof value === 'number' && !Number.isNaN(value),
  'number.integer >= 1': value => typeof value === 'number' && Number.isInteger(value) && value >= 1,
  '1 <= number.integer <= 65535': value => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535,
} satisfies Record<typeof runtimeFields[keyof typeof runtimeFields], (value: unknown) => boolean>

const fields = Object.entries(runtimeFields)

export function isRuntimeRecord(value: unknown): value is Runtime {
  return isRecord(value) && Object.keys(value).length === fields.length
    && fields.every(([key, rule]) => Object.hasOwn(value, key) && checks[rule](value[key]))
}
