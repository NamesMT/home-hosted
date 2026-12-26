import process from 'node:process'
import { defineCommand } from 'citty'
import { createSharedCommand } from '#src/cli/account-shared'
import { dim, fail, green, invocation, paint, printJson, promptHidden } from '#src/cli/io'
import { commaList, durationMinutes, scopeList } from '#src/cli/values'
import { accountIdProblem, API_TOKEN_SCOPES, generateAccountSecret } from '#src/config/secrets'
import { isProgramAccount, SHARED_ACCOUNT_ID } from '#src/config/shared-account'
import { opensAppsOnly, TEMPORARY_ACCESS_MAX_MINUTES } from '#src/shared/api-scopes'
import { errorMessage } from '#src/shared/error-message'
import { passwordLength, WEAK_PASSWORD_LENGTH } from '#src/shared/password-policy'

/**
 * `account` — the panel's credentials, without the API. One account is one credential: `id` + `secret`
 * signs in, and the same pair works as `Authorization: Bearer <id>:<secret>`.
 */

export function passwordWarning(password: string): string | null {
  const length = passwordLength(password)
  return length < WEAK_PASSWORD_LENGTH ? `${length} characters is short and easy to guess` : null
}

const idArg = { type: 'positional', required: false, description: 'the account id' } as const
const scopeArg = { type: 'string', description: `comma-separated, any of ${API_TOKEN_SCOPES.join(', ')} (default: all)` } as const
const workspaceArg = { type: 'string', alias: 'w', description: 'limit it to these workspaces (comma-separated)' } as const
const serversArg = { type: 'string', description: `limit its start, stop, restart and deploy to these server ids (comma-separated; "-" allows none, "" lifts it)` } as const
const labelArg = { type: 'string', description: 'a human label, defaults to the id' } as const
const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const

type SecretsStore = import('#src/config/secrets').SecretsStore

async function openStore(): Promise<{ store: SecretsStore, path: string }> {
  const { SecretsStore } = await import('#src/config/secrets')
  const { globalSecretsPath } = await import('#src/helpers/paths')
  return { store: new SecretsStore(globalSecretsPath, undefined, 'global'), path: globalSecretsPath }
}

async function openSettings(write: boolean): Promise<import('#src/config/settings').GlobalSettingsStore> {
  const { GlobalSettingsStore } = await import('#src/config/settings')
  const settings = new GlobalSettingsStore()
  settings.load({ write })
  return settings
}

function workspacesOf(raw: unknown): string[] | undefined {
  if (typeof raw !== 'string' || raw.trim().length === 0)
    return undefined
  const ids = commaList(raw)
  if (ids.length === 0)
    fail('-w names no workspace')
  return ids
}

/** For an account being made: an empty limit (an unset script variable) must not mean every workspace. */
function newWorkspaceLimit(raw: unknown): string[] | undefined {
  if (raw !== undefined && workspacesOf(raw) === undefined)
    fail('-w names no workspace — leave it out for every workspace')
  return workspacesOf(raw)
}

/** `--servers -` means "no server"; an id starts with a letter or digit, so `-` can never name one. */
const NO_SERVER = '-'

/** What `--servers` asks for: `-` allows no server, `""` lifts the limit (as `-w ""` does), a list is those ids. */
function serversOf(raw: unknown): { kind: 'absent' } | { kind: 'clear' } | { kind: 'none' } | { kind: 'list', ids: string[] } {
  if (typeof raw !== 'string')
    return { kind: 'absent' }
  const text = raw.trim()
  if (text.length === 0)
    return { kind: 'clear' }
  if (text === NO_SERVER)
    return { kind: 'none' }
  return { kind: 'list', ids: commaList(text) }
}

function unknownAccount(id: string): never {
  fail(`no account with the id "${id}" — \`${invocation()} account ls\` lists them`)
}

/** `admin until 2026-12-26T10:00:00.000Z`, as the API writes a time. */
function temporaryText(temporary: { scopes: readonly string[], until: number }): string {
  return `${temporary.scopes.join(',')} until ${new Date(temporary.until).toISOString()}`
}

/** `HHOSTED_SECRET` when set, held to the same length verdict as `account secret`; else `null`. */
function secretFromEnvironment(): { secret: string, warning: string | null } | null {
  const secret = process.env.HHOSTED_SECRET
  if (secret === undefined || secret.length === 0)
    return null
  return { secret, warning: passwordWarning(secret) }
}

const accountLsCommand = defineCommand({
  meta: { name: 'ls' },
  args: { json: jsonArg },
  async run({ args }) {
    const { store } = await openStore()
    const accounts = store.listAccounts()
    if (args.json === true) {
      printJson({ accounts })
      return
    }
    if (accounts.length === 0) {
      process.stdout.write(`no accounts — \`${invocation()} account create admin\`\n`)
      return
    }
    for (const account of accounts) {
      const scope = account.scopes.join(',')
      const limit = account.workspaces === undefined ? 'all workspaces' : account.workspaces.join(',')
      const servers = account.servers === undefined ? '' : ` · servers ${account.servers.length === 0 ? 'none' : account.servers.join(',')}`
      const twoStep = account.twoStep === true ? ' · two-step sign-in' : ''
      const temporary = account.temporary === undefined ? '' : ` · also ${temporaryText(account.temporary)}`
      const state = account.enabled ? (account.isDefault ? 'first-run' : 'enabled') : 'disabled'
      process.stdout.write(`${account.id.padEnd(16)} ${account.label.padEnd(20)} ${scope.padEnd(24)} ${dim(`${state} · ${limit}${servers}${twoStep}${temporary}`)}\n`)
    }
    process.stdout.write(`${dim('a secret is shown once, at creation or when it is set — only a hash is kept')}\n`)
  },
})

const accountCreateCommand = defineCommand({
  meta: { name: 'create' },
  args: { id: idArg, scope: scopeArg, workspace: workspaceArg, servers: serversArg, label: labelArg, json: jsonArg },
  async run({ args }) {
    const id = String(args.id ?? '')
    if (id.length === 0)
      fail(`which id? \`${invocation()} account create admin --scope read,lifecycle\``)
    const problem = accountIdProblem(id)
    if (problem !== null)
      fail(problem)
    const scopes = parseScopes(args.scope)
    const workspaces = newWorkspaceLimit(args.workspace)
    const servers = serversOf(args.servers)
    // A new account cannot be told to "clear" a narrowing it does not have: that is just absent.
    if (servers.kind === 'clear')
      fail(`there is no server grant to clear on a new account — pass --servers <ids>, or \`--servers ${NO_SERVER}\` for none`)
    const { store } = await openStore()
    let created: { account: { id: string }, secret: string }
    try {
      created = store.createAccount({
        id,
        ...(typeof args.label === 'string' ? { label: args.label } : {}),
        scopes: (scopes ?? [...API_TOKEN_SCOPES]) as never,
        ...(workspaces === undefined ? {} : { workspaces }),
        ...(servers.kind === 'none' ? { servers: [] } : servers.kind === 'list' ? { servers: servers.ids } : {}),
        ...(process.env.HHOSTED_SECRET === undefined ? {} : { secret: process.env.HHOSTED_SECRET }),
      })
    }
    catch (error) {
      fail(errorMessage(error))
    }
    await (await import('#src/cli/audit')).auditCli('account create', { id })
    if (args.json === true) {
      printJson({ id: created.account.id, secret: created.secret })
      return
    }
    process.stdout.write(`${green('created')} ${created.account.id} with ${(scopes ?? [...API_TOKEN_SCOPES]).join(', ')}\n`)
    process.stdout.write(`  ${created.secret}\n`)
    process.stdout.write(`${dim('  shown once — only a hash is kept, so copy it now')}\n`)
    process.stdout.write(`${dim(`  sign in as ${created.account.id} with it, or send it as \`Authorization: Bearer ${created.account.id}:<secret>\``)}\n`)
    // The hint carries this home's `--home`.
    process.stdout.write(`${dim(`  otherwise: \`${invocation()} account secret ${created.account.id}\` to set your own, \`${invocation()} account ls\` to list them`)}\n`)
  },
})

const accountSecretCommand = defineCommand({
  meta: { name: 'secret' },
  args: { id: idArg },
  async run({ args }) {
    const id = String(args.id ?? '')
    if (id.length === 0)
      fail(`which account? \`${invocation()} account secret admin\``)
    const { store, path } = await openStore()
    if (store.account(id) === null)
      unknownAccount(id)
    const interactive = process.stdin.isTTY === true
    let secret = process.env.HHOSTED_SECRET
    if (secret === undefined && interactive) {
      secret = await promptHidden(`New secret for ${id}: `)
      const again = await promptHidden('Repeat it: ')
      if (secret !== again)
        fail('the secrets do not match')
    }
    if (secret === undefined || secret.length === 0)
      fail('no secret given: run interactively, or set HHOSTED_SECRET for a non-interactive run')

    const warning = passwordWarning(secret)

    store.setAccountSecret(id, secret)
    await (await import('#src/cli/audit')).auditCli('account secret', { id })
    process.stdout.write(`${green('secret stored')} for ${id} in ${path} (mode 0600)\n`)
    if (warning !== null)
      process.stdout.write(`${paint('33', 'note')} ${warning}\n`)
    process.stdout.write(`${dim('a running panel picks it up immediately; that account\'s other sessions are signed out')}\n`)
  },
})

/** Refuses to take away the last account a person can sign in with. */
function requireOtherSignIn(store: SecretsStore, id: string): void {
  if (!store.listAccounts().some(account => account.id !== id && account.enabled && !opensAppsOnly(account) && !isProgramAccount(account.id)))
    fail('that is the last account that can sign in — create another first, or the panel would have no way in')
}

const accountRevokeCommand = defineCommand({
  meta: { name: 'revoke' },
  args: { id: idArg, json: jsonArg },
  async run({ args }) {
    const id = String(args.id ?? '')
    if (id.length === 0)
      fail(`which account? \`${invocation()} account revoke admin\``)
    const { store } = await openStore()
    requireOtherSignIn(store, id)
    if (id === SHARED_ACCOUNT_ID) {
      const { SharedAccount } = await import('#src/config/shared-account')
      const { sharedCredentialPath } = await import('#src/helpers/paths')
      if (!new SharedAccount(store, sharedCredentialPath).revoke())
        unknownAccount(id)
    }
    else if (!store.revokeAccount(id)) {
      unknownAccount(id)
    }
    await (await import('#src/cli/audit')).auditCli('account revoke', { id })
    if (args.json === true) {
      printJson({ id, revoked: true })
      return
    }
    process.stdout.write(`${green('revoked')} ${id} — its sessions end immediately\n`)
  },
})

const accountEditCommand = defineCommand({
  meta: { name: 'edit' },
  args: {
    id: idArg,
    scope: scopeArg,
    workspace: workspaceArg,
    servers: serversArg,
    label: labelArg,
    enable: { type: 'boolean', description: 're-enable a disabled account' },
    disable: { type: 'boolean', description: 'refuse this account\'s credential without deleting it' },
    twoStep: { type: 'boolean', negativeDescription: 'switch its two-step sign-in off, for a lost phone and lost recovery codes' },
    json: jsonArg,
  },
  async run({ args }) {
    const id = String(args.id ?? '')
    if (id.length === 0)
      fail(`which account? \`${invocation()} account edit monitor --scope read\``)
    if (args.enable === true && args.disable === true)
      fail('--enable and --disable contradict each other')
    if (args.twoStep === true)
      fail('two-step sign-in is switched on in the panel, signed in as that account: Global settings → Authentication')
    const twoStepOff = args.twoStep === false
    const scopes = parseScopes(args.scope)
    const enabled = args.enable === true ? true : args.disable === true ? false : undefined
    // `-w ""` clears the limit; an absent flag keeps it.
    const workspaceLimit = typeof args.workspace === 'string' ? (workspacesOf(args.workspace) ?? null) : undefined
    // `--servers ""` lifts the narrowing (`null`); `--servers -` keeps it with no server allowed (`[]`).
    const asked = serversOf(args.servers)
    const serverLimit = asked.kind === 'absent'
      ? undefined
      : asked.kind === 'clear' ? null : asked.kind === 'none' ? [] : asked.ids
    const label = typeof args.label === 'string' ? args.label : undefined
    if (enabled === undefined && workspaceLimit === undefined && serverLimit === undefined && scopes === null && label === undefined && !twoStepOff)
      fail('nothing to change: pass --scope, -w/--workspace, --servers, --label, --enable, --disable or --no-two-step')
    const { store } = await openStore()
    if (store.account(id) === null)
      unknownAccount(id)
    if (enabled === false)
      requireOtherSignIn(store, id)
    try {
      if (twoStepOff)
        store.setTwoStep(id, null)
      store.updateAccount(id, {
        ...(enabled === undefined ? {} : { enabled }),
        ...(workspaceLimit === undefined ? {} : { workspaces: workspaceLimit }),
        ...(serverLimit === undefined ? {} : { servers: serverLimit }),
        ...(scopes === null ? {} : { scopes: scopes as never }),
        ...(label === undefined ? {} : { label }),
      })
    }
    catch (error) {
      fail(errorMessage(error))
    }
    const fields = Object.entries({ enabled, workspaces: workspaceLimit, servers: serverLimit, scopes: scopes ?? undefined, label, twoStep: twoStepOff ? false : undefined })
      .filter(([, value]) => value !== undefined)
      .map(([name]) => name)
    await (await import('#src/cli/audit')).auditCli('account edit', { id, fields })
    if (args.json === true) {
      printJson({ account: store.listAccounts().find(account => account.id === id) })
      return
    }
    process.stdout.write(`${green('updated')} ${id}${enabled === false ? ' — its credential is refused until --enable' : ''}\n`)
  },
})

const accountGrantCommand = defineCommand({
  meta: { name: 'grant' },
  args: {
    id: idArg,
    scope: { type: 'string', description: `the extra scopes, comma-separated, any of ${API_TOKEN_SCOPES.join(', ')}` },
    for: { type: 'string', description: 'how long: 30m, 1h, 2d (at most 7d)' },
    end: { type: 'boolean', description: 'end the temporary access now' },
    json: jsonArg,
  },
  async run({ args }) {
    const id = String(args.id ?? '')
    if (id.length === 0)
      fail(`which account? \`${invocation()} account grant agents --scope admin --for 1h\``)
    const end = args.end === true
    if (end && (args.scope !== undefined || args.for !== undefined))
      fail('--end takes neither --scope nor --for')
    const scopes = parseScopes(args.scope)
    const minutes = durationMinutes(args.for)
    if (!end && scopes === null)
      fail('which scopes? for example `--scope admin`')
    if (!end && (minutes === null || minutes < 1 || minutes > TEMPORARY_ACCESS_MAX_MINUTES))
      fail('--for needs a length such as 30m, 1h or 2d, at most 7d')
    const { store } = await openStore()
    const current = store.account(id)
    if (current === null)
      unknownAccount(id)
    if (!end && (current.scopes.includes('admin') || scopes!.every(scope => (current.scopes as string[]).includes(scope))))
      fail(`${id} already has ${current.scopes.includes('admin') ? 'admin, which is everything' : scopes!.join(', ')}`)
    store.updateAccount(id, { temporary: end ? null : { scopes: scopes as never, minutes: minutes! } })
    await (await import('#src/cli/audit')).auditCli(`account grant${end ? ' --end' : ''}`, { id })
    const account = store.listAccounts().find(entry => entry.id === id)
    if (args.json === true) {
      printJson({ account })
      return
    }
    process.stdout.write(account?.temporary === undefined
      ? `${green('ended')} the temporary access of ${id}\n`
      : `${green('granted')} ${id} ${temporaryText(account.temporary)}\n${dim(`  what it changes meanwhile stays; \`${invocation()} account grant ${id} --end\` ends it early`)}\n`)
  },
})

/**
 * The account `reset` acts on with no id: one that can undo whatever locked the person out — an
 * `admin` with no workspace limit first, an enabled one before a disabled one. Never a
 * program's account, whose secret is not a person's way in. A read-only monitor
 * would sign in to a panel where it can change nothing.
 */
function recoveryTarget(store: SecretsStore): string {
  const admins = store.listAccounts().filter(account => account.scopes.includes('admin') && !isProgramAccount(account.id))
  const rank = (account: (typeof admins)[number]): number => (account.enabled ? 0 : 2) + (account.workspaces === undefined ? 0 : 1)
  return [...admins].sort((left, right) => rank(left) - rank(right))[0]?.id ?? 'default'
}

const accountResetCommand = defineCommand({
  meta: { name: 'reset' },
  args: { id: idArg, json: jsonArg },
  async run({ args }) {
    const { store } = await openStore()
    const named = String(args.id ?? '')
    const target = named.length > 0 ? named : recoveryTarget(store)
    const problem = accountIdProblem(target)
    if (problem !== null)
      fail(problem)
    const chosen = secretFromEnvironment()
    const secret = chosen?.secret ?? generateAccountSecret()
    const existing = store.account(target)
    const reenabled = existing !== null && existing.enabled !== true
    if (existing === null) {
      store.createAccount({ id: target, label: target, scopes: [...API_TOKEN_SCOPES], secret })
    }
    else {
      store.setAccountSecret(target, secret)
      // The phone may be what was lost.
      store.setTwoStep(target, null)
      // Resetting a disabled account is a person locked out who means to sign in with it.
      if (reenabled)
        store.updateAccount(target, { enabled: true })
    }
    await (await import('#src/cli/audit')).auditCli('account reset', { id: target })
    const authOff = !(await openSettings(false)).control.auth.enabled
    if (args.json === true) {
      // A secret the person chose is theirs already; only a generated one is printed.
      printJson({ id: target, ...(chosen === null ? { secret } : {}), ...(reenabled ? { reenabled: true } : {}) })
      return
    }
    process.stdout.write(`${green('reset')} ${target}${reenabled ? ' (and enabled it again)' : ''} — sign in with:\n`)
    process.stdout.write(`  id     ${target}\n`)
    process.stdout.write(`  secret ${chosen === null ? secret : dim('the one in HHOSTED_SECRET')}\n`)
    if (chosen !== null && chosen.warning !== null)
      process.stdout.write(`${paint('33', 'note')} ${chosen.warning}\n`)
    if (chosen === null)
      process.stdout.write(`${dim('  shown once; set your own in Global settings → Accounts after signing in')}\n`)
    if (authOff)
      process.stdout.write(`${dim(`  authentication is off — \`${invocation()} account enable-auth\` turns it back on`)}\n`)
  },
})

const accountDisableAuthCommand = defineCommand({
  meta: { name: 'disable-auth' },
  args: {},
  async run() {
    const settings = await openSettings(true)
    settings.updateControl({ auth: { enabled: false } })
    await (await import('#src/cli/audit')).auditCli('account disable-auth')
    process.stdout.write(`${green('authentication off')} — the accounts are kept; \`${invocation()} account enable-auth\` turns it back on\n`)
  },
})

const accountEnableAuthCommand = defineCommand({
  meta: { name: 'enable-auth' },
  args: {},
  async run() {
    const { store } = await openStore()
    if (!store.listAccounts().some(account => account.enabled))
      fail(`no enabled account could sign in afterwards — \`${invocation()} account reset\` first`)
    const settings = await openSettings(true)
    settings.updateControl({ auth: { enabled: true } })
    await (await import('#src/cli/audit')).auditCli('account enable-auth')
    process.stdout.write(`${green('authentication on')} — sign in with an account (\`${invocation()} account ls\` lists them)\n`)
  },
})

export const ACCOUNT_SUBCOMMANDS = ['create', 'ls', 'edit', 'grant', 'secret', 'revoke', 'reset', 'shared', 'disable-auth', 'enable-auth'] as const

export const accountCommand = defineCommand({
  meta: { name: 'account' },
  // Declared so `account` alone answers with this command's usage instead of citty's `No command specified.`
  args: { command: { type: 'positional', required: false } },
  subCommands: {
    'create': accountCreateCommand,
    'ls': accountLsCommand,
    'edit': accountEditCommand,
    'grant': accountGrantCommand,
    'secret': accountSecretCommand,
    'revoke': accountRevokeCommand,
    'reset': accountResetCommand,
    'shared': createSharedCommand({ scopes: parseScopes, workspaces: newWorkspaceLimit }),
    'disable-auth': accountDisableAuthCommand,
    'enable-auth': accountEnableAuthCommand,
  },
  run({ args }) {
    if (!(ACCOUNT_SUBCOMMANDS as readonly string[]).includes(String(args.command ?? '')))
      fail(`use \`${invocation()} account ${ACCOUNT_SUBCOMMANDS.join('|')}\``)
  },
})

/** The scopes a `--scope` flag names, or `null` for "every scope". */
function parseScopes(raw: unknown): string[] | null {
  if (raw === undefined)
    return null
  const scopes = scopeList(raw)
  if ('error' in scopes)
    fail(scopes.error)
  return scopes
}
