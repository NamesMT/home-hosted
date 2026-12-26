import type { HealthConfig, OnPortConflict, RestartConfig, ServerConfig, ServerDefaults, StopConfig } from '@shared/contracts'
import type { HookForm, ServerEditForm } from '@shared/server-form'
import { healthSchema, restartSchema, serverSchema, stopSchema } from '@shared/contracts'
import { ON_DEMAND_IDLE_MINUTES, serverEditForm } from '@shared/server-form'

/**
 * The server form's shared half: the defaults a form starts from, and the definition of every field
 * `AddServerDialog.vue` and `ServerConfigView.vue` render. The entry points keep their shells and
 * the parts only one of them has.
 * The page's lifecycle panes are left alone on purpose: they edit flat string boxes while the sheet
 * binds typed nested groups, so folding them together would change how a value is entered.
 */

/**
 * The contract's own defaults, asked of the schema: a stale copy would be diffed against and then
 * written into `servers.config.json`.
 */
export const SCHEMA_RESTART: RestartConfig = restartSchema.assert({})
export const SCHEMA_HEALTH: HealthConfig = healthSchema.assert({})
export const SCHEMA_STOP: StopConfig = stopSchema.assert({})

/** A detached copy: a shallow one would alias the nested `http` group to live state. */
export function cloneHealth(health: HealthConfig): HealthConfig {
  return { ...health, http: { ...health.http } }
}

/**
 * What an entry would inherit if the body said nothing about it: the schema's own defaults, with
 * the panel's `Settings → Server defaults` on top. Both entry points read "unchanged" from this.
 */
export function inheritBaseline(defaults: ServerDefaults | null): Record<string, unknown> {
  return {
    args: [],
    cwd: '.',
    env: {},
    dataEnvs: {},
    dependsOn: [],
    envFile: '',
    backupPaths: [],
    backupIgnoreGenerated: true,
    resources: { maxRssBytes: 0 },
    bind: defaults?.bind ?? 'local',
    enabled: defaults?.enabled ?? true,
    autostart: defaults?.autostart ?? false,
    persistent: false,
    onPortConflict: defaults?.onPortConflict ?? 'block',
    logBufferLines: defaults?.logBufferLines ?? 500,
  }
}

export type FormVariant = 'sheet' | 'page'

/**
 * Every field either entry point renders. Numeric fields are text on purpose: a cleared box has to
 * be distinguishable from a zero, and `repairNumbers` turns it back into the live value. `liveBind`
 * is a readout rather than a value, and `customBind` belongs to the page's bind select.
 */
export type FieldKey
  = | 'id' | 'label' | 'command' | 'args' | 'cwd' | 'port' | 'bind' | 'customBind'
    | 'enabled' | 'autostart' | 'persistent' | 'onPortConflict' | 'logBufferLines'
    | 'liveBind' | 'dependsOn' | 'maxRssMb' | 'envFile' | 'secretEnv'
    | 'deploySteps' | 'deployUndo' | 'deployRestart' | 'deploySecretEnv' | 'deployHookBranch'
    | 'env' | 'dataEnvs' | 'backupPaths' | 'backupIgnoreGenerated'
    | 'bootstrapEnabled' | 'bootstrapCommand' | 'bootstrapTimeoutSeconds' | 'bootstrapRunOnce'
    | 'bootstrapArgs' | 'bootstrapEnv'
    | 'onDemandEnabled' | 'onDemandIdleMinutes'
    | 'dumpEnabled' | 'dumpCommand' | 'dumpTimeoutSeconds' | 'dumpArgs' | 'dumpEnv'
    | 'loadEnabled' | 'loadCommand' | 'loadTimeoutSeconds' | 'loadArgs' | 'loadEnv'

export type FieldValue = string | boolean

/** What a form carries: the fields it has, and no promise that it has all of them. */
export type FormModel = Partial<Record<FieldKey, FieldValue>>

/**
 * The fields both entry points carry, as a form object.
 * They disagree in exactly three, deliberately: the sheet leaves `cwd`, `logBufferLines` and
 * `bootstrapTimeoutSeconds` blank so its placeholder can say what will be inherited, while the page
 * starts from the panel default.
 */
export function blankSharedForm(variant: FormVariant, defaults?: ServerDefaults | null): Omit<ServerFormShape, 'customBind'> {
  const sheet = variant === 'sheet'
  return {
    label: '',
    command: '',
    args: '',
    cwd: sheet ? '' : '.',
    port: '',
    bind: defaults?.bind ?? 'local',
    enabled: defaults?.enabled ?? true,
    autostart: defaults?.autostart ?? false,
    persistent: false,
    env: '',
    dataEnvs: '',
    backupPaths: '',
    backupIgnoreGenerated: true,
    dependsOn: '',
    envFile: '',
    secretEnv: '',
    deploySteps: '',
    deployUndo: '',
    deployRestart: true,
    deploySecretEnv: '',
    deployHookBranch: '',
    maxRssMb: '',
    onPortConflict: defaults?.onPortConflict ?? 'block',
    logBufferLines: sheet ? '' : '500',
    bootstrapEnabled: false,
    bootstrapCommand: '',
    bootstrapArgs: '',
    bootstrapEnv: '',
    bootstrapTimeoutSeconds: sheet ? '' : '120',
    bootstrapRunOnce: true,
    onDemandEnabled: false,
    onDemandIdleMinutes: String(ON_DEMAND_IDLE_MINUTES),
  }
}

/** The fields the two entry points share, under the names their form objects use. */
interface ServerFormShape {
  label: string
  command: string
  args: string
  cwd: string
  port: string
  bind: string
  customBind: string
  enabled: boolean
  autostart: boolean
  persistent: boolean
  env: string
  dataEnvs: string
  backupPaths: string
  backupIgnoreGenerated: boolean
  dependsOn: string
  envFile: string
  /** The declared secret **names**, one per line. A value never enters this model. */
  secretEnv: string
  /** Deploy steps, one per line: `command arg arg`. Blank means "no deploy action". */
  deploySteps: string
  deployUndo: string
  /** Whether a successful deploy restarts the entry. */
  deployRestart: boolean
  /** Secret names the steps may read, one per line. */
  deploySecretEnv: string
  deployHookBranch: string
  maxRssMb: string
  onPortConflict: OnPortConflict
  logBufferLines: string
  bootstrapEnabled: boolean
  bootstrapCommand: string
  bootstrapArgs: string
  bootstrapEnv: string
  /** Seconds: the schema floor is 1000 ms. */
  bootstrapTimeoutSeconds: string
  bootstrapRunOnce: boolean
  onDemandEnabled: boolean
  onDemandIdleMinutes: string
}

/** A MiB box as the bytes the config stores; an empty box means "no guard". */
export function rssBytesFromForm(value: string): number {
  const megabytes = value.trim()
  return megabytes === '' ? 0 : Math.round(Number(megabytes) * 1024 * 1024)
}

export interface FieldSpec {
  label: string
  control: 'text' | 'textarea' | 'select' | 'check' | 'readonly'
  hint?: string
  placeholder?: string
  rows?: number
  required?: boolean
  /** `inputmode="numeric"` on a box that is still a string, so a cleared one stays `''`. */
  numeric?: boolean
  /** `grid__full`: the field spans every column. */
  full?: boolean
  options?: Array<{ value: string, label: string }>
  /** A hook box, disabled until its section's own toggle is on. */
  enabledBy?: 'bootstrapEnabled' | 'dumpEnabled' | 'loadEnabled' | 'onDemandEnabled'
  /** `:placeholder="`inherited (N)`"`, from the workspace's own `logBufferLines`. */
  inheritedPlaceholder?: boolean
  /** The page's explicit-IPv4 box, shown only while `bind` is `custom`. */
  whenCustomBind?: boolean
}

const CONFLICT_OPTIONS = ['block', 'warn', 'follow', 'reclaim', 'kill']
  .map(value => ({ value, label: value }))

/**
 * The fields the two entry points render identically, spelled once each.
 * A field they word differently is declared in `SHEET`/`PAGE` below and must be absent here.
 * `satisfies Partial<…>` keeps the keys literal, so a field landing in none of the three is a
 * compile error rather than a blank label.
 */
const COMMON = {
  // An example placeholder starts with "e.g.": a bare `node` or `.` reads as a value already filled in.
  id: { label: 'id', control: 'text', placeholder: 'e.g. my-server', required: true },
  label: { label: 'label', control: 'text', placeholder: 'falls back to the id' },
  cwd: { label: 'cwd', control: 'text', placeholder: 'e.g. ./my-app', hint: 'the folder it runs in; a relative path starts from where the panel was launched' },
  customBind: { label: 'ipv4 address', control: 'text', placeholder: 'e.g. 192.168.1.10', whenCustomBind: true },
  enabled: { label: 'enabled', control: 'check' },
  autostart: { label: 'start with the panel', control: 'check' },
  onPortConflict: { label: 'on port conflict', control: 'select', options: CONFLICT_OPTIONS },
  liveBind: { label: 'live bind address', control: 'readonly' },
  env: { label: 'env — KEY=value per line', control: 'textarea', rows: 3, full: true },
  dataEnvs: {
    label: 'data envs — ENV=path per line',
    control: 'textarea',
    rows: 3,
    placeholder: 'e.g. DATA_DIR={home}/.app',
    hint: 'exported to the process and picked up by backups automatically',
    full: true,
  },
  backupPaths: { label: 'extra backup paths — one per line', control: 'textarea', rows: 2, placeholder: 'e.g. {home}/.app/uploads', full: true },
  backupIgnoreGenerated: {
    label: 'ignore known generated files when backing this up',
    control: 'check',
    hint: 'node_modules, dist, .next, caches — nothing restores from them',
    full: true,
  },
  onDemandEnabled: { label: 'start on the first visit', control: 'check', hint: 'needs a port and a proxy route: a visit there starts it, and only those visits keep it running', full: true },
  onDemandIdleMinutes: { label: 'stop after (minutes without a visit)', control: 'text', numeric: true, hint: '0 never stops it', enabledBy: 'onDemandEnabled' },
  bootstrapEnabled: { label: 'run before the first start', control: 'check' },
  bootstrapRunOnce: { label: 'once per panel session', control: 'check', enabledBy: 'bootstrapEnabled' },
  bootstrapArgs: { label: 'args — one per line', control: 'textarea', rows: 2, enabledBy: 'bootstrapEnabled', full: true },
  bootstrapEnv: { label: 'env — KEY=value per line', control: 'textarea', rows: 2, enabledBy: 'bootstrapEnabled', full: true },
  dumpEnabled: { label: 'dump before a backup', control: 'check', hint: 'a failed dump refuses the backup' },
  dumpCommand: { label: 'command', control: 'text', placeholder: 'e.g. mongodump', enabledBy: 'dumpEnabled' },
  dumpTimeoutSeconds: { label: 'timeout (s)', control: 'text', numeric: true, enabledBy: 'dumpEnabled' },
  dumpArgs: { label: 'args — one per line', control: 'textarea', rows: 2, hint: 'e.g. --archive={dumpDir}/db.archive writes into the folder that goes into the backup', enabledBy: 'dumpEnabled', full: true },
  dumpEnv: { label: 'env — KEY=value per line', control: 'textarea', rows: 2, enabledBy: 'dumpEnabled', full: true },
  loadEnabled: { label: 'load after a restore', control: 'check', hint: 'runs on the entry’s next start, reading from {dumpDir}' },
  loadCommand: { label: 'command', control: 'text', placeholder: 'e.g. mongorestore', enabledBy: 'loadEnabled' },
  loadTimeoutSeconds: { label: 'timeout (s)', control: 'text', numeric: true, enabledBy: 'loadEnabled' },
  loadArgs: { label: 'args — one per line', control: 'textarea', rows: 2, enabledBy: 'loadEnabled', full: true },
  loadEnv: { label: 'env — KEY=value per line', control: 'textarea', rows: 2, enabledBy: 'loadEnabled', full: true },
  secretEnv: { label: 'secret env names', control: 'textarea', rows: 2, placeholder: 'e.g. DATABASE_URL', hint: 'one name per line — set each value in the boxes right below; values live in the workspace secrets file, never in this config', full: true },
  deploySteps: { label: 'deploy steps', control: 'textarea', rows: 3, placeholder: 'e.g. git pull', hint: 'one step per line: command arg "an arg with spaces"; a line break inside quotes belongs to the argument. A failed step stops the sequence and leaves the running process alone', full: true },
  deployUndo: { label: 'undo steps', control: 'textarea', rows: 2, placeholder: 'e.g. git reset --hard {previousCommit}', hint: 'run when a step fails, or when the restarted server does not come up, which is then restarted again. {previousCommit} is the commit from before the deploy', full: true },
  deployRestart: { label: 'restart after a successful deploy', control: 'check' },
  deploySecretEnv: { label: 'secrets the steps may read', control: 'textarea', rows: 2, placeholder: 'e.g. REGISTRY_TOKEN', hint: 'one name per line, from secret env names. Steps get no other secret; the deploy log names the ones left out', full: true },
  deployHookBranch: { label: 'branch whose push deploys', control: 'text', placeholder: 'the default branch', hint: 'for the push webhook below' },
} satisfies Partial<Record<FieldKey, FieldSpec>>
/**
 * What the sheet words differently, and the fields only it places. A key here **replaces** its
 * common entry outright, so each override reads as the whole field.
 */
type DifferingKey = Exclude<FieldKey, keyof typeof COMMON>

const SHEET: Record<DifferingKey, FieldSpec> = {
  command: { label: 'command', control: 'text', placeholder: 'e.g. node', hint: 'the program to run; it runs directly, not through a shell, so pipes and && do not work', required: true, full: true },
  args: {
    label: 'args — space separated',
    control: 'text',
    placeholder: 'e.g. -p {port} -H {host}',
    hint: 'placeholders: {port} {host} {home} {projectDir} {dataRoot} {id} {label} {cwd} {bind} {lanIp}',
    full: true,
  },
  port: { label: 'port', control: 'text', numeric: true, placeholder: 'empty = none' },
  bind: { label: 'bind', control: 'select', options: [{ value: 'local', label: 'local (127.0.0.1)' }, { value: 'lan', label: 'lan (0.0.0.0)' }, { value: 'custom', label: 'custom ipv4' }], hint: 'local: this computer only. lan: other devices on your network too — only if the server has its own login' },
  persistent: { label: 'persistent', control: 'check', hint: 'keeps running when the panel shuts down; stopping the panel only reports it' },
  logBufferLines: { label: 'log buffer lines', control: 'text', numeric: true, inheritedPlaceholder: true },
  dependsOn: { label: 'depends on — comma separated ids', control: 'text', placeholder: 'e.g. db, cache' },
  maxRssMb: { label: 'max rss (MiB)', control: 'text', numeric: true, placeholder: 'empty = no guard' },
  envFile: { label: 'env file', control: 'text', placeholder: 'empty = none' },
  bootstrapCommand: { label: 'command', control: 'text', placeholder: 'e.g. ./scripts/install.sh', enabledBy: 'bootstrapEnabled' },
  bootstrapTimeoutSeconds: { label: 'timeout (s)', control: 'text', numeric: true, placeholder: '120', enabledBy: 'bootstrapEnabled' },
}
/** What the page words differently, and the fields only it places. */
const PAGE: Record<DifferingKey, FieldSpec> = {
  command: { label: 'command', control: 'text', required: true },
  args: {
    label: 'args — one per line, placeholders allowed',
    control: 'textarea',
    rows: 4,
    hint: '{port} {host} {home} {projectDir} {dataRoot} {id} {label} {cwd} {bind} {lanIp}',
    full: true,
  },
  port: { label: 'port', control: 'text', numeric: true, placeholder: 'empty = no port', hint: 'no port means no readiness probe and no health supervision' },
  bind: {
    label: 'bind',
    control: 'select',
    options: [{ value: 'local', label: 'local · 127.0.0.1' }, { value: 'lan', label: 'lan · 0.0.0.0' }, { value: 'custom', label: 'custom ipv4' }],
    hint: 'local: this computer only. lan: other devices on your network too — only if the server has its own login',
  },
  persistent: { label: 'persistent', control: 'check', hint: 'keeps running when the panel stops; stop it explicitly to end it' },
  logBufferLines: { label: 'log buffer lines', control: 'text', numeric: true },
  dependsOn: {
    label: 'depends on — comma separated ids',
    control: 'text',
    placeholder: 'e.g. db, cache',
    hint: 'started first (and healthy); stopped last — after anything that depends on it',
    full: true,
  },
  maxRssMb: { label: 'max rss (MiB)', control: 'text', numeric: true, placeholder: 'empty = no guard', hint: 'restart when the process tree exceeds it' },
  envFile: { label: 'env file', control: 'text', placeholder: 'empty = none', hint: 'loaded at spawn; its values override env' },

  bootstrapCommand: { label: 'command', control: 'text', enabledBy: 'bootstrapEnabled' },
  bootstrapTimeoutSeconds: { label: 'timeout (s)', control: 'text', numeric: true, enabledBy: 'bootstrapEnabled' },
}
/** The fields, resolved: the common definition under whatever that variant overrides. */
export const FIELD_SPECS: Record<FormVariant, Record<FieldKey, FieldSpec>> = {
  sheet: { ...COMMON, ...SHEET },
  page: { ...COMMON, ...PAGE },
}

/**
 * The catalogue's three parts, exposed so a test can check the split is *disjoint*, which the types
 * cannot: a field left in `COMMON` that both variants also declare never renders, yet reads as that
 * field's definition.
 */
export const FIELD_CATALOG_PARTS = { common: COMMON, sheet: SHEET, page: PAGE }

/**
 * One block of the form, as the shared renderer draws it. `grid` is a bare field grid, `group` and
 * `pane` add a titled shell, `fold` is the sheet's `<details>` around the blocks in `sections`, and
 * `lifecycle` marks where the entry point puts its own restart/health/stop markup. `toggle` is the
 * block's own on/off switch, drawn in its head.
 */
export interface FormSection {
  container: 'grid' | 'group' | 'pane' | 'fold' | 'lifecycle'
  title?: string
  toggle?: FieldKey
  fields: FieldKey[]
  /** A `fold`'s blocks. One level is enough: only the sheet folds. */
  sections?: FormSection[]
  /** The sentence above a `fold`'s blocks. */
  note?: string
  /**
   * Entry-point markup drawn **directly after** one of this block's fields, inside the same grid. A
   * section appended to the layout would render after the whole pane, far from the field it
   * explains.
   */
  slots?: Array<{ after: FieldKey, name: string }>
}

/** Which fields each entry point shows, in what order, and in which shell. */
export const FORM_LAYOUT: Record<FormVariant, FormSection[]> = {
  sheet: [
    { container: 'grid', fields: ['id', 'label', 'command', 'args', 'cwd', 'port', 'bind', 'customBind', 'autostart', 'persistent'] },
    {
      container: 'fold',
      fields: [],
      note: 'restart, health, stop and bootstrapping start equal to the panel defaults — change a group to write it into this entry; leave it alone and it keeps inheriting.',
      sections: [
        {
          container: 'grid',
          fields: ['enabled', 'onPortConflict', 'logBufferLines', 'maxRssMb', 'envFile', 'dependsOn', 'env', 'dataEnvs', 'secretEnv', 'backupPaths', 'backupIgnoreGenerated'],
          slots: [{ after: 'env', name: 'env-warning' }],
        },
        { container: 'lifecycle', fields: [] },
        {
          container: 'group',
          title: 'bootstrap',
          toggle: 'bootstrapEnabled',
          fields: ['bootstrapCommand', 'bootstrapTimeoutSeconds', 'bootstrapRunOnce', 'bootstrapArgs', 'bootstrapEnv'],
        },
        { container: 'group', title: 'on demand', fields: ['onDemandEnabled', 'onDemandIdleMinutes'] },
      ],
    },
  ],
  page: [
    { container: 'pane', title: 'process', fields: ['label', 'command', 'cwd', 'envFile', 'args', 'env', 'dataEnvs', 'secretEnv', 'backupPaths', 'backupIgnoreGenerated'], slots: [{ after: 'env', name: 'env-warning' }, { after: 'secretEnv', name: 'secret-values' }] },
    {
      container: 'pane',
      title: 'port & binding',
      fields: ['port', 'bind', 'customBind', 'onPortConflict', 'logBufferLines', 'liveBind', 'enabled', 'autostart', 'persistent', 'dependsOn'],
    },
    { container: 'lifecycle', fields: [] },
    { container: 'pane', title: 'on demand', fields: ['onDemandEnabled', 'onDemandIdleMinutes'] },
    { container: 'pane', title: 'resources', fields: ['maxRssMb'] },
    {
      container: 'pane',
      title: 'bootstrap',
      toggle: 'bootstrapEnabled',
      fields: ['bootstrapCommand', 'bootstrapTimeoutSeconds', 'bootstrapRunOnce', 'bootstrapArgs', 'bootstrapEnv'],
    },
    {
      container: 'pane',
      title: 'backup dump',
      toggle: 'dumpEnabled',
      fields: ['dumpCommand', 'dumpTimeoutSeconds', 'dumpArgs', 'dumpEnv'],
    },
    {
      container: 'pane',
      title: 'restore load',
      toggle: 'loadEnabled',
      fields: ['loadCommand', 'loadTimeoutSeconds', 'loadArgs', 'loadEnv'],
    },
    { container: 'pane', title: 'deploy', fields: ['deploySteps', 'deployUndo', 'deploySecretEnv', 'deployRestart', 'deployHookBranch'], slots: [{ after: 'deployHookBranch', name: 'deploy-hook' }] },
  ],
}

/**
 * A field's whole entry, layout flags included: a renderer decides where a field goes and when it
 * is inert from these.
 */
export function fieldSpec(variant: FormVariant, key: FieldKey): FieldSpec {
  return FIELD_SPECS[variant][key]
}

/** What is actually *drawn* — the entry minus the flags that placed it. */
export interface FieldPresentation {
  label: string
  control: FieldSpec['control']
  hint?: string
  placeholder?: string
  rows?: number
  required?: boolean
  numeric?: boolean
  full?: boolean
  options?: Array<{ value: string, label: string }>
}

/**
 * A field as a prop bag for the field component: only the drawn properties, because `v-bind` would
 * put the layout flags onto the rendered element as stray attributes.
 */
export function fieldPresentation(variant: FormVariant, key: FieldKey): FieldPresentation {
  const spec = FIELD_SPECS[variant][key]
  return {
    label: spec.label,
    control: spec.control,
    hint: spec.hint,
    placeholder: spec.placeholder,
    rows: spec.rows,
    required: spec.required,
    numeric: spec.numeric,
    full: spec.full,
    options: spec.options,
  }
}

/** What the page's form holds before its entry has arrived in a frame: the schema's defaults. */
export function placeholderConfig(): ServerConfig {
  return serverSchema.assert({ id: 'placeholder', command: 'placeholder' }) as ServerConfig
}

/**
 * The page's form: the shared fields as the strings its boxes hold, the dump/load hooks, and the
 * typed lifecycle groups its own panes bind. The round trip itself is `@shared/server-form`; this
 * only translates the shape.
 */
export type PageForm = ServerFormShape & {
  dumpEnabled: boolean
  dumpCommand: string
  dumpTimeoutSeconds: string
  dumpArgs: string
  dumpEnv: string
  loadEnabled: boolean
  loadCommand: string
  loadTimeoutSeconds: string
  loadArgs: string
  loadEnv: string
  restart: ServerEditForm['restart']
  health: ServerEditForm['health']
  stop: ServerEditForm['stop']
}

function text(value: unknown): string {
  return value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value)) ? '' : String(value)
}

/** A config as the page's boxes show it. */
export function pageFormFrom(config: ServerConfig): PageForm {
  const edit = serverEditForm(config)
  const standard = edit.bind === 'local' || edit.bind === 'lan'
  return {
    label: edit.label,
    command: edit.command,
    args: edit.args,
    cwd: edit.cwd,
    env: edit.env,
    dataEnvs: edit.dataEnvs,
    backupPaths: edit.backupPaths,
    backupIgnoreGenerated: edit.backupIgnoreGenerated,
    dependsOn: edit.dependsOn,
    envFile: edit.envFile,
    secretEnv: edit.secretEnv,
    deploySteps: edit.deploySteps,
    deployUndo: edit.deployUndo,
    deployRestart: edit.deployRestart,
    deploySecretEnv: edit.deploySecretEnv,
    deployHookBranch: edit.deployHookBranch,
    maxRssMb: text(edit.maxRssMb),
    port: text(edit.port),
    bind: standard ? edit.bind : 'custom',
    customBind: standard ? '' : edit.bind,
    onPortConflict: edit.onPortConflict,
    logBufferLines: text(edit.logBufferLines),
    enabled: edit.enabled,
    autostart: edit.autostart,
    persistent: edit.persistent,
    bootstrapEnabled: edit.bootstrap.enabled,
    bootstrapCommand: edit.bootstrap.command,
    bootstrapArgs: edit.bootstrap.args,
    bootstrapEnv: edit.bootstrap.env,
    bootstrapTimeoutSeconds: text(edit.bootstrap.timeoutSeconds),
    bootstrapRunOnce: edit.bootstrap.runOnce,
    onDemandEnabled: edit.onDemand.enabled,
    onDemandIdleMinutes: text(edit.onDemand.idleMinutes),
    dumpEnabled: edit.dump.enabled,
    dumpCommand: edit.dump.command,
    dumpTimeoutSeconds: text(edit.dump.timeoutSeconds),
    dumpArgs: edit.dump.args,
    dumpEnv: edit.dump.env,
    loadEnabled: edit.load.enabled,
    loadCommand: edit.load.command,
    loadTimeoutSeconds: text(edit.load.timeoutSeconds),
    loadArgs: edit.load.args,
    loadEnv: edit.load.env,
    restart: edit.restart,
    health: edit.health,
    stop: edit.stop,
  }
}

function hook(form: PageForm, prefix: 'dump' | 'load'): HookForm {
  return {
    enabled: form[`${prefix}Enabled`],
    command: form[`${prefix}Command`],
    args: form[`${prefix}Args`],
    env: form[`${prefix}Env`],
    timeoutSeconds: form[`${prefix}TimeoutSeconds`],
  }
}

/** The page's boxes as the shared form, for the shared payload and diff. */
export function editFormFromPage(form: PageForm): ServerEditForm {
  return {
    label: form.label,
    command: form.command,
    cwd: form.cwd,
    args: form.args,
    env: form.env,
    dataEnvs: form.dataEnvs,
    backupPaths: form.backupPaths,
    backupIgnoreGenerated: form.backupIgnoreGenerated,
    dependsOn: form.dependsOn,
    envFile: form.envFile,
    secretEnv: form.secretEnv,
    deploySteps: form.deploySteps,
    deployUndo: form.deployUndo,
    deployRestart: form.deployRestart,
    deploySecretEnv: form.deploySecretEnv,
    deployHookBranch: form.deployHookBranch,
    maxRssMb: form.maxRssMb,
    port: form.port,
    bind: form.bind === 'custom' ? form.customBind : form.bind,
    onPortConflict: form.onPortConflict,
    logBufferLines: form.logBufferLines,
    enabled: form.enabled,
    autostart: form.autostart,
    persistent: form.persistent,
    restart: form.restart,
    health: form.health,
    stop: form.stop,
    bootstrap: {
      enabled: form.bootstrapEnabled,
      command: form.bootstrapCommand,
      args: form.bootstrapArgs,
      env: form.bootstrapEnv,
      timeoutSeconds: form.bootstrapTimeoutSeconds,
      runOnce: form.bootstrapRunOnce,
    },
    dump: hook(form, 'dump'),
    load: hook(form, 'load'),
    onDemand: { enabled: form.onDemandEnabled, idleMinutes: form.onDemandIdleMinutes },
  }
}
