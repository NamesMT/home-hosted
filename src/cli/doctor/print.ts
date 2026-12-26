import type { CheckStatus, Finding } from '#src/cli/doctor/finding'
import { bold, dim, green, paint } from '#src/cli/io'

/** By the first part of a check's id, in the order shown. */
const GROUPS: Record<string, string> = {
  state: 'State folder',
  config: 'Config',
  panel: 'Panel',
  boot: 'Boot',
  servers: 'Servers',
  disk: 'Disk',
  backups: 'Backups',
  access: 'Access',
  proxy: 'Reverse proxy',
  ddns: 'Dynamic DNS',
}

const WORDS: Record<CheckStatus, string> = { ok: 'ok', warning: 'warning', problem: 'problem', unchecked: 'could not check' }

const COLOURS: Record<CheckStatus, (text: string) => string> = {
  ok: green,
  warning: text => paint('33', text),
  problem: text => paint('31', text),
  unchecked: dim,
}

const count = (total: number, one: string, many = `${one}s`): string => `${total} ${total === 1 ? one : many}`

/** Passed checks are one count unless `all`. */
export function renderReport(findings: readonly Finding[], all: boolean): string {
  const shown = findings.filter(entry => all || entry.status !== 'ok')
  const width = Math.max(0, ...shown.map(entry => WORDS[entry.status].length))
  const indent = ' '.repeat(width + 4)
  const lines: string[] = []
  for (const [group, title] of Object.entries(GROUPS)) {
    const own = shown.filter(entry => entry.id.split('.')[0] === group)
    if (own.length === 0)
      continue
    lines.push(bold(title))
    for (const entry of own) {
      lines.push(`  ${COLOURS[entry.status](WORDS[entry.status].padEnd(width))}  ${entry.title}`)
      if (entry.detail !== undefined)
        lines.push(`${indent}${dim(entry.detail)}`)
      if (entry.fix !== undefined)
        lines.push(`${indent}Fix: ${entry.fix}`)
    }
    lines.push('')
  }

  const total = (status: CheckStatus): number => findings.filter(entry => entry.status === status).length
  const wrong = [
    total('problem') > 0 ? count(total('problem'), 'problem') : null,
    total('warning') > 0 ? count(total('warning'), 'warning') : null,
    total('unchecked') > 0 ? `${total('unchecked')} could not be checked` : null,
  ].filter(part => part !== null)
  const ok = `${count(total('ok'), 'check')} passed${all || total('ok') === 0 ? '' : ' (--all shows them)'}`
  lines.push([...wrong, ok].join(', '))
  return `${lines.join('\n')}\n`
}
