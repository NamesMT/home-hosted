import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../helpers/strip-comments'
import { isGeometry, renderedExpressions } from '../helpers/template-render'
import { uiNames } from '../support/uis'

const root = fileURLToPath(new URL('../..', import.meta.url))

/** Follows locals bound from the predicate to a fixpoint; values from config or parameters are not swept in. */
function zeroReadings(script: string, template: string): string[] {
  const FIELDS = 'cpuPercent|rssBytes|responseMs|processes'
  const declarations = new Map<string, string>()
  for (const match of script.matchAll(/\bconst\s+(\w+)\s*=\s*/g)) {
    const from = match.index + match[0].length
    let depth = 0
    let index = from
    for (; index < script.length; index += 1) {
      const char = script[index]!
      if (char === '(' || char === '[' || char === '{')
        depth += 1
      else if (char === ')' || char === ']' || char === '}')
        depth -= 1
      else if (char === '\n' && depth <= 0)
        break
    }
    declarations.set(match[1]!, script.slice(from, index))
  }

  const locals = new Set<string>()
  for (const [name, init] of declarations) {
    // `sumReadings` is the aggregate form of the predicate and inherits the set's absence.
    if (init.includes('liveReadings(') || init.includes('sumReadings('))
      locals.add(name)
  }
  for (const match of script.matchAll(/\{([^}]*)\}\s*=\s*liveReadings\(/g)) {
    for (const part of (match[1] ?? '').split(',')) {
      // `cpuPercent: cpu` binds `cpu`; a bare `rssBytes` binds itself.
      const name = part.split(':').pop()?.trim()
      if (name !== undefined && /^\w+$/.test(name))
        locals.add(name)
    }
  }
  for (let changed = true; changed;) {
    changed = false
    for (const [name, init] of declarations) {
      if (locals.has(name))
        continue
      const fromReading = new RegExp(`\\.(?:${FIELDS})\\b`).test(init)
        && [...locals].some(local => new RegExp(`\\b${local}\\b`).test(init))
      if (fromReading) {
        locals.add(name)
        changed = true
      }
    }
  }

  const zero = /\?\?\s*0\b|\|\|\s*0\b/
  /** A `?? 0` inside a `computed` the template renders is the same number on screen as one in `{{ }}`. */
  const zeroOnReading = (text: string): boolean => zero.test(text)
  const shapes = [
    new RegExp(`liveReadings\\([^)]*\\)\\.(?:${FIELDS})`),
    /\bsumReadings\([^)]*\)/,
  ]
  const rendered = renderedExpressions(template).filter(expression => !isGeometry(expression))
  const offenders: string[] = []
  for (const expression of rendered) {
    const mentioned = [...locals].filter(local => new RegExp(`\\b${local}\\b`).test(expression.text))
    const reached = shapes.some(shape => shape.test(expression.text)) || mentioned.length > 0
    if (!reached)
      continue
    if (zeroOnReading(expression.text))
      offenders.push(expression.source)
    for (const local of mentioned) {
      if (zeroOnReading(declarations.get(local) ?? ''))
        offenders.push(`${local} = ${(declarations.get(local) ?? '').trim()}`)
    }
  }
  return offenders
}

/** The gate is in the client: a newer UI can be served against an older panel that kept stale readings. */
describe('the UIs read a process’s numbers through one predicate', () => {
  const ui = (name: string, rel: string): string =>
    fs.readFileSync(path.join(root, 'uis', name, 'src', rel), 'utf8')

  /** The frame's name is declared, not guessed: `value` in the stock detail view is still the server. */
  const surfaces: Array<{ ui: string, file: string, frame: string }> = [
    { ui: 'stock', file: 'components/server/ServerCard.vue', frame: 'server' },
    { ui: 'stock', file: 'views/ServerDetailView.vue', frame: 'value' },
    { ui: 'stock', file: 'views/OverviewView.vue', frame: 'server' },
    { ui: 'noc-console', file: 'components/ServerList.vue', frame: 'server' },
    { ui: 'noc-console', file: 'components/ServerDetail.vue', frame: 'props.server' },
    { ui: 'noc-console', file: 'views/GlobalOverviewView.vue', frame: 'server' },
  ]

  it('each reading surface imports the shared predicate', () => {
    const missing = surfaces
      .filter(surface => !ui(surface.ui, surface.file).includes('@shared/server-readings'))
      .map(surface => `uis/${surface.ui}/src/${surface.file}`)
    expect(missing, 'a surface showing a reading without the predicate is the defect this pins').toEqual([])
  })

  it('no surface reads the raw fields for display any more', () => {
    // `sampledAt` is exempt: the sampler's freshness key, not a displayed measurement.
    const offenders: string[] = []
    for (const surface of surfaces) {
      const source = ui(surface.ui, surface.file)
      const frame = surface.frame.replace('.', '\\.')
      const raw = [
        ...source.matchAll(new RegExp(`\\b${frame}\\.responseMs\\b`, 'g')),
        ...source.matchAll(new RegExp(`\\b${frame}\\.resources\\?\\.(?!sampledAt)\\w+`, 'g')),
      ]
      if (raw.length > 0)
        offenders.push(`uis/${surface.ui}/src/${surface.file}: ${raw.map(m => m[0]).join(', ')}`)
    }
    expect(offenders, 'a measurement read straight off the frame instead of the shared predicate').toEqual([])
  })

  it('the shared sampler keeps an absent reading absent in its series', () => {
    const source = fs.readFileSync(path.join(root, 'src', 'shared', 'live-series.ts'), 'utf8')
    expect(source, 'the sampler must read the shared predicate').toContain('from \'./server-readings\'')
    expect(source, 'the sampler must build its point from the predicate').toMatch(/const live = liveReadings\(server\)/)

    const pushes = [...source.matchAll(/series\.(cpu|rss|probe)\.push\((.*)\)$/gm)].map(match => ({
      ring: match[1]!,
      value: match[2]!.trim(),
    }))
    expect(pushes.map(push => push.ring).sort()).toEqual(['cpu', 'probe', 'rss'])

    const coerced = pushes.filter(push => /\?\?\s*0\b|\|\|\s*0\b/.test(push.value))
    expect(coerced.map(push => `ring.${push.ring} <- ${push.value}`), 'a zero for an absent reading is a measured idle process').toEqual([])
    for (const push of pushes)
      expect(push.value, `ring.${push.ring} must carry the reading, not a re-read of the frame`).toMatch(/^live\.\w+$/)

    const iface = /export interface ServerSeries \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
    expect(iface, 'the series type must be declared for this to guard anything').toContain('cpu')
    for (const field of ['cpu', 'rss', 'probe'])
      expect(iface, `ServerSeries.${field} must allow a null reading`).toMatch(new RegExp(`${field}: \\(number \\| null\\)\\[\\]`))
  })

  /** Every `.vue` is read, not the `surfaces` list. A `?? 0` in a comparison is a sentinel, not a number on screen. */
  it('renders an absent reading as unknown, never as a zero', () => {
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist')
            continue
          walk(full)
        }
        else if (entry.name.endsWith('.vue')) {
          const source = fs.readFileSync(full, 'utf8')
          const template = templateRegion(source)
          const rel = path.relative(root, full).replaceAll('\\', '/')
          for (const hit of zeroReadings(source.slice(0, source.indexOf('<template')), template))
            offenders.push(`${rel}: ${hit}`)
        }
      }
    }
    for (const name of uiNames())
      walk(path.join(root, 'uis', name, 'src'))

    expect(fs.existsSync(path.join(root, 'uis', 'noc-console', 'src', 'views', 'GlobalOverviewView.vue'))).toBe(true)
    const direct = '{{ (liveReadings(server).cpuPercent ?? 0).toFixed(0) }}%'
    expect(zeroReadings('', direct), 'the reported text shape').toHaveLength(1)
    expect(zeroReadings('const live = liveReadings(server)', '{{ live.rssBytes ?? 0 }}'), 'the local a file already has').toHaveLength(1)
    expect(zeroReadings('const { responseMs } = liveReadings(server)', `:title="\`probe ${'$'}{responseMs ?? 0} ms\`"`), 'a destructured local handed to a component').toHaveLength(1)
    expect(zeroReadings('const { cpuPercent: cpu } = liveReadings(server)', '<b>{{ cpu ?? 0 }}</b>'), 'a renamed destructured local').toHaveLength(1)
    expect(zeroReadings('const readings = computed(() => liveReadings(props.server))\nconst responseMs = computed(() => readings.value.responseMs)', `:title="\`probe ${'$'}{responseMs ?? 0} ms\`"`), 'a second computed derived from the predicate').toHaveLength(1)
    expect(zeroReadings('', '{{ cpuPercent === null ? \'—\' : cpuPercent }}'), 'a guarded read is the fix, not the defect').toHaveLength(0)
    expect(zeroReadings('const liveCpu = computed(() => {\n  let total = 0\n  for (const server of running.value)\n    total += liveReadings(server).cpuPercent ?? 0\n  return total\n})', '{{ liveCpu.toFixed(1) }}%'), 'a zero fallback inside the computed that builds a total').toHaveLength(1)
    expect(zeroReadings('const liveCpu = computed(() => sumReadings(running.value, \'cpuPercent\'))', '{{ liveCpu.toFixed(1) }}%'), 'the sum carries the absence, so the render is the fix').toHaveLength(0)
    expect(zeroReadings('const { responseMs } = liveReadings(server)', ':class="{ warn: (responseMs ?? 0) >= 1000 }"'), 'a class is not text').toHaveLength(0)
    expect(offenders, 'an absent reading rendered as a zero reads as a measured idle process').toEqual([])
  })
})
