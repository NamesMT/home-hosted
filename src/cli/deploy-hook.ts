import process from 'node:process'
import { defineCommand } from 'citty'
import { workspaceFlag } from '#src/cli/entry-ref'
import { bold, confirmed, dim, fail, green, invocation, printJson } from '#src/cli/io'
import { requirePanelApi } from '#src/cli/panel-api'
import { plainId } from '#src/cli/server-ref'

/** `deploy-hook <id>`: the push webhook that deploys a server, through the running panel. */
export const deployHookCommand = defineCommand({
  meta: { name: 'deploy-hook' },
  args: {
    id: { type: 'positional', required: true, description: 'the server id' },
    create: { type: 'boolean', description: 'set it up, or replace its secret; prints the secret once' },
    off: { type: 'boolean', description: 'end it' },
    workspace: { type: 'string', alias: 'w', description: 'the workspace that owns it' },
    yes: { type: 'boolean', alias: 'y', description: 'replace or end without asking' },
    json: { type: 'boolean', description: 'print one document on stdout' },
  },
  async run({ args }) {
    if (args.create === true && args.off === true)
      fail('--create and --off do different things — pass one')
    const id = plainId(args.id, 'deploy-hook')
    const flag = workspaceFlag(args.workspace)
    const query = { workspace: args.workspace }
    const path = `/api/servers/${encodeURIComponent(id)}`
    const about = { kind: 'server', id, command: 'deploy-hook' } as const
    const why = 'the panel is what receives the webhook'

    const { server } = await requirePanelApi('GET', path, { query, why, about }) as { server: { deploy?: { hook?: boolean } } }
    const isOn = server.deploy?.hook === true
    if (args.create !== true && args.off !== true) {
      if (args.json === true) {
        printJson({ server: id, hook: isOn })
      }
      else {
        process.stdout.write(isOn
          ? `a push deploys ${bold(id)}\n${dim(`replace the secret: ${invocation()} deploy-hook ${id} --create${flag} · end it: --off`)}\n`
          : `no push webhook for ${bold(id)}\n${dim(`set one up: ${invocation()} deploy-hook ${id} --create${flag}`)}\n`)
      }
      return
    }

    if (isOn && !await confirmed(args.create === true ? 'The secret your Git host has stops working. Replace it?' : `Pushes no longer deploy ${id}. End the webhook?`, args.yes === true))
      fail(process.stdin.isTTY === true ? 'nothing was changed' : 'nothing was changed — pass --yes in a script')
    if (args.off === true) {
      await requirePanelApi('DELETE', `${path}/deploy-hook`, { query, why, about })
      if (args.json === true)
        printJson({ server: id, hook: false })
      else
        process.stdout.write(`${green('ended')} — a push no longer deploys ${id}\n`)
      return
    }

    const hook = await requirePanelApi('PUT', `${path}/deploy-hook`, { query, why, about })
    if (args.json === true) {
      printJson({ server: id, hook: true, ...hook })
      return
    }
    process.stdout.write([
      green('ready — add a webhook in the repository\'s settings:'),
      `  URL      https://<the address your Git host reaches this panel at>${String(hook.path)}`,
      `  Secret   ${String(hook.secret)}`,
      '  Events   push',
      dim('The secret is shown this once. GitLab calls it the secret token.'),
      '',
    ].join('\n'))
  },
})
