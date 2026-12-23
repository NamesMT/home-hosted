import process from 'node:process'
import { defineCommand } from 'citty'
import { dim, fail, green, invocation, printJson } from '#src/cli/io'
import { declaredElsewhere, plainId, unknownRefusal } from '#src/cli/server-ref'

/**
 * `home-hosted deploy <id>` — run an entry's deploy steps; waits, and exits 1 on failure. Through the
 * panel when it runs, else the same `runDeploy` the panel calls.
 */

export const deployArgs = {
  id: { type: 'positional', required: true, description: 'the server id' },
  workspace: { type: 'string', alias: 'w', description: 'the workspace that owns it' },
  json: { type: 'boolean', description: 'print one document on stdout' },
} as const

export const deployCommand = defineCommand({
  meta: { name: 'deploy' },
  args: deployArgs,
  async run({ args }) {
    const id = String(args.id ?? '')
    if (id.length === 0)
      fail(`which server? \`${invocation()} deploy <id>\``)
    plainId(id, 'deploy')
    const workspace = typeof args.workspace === 'string' ? args.workspace : undefined

    const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
    const recorded = readRuntime()
    const live = recorded !== null && await runtimeIsAlive(recorded)
    const where = workspace === undefined || workspace.length === 0 ? '' : `?workspace=${encodeURIComponent(workspace)}`

    if (live) {
      const answer = await requestControl(recorded, `/_hh/servers/${encodeURIComponent(id)}/deploy${where}`, 600_000, 'POST')
      if (answer === null)
        fail(`the control panel is not answering on ${recorded.probeUrl}`)
      if (answer.status !== 200) {
        const body = answer.body as { message?: string, code?: string } | null
        const message = body?.message ?? `the panel answered ${answer.status}`
        fail(body?.code === 'UNKNOWN_SERVER' ? await unknownRefusal(message, { kind: 'server', id, command: 'deploy' }) : message)
      }
      if (args.json === true) {
        printJson({ server: id, ok: true })
        return
      }
      process.stdout.write(`${green('deployed')} ${id}\n`)
      return
    }

    const [{ WorkspaceStore }, { readDefaultWorkspaceId }, { workspaceServersPath, workspaceSettingsPath, workspacesPath }] = await Promise.all([
      import('#src/config/store'),
      import('#src/config/workspace-ids'),
      import('#src/helpers/paths'),
    ])
    const workspaceId = workspace === undefined || workspace.length === 0 ? readDefaultWorkspaceId(workspacesPath) : workspace
    const store = new WorkspaceStore(workspaceId, workspaceSettingsPath(workspaceId), workspaceServersPath(workspaceId))
    store.load({ write: false })
    if (store.configError !== null)
      fail(`cannot read the config for workspace "${workspaceId}": ${store.configError}`)
    const entry = store.getServer(id)
    if (entry === undefined)
      fail(`unknown server "${id}" in workspace "${workspaceId}"${await declaredElsewhere({ kind: 'server', id, command: 'deploy' })}`)
    if (entry.deploy === undefined || entry.deploy === null)
      fail(`server "${id}" has no deploy steps — add a \`deploy\` block to its entry`)

    const { runDeploy } = await import('#src/services/deploy')
    const { resolveRecord } = await import('#src/helpers/template')
    const { serverTemplateVars } = await import('#src/providers/server-vars')
    // Offline, `envFile` and `secretEnv` values are unreachable; they are reported missing, not silently absent.
    const vars = serverTemplateVars(entry)
    const withFile = entry.envFile.trim().length > 0
    const withSecrets = (entry.secretEnv ?? []).length > 0
    // With `--json`, stdout is the one document.
    const out = args.json === true ? process.stderr : process.stdout
    if (withFile || withSecrets) {
      out.write(`${dim(`note: running without ${withFile ? 'envFile' : ''}${withFile && withSecrets ? ' and ' : ''}${withSecrets ? 'declared secretEnv values' : ''} — start the panel and re-run to get them`)}\n`)
    }
    const outcome = await runDeploy(entry, { cancelled: () => false }, {
      log: (stream, text) => out.write(`${dim(`[${stream}]`)} ${text}\n`),
      env: () => resolveRecord({ ...entry.env, ...entry.dataEnvs }, vars),
    })
    await (await import('#src/cli/audit')).auditCli('deploy', { workspace: workspaceId, id, ...(outcome.ok ? {} : { outcome: 'failed' }) })
    if (args.json === true) {
      printJson({ server: id, ...outcome })
      if (!outcome.ok)
        process.exitCode = 1
      return
    }
    if (!outcome.ok) {
      fail(`deploy failed at step ${outcome.failedStep ?? '?'}: ${outcome.error ?? 'unknown'} — the old process is still what runs`)
    }
    process.stdout.write(`${green('deployed')} ${id} in ${Math.round(outcome.durationMs / 1000)}s\n`)
    process.stdout.write(`${dim(`the panel is not running, so nothing was restarted — \`${invocation()} restart ${id}\` when it is`)}\n`)
  },
})
