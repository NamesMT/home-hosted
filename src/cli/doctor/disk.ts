import type { Finding } from '#src/cli/doctor/finding'
import type { HostConfig, HostView } from '#src/shared/contracts'
import { passed, problem, unchecked } from '#src/cli/doctor/finding'
import { diskBreaches } from '#src/providers/host'
import { formatBytes } from '#src/shared/proxy-form'

/** `readings` holds one entry per configured path, `null` where it could not be read. */
export function diskFindings(config: Pick<HostConfig, 'diskUsedPercent' | 'diskPaths'>, readings: ReadonlyArray<HostView['disks'][number] | null>): Finding[] {
  if (config.diskUsedPercent <= 0)
    return [passed('disk.space', 'the disk alert is switched off (threshold 0)')]
  const read = readings.filter(entry => entry !== null)
  const findings: Finding[] = config.diskPaths
    .filter((_, index) => readings[index] === null)
    .map(target => unchecked('disk.space', `the disk of "${target}"`, { detail: 'it could not be read' }))
  for (const breach of diskBreaches(config, read)) {
    const disk = read.find(entry => `disk:${entry.path}` === breach.kind)!
    findings.push(problem('disk.space', breach.message, {
      detail: `${formatBytes(disk.freeBytes)} free; your alert is at ${config.diskUsedPercent}%`,
      fix: `free space under ${disk.path} (old backups and logs count), or raise the disk threshold in Global settings → Host vitals`,
    }))
  }
  return findings.length > 0 ? findings : [passed('disk.space', `every watched disk is under your ${config.diskUsedPercent}% alert`)]
}
