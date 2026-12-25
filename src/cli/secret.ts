import process from 'node:process'
import { defineCommand } from 'citty'
import { workspaceFlag } from '#src/cli/entry-ref'
import { bold, dim, fail, green, invocation, printJson, promptHidden } from '#src/cli/io'
import { declaredElsewhere, plainId } from '#src/cli/server-ref'
import { errorMessage } from '#src/shared/error-message'

/**
 * `secret set|unset|ls <id> [NAME]` — a server's or job's secret environment, through the running
 * panel when it is up, else the workspace's `.secrets.json` (both via `SecretsStore`).
 *
 * Nothing here prints a value, on any path, including an error.
 */

interface SecretContext {
  workspace: string
  secrets: import('#src/config/secrets').SecretsStore
  secretEnv: string[]
  /** Servers and jobs are separate key spaces (`serverEnv`/`jobEnv`); the two maps must never be crossed. */
  domain: 'server' | 'job'
}

/**
 * Everything a command needs, through the panel or from disk. A 404 from a panel that predates the
 * route is reported as "restart it", not "no such server".
 */
async function readContext(command: string, id: string, workspaceFlag: string | undefined, online: boolean, runtime: import('#src/helpers/daemon').Runtime): Promise<SecretContext> {
  if (online) {
    const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
    const { workspacesPath } = await import('#src/helpers/paths')
    const workspace = workspaceFlag === undefined || workspaceFlag.length === 0 ? readDefaultWorkspaceId(workspacesPath) : workspaceFlag
    const where = `?workspace=${encodeURIComponent(workspace)}`
    const servers = await controlList(runtime, `/_hh/servers${where}`, 'servers', workspace)
    const found = servers.find(server => server.id === id)
    if (found !== undefined)
      return { workspace, secrets: null as never, secretEnv: found.config?.secretEnv ?? [], domain: 'server' }

    const jobs = await controlList(runtime, `/_hh/jobs${where}`, 'jobs', workspace)
    const job = jobs.find(entry => entry.id === id)
    if (job !== undefined)
      return { workspace, secrets: null as never, secretEnv: job.secretEnv ?? [], domain: 'job' }

    return unknownTarget(command, id, workspace)
  }

  const { openOfflineStore } = await import('#src/cli/offline-store')
  const { id: workspace, store } = await openOfflineStore(workspaceFlag, { write: false })
  const { SecretsStore } = await import('#src/config/secrets')
  const { workspaceJobsPath, workspaceSecretsPath } = await import('#src/helpers/paths')
  const secrets = new SecretsStore(workspaceSecretsPath(workspace), undefined, 'workspace')
  const entry = store.getServer(id)
  if (entry !== undefined)
    return { workspace, secrets, secretEnv: entry.secretEnv, domain: 'server' }

  const { JobStore } = await import('#src/config/jobs')
  let job: { secretEnv?: string[] } | null = null
  try {
    job = new JobStore(workspaceJobsPath(workspace)).get(id)
  }
  catch (error) {
    fail(`cannot read the jobs for workspace "${workspace}": ${errorMessage(error)}`)
  }
  if (job !== null)
    return { workspace, secrets, secretEnv: job.secretEnv ?? [], domain: 'job' }

  return unknownTarget(command, id, workspace)
}

async function unknownTarget(command: string, id: string, workspace: string): Promise<never> {
  const about = { id, command: `secret ${command}` }
  const elsewhere = await declaredElsewhere({ ...about, kind: 'server' }) || await declaredElsewhere({ ...about, kind: 'job' })
  fail(`unknown server or job "${id}" in workspace "${workspace}"${elsewhere}`)
}

async function controlList(
  runtime: import('#src/helpers/daemon').Runtime,
  path: string,
  key: 'servers' | 'jobs',
  workspace: string,
): Promise<Array<{ id: string, config?: { secretEnv?: string[] }, secretEnv?: string[] }>> {
  const { requestControl } = await import('#src/helpers/daemon')
  const answer = await requestControl(runtime, path, 15_000, 'GET')
  if (answer === null)
    fail(`the control panel is not answering on ${runtime.probeUrl}`)
  if (answer.status === 404) {
    const code = (answer.body as { code?: string } | null)?.code
    fail(code === 'UNKNOWN_WORKSPACE'
      ? `unknown workspace "${workspace}"`
      : `the panel on ${runtime.url} is home-hosted ${runtime.version}, which cannot read secrets from the CLI — restart it on this release`)
  }
  if (answer.status !== 200)
    fail((answer.body as { message?: string } | null)?.message ?? `the panel answered ${answer.status}`)
  return ((answer.body as Record<string, unknown> | null)?.[key] as Array<{ id: string, config?: { secretEnv?: string[] }, secretEnv?: string[] }> | undefined) ?? []
}

/** Throws the refusal, so a caller can undo what it did before. */
async function apply(id: string, workspace: string, domain: 'server' | 'job', body: { set?: Record<string, string>, unset?: string[] }, runtime: import('#src/helpers/daemon').Runtime | null): Promise<void> {
  if (runtime !== null) {
    const { requestControl } = await import('#src/helpers/daemon')
    const where = `?workspace=${encodeURIComponent(workspace)}`
    // A job writes through its own route, to `jobEnv`, never the server map of the same name.
    const path = domain === 'job' ? '/_hh/jobs/secrets' : '/_hh/servers/secrets'
    const answer = await requestControl(runtime, `${path}/${encodeURIComponent(id)}${where}`, 15_000, 'POST', body)
    if (answer === null)
      throw new Error(`the control panel is not answering on ${runtime.probeUrl}`)
    if (answer.status === 404) {
      // A 404 also means an old panel without this route; its `code` tells them apart.
      const message = answer.body as { message?: string, code?: string } | null
      if (message?.code === 'UNKNOWN_JOB' || message?.code === 'UNKNOWN_SERVER')
        throw new Error(message.message ?? `unknown ${domain} "${id}"`)
      throw new Error(`the panel on ${runtime.url} is home-hosted ${runtime.version}, which cannot write ${domain} secrets from the CLI — restart it on this release`)
    }
    if (answer.status !== 200)
      throw new Error((answer.body as { message?: string } | null)?.message ?? `the panel answered ${answer.status}`)
    return
  }

  const [{ SecretsStore }, { workspaceSecretsPath }] = await Promise.all([
    import('#src/config/secrets'),
    import('#src/helpers/paths'),
  ])
  const secrets = new SecretsStore(workspaceSecretsPath(workspace), undefined, 'workspace')
  if ((body.unset ?? []).length > 0) {
    if (domain === 'job')
      secrets.unsetJobEnv(id, body.unset ?? [])
    else
      secrets.unsetServerEnv(id, body.unset ?? [])
  }
  if (body.set !== undefined && Object.keys(body.set).length > 0) {
    const current = domain === 'job' ? secrets.jobEnv(id) : secrets.serverEnv(id)
    const next = { ...current, ...body.set }
    if (domain === 'job')
      secrets.setJobEnv(id, next)
    else
      secrets.setServerEnv(id, next)
  }
  await (await import('#src/cli/audit')).auditCli(`secret (${domain})`, { workspace, id, fields: [...Object.keys(body.set ?? {}), ...(body.unset ?? [])] })
}

/** Replaces the entry's list of secret names, as `edit --set secretEnv=…` does. Throws the refusal. */
async function declareNames(id: string, { workspace, domain }: SecretContext, secretEnv: string[], runtime: import('#src/helpers/daemon').Runtime | null): Promise<void> {
  if (runtime !== null) {
    const { requestControl } = await import('#src/helpers/daemon')
    const answer = await requestControl(runtime, `/_hh/api/${domain}s/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspace)}`, 15_000, 'PATCH', { secretEnv })
    if (answer === null || answer.status >= 300)
      throw new Error((answer?.body as { message?: string } | null)?.message ?? `the control panel did not answer on ${runtime.probeUrl}`)
    return
  }
  if (domain === 'job') {
    const [{ JobStore }, { workspaceJobsPath }] = await Promise.all([import('#src/config/jobs'), import('#src/helpers/paths')])
    new JobStore(workspaceJobsPath(workspace)).update(id, { secretEnv })
  }
  else {
    const { openWorkspaceStore } = await import('#src/cli/offline-store')
    const { store } = await openWorkspaceStore(workspace)
    store.updateServer(id, { secretEnv })
  }
  await (await import('#src/cli/audit')).auditCli(domain === 'job' ? 'job edit' : 'edit', { workspace, id, fields: ['secretEnv'] })
}

/**
 * Declares a name and stores its value. The name goes first, because a value nothing declares is
 * refused; it is taken back when the value cannot be stored.
 */
async function declareAndStore(id: string, name: string, value: string, context: SecretContext, runtime: import('#src/helpers/daemon').Runtime | null): Promise<void> {
  await declareNames(id, context, [...context.secretEnv, name], runtime)
  try {
    await apply(id, context.workspace, context.domain, { set: { [name]: value } }, runtime)
  }
  catch (error) {
    const undone = await declareNames(id, context, context.secretEnv, runtime).then(() => true, () => false)
    fail(`${errorMessage(error)} — ${undone ? `so "${name}" was not declared either` : `"${name}" is now declared in ${id}'s secretEnv but has no value; run the same command again`}`)
  }
}

/**
 * Whether the server still runs with what it was started with: a process reads its secrets when it
 * starts, a job at each run. With no panel only a persistent entry can be running. An answer that does
 * not come is no: the write already succeeded.
 */
async function runsWithOldValue(id: string, { workspace, domain }: SecretContext, runtime: import('#src/helpers/daemon').Runtime | null): Promise<boolean> {
  if (domain === 'job')
    return false
  if (runtime === null) {
    const { livePersistents } = await import('#src/cli/down')
    return (await livePersistents()).some(handle => handle.workspaceId === workspace && handle.serverId === id)
  }
  const { requestControl } = await import('#src/helpers/daemon')
  const answer = await requestControl(runtime, `/_hh/servers/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspace)}`, 15_000, 'GET')
  const status = (answer?.body as { status?: string } | null)?.status
  return status === 'running' || status === 'starting'
}

/**
 * The value, without echo or a shell history entry: `--stdin` reads one line, else a prompt with echo
 * off. Empty is refused — it is indistinguishable from unset.
 */
async function readValue(id: string, name: string, fromStdin: boolean): Promise<string> {
  let value: string
  if (fromStdin) {
    const { readFileSync } = await import('node:fs')
    try {
      value = readFileSync(0, 'utf8')
    }
    catch {
      fail('could not read the value from stdin')
    }
  }
  else if (process.stdin.isTTY === true) {
    value = await promptHidden(`${id}/${name}: `)
  }
  else {
    fail(`no value: pass \`--stdin\` and pipe one line in, or run this at a terminal to be prompted`)
  }
  const trimmed = value.replace(/\r?\n$/, '')
  if (trimmed.length === 0)
    fail(`a secret cannot be empty — an empty variable reads as unset, so \`${invocation()} secret unset ${id} ${name}\` is what you want instead`)
  return trimmed
}

export const secretCommand = defineCommand({
  // No `description`: `cli.ts` owns the one reachable summary.
  meta: { name: 'secret' },
  args: {
    command: { type: 'positional', required: false, description: 'set, unset or ls' },
    id: { type: 'positional', required: false, description: 'the server or job id' },
    name: { type: 'positional', required: false, description: 'the variable name' },
    stdin: { type: 'boolean', description: 'read the value from stdin instead of prompting' },
    declare: { type: 'boolean', description: 'with set: add the name to the entry\'s secretEnv when it is not there yet' },
    workspace: { type: 'string', alias: 'w', description: 'the workspace that owns it' },
    json: { type: 'boolean', description: 'print one document on stdout' },
  },
  async run({ args }) {
    const command = String(args.command ?? '')
    const id = String(args.id ?? '')
    const name = String(args.name ?? '')
    const workspace = typeof args.workspace === 'string' ? args.workspace : undefined
    if (command !== 'set' && command !== 'unset' && command !== 'ls')
      fail(`use \`${invocation()} secret set|unset|ls <id> [NAME]\``)
    if (id.length === 0)
      fail(`which server or job? \`${invocation()} secret ${command} <id>${command === 'ls' ? '' : ' NAME'}\``)
    plainId(id, `secret ${command}`, name.length === 0 ? '' : ` ${name}`)

    if (args.declare === true && command !== 'set')
      fail(`--declare only goes with \`secret set\`: \`secret ${command}\` declares no name`)

    const look = async () => {
      const { readRuntime, runtimeIsAlive } = await import('#src/helpers/daemon')
      const recorded = readRuntime()
      const runtime = recorded !== null && await runtimeIsAlive(recorded) ? recorded : null
      return { runtime, context: await readContext(command, id, workspace, runtime !== null, runtime as import('#src/helpers/daemon').Runtime) }
    }
    let { runtime, context } = await look()

    if (command === 'ls') {
      const where = `?workspace=${encodeURIComponent(context.workspace)}`
      const stored = runtime === null
        ? (context.domain === 'job' ? Object.keys(context.secrets.jobEnv(id)) : context.secrets.serverEnvNames(id)).sort()
        : await (async () => {
            const rows = await controlList(runtime, context.domain === 'job' ? `/_hh/jobs${where}` : `/_hh/servers${where}`, context.domain === 'job' ? 'jobs' : 'servers', context.workspace)
            return (rows.find(row => row.id === id) as { secretEnvSet?: string[] } | undefined)?.secretEnvSet ?? []
          })()
      const label = context.domain === 'job' ? 'job' : 'server'
      if (args.json === true) {
        // `server` is kept for a server (existing scripts read it).
        printJson({ [label]: id, workspace: context.workspace, declared: context.secretEnv, set: stored })
        return
      }
      if (context.secretEnv.length === 0) {
        process.stdout.write(`no secret environment is declared for ${bold(id)} — \`${invocation()} secret set ${id} NAME --declare${workspaceFlag(workspace)}\` declares one\n`)
        return
      }
      for (const declared of context.secretEnv) {
        const isSet = stored.includes(declared)
        process.stdout.write(`${isSet ? green('set ') : dim('    ')} ${declared}\n`)
      }
      return
    }

    if (name.length === 0)
      fail(`which variable? \`${invocation()} secret ${command} ${id} NAME\``)
    /** Whether the name still has to be declared; refuses it without `--declare`. */
    const mustDeclare = (): boolean => {
      if (context.secretEnv.includes(name))
        return false
      if (!/^[A-Z_]\w*$/i.test(name))
        fail(`"${name}" is not an environment-variable name: a letter or underscore, then letters, digits or underscores`)
      if (args.declare === true)
        return true
      const hint = command === 'set' ? ` — if the name is right, \`${invocation()} secret set ${id} ${name} --declare${args.stdin === true ? ' --stdin' : ''}${workspaceFlag(workspace)}\` declares it and stores the value` : ''
      fail(`"${name}" is not declared in ${id}'s secretEnv (declared: ${context.secretEnv.length === 0 ? 'none' : context.secretEnv.join(', ')})${hint}`)
    }
    // Before asking for a value.
    let undeclared = mustDeclare()

    if (command === 'set') {
      const value = await readValue(id, name, args.stdin === true);
      // Again: a panel may have started or stopped, and the list changed, while the prompt was open.
      ({ runtime, context } = await look())
      undeclared = mustDeclare()
      if (undeclared)
        await declareAndStore(id, name, value, context, runtime)
      else
        await apply(id, context.workspace, context.domain, { set: { [name]: value } }, runtime)
    }
    else {
      await apply(id, context.workspace, context.domain, { unset: [name] }, runtime)
    }

    const restart = await runsWithOldValue(id, context, runtime) ? `${invocation()} restart ${id}${workspaceFlag(workspace)}` : null
    if (args.json === true) {
      // `stored`, not `set`: in `ls --json` that is the list of names.
      printJson({ [context.domain]: id, workspace: context.workspace, name, stored: command === 'set', ...(undeclared ? { nameAdded: true } : {}), ...(restart === null ? {} : { restartRequired: true, restartCommand: restart }) })
      return
    }
    const verb = command === 'unset' ? 'unset' : undeclared ? 'declared and set' : 'set'
    const offline = runtime === null && restart === null && command === 'set' ? dim(' (the panel is not running; it reads this on its next start)') : ''
    process.stdout.write(`${green(verb)} ${bold(name)} on ${id}${offline}\n`)
    if (restart !== null)
      process.stdout.write(`the running process keeps what it was started with until ${runtime === null ? `the panel is up again and you run ` : ''}\`${restart}\`\n`)
  },
})
