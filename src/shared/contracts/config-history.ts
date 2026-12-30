/** What changed in the config files, and undoing one change. */
import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { actionOriginSchema } from './activity'

/** `panel` is the panel-wide `settings.json`; the others are one workspace's files. */
const configFileKindSchema = lazy(() => type.enumerated('servers', 'settings', 'jobs', 'panel'))
export type ConfigFileKind = typeof configFileKindSchema.infer

const configChangeSchema = lazy(() => type({
  'id': 'string',
  /** Epoch ms. */
  'at': 'number',
  'file': configFileKindSchema,
  /** `before` is absent for something added, `after` for something removed. What looks like a secret is masked. */
  'changes': type({ 'path': 'string', 'before?': 'unknown', 'after?': 'unknown' }).array(),
  /** The change this one undid. */
  'undoes?': 'string',
  /** Effective paths before masking when a whole list was reordered. */
  'affectedPaths?': 'string[]',
  /** The paths edited again since; undoing would discard that, so it is refused while there are any. */
  'changedSince': 'string[]',
}).merge(actionOriginSchema).onDeepUndeclaredKey('ignore'))
export type ConfigChange = typeof configChangeSchema.infer

export const configHistorySchema = lazy(() => type({ changes: configChangeSchema.array() }).onDeepUndeclaredKey('ignore'))

export const configUndoneSchema = lazy(() => type({
  'ok': 'boolean',
  /** What undoing could not bring back, or did not apply. */
  'warnings': 'string[]',
  /** Set when the panel's own address or certificate changed with it, as `PATCH /api/settings` answers. */
  'move?': { rebinding: 'boolean', targetUrl: 'string | null', control: { url: 'string' } },
}).onDeepUndeclaredKey('ignore'))
export type ConfigUndone = typeof configUndoneSchema.infer
