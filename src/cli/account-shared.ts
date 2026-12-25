import type { ApiTokenScope } from '#src/shared/api-scopes'
import fs from 'node:fs'
import process from 'node:process'
import { defineCommand } from 'citty'
import { confirmed, dim, fail, green, invocation, printJson } from '#src/cli/io'
import { errorMessage } from '#src/shared/error-message'

/**
 * `account shared` — the one credential every agent and tool on this machine uses, so none mints its
 * own. Only `--header` prints the secret, and only into a pipe.
 */

/** The panel's loopback origin while the process `run.json` names is alive and the listener is this home's. */
async function localOrigin(): Promise<string | null> {
  const { answersForThisHome, readRuntime, runtimeIsAlive } = await import('#src/helpers/daemon')
  const runtime = readRuntime()
  if (runtime === null || !(await runtimeIsAlive(runtime)))
    return null
  return await answersForThisHome(runtime.probeUrl) ? new URL(runtime.probeUrl).origin : null
}

/** What a scope name alone does not tell the person agreeing to it. */
function consequences(scopes: readonly string[]): string {
  const can = [
    ...(scopes.includes('config') || scopes.includes('admin') ? ['run any command as you'] : []),
    ...(scopes.includes('proxy') || scopes.includes('admin') ? ['publish services through the reverse proxy'] : []),
  ]
  return can.length === 0 ? '' : ` Those agents and tools can then ${can.join(' and ')}.`
}

export function createSharedCommand(parse: {
  scopes: (raw: unknown) => string[] | null
  workspaces: (raw: unknown) => string[] | undefined
}) {
  return defineCommand({
    meta: { name: 'shared' },
    args: {
      create: { type: 'boolean', description: 'create it, after asking' },
      rotate: { type: 'boolean', description: 'replace its secret, after asking' },
      header: { type: 'string', description: 'print its Authorization header into a pipe, for the panel at this URL' },
      scope: { type: 'string', description: 'with --create: its scopes (default: read,logs,lifecycle,config,proxy; no proxy with -w)' },
      workspace: { type: 'string', alias: 'w', description: 'with --create: limit it to these workspaces (comma-separated)' },
      yes: { type: 'boolean', alias: 'y', description: 'create or rotate without asking' },
      json: { type: 'boolean', description: 'print one document on stdout' },
    },
    async run({ args }) {
      const create = args.create === true
      const rotate = args.rotate === true
      const header = args.header !== undefined
      if ([create, rotate, header].filter(Boolean).length > 1)
        fail('--create, --rotate and --header do different things — pass one')
      if (!create && (args.scope !== undefined || args.workspace !== undefined))
        fail(`--scope and -w go with --create — \`${invocation()} account edit agents\` changes an existing account`)
      if (args.yes === true && !create && !rotate)
        fail('--yes goes with --create or --rotate')
      if (header && args.json === true)
        fail('--header prints one header line, not JSON')

      const { SecretsStore } = await import('#src/config/secrets')
      const { defaultSharedScopes, SHARED_ACCOUNT_ID, SharedAccount } = await import('#src/config/shared-account')
      const { globalSecretsPath, sharedCredentialPath } = await import('#src/helpers/paths')
      const shared = new SharedAccount(new SecretsStore(globalSecretsPath, undefined, 'global'), sharedCredentialPath)
      const state = shared.state()
      const remedy = {
        none: `ask the owner to run \`${invocation()} account shared --create\``,
        ready: '',
        unheld: `the account exists but its secret is not kept here — \`${invocation()} account shared --rotate\` replaces it`,
        stale: `the panel no longer accepts the credential kept here — \`${invocation()} account shared --rotate\` replaces it`,
        disabled: `the owner disabled it — \`${invocation()} account edit ${SHARED_ACCOUNT_ID} --enable\` undoes that`,
      }[state]

      if (header) {
        if (process.stdout.isTTY === true || fs.fstatSync(1).isFile())
          fail('--header prints a secret: pipe it, for example into `curl -H @-`, never to a screen or a file')
        const credential = shared.credential()
        if (credential === null)
          fail(`no usable shared account: ${remedy}`)
        // A credential handed out while the panel is down would go to whatever took its port.
        const origin = await localOrigin()
        if (origin === null)
          fail(`no panel here answers as this home's own, so the secret stays put — start it, or restart one still running an older release (\`${invocation()} status\`)`)
        if (originOf(args.header) !== origin)
          fail(`this panel is at ${origin}, not at the URL --header names`)
        process.stdout.write(`Authorization: Bearer ${credential}\n`)
        return
      }

      let changed = false
      if (create && state !== 'ready') {
        if (state !== 'none')
          fail(remedy)
        const workspaces = parse.workspaces(args.workspace)
        const scopes = (parse.scopes(args.scope) ?? defaultSharedScopes(workspaces !== undefined)) as ApiTokenScope[]
        const limit = workspaces === undefined ? 'every workspace' : workspaces.join(', ')
        const what = `Create the "${SHARED_ACCOUNT_ID}" account (${scopes.join(', ')}; ${limit}) for every agent and tool you run on this machine?${consequences(scopes)}`
        if (!await confirmed(what, args.yes === true))
          fail('nothing was created')
        attempt(() => shared.create({ scopes, ...(workspaces === undefined ? {} : { workspaces }) }))
        changed = true
      }
      // A repeated `--create` is how two agents end up sharing; asking for other access is not a repeat.
      else if (create && (args.scope !== undefined || args.workspace !== undefined)) {
        fail(`the shared account already exists — \`${invocation()} account edit ${SHARED_ACCOUNT_ID}\` changes what it may do`)
      }
      if (rotate) {
        if (state === 'none' || state === 'disabled')
          fail(remedy)
        if (!await confirmed(`Replace the "${SHARED_ACCOUNT_ID}" secret, and let every agent and tool you run on this machine use the account (${shared.view()?.scopes.join(', ')})?${consequences(shared.view()?.scopes ?? [])} Anything holding a copy of the old one stops working.`, args.yes === true))
          fail('nothing was changed')
        attempt(() => shared.rotate())
        changed = true
      }

      if (changed)
        await (await import('#src/cli/audit')).auditCli(`account shared --${rotate ? 'rotate' : 'create'}`, { id: SHARED_ACCOUNT_ID })

      const account = shared.view()
      const now = changed ? shared.state() : state
      const url = now === 'ready' ? await localOrigin() : null
      if (args.json === true) {
        printJson({
          id: SHARED_ACCOUNT_ID,
          state: now,
          changed,
          file: shared.file,
          ...(account === null
            ? {}
            : { scopes: account.scopes, ...(account.workspaces === undefined ? {} : { workspaces: account.workspaces }), ...(account.servers === undefined ? {} : { servers: account.servers }), ...(account.temporary === undefined ? {} : { temporary: account.temporary }) }),
          ...(url === null ? {} : { url }),
        })
        return
      }
      if (account === null || now !== 'ready') {
        process.stdout.write(`${SHARED_ACCOUNT_ID}: ${now} — ${remedy}\n`)
        return
      }
      const verb = create && changed ? 'created' : changed ? 'rotated' : 'ready'
      process.stdout.write(`${green(verb)} ${SHARED_ACCOUNT_ID} with ${account.scopes.join(', ')}${account.temporary === undefined ? '' : `, and ${account.temporary.scopes.join(', ')} until ${new Date(account.temporary.until).toISOString()}`}\n`)
      process.stdout.write(`${dim(`  kept in ${shared.file}, readable only by you`)}\n`)
      process.stdout.write(`${dim(`  ${url === null ? 'the panel is not answering' : `${invocation()} account shared --header ${url} | curl -q --noproxy '*' -sS -H @- ${url}/api/state`}`)}\n`)
      process.stdout.write(`${dim(`  \`${invocation()} account revoke ${SHARED_ACCOUNT_ID}\` ends it for every agent`)}\n`)
    },
  })
}

function originOf(url: unknown): string | null {
  return typeof url === 'string' && URL.canParse(url) ? new URL(url).origin : null
}

function attempt(work: () => void): void {
  try {
    work()
  }
  catch (error) {
    fail(errorMessage(error))
  }
}
