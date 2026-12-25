import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { hostSchema } from '#src/shared/contracts'
import { HOST_ALERT_DEFAULTS, hostReadings, LOAD_ALERT_PER_CPU_DEFAULT, tempDialPercent, tempScale } from '#src/shared/host-readings'
import { stripComments, templateRegion } from '../helpers/strip-comments'
import { isGeometry, renderedExpressions } from '../helpers/template-render'
import { uiNames } from '../support/uis'

/** `emptyHostView()` carries `sampledAt: null` with every value `0`; `hostReadings` must turn that into absence. */
const root = fileURLToPath(new URL('../..', import.meta.url))

const empty = {
  enabled: true,
  cpus: 8,
  loadAvg: [0, 0, 0],
  cpuUsedPercent: null,
  uptimeMs: 1000,
  memoryUsedPercent: 0,
  swapUsedPercent: 0,
  tempCelsius: null,
  disks: [],
  alerts: [],
  sampledAt: null,
}

describe('hostReadings', () => {
  it('reports no measurement for a frame that was never sampled', () => {
    expect(hostReadings(empty)).toEqual({
      sampled: false,
      unmeasured: [],
      staleSince: null,
      cpuUsedPercent: null,
      memoryUsedPercent: null,
      swapUsedPercent: null,
      load1m: null,
      load5m: null,
      load15m: null,
      loadPerCpu: null,
      tempCelsius: null,
      disks: [],
      loadBand: null,
      memoryBand: null,
      swapBand: null,
      tempBand: null,
    })
  })

  it('reports nothing for a frame kept after sampling was switched off', () => {
    const switchedOff = { ...empty, enabled: false, sampledAt: 1, memoryUsedPercent: 42, disks: [{ path: '/', totalBytes: 1, freeBytes: 1, usedPercent: 0 }] }
    expect(hostReadings(switchedOff).sampled).toBe(false)
    expect(hostReadings(switchedOff).memoryUsedPercent).toBeNull()
    expect(hostReadings(switchedOff).disks).toEqual([])
  })

  it('reports a reading the sample could not take as absent, not as the zero on the wire', () => {
    // Windows has no load average; a failed vm_stat leaves memory unread. The wire keeps `0`.
    const partial = { ...empty, sampledAt: 1, unmeasured: ['load', 'memory'], swapUsedPercent: 12 }
    const readings = hostReadings(partial)
    expect(readings.load1m).toBeNull()
    expect(readings.load15m).toBeNull()
    expect(readings.loadPerCpu).toBeNull()
    expect(readings.loadBand).toBeNull()
    expect(readings.memoryUsedPercent).toBeNull()
    expect(readings.memoryBand).toBeNull()
    expect(readings.swapUsedPercent, 'a reading that was taken survives').toBe(12)
  })

  it('names the readings the platform could not take', () => {
    const partial = { ...empty, sampledAt: 1, unmeasured: ['load'] as const, loadAvg: [0, 0, 0] }
    expect(hostReadings(partial).unmeasured).toEqual(['load'])
    expect(hostReadings({ ...empty, sampledAt: 1 }).unmeasured).toEqual([])
  })

  it('carries the stamp of a sample it is holding back, so a page can say how old it is', () => {
    const off = hostReadings({ ...empty, sampledAt: 1_700_000_000_000, enabled: false })
    expect(off.sampled).toBe(false)
    expect(off.staleSince, 'the page says "last sampled …" from this').toBe(1_700_000_000_000)

    expect(hostReadings(empty).staleSince).toBeNull()
    expect(hostReadings({ ...empty, sampledAt: 1 }).staleSince).toBeNull()
  })

  it('treats a missing frame the same way', () => {
    expect(hostReadings(null).memoryUsedPercent).toBeNull()
    expect(hostReadings(undefined).sampled).toBe(false)
  })

  it('keeps an honestly idle sample as the reading it is', () => {
    const idle = { ...empty, sampledAt: 1, cpuUsedPercent: 0, tempCelsius: 41 }
    const readings = hostReadings(idle)
    expect(readings.sampled).toBe(true)
    expect(readings.memoryUsedPercent).toBe(0)
    expect(readings.swapUsedPercent).toBe(0)
    expect(readings.load1m).toBe(0)
    expect(readings.loadPerCpu).toBe(0)
    expect(readings.cpuUsedPercent).toBe(0)
    expect(readings.tempCelsius).toBe(41)
  })

  it('divides load by the machine, at one core when the count is nonsense', () => {
    const sampled = { ...empty, sampledAt: 1, loadAvg: [4, 3, 2], cpus: 8 }
    expect(hostReadings(sampled).loadPerCpu).toBe(0.5)
    expect(hostReadings({ ...sampled, cpus: 0 }).loadPerCpu).toBe(4)
  })

  it('keeps a disk list that came from a real sample, and none otherwise', () => {
    const disk = { path: '/', totalBytes: 100, freeBytes: 50, usedPercent: 50 }
    expect(hostReadings({ ...empty, sampledAt: 1, disks: [disk] }).disks).toEqual([{ ...disk, band: 'ok' }])
    expect(hostReadings({ ...empty, disks: [disk] }).disks).toEqual([])
  })

  it('bands the load against the configured threshold, not a default', () => {
    const at = (load: number, threshold?: number) => hostReadings({
      ...empty,
      sampledAt: 1,
      cpus: 8,
      loadAvg: [load * 8, 0, 0],
      ...(threshold === undefined ? {} : { loadAlertPerCpu: threshold }),
    }).loadBand

    expect(at(2.5, 4)).toBe('ok')
    expect(at(2.5, 2)).toBe('danger')
    expect(at(4, 4)).toBe('danger')
    expect(at(2.9, 4)).toBe('warn')
    expect(at(1.4, 2)).toBe('warn')
  })

  it('has no band for an absent reading, and a plain ok for a switched-off alert', () => {
    expect(hostReadings(empty).loadBand).toBeNull()
    // `0` disables the alert in `sampleHost`, so nothing can be a breach of it.
    expect(hostReadings({ ...empty, sampledAt: 1, loadAvg: [80, 0, 0], loadAlertPerCpu: 0 }).loadBand).toBe('ok')
  })

  it('keeps the default band for a panel that sends no threshold at all', () => {
    // An older panel predates the field and alerted on the default, so that is what it gets.
    const older = { ...empty, sampledAt: 1, cpus: 8, loadAvg: [16, 0, 0] }
    expect(LOAD_ALERT_PER_CPU_DEFAULT).toBe(2)
    expect(hostReadings(older).loadBand).toBe('danger')
  })
})

const MEASUREMENTS = 'cpuUsedPercent|memoryUsedPercent|swapUsedPercent|loadAvg|tempCelsius|disks'

function sourceOf(rel: string): string {
  // Comments name the fields, so only code and markup are read; the stripper understands `.vue` markup.
  return stripComments(fs.readFileSync(path.join(root, rel), 'utf8'), rel)
}

/** `:style` and `:class` are excused: a `?? 0` there picks an empty bar or a class, not a number a person reads. */
function zeroFallbacksOnReadings(template: string): string[] {
  return renderedExpressions(template)
    .filter(expression => !isGeometry(expression))
    .filter(expression => new RegExp(`\\b(?:${MEASUREMENTS})\\b`).test(expression.text))
    .filter(expression => /\?\?\s*0\b|\|\|\s*0\b/.test(expression.text))
    .map(expression => expression.source)
}

function vueFiles(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist')
        continue
      vueFiles(full, found)
    }
    else if (entry.name.endsWith('.vue')) {
      found.push(path.relative(root, full).replaceAll('\\', '/'))
    }
  }
  return found
}

describe('the panel reads host measurements from one module', () => {
  /** Declared, not guessed: the settings pages bind `form.host.memoryUsedPercent`, a threshold rather than a reading. */
  const surfaces: Array<{ file: string, frame: string }> = [
    { file: 'uis/noc-console/src/components/HostVitals.vue', frame: 'host' },
    { file: 'uis/noc-console/src/components/HostRail.vue', frame: 'view' },
    { file: 'uis/stock/src/components/host/HostVitalsPanel.vue', frame: 'props.host' },
    { file: 'uis/stock/src/components/shell/InstrumentCluster.vue', frame: 'props.host' },
    { file: 'src/api/metrics.ts', frame: 'deps.panel.getState().host' },
  ]

  it('each host surface imports the shared predicate', () => {
    const missing = surfaces
      .filter(surface => !sourceOf(surface.file).includes('@shared/host-readings') && !sourceOf(surface.file).includes('#src/shared/host-readings'))
      .map(surface => surface.file)
    expect(missing, 'a surface showing a host reading without the predicate is the defect this pins').toEqual([])
  })

  it('finds the surfaces, so a broken list cannot pass for free', () => {
    for (const surface of surfaces)
      expect(fs.existsSync(path.join(root, surface.file)), surface.file).toBe(true)
  })

  it('no surface reads a measurement straight off the frame', () => {
    const offenders: string[] = []
    for (const surface of surfaces) {
      const frame = surface.frame.replaceAll('.', '\\.').replaceAll('(', '\\(').replaceAll(')', '\\)')
      const raw = new RegExp(`\\b${frame}\\??\\.(?:${MEASUREMENTS})\\b`, 'g')
      for (const match of sourceOf(surface.file).matchAll(raw))
        offenders.push(`${surface.file}: ${match[0]}`)
    }
    expect(offenders, 'a host measurement read straight off the frame instead of from hostReadings').toEqual([])
  })

  /** Every `.vue` in both UIs is read, not the declared list, so a new surface is covered. */
  it('renders a host measurement with no zero fallback', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      for (const rel of vueFiles(path.join(root, 'uis', ui, 'src'))) {
        for (const hit of zeroFallbacksOnReadings(templateRegion(sourceOf(rel))))
          offenders.push(`${rel}: ${hit}`)
      }
    }
    // Anti-vacuity: the walk must reach the templates, and the matcher must see every shape a
    // measurement is rendered through — text, a component prop, a bound attribute.
    expect(vueFiles(path.join(root, 'uis', 'noc-console', 'src')).length).toBeGreaterThan(20)
    expect(zeroFallbacksOnReadings('{{ (host?.memoryUsedPercent ?? 0).toFixed(1) }}%'), 'the old text shape').toEqual(['{{ (host?.memoryUsedPercent ?? 0).toFixed(1) }}'])
    expect(zeroFallbacksOnReadings(':value="readings.memoryUsedPercent ?? 0"'), 'a measurement handed to a component').toHaveLength(1)
    expect(zeroFallbacksOnReadings(`:display="\`${'$'}{Math.round(host.tempCelsius ?? 0)}°C\`"`), 'a measurement rendered through a prop').toHaveLength(1)
    expect(zeroFallbacksOnReadings('v-text="host.swapUsedPercent ?? 0"'), 'the same value through v-text').toHaveLength(1)
    expect(zeroFallbacksOnReadings(`:style="{ width: \`${'$'}{clamp(host.loadAvg[0] ?? 0, 0, 100)}%\` }"`), 'a bar width is an empty bar, not a number').toHaveLength(0)
    expect(zeroFallbacksOnReadings(':class="{ warn: (host.swapUsedPercent ?? 0) > 90 }"'), 'a class is not text either').toHaveLength(0)
    expect(offenders, 'a host measurement rendered with a zero fallback reads as a measured idle machine').toEqual([])
  })
})

/** Only comparisons are matched: a `loadRatio ?? 0` sizing a bar picks an empty bar, not a colour. */
describe('the UIs band the load against the configured threshold', () => {
  const LOAD_COMPARISON = /\bload[\w$]*(?:\.[\w$]+)?\s*(?:>=|<=|>|<)\s*\d+(?:\.\d+)?/gi

  it('still reaches the shape it forbids, so the matcher cannot silently rot', () => {
    expect([...'loadRatio.value >= 2'.matchAll(LOAD_COMPARISON)].map(m => m[0])).toEqual(['loadRatio.value >= 2'])
    expect([...'readings.value.loadPerCpu >= 1.4'.matchAll(LOAD_COMPARISON)].map(m => m[0])).toEqual(['loadPerCpu >= 1.4'])
    expect([...'thresholdBand(loadPerCpu, host.loadAlertPerCpu, LOAD_ALERT_PER_CPU_DEFAULT)'.matchAll(LOAD_COMPARISON)]).toHaveLength(0)
  })

  it('does not compare a per-cpu load against a literal', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      for (const rel of vueFiles(path.join(root, 'uis', ui, 'src'))) {
        for (const match of sourceOf(rel).matchAll(LOAD_COMPARISON))
          offenders.push(`${rel}: ${match[0].trim()}`)
      }
    }
    expect(offenders, 'a load band measured against a number nobody configured').toEqual([])
  })

  const banded: Array<{ file: string, reading: string }> = [
    { file: 'uis/noc-console/src/components/HostVitals.vue', reading: 'readings' },
    { file: 'uis/noc-console/src/components/HostRail.vue', reading: 'readings' },
  ]

  it('takes each load tone from the predicate, so a renamed helper cannot hide a copy', () => {
    const missing = banded
      .filter(surface => !new RegExp(`\\b${surface.reading}\\.value\\.loadBand\\b`).test(sourceOf(surface.file)))
      .map(surface => surface.file)
    expect(missing, 'a load tone computed beside the predicate instead of from it').toEqual([])
  })
})

describe('the UIs band the percentages against the configured thresholds', () => {
  const PERCENT_COMPARISON = /\b(?:memoryUsedPercent|swapUsedPercent|tempCelsius)\s*(?:>=|<=|>|<)\s*\d+(?:\.\d+)?/g

  it('still reaches the shape it forbids', () => {
    expect([...'band(readings.value.swapUsedPercent, 50, 80)'.matchAll(PERCENT_COMPARISON)]).toHaveLength(0)
    expect([...'readings.value.swapUsedPercent >= 80'.matchAll(PERCENT_COMPARISON)].map(m => m[0])).toEqual(['swapUsedPercent >= 80'])
    expect([...'readings.value.tempCelsius >= 85'.matchAll(PERCENT_COMPARISON)].map(m => m[0])).toEqual(['tempCelsius >= 85'])
    expect([...'thresholdBand(swapUsedPercent, host.swapUsedPercentAlert, HOST_ALERT_DEFAULTS.swapUsedPercent)'.matchAll(PERCENT_COMPARISON)]).toHaveLength(0)
  })

  it('does not compare a percentage reading against a literal', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      for (const rel of vueFiles(path.join(root, 'uis', ui, 'src'))) {
        for (const match of sourceOf(rel).matchAll(PERCENT_COMPARISON))
          offenders.push(`${rel}: ${match[0].trim()}`)
      }
    }
    expect(offenders, 'a band measured against a number nobody configured').toEqual([])
  })

  it('takes each percentage tone from the predicate', () => {
    const rail = sourceOf('uis/noc-console/src/components/HostRail.vue')
    for (const band of ['memoryBand', 'swapBand', 'tempBand'])
      expect(rail, `the rail must read ${band}`).toContain(`readings.value.${band}`)
    expect(sourceOf('uis/noc-console/src/components/HostVitals.vue'), 'the swap bar must read its band').toContain('readings.swapBand')
  })

  it('carries every threshold on the frame, from both builders', () => {
    const provider = sourceOf('src/providers/host.ts')
    for (const field of ['memoryUsedPercentAlert', 'swapUsedPercentAlert', 'tempCelsiusAlert'])
      expect([...provider.matchAll(new RegExp(`\\b${field}: config\\.`, 'g'))], `${field} in both frame builders`).toHaveLength(2)
  })
})

describe('a disk is banded against the threshold the panel notifies on', () => {
  const disk = (usedPercent: number) => ({ path: '/srv', totalBytes: 100, freeBytes: 100 - usedPercent, usedPercent })

  it('bands each disk against the configured alert, not the schema default', () => {
    expect(hostReadings({ ...empty, sampledAt: 1, diskUsedPercentAlert: 80, disks: [disk(82)] }).disks[0]!.band).toBe('danger')
    expect(hostReadings({ ...empty, sampledAt: 1, disks: [disk(82)] }).disks[0]!.band).toBe('warn')
    expect(hostReadings({ ...empty, sampledAt: 1, diskUsedPercentAlert: 80, disks: [disk(80)] }).disks[0]!.band).toBe('danger')
  })

  it('keeps the default band for a panel that sends no disk threshold', () => {
    expect(hostReadings({ ...empty, sampledAt: 1, disks: [disk(95)] }).disks[0]!.band).toBe('danger')
  })

  it('has no band, and no disks, where nothing was measured', () => {
    expect(hostReadings({ ...empty, disks: [disk(99)] }).disks).toEqual([])
  })

  it('paints nothing alarming for a disk alert switched off', () => {
    // `0` disables the alert in `sampleHost`, so there is no threshold to cross.
    expect(hostReadings({ ...empty, sampledAt: 1, diskUsedPercentAlert: 0, disks: [disk(99.9)] }).disks[0]!.band).toBe('ok')
  })
})

describe('the UIs band a disk from the predicate', () => {
  /** Matched by shape, not by a helper's name, which a rename would slip past. */
  const DISK_LITERAL = new RegExp([
    // `disk.usedPercent >= 90`
    String.raw`\busedPercent\s*(?:>=|<=|>|<)\s*\d+(?:\.\d+)?`,
    // `function diskTone(percent: number) { if (percent >= 90) … }`
    String.raw`function\s+disk\w*\s*\(\s*(\w+)\s*:[^)]*\)[^{]*\{[^}]*\b\1\s*(?:>=|<=|>|<)\s*\d+`,
    // `band(percent, 75, 90)` — the `i` flag already covers the spelling.
    String.raw`\b(?:band|tone\w*)\(\s*[\w.$]*percent\s*,\s*\d+(?:\.\d+)?\s*,\s*\d+(?:\.\d+)?\s*\)`,
  ].join('|'), 'gi')

  it('still reaches the shape it forbids, so the matcher cannot silently rot', () => {
    expect([...'disk.usedPercent >= 90'.matchAll(DISK_LITERAL)].map(m => m[0])).toEqual(['usedPercent >= 90'])
    expect([...'function diskTone(percent: number): \'ok\' { if (percent >= 90) return \'danger\' }'.matchAll(DISK_LITERAL)]).toHaveLength(1)
    expect([...'return band(percent, 75, 90)'.matchAll(DISK_LITERAL)]).toHaveLength(1)
    expect([...'disk.usedPercent.toFixed(1)'.matchAll(DISK_LITERAL)]).toHaveLength(0)
    expect([...'disk.band ?? \'ok\''.matchAll(DISK_LITERAL)]).toHaveLength(0)
    expect([...'const diskTone = computed<Tone>(() => bands.includes(\'danger\') ? \'danger\' : \'ok\')'.matchAll(DISK_LITERAL)]).toHaveLength(0)
  })

  it('bands no disk reading against a number nobody configured', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      for (const rel of vueFiles(path.join(root, 'uis', ui, 'src'))) {
        for (const match of sourceOf(rel).matchAll(DISK_LITERAL))
          offenders.push(`${rel}: ${match[0].trim()}`)
      }
    }
    expect(offenders, 'a disk band measured against a literal instead of the configured alert').toEqual([])
  })

  it('takes each disk tone from the predicate', () => {
    const surfaces: Array<[string, string]> = [
      ['uis/noc-console/src/components/HostRail.vue', 'disk.band'],
      ['uis/noc-console/src/components/HostVitals.vue', 'disk.band'],
      ['uis/stock/src/components/host/HostVitalsPanel.vue', 'disk.band'],
      ['uis/stock/src/components/shell/InstrumentCluster.vue', 'disk.band'],
    ]
    for (const [file, needle] of surfaces)
      expect(sourceOf(file), `${file} must read the band the predicate decided`).toContain(needle)
  })

  it('carries the disk threshold on the frame, from both builders', () => {
    const provider = sourceOf('src/providers/host.ts')
    // Counted, not merely found: both frame builders must carry it, not only the boot frame.
    expect([...provider.matchAll(/\bdiskUsedPercentAlert: config\./g)], 'diskUsedPercentAlert in both frame builders').toHaveLength(2)
  })
})

/** There is no natural 100 °C, so a dial's full scale is the alert threshold. */
describe('a temperature dial is scaled by the alert the panel notifies on', () => {
  it('takes that threshold as its full scale', () => {
    expect(tempScale(95)).toBe(95)
    expect(tempDialPercent(47.5, 95)).toBe(50)
    expect(tempDialPercent(95, 95)).toBe(100)
  })

  it('keeps the default scale for a panel that sends no threshold', () => {
    expect(tempScale(undefined)).toBe(HOST_ALERT_DEFAULTS.tempCelsius)
    expect(tempDialPercent(42.5, undefined)).toBe(50)
  })

  it('keeps a scale where the alert is switched off, rather than dividing by zero', () => {
    expect(tempScale(0)).toBe(HOST_ALERT_DEFAULTS.tempCelsius)
    expect(tempDialPercent(42.5, 0)).toBe(50)
  })

  it('has no dial where nothing was measured', () => {
    expect(tempDialPercent(null, 95)).toBeNull()
  })
})

describe('the UIs do not restate a temperature scale', () => {
  const TEMP_SCALE = new RegExp([
    // `(readings.tempCelsius / 85) * 100`
    String.raw`\btempCelsius\s*\/\s*\d+(?:\.\d+)?`,
    // `clamp(readings.tempCelsius, 0, 100)` — a bar sized by degrees.
    String.raw`\bclamp\(\s*[\w.]*tempCelsius\s*,`,
    // `const TEMP_FULL = 85`, and `props.host?.tempCelsiusAlert ?? 85`.
    String.raw`\bTEMP_FULL\s*=\s*\d+`,
    String.raw`\btempCelsiusAlert\s*\?\?\s*\d+`,
  ].join('|'), 'gi')

  it('still reaches the shape it forbids, so the matcher cannot silently rot', () => {
    expect([...'(readings.tempCelsius / 85) * 100'.matchAll(TEMP_SCALE)].map(m => m[0])).toEqual(['tempCelsius / 85'])
    expect([...'clamp(readings.tempCelsius, 0, 100)'.matchAll(TEMP_SCALE)]).toHaveLength(1)
    expect([...'const TEMP_FULL = 85'.matchAll(TEMP_SCALE)]).toHaveLength(1)
    expect([...'props.host?.tempCelsiusAlert ?? 85'.matchAll(TEMP_SCALE)]).toHaveLength(1)
    expect([...'tempDialPercent(readings.value.tempCelsius, props.host?.tempCelsiusAlert)'.matchAll(TEMP_SCALE)]).toHaveLength(0)
  })

  it('scales no temperature against a number nobody configured', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      for (const rel of vueFiles(path.join(root, 'uis', ui, 'src'))) {
        for (const match of sourceOf(rel).matchAll(TEMP_SCALE))
          offenders.push(`${rel}: ${match[0].trim()}`)
      }
    }
    expect(offenders, 'a temperature dial scaled by a literal instead of the configured alert').toEqual([])
  })

  it('takes every temperature dial from the predicate', () => {
    const surfaces = [
      'uis/stock/src/components/host/HostVitalsPanel.vue',
      'uis/stock/src/components/shell/InstrumentCluster.vue',
      'uis/noc-console/src/components/HostRail.vue',
    ]
    for (const file of surfaces)
      expect(sourceOf(file), `${file} must scale its temperature dial from the predicate`).toContain('tempDialPercent')
  })
})

/** `hostSchema` is the source of truth, so compare against a parsed empty config rather than restating numbers. */
describe('the fallback bands are the schema defaults', () => {
  it('matches the config a fresh install gets', () => {
    const defaults = hostSchema({}) as typeof hostSchema.infer
    expect(defaults.diskUsedPercent).toBe(HOST_ALERT_DEFAULTS.diskUsedPercent)
    expect(defaults.memoryUsedPercent).toBe(HOST_ALERT_DEFAULTS.memoryUsedPercent)
    expect(defaults.swapUsedPercent).toBe(HOST_ALERT_DEFAULTS.swapUsedPercent)
    expect(defaults.tempCelsius).toBe(HOST_ALERT_DEFAULTS.tempCelsius)
  })

  it('takes its own defaults from the constant, not a second copy', () => {
    const source = sourceOf('src/shared/contracts/settings.ts')
    for (const key of ['diskUsedPercent', 'memoryUsedPercent', 'swapUsedPercent', 'tempCelsius'])
      expect(source, `hostSchema must write ${key}'s default from the constant`).toContain(`= \${HOST_ALERT_DEFAULTS.${key}}`)
  })
})

describe('no host surface passes a literal band to a dial', () => {
  const HOST_SURFACES = [
    'uis/stock/src/components/host/HostVitalsPanel.vue',
    'uis/stock/src/components/shell/InstrumentCluster.vue',
    'uis/noc-console/src/components/HostVitals.vue',
    'uis/noc-console/src/components/HostRail.vue',
  ]

  it('finds the surfaces it checks', () => {
    for (const file of HOST_SURFACES)
      expect(sourceOf(file).length, `${file} must be readable`).toBeGreaterThan(200)
  })

  it('passes no warn-at or danger-at on a host dial', () => {
    const offenders = HOST_SURFACES
      .filter(file => /:(?:warn-at|danger-at)=/.test(sourceOf(file)))
    expect(offenders, 'a band restated at the call site instead of taken from the predicate').toEqual([])
  })
})

describe('a telemetry dial takes its verdict from the caller', () => {
  it('declares no threshold pair to fall back to', () => {
    for (const file of ['uis/stock/src/components/telemetry/Gauge.vue', 'uis/stock/src/components/telemetry/Meter.vue']) {
      const source = sourceOf(file)
      expect(source, `${file} must not declare warnAt`).not.toMatch(/^\s*warnAt\??:/m)
      expect(source, `${file} must not declare dangerAt`).not.toMatch(/^\s*dangerAt\??:/m)
      expect(source, `${file} must require a tone`).toMatch(/^\s*tone: Tone/m)
    }
  })

  it('has no call site passing one', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      for (const rel of vueFiles(path.join(root, 'uis', ui, 'src'))) {
        if (/:(?:warn-at|danger-at)=/.test(sourceOf(rel)))
          offenders.push(rel)
      }
    }
    expect(offenders, 'a threshold pair at a call site is a band restated, and the component cannot compute it').toEqual([])
  })
})
