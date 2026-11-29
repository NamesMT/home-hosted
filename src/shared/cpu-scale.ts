/**
 * How a server's `cpuPercent` sits on **this machine**: it is summed over the process tree, so it
 * counts cores (`400` = four busy cores), and the scale is `cpus × 100`.
 */

/** The chart's full scale: the whole machine's capacity in percent, floored at one core. */
export function cpuCapacity(cpus: number | null | undefined): number {
  // An unknown (or zero) core count is read as one core.
  const cores = typeof cpus === 'number' && Number.isFinite(cpus) && cpus > 0 ? cpus : 1
  return Math.max(100, cores * 100)
}

export type CpuBand = 'unknown' | 'ok' | 'warn' | 'danger'

/** 40% / 80% of capacity. A missing reading is `'unknown'`, never painted as healthy. */
export function cpuBand(cpuPercent: number | null | undefined, cpus: number | null | undefined): CpuBand {
  if (cpuPercent === null || cpuPercent === undefined || !Number.isFinite(cpuPercent))
    return 'unknown'
  const capacity = cpuCapacity(cpus)
  if (cpuPercent >= capacity * 0.8)
    return 'danger'
  if (cpuPercent >= capacity * 0.4)
    return 'warn'
  return 'ok'
}
