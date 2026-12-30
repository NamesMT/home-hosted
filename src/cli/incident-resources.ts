import type { HistoryEvent, ServerUsage } from '#src/shared/contracts'
import { isRecord } from '#src/shared/shape'
import { formatDateTimeIso } from '#src/shared/ui-format'
import { summarizeUsage } from '#src/shared/usage-history'

/** Report the bucket containing the event, never a nearby sample across a gap. */
export async function incidentResources(id: string, workspace: string | undefined, unhealthySince: number | undefined, events: HistoryEvent[]) {
  if (!workspace)
    return null
  const { readRuntime, requestControl } = await import('#src/helpers/daemon')
  const runtime = readRuntime()
  if (!runtime)
    return null
  const query = new URLSearchParams({ workspace, hours: '24' })
  const answer = await requestControl(runtime, `/_hh/api/servers/${encodeURIComponent(id)}/usage?${query}`, 5000, 'GET')
  if (answer?.status !== 200 || !isRecord(answer.body) || !Array.isArray(answer.body.points))
    return null
  const { points, bucketMs, from, to } = answer.body as unknown as ServerUsage
  const summary = summarizeUsage(points)
  const last = events.findLast(event => event.type === 'crash' || event.type === 'exit' || event.type === 'unhealthy')
  const ts = unhealthySince ?? last?.ts
  const point = ts !== undefined && ts >= from && ts <= to
    ? points.find(p => p.at <= ts && ts < p.at + bucketMs)
    : undefined
  return {
    from,
    to,
    bucketMs,
    buckets: points.length,
    cpuMax: summary.cpu?.max,
    rssMax: summary.rss?.max,
    incident: ts === undefined
      ? undefined
      : {
          ts,
          type: unhealthySince !== undefined ? 'unhealthy' : last?.type,
          bucket: point ? { at: point.at, cpuMax: point.cpuMax, rssMax: point.rssMax } : null,
        },
  }
}

export function resourceLines(report: Awaited<ReturnType<typeof incidentResources>>): string[] {
  if (!report)
    return ['Resource history unavailable.']
  const peaks = ({ cpuMax, rssMax }: { cpuMax?: number, rssMax?: number }) => [
    cpuMax !== undefined && `CPU ${cpuMax}%`,
    rssMax !== undefined && `RSS ${rssMax} bytes`,
  ].filter(Boolean).join(', ') || 'no readings'
  const { incident } = report
  return [
    `24h peaks: ${peaks(report)}`,
    ...(incident ? [`${formatDateTimeIso(incident.ts)} ${incident.type} · bucket peaks: ${incident.bucket ? peaks(incident.bucket) : 'no readings'}`] : []),
  ]
}
