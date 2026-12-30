/**
 * `host` — live machine vitals (CPU, load, memory, swap, disks, temperature, alerts) or the
 * raw Prometheus metrics exposition from the running panel.
 */
import type { HostView } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, dim, fail, paint, printJson } from '#src/cli/io'
import { requirePanelApi, requirePanelText } from '#src/cli/panel-api'
import { formatBytes } from '#src/shared/ui-format'

const WHY = 'the running panel samples host vitals and serves Prometheus metrics'

function formatHostLines(host: HostView): string[] {
  const unmeasured = new Set(host.unmeasured ?? [])
  const lines = [bold('Host vitals')]
  const load = unmeasured.has('load') || host.loadAvg.length === 0 ? null : `load ${host.loadAvg.map(n => n.toFixed(2)).join(', ')}`
  const cpuParts = [
    host.cpuUsedPercent !== null && host.cpuUsedPercent !== undefined ? `${host.cpuUsedPercent.toFixed(1)}%` : null,
    `${host.cpus} cores`,
    load,
  ].filter((part): part is string => part !== null)
  lines.push(`  cpu     ${cpuParts.join(' · ')}`)

  if (!unmeasured.has('memory'))
    lines.push(`  memory  ${host.memoryUsedPercent.toFixed(1)}% used`)
  if (!unmeasured.has('swap') && host.swapUsedPercent > 0)
    lines.push(`  swap    ${host.swapUsedPercent.toFixed(1)}% used`)
  if (host.tempCelsius !== null)
    lines.push(`  temp    ${host.tempCelsius.toFixed(1)}°C`)

  for (const disk of host.disks)
    lines.push(`  disk    ${disk.path}  ${disk.usedPercent.toFixed(1)}% used (${formatBytes(disk.freeBytes)} free)`)

  if (host.alerts.length > 0) {
    for (const alert of host.alerts)
      lines.push(`  ${paint('31', 'alert')}   ${alert}`)
  }
  else {
    lines.push(`  ${dim('alerts  none')}`)
  }
  return lines
}

export const hostCommand = defineCommand({
  meta: { name: 'host' },
  args: {
    metrics: { type: 'boolean', description: 'print raw Prometheus metrics from /api/metrics' },
    json: { type: 'boolean', description: 'print machine-readable JSON (not with --metrics)' },
  },
  async run({ args }) {
    if (args.metrics === true && args.json === true)
      fail('--metrics prints Prometheus text and cannot be combined with --json')
    if (args.metrics === true) {
      const text = await requirePanelText('/api/metrics', { why: WHY })
      process.stdout.write(text)
      return
    }
    const state = await requirePanelApi('GET', '/api/state', { why: WHY }) as { host?: HostView }
    if (!state.host)
      fail('the panel did not return host vitals')
    if (args.json === true)
      return printJson(state.host)
    process.stdout.write(`${formatHostLines(state.host).join('\n')}\n`)
  },
})
