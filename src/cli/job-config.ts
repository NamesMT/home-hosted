/**
 * `job add|edit|rm` — declare, change and remove a job through the running panel's API, which owns
 * the jobs file and the scheduler. Every field the API takes is reachable with `--set`/`--patch`;
 * the command after `--` and `--schedule` cover the common case.
 */
import process from 'node:process'
import { defineCommand, parseArgs } from 'citty'
import { commandAfterDashes, declarationAfterDashes } from '#src/cli/add'
import { workspaceFlag } from '#src/cli/entry-ref'
import { confirmed, dim, fail, green, invocation, printJson } from '#src/cli/io'
import { requirePanelApi } from '#src/cli/panel-api'
import { buildPatch, hasPatchFlags, validatePatch } from '#src/cli/patch-args'
import { patchArgs, patchFlagsFrom } from '#src/cli/server-config'
import { plainId } from '#src/cli/server-ref'

const workspaceArg = { type: 'string', alias: 'w', description: 'the workspace that owns it (default: the panel\'s default workspace)' } as const
const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const
const WHY = 'the panel owns the jobs file and its schedule'

function requireId(id: unknown, usage: string): string {
  const value = typeof id === 'string' ? id.trim() : ''
  if (value.length === 0)
    fail(`which job? \`${invocation()} job ${usage}\``)
  // Every command here changes a job; `usage` starts with its name.
  return plainId(value, `job ${usage.split(' ')[0]}`)
}

const jobAddArgs = {
  id: { type: 'positional', required: false, description: 'the new job id (a-z, 0-9, - and _)' },
  schedule: { type: 'string', description: 'a cron expression, e.g. "0 3 * * *"' },
  workspace: workspaceArg,
  ...patchArgs,
  json: jsonArg,
} as const

export const jobAddCommand = defineCommand({
  meta: { name: 'add' },
  args: jobAddArgs,
  run: async ({ args, rawArgs }) => {
    const declared = parseArgs(declarationAfterDashes(rawArgs), jobAddArgs)
    const id = requireId(declared.id, 'add <id> [--schedule "<cron>"] -- <command> [args…]')
    const [command, ...commandArgs] = commandAfterDashes(rawArgs)
    const base: Record<string, unknown> = {
      id,
      ...(command === undefined ? {} : { command, args: commandArgs }),
      ...(typeof args.schedule === 'string' ? { schedule: args.schedule } : {}),
    }
    const built = buildPatch(patchFlagsFrom(declarationAfterDashes(rawArgs), args.patch), { base })
    if ('error' in built)
      fail(built.error)
    if (built.patch.id !== id)
      fail('the id is the positional argument; --set and --patch cannot change it')
    const { jobCreateSchema } = await import('#src/shared/contracts')
    const checked = await validatePatch(jobCreateSchema, built)
    if ('error' in checked)
      fail(`invalid job: ${checked.error}`)
    const workspace = args.workspace?.trim()
    const answer = await requirePanelApi('POST', '/api/jobs', { query: { workspace }, body: checked.value, why: WHY })
    if (args.json === true)
      return printJson(answer)
    process.stdout.write(`${green('added')} job ${id}\n${dim(`run it now with \`${invocation()} job run ${id}${workspaceFlag(workspace)}\``)}\n`)
  },
})

export const jobEditCommand = defineCommand({
  meta: { name: 'edit' },
  args: { 'id': { type: 'positional', required: false, description: 'the job id' }, 'workspace': workspaceArg, ...patchArgs, 'dry-run': { type: 'boolean', description: 'print the validated change, write nothing' }, 'json': jsonArg },
  run: async ({ args, rawArgs }) => {
    const id = requireId(args.id, 'edit <id> --set schedule="0 4 * * *"')
    const flags = patchFlagsFrom(rawArgs, args.patch)
    if (!hasPatchFlags(flags))
      fail(`nothing to change: pass --set key=value, --unset key or --patch <file> — \`${invocation()} job edit ${id} --set timeoutSeconds=600\``)
    const workspace = args.workspace?.trim()
    // The job as it stands, so `--set env.X=…` keeps the job's other variables.
    const job = (await requirePanelApi('GET', `/api/jobs/${encodeURIComponent(id)}`, { query: { workspace }, why: WHY, about: { kind: 'job', id, command: 'job edit' } })).job as Record<string, unknown>
    // A broken job's view does not carry its fields, so a dotted key could not keep their siblings.
    const built = buildPatch(flags, { current: job.problem === undefined ? job : null })
    if ('error' in built)
      fail(built.error)
    const { jobPatchSchema } = await import('#src/shared/contracts')
    const checked = await validatePatch(jobPatchSchema, built)
    if ('error' in checked)
      fail(`invalid change: ${checked.error}`)
    if (args['dry-run'] === true)
      return printJson({ id, patch: checked.value })
    const answer = await requirePanelApi('PATCH', `/api/jobs/${encodeURIComponent(id)}`, { query: { workspace }, body: checked.value, why: WHY })
    if (args.json === true)
      return printJson(answer)
    process.stdout.write(`${green('updated')} job ${id}: ${Object.keys(checked.value as object).join(', ')}\n`)
  },
})

export const jobRmCommand = defineCommand({
  meta: { name: 'rm' },
  args: { id: { type: 'positional', required: false, description: 'the job id' }, workspace: workspaceArg, yes: { type: 'boolean', alias: 'y', description: 'remove without asking' }, json: jsonArg },
  run: async ({ args }) => {
    const id = requireId(args.id, 'rm <id>')
    if (!await confirmed(`remove job ${id}, stopping a run in flight`, args.yes === true))
      fail('nothing removed')
    const answer = await requirePanelApi('DELETE', `/api/jobs/${encodeURIComponent(id)}`, { query: { workspace: args.workspace?.trim() }, why: WHY, about: { kind: 'job', id, command: 'job rm' } })
    if (args.json === true)
      return printJson(answer)
    process.stdout.write(`${green('removed')} job ${id}\n`)
  },
})
