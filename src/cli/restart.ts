import process from 'node:process'
import { defineCommand } from 'citty'
import { runDown } from '#src/cli/down'
import { fail, invocation, paint } from '#src/cli/io'
import { refuseServerAction, runServerAction } from '#src/cli/server'
import { plainIdProblem } from '#src/cli/server-ref'
import { checkedUpFlags, exposureRefusal, runUp, upArgs } from '#src/cli/up'

/** `restart` restarts the panel (`down`, then `up`) — or, given a server id, just that entry. */

/** The `up` flags that mean nothing to `restart <id>`, which never runs `down` or `up`; refused, not dropped. */
const PANEL_ONLY_FLAGS = [
  ['port', '--port'],
  ['host', '--host'],
  ['autostart', '--no-autostart'],
  ['open', '--open'],
  ['foreground', '--foreground'],
  ['printConfig', '--print-config'],
] as const

export function restartCommand(entry: string) {
  return defineCommand({
    meta: { name: 'restart' },
    args: {
      ...upArgs,
      // `down`'s own flag; citty reads one command's definitions, so it is declared here too.
      withPersistent: { type: 'boolean', description: 'stop the persistent entries too, instead of leaving them running' },
      id: { type: 'positional', required: false, description: 'restart just this server instead of the panel' },
      json: { type: 'boolean', description: 'with an id: print one document on stdout' },
      workspace: { type: 'string', alias: 'w', description: 'the workspace to act in (default: the panel\'s default workspace)' },
    },
    run: async ({ args }) => {
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      // An unset variable (`restart "$ID"`) must not become the restart of the whole panel.
      const problem = args.id !== undefined && id.length === 0
        ? `the server id is empty, so nothing was restarted — name one, or run \`${invocation()} restart\` for the whole panel`
        : plainIdProblem(id, 'restart')
      if (problem !== null)
        return refuseServerAction(id, args.workspace?.trim(), args.json === true, problem)

      if (id.length > 0) {
        // One entry, so the panel stays up.
        if (args.withPersistent === true)
          fail('restart <id> restarts one server — drop --with-persistent, or use it on a bare `restart`')
        const panelFlag = PANEL_ONLY_FLAGS.find(([key]) => args[key] !== undefined)
        if (panelFlag !== undefined)
          fail(`restart <id> restarts one server and takes no panel option — drop ${panelFlag[1]}, or use it on a bare \`restart\``)
        const workspace = typeof args.workspace === 'string' ? args.workspace.trim() : undefined
        await runServerAction('restart', id, workspace, { json: args.json === true })
        return
      }

      if (args.workspace !== undefined)
        fail(`restart --workspace needs a server id — \`${invocation()} restart <id> --workspace <id>\``)

      if (args.json !== undefined)
        fail(`restart --json needs a server id — a restart of the panel prints no document; \`${invocation()} status --json\` reads it afterwards`)

      // Every `up` flag is checked before anything is stopped. `--with-persistent` stops persistent entries
      // (otherwise `up` reattaches to them), and those with `autostart: false` are started back explicitly.
      const flags = await checkedUpFlags(args)
      // The bind too, so `--host lan` on the first-run password is refused before anything stops.
      const exposure = await exposureRefusal(flags.host)
      if (exposure !== null)
        fail(`refusing to restart: ${exposure} — nothing was stopped`)
      const down = await runDown({ withPersistent: args.withPersistent === true })
      if (!down.ok)
        process.exit(1)
      await runUp(flags, entry)
      if (down.stoppedPersistent.length > 0)
        await startPersistentBack(down.stoppedPersistent)
    },
  })
}

/** Starts what this restart stopped; a second start of a running entry is harmless, `autostart: false` ones need it. */
async function startPersistentBack(stopped: Array<{ workspaceId: string, serverId: string }>): Promise<void> {
  const { readRuntime, requestControl } = await import('#src/helpers/daemon')
  const runtime = readRuntime()
  if (runtime === null)
    return

  for (const { workspaceId, serverId } of stopped) {
    const workspace = `?workspace=${encodeURIComponent(workspaceId)}`
    const answer = await requestControl(runtime, `/_hh/servers/${encodeURIComponent(serverId)}/start${workspace}`)
    const body = (answer?.body ?? {}) as { ok?: boolean, error?: string }
    if (body.ok !== true)
      process.stderr.write(`${paint('31', 'error')} ${workspaceId}/${serverId} did not come back: ${body.error ?? `the panel answered ${answer?.status}`}\n`)
  }
}
