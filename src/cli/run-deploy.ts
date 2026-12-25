import type { DeployWait } from '#src/cli/server'
import type { DeployFailure, DeployResponse } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { workspaceFlag } from '#src/cli/entry-ref'
import { dim, fail, green, invocation, printJson } from '#src/cli/io'
import { declaredElsewhere, plainId, unknownRefusal } from '#src/cli/server-ref'

/**
 * `home-hosted deploy <id>` — run an entry's deploy steps, then wait until the restarted server is
 * healthy; exits 1 when either fails. Through the panel when it runs, else the same `runDeploy` the
 * panel calls.
 */

export const deployArgs = {
  id: { type: 'positional', required: true, description: 'the server id' },
  workspace: { type: 'string', alias: 'w', description: 'the workspace that owns it' },
  wait: { type: 'boolean', negativeDescription: 'return once the restart was started, without waiting for the server to be healthy' },
  json: { type: 'boolean', description: 'print one document on stdout' },
} as const

/** The step, its command and how it ended, then what it printed. `|` marks a step's line, so none can pass as the CLI's own. */
export function failedStepText(error: string, failure: DeployFailure, undo = false): string {
  const output = failure.output ?? []
  return [
    undo ? `${error}\nundo step ${failure.step} of ${failure.steps}` : `deploy failed at step ${failure.step} of ${failure.steps}: ${error.replace(/^step \d+ /, '')}`,
    `  command: ${failure.command}`,
    ...(output.length === 0 ? ['  it printed nothing'] : ['  its last lines:', ...output.map(line => `  | ${line}`)]),
  ].join('\n')
}

type Restart = NonNullable<DeployResponse['restart']>

/** What the restart came to. The steps ran by now, so every failure here says so. */
async function reportRestart(id: string, workspace: string | undefined, restart: Restart | undefined, options: { json: boolean, wait: boolean }): Promise<void> {
  const flag = workspaceFlag(workspace)
  const notes: string[] = []
  let problem = restart?.outcome === 'refused' ? `the restart was refused: ${restart.error ?? 'unknown'}` : null
  let seen: DeployWait = {}

  if (restart === undefined) {
    notes.push(`this panel is older and does not report the restart, so nothing was waited for — check with \`${invocation()} show ${id}${flag}\``)
  }
  else if (restart.outcome === 'skipped') {
    notes.push('not restarted: `deploy.restart` is off, or it was not running before')
  }
  else if (restart.outcome === 'started' && (!options.wait || restart.startedAt === undefined)) {
    notes.push('restarted, not waited for')
  }
  else if (restart.outcome === 'started') {
    const { awaitDeployed } = await import('#src/cli/server')
    seen = await awaitDeployed(id, workspace, restart.startedAt!, text => options.json ? undefined : process.stdout.write(`${dim(text)}\n`))
    problem = seen.error === undefined ? null : `the restarted server is not up: ${seen.error}`
  }

  if (options.json) {
    printJson({
      server: id,
      ok: problem === null,
      deployed: true,
      ...(restart === undefined ? {} : { restart: { outcome: restart.outcome, ...(restart.error === undefined ? {} : { error: restart.error }) } }),
      ...(seen.view?.status === undefined ? {} : { status: seen.view.status }),
      ...(seen.view?.health === undefined ? {} : { health: seen.view.health }),
      ...(problem === null ? {} : { error: problem }),
    })
    if (problem !== null)
      process.exitCode = 1
    return
  }
  if (problem !== null)
    fail(`the deploy steps of ${id} succeeded, but ${problem}\nthe whole log: \`${invocation()} logs ${id}${flag}\``)
  const health = seen.view?.health
  process.stdout.write(`${green('deployed')} ${id}${seen.view === undefined ? '' : ` — running${health === 'healthy' ? ', healthy' : ''}`}\n`)
  for (const note of notes)
    process.stdout.write(`${dim(note)}\n`)
}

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
      const { deployLimitOf } = await import('#src/cli/deploy-limit')
      const limitMs = await deployLimitOf(recorded, id, workspace)
      const answer = await requestControl(recorded, `/_hh/servers/${encodeURIComponent(id)}/deploy${where}`, limitMs, 'POST')
      if (answer === null) {
        fail(await runtimeIsAlive(recorded)
          ? `the panel did not answer the deploy within ${Math.round(limitMs / 60_000)} minutes; it may still be running — \`${invocation()} logs ${id}${workspaceFlag(workspace)}\` shows it`
          : `the control panel is not answering on ${recorded.probeUrl}`)
      }
      if (answer.status !== 200) {
        const body = answer.body as { message?: string, code?: string, detail?: unknown } | null
        const message = body?.message ?? `the panel answered ${answer.status}`
        // The steps ran, so this is a result, as an unhealthy server without `undo` steps is.
        if (body?.code === 'DEPLOY_UNHEALTHY' && args.json === true) {
          printJson({ server: id, ok: false, deployed: true, error: message, ...(body.detail === undefined ? {} : { failure: body.detail }) })
          process.exitCode = 1
          return
        }
        const { deployFailureOf } = await import('#src/shared/deploy-failure')
        const failure = body?.code === 'DEPLOY_FAILED' || body?.code === 'DEPLOY_UNHEALTHY' ? deployFailureOf(body.detail) : null
        if (failure !== null)
          fail(`${failedStepText(message, failure, body?.code === 'DEPLOY_UNHEALTHY')}\nthe whole log: \`${invocation()} logs ${id}${workspaceFlag(workspace)}\``)
        fail(body?.code === 'UNKNOWN_SERVER' ? await unknownRefusal(message, { kind: 'server', id, command: 'deploy' }) : message)
      }
      await reportRestart(id, workspace, (answer.body as DeployResponse | null)?.restart, { json: args.json === true, wait: args.wait !== false })
      return
    }

    const { openOfflineStore } = await import('#src/cli/offline-store')
    const { id: workspaceId, store } = await openOfflineStore(workspace, { write: false })
    const entry = store.getServer(id)
    if (entry === undefined)
      fail(`unknown server "${id}" in workspace "${workspaceId}"${await declaredElsewhere({ kind: 'server', id, command: 'deploy' })}`)
    if (entry.deploy === undefined || entry.deploy === null)
      fail(`server "${id}" has no deploy steps — add a \`deploy\` block to its entry`)

    const { previousCommit, runDeploy } = await import('#src/services/deploy')
    const commit = await previousCommit(entry)
    if (commit !== null && 'error' in commit)
      fail(`nothing was deployed: ${commit.error}`)
    const { resolveRecord } = await import('#src/helpers/template')
    const { serverTemplateVars } = await import('#src/providers/server-vars')
    // Offline, `envFile` and the steps' own secrets are unreachable; they are reported missing, not silently absent.
    const vars = serverTemplateVars(entry)
    const withFile = entry.envFile.trim().length > 0
    const withSecrets = (entry.deploy.secretEnv ?? []).length > 0
    // With `--json`, stdout is the one document.
    const out = args.json === true ? process.stderr : process.stdout
    if (withFile || withSecrets) {
      out.write(`${dim(`note: running without ${withFile ? 'envFile' : ''}${withFile && withSecrets ? ' and ' : ''}${withSecrets ? 'the deploy.secretEnv values' : ''} — start the panel and re-run to get them`)}\n`)
    }
    const [{ SecretsStore }, { workspaceSecretsPath }] = await Promise.all([import('#src/config/secrets'), import('#src/helpers/paths')])
    const steps = (config: typeof entry, kind: 'deploy' | 'undo') => runDeploy(config, { cancelled: () => false }, {
      kind,
      ...(commit === null ? {} : { vars: { previousCommit: commit.commit } }),
      log: (stream, text) => out.write(`${dim(`[${stream}]`)} ${text}\n`),
      env: () => resolveRecord({ ...entry.env, ...entry.dataEnvs }, vars),
      // For the mask only.
      secrets: () => Object.values(new SecretsStore(workspaceSecretsPath(workspaceId), undefined, 'workspace').serverEnv(id)),
    })
    const outcome = await steps(entry, 'deploy')
    if (!outcome.ok && (entry.deploy.undo ?? []).length > 0) {
      const undone = await steps({ ...entry, deploy: { ...entry.deploy, steps: entry.deploy.undo! } }, 'undo')
      outcome.error = `${outcome.error ?? 'unknown'}; ${undone.ok ? 'the undo steps ran' : `the undo failed too: ${undone.error ?? 'unknown'}`}`
    }
    await (await import('#src/cli/audit')).auditCli('deploy', { workspace: workspaceId, id, ...(outcome.ok ? {} : { outcome: 'failed' }) })
    if (args.json === true) {
      printJson({ server: id, ...outcome })
      if (!outcome.ok)
        process.exitCode = 1
      return
    }
    if (!outcome.ok) {
      const error = outcome.error ?? 'unknown'
      fail(`${outcome.failure === undefined ? `deploy failed at step ${outcome.failedStep ?? '?'}: ${error}` : failedStepText(error, outcome.failure)}\nthe old process is still what runs`)
    }
    process.stdout.write(`${green('deployed')} ${id} in ${Math.round(outcome.durationMs / 1000)}s\n`)
    process.stdout.write(`${dim(`the panel is not running, so nothing was restarted — \`${invocation()} restart ${id}${workspaceFlag(workspace)}\` when it is`)}\n`)
  },
})
