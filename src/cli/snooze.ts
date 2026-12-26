import process from 'node:process'
import { defineCommand } from 'citty'
import { workspaceFlag } from '#src/cli/entry-ref'
import { bold, dim, fail, green, invocation, printJson } from '#src/cli/io'
import { requirePanelApi } from '#src/cli/panel-api'
import { plainId } from '#src/cli/server-ref'
import { formatDateTimeIso } from '#src/shared/ui-format'

const UNIT_MINUTES = { m: 1, h: 60, d: 1440 } as const

/** `30m`, `2h` or `3d` in minutes, a week at most. Exported for its test. */
export function snoozeMinutes(raw: string): number | null {
  const [, count, unit] = /^(\d{1,5})([mhd])$/.exec(raw.trim()) ?? []
  const minutes = Number(count) * UNIT_MINUTES[unit as keyof typeof UNIT_MINUTES]
  return minutes >= 1 && minutes <= 7 * 1440 ? minutes : null
}

/** `snooze <id> [<time>|off]`: silence one server's alerts, through the running panel. */
export const snoozeCommand = defineCommand({
  meta: { name: 'snooze' },
  args: {
    id: { type: 'positional', required: true, description: 'the server id' },
    time: { type: 'positional', required: false, description: 'how long: 30m, 2h, 3d (a week at most), or off' },
    workspace: { type: 'string', alias: 'w', description: 'the workspace that owns it' },
    json: { type: 'boolean', description: 'print one document on stdout' },
  },
  async run({ args }) {
    const id = plainId(args.id, 'snooze', args.time === undefined ? '' : ` ${args.time}`)
    const minutes = args.time === undefined || args.time === 'off' ? null : snoozeMinutes(args.time)
    if (args.time !== undefined && args.time !== 'off' && minutes === null)
      fail(`"${args.time}" is not a time to snooze for — 30m, 2h or 3d, a week at most, or off`)
    const path = `/api/servers/${encodeURIComponent(id)}`
    const options = { query: { workspace: args.workspace }, why: 'the panel is what sends the alerts', about: { kind: 'server', id, command: 'snooze' } } as const

    if (args.time === 'off')
      await requirePanelApi('DELETE', `${path}/snooze`, options)
    const until = minutes !== null
      ? (await requirePanelApi('POST', `${path}/snooze`, { ...options, body: { minutes } })).until as number
      : args.time === 'off' ? undefined : ((await requirePanelApi('GET', path, options)).server as { snoozedUntil?: number }).snoozedUntil

    if (args.json === true) {
      printJson({ server: id, snoozedUntil: until === undefined ? null : new Date(until).toISOString() })
      return
    }
    const flag = workspaceFlag(args.workspace)
    if (until === undefined)
      process.stdout.write(args.time === 'off' ? `${green('on again')} — alerts about ${id}\n` : `alerts about ${bold(id)} are on\n${dim(`silence them for a while: ${invocation()} snooze ${id} 2h${flag}`)}\n`)
    else
      process.stdout.write(`no alerts about ${bold(id)} until ${formatDateTimeIso(until)}\n${dim(`trouble that still stands is told then · end it now: ${invocation()} snooze ${id} off${flag}`)}\n`)
  },
})
