import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, dim, fail, green, invocation, printJson } from '#src/cli/io'
import { API_TOKEN_SCOPES } from '#src/config/secrets'
import { errorMessage } from '#src/shared/error-message'
import { formatDateTimeIso } from '#src/shared/ui-format'

/**
 * `token create|ls|revoke` — accounts made for a script, in the secrets file a running panel reads too
 * (`SecretsStore`). A token is sent as `Bearer <id>:<token>`; it is printed once, only its hash is stored.
 */

const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const

/** The scopes a `--scope` flag names, or the sentence that refuses it. */
function parseScopes(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw.trim().length === 0)
    fail(`which scopes? \`--scope read\` (or ${API_TOKEN_SCOPES.join(', ')}, comma-separated)`)
  const scopes = raw.split(',').map(scope => scope.trim()).filter(scope => scope.length > 0)
  const unknown = scopes.filter(scope => !(API_TOKEN_SCOPES as readonly string[]).includes(scope))
  if (unknown.length > 0)
    fail(`unknown scope${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')} — expected any of ${API_TOKEN_SCOPES.join(', ')}`)
  return [...new Set(scopes)]
}

/** The panel keeps no copy of its own: it reads the same secrets file, so this works with it up or down. */
async function openStore(): Promise<import('#src/config/secrets').SecretsStore> {
  const { SecretsStore } = await import('#src/config/secrets')
  const { globalSecretsPath } = await import('#src/helpers/paths')
  return new SecretsStore(globalSecretsPath, undefined, 'global')
}

const tokenLsCommand = defineCommand({
  meta: { name: 'ls' },
  args: { json: jsonArg },
  async run({ args }) {
    const tokens = (await openStore()).listApiTokens()
    if (args.json === true) {
      printJson({ tokens })
      return
    }
    if (tokens.length === 0) {
      process.stdout.write(`no API tokens — \`${invocation()} token create --name monitor --scope read\`\n`)
      return
    }
    for (const token of tokens) {
      const scope = token.scopes.join(',')
      const limit = token.workspaces === undefined ? 'all workspaces' : token.workspaces.join(',')
      const state = token.enabled ? '' : 'disabled · '
      const used = token.lastUsedAt === undefined ? 'never used' : `last used ${formatDateTimeIso(token.lastUsedAt)}`
      process.stdout.write(`${bold(token.id.padEnd(16))} ${token.name.padEnd(20)} ${scope.padEnd(20)} ${dim(`${state}${limit} · ${used}`)}\n`)
    }
    process.stdout.write(`${dim('the value of a token is shown once, at creation — it is not stored anywhere')}\n`)
  },
})

const tokenRevokeCommand = defineCommand({
  meta: { name: 'revoke' },
  args: {
    id: { type: 'positional', required: false, description: 'the token id from ls' },
    json: jsonArg,
  },
  async run({ args }) {
    const id = String(args.id ?? '')
    if (id.length === 0)
      fail(`which token? \`${invocation()} token revoke <id>\` (ids are in \`${invocation()} token ls\`)`)
    const store = await openStore()
    let revoked = false
    try {
      revoked = store.revokeApiToken(id)
    }
    catch (error) {
      fail(errorMessage(error))
    }
    if (!revoked)
      fail(`no API token with the id "${id}" — \`${invocation()} token ls\` lists them`)
    await (await import('#src/cli/audit')).auditCli('token revoke', { id })
    if (args.json === true) {
      printJson({ id, revoked: true })
      return
    }
    process.stdout.write(`${green('revoked')} ${id} — it stops working immediately\n`)
  },
})

const tokenCreateCommand = defineCommand({
  meta: { name: 'create' },
  // No positional: a stray word (`--name Deploy Hook` unquoted) is refused instead of dropped.
  args: {
    name: { type: 'string', description: 'what to call it (a monitor, a deploy hook)' },
    scope: { type: 'string', description: `comma-separated, any of ${API_TOKEN_SCOPES.join(', ')}` },
    workspace: { type: 'string', alias: 'w', description: 'limit it to these workspaces (comma-separated)' },
    json: jsonArg,
  },
  async run({ args }) {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    if (name.length === 0)
      fail(`what should it be called? \`--name monitor\``)
    const scopes = parseScopes(args.scope)
    const workspaces = typeof args.workspace === 'string'
      ? args.workspace.split(',').map(id => id.trim()).filter(id => id.length > 0)
      : undefined
    if (workspaces !== undefined && workspaces.length === 0)
      fail('-w names no workspace — leave it out for every workspace')

    let created: { token: string, record: { id: string } }
    try {
      created = (await openStore()).createApiToken({ name, scopes: scopes as never, ...(workspaces === undefined ? {} : { workspaces }) })
    }
    catch (error) {
      fail(errorMessage(error))
    }

    await (await import('#src/cli/audit')).auditCli('token create', { id: created.record.id })
    if (args.json === true) {
      printJson({ id: created.record.id, name, scopes, token: created.token })
      return
    }
    process.stdout.write(`${green('created')} ${bold(created.record.id)} (${name}) with ${scopes.join(', ')}${workspaces === undefined ? '' : `, limited to ${workspaces.join(', ')}`}\n`)
    process.stdout.write(`  ${bold(created.token)}\n`)
    process.stdout.write(`${dim('  shown once — only its SHA-256 is kept, so copy it now')}\n`)
    process.stdout.write(`${dim(`  send it as \`Authorization: Bearer ${created.record.id}:<token>\``)}\n`)
    process.stdout.write(`${dim(`  revoke it with: ${invocation()} token revoke ${created.record.id}`)}\n`)
  },
})

export const tokenCommand = defineCommand({
  meta: { name: 'token' },
  // Declared so `token` alone answers with this command's usage instead of citty's `No command specified.`
  args: { command: { type: 'positional', required: false } },
  subCommands: { create: tokenCreateCommand, ls: tokenLsCommand, revoke: tokenRevokeCommand },
  run({ args }) {
    const command = String(args.command ?? '')
    if (command !== 'create' && command !== 'ls' && command !== 'revoke')
      fail(`use \`${invocation()} token create|ls|revoke\``)
  },
})
