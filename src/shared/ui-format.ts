/** Formatting both UIs share. Relative-time functions take their words, since `src/shared` has no i18n. */

/** A 0–1 ratio as a percentage; unknown reads as an em-dash. */
export function formatRatio(value: number | null): string {
  if (value === null || !Number.isFinite(value))
    return '—'
  return `${(value * 100).toFixed(value >= 0.999 ? 0 : 1)}%`
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes))
    return '—'
  if (bytes < 1024)
    return `${bytes} B`
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(0)} KiB`
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`
}

/** Wall-clock time, 24-hour, in the host locale. */
export function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour12: false })
}

/** `YYYY-MM-DD` in the host's timezone: sortable, and unambiguous in every UI language. */
export function formatDateIso(ts: number): string {
  const date = new Date(ts)
  if (!Number.isFinite(date.getTime()))
    return '—'
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

export function formatDateTimeIso(ts: number): string {
  const date = new Date(ts)
  if (!Number.isFinite(date.getTime()))
    return '—'
  return `${formatDateIso(ts)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

/** `HH:MM:SS.mmm`: two log lines in one second are common. */
export function formatClockIso(ts: number): string {
  const date = new Date(ts)
  if (!Number.isFinite(date.getTime()))
    return '—'
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export type DurationUnit = 's' | 'm' | 'h' | 'd'

/** The words around a measurement, given raw value and unit so a caller can use `Intl.RelativeTimeFormat`. */
export interface DurationWords {
  /** `tail` is null for a single unit. */
  span: (value: number, unit: DurationUnit, tail: { value: number, unit: DurationUnit } | null) => string
  now: () => string
  ahead: (value: number, unit: DurationUnit) => string
  ago: (value: number, unit: DurationUnit) => string
  never: () => string
}

const ENGLISH_DURATION_WORDS: DurationWords = {
  span: (value, unit, tail) => (tail === null ? `${value}${unit}` : `${value}${unit} ${tail.value}${tail.unit}`),
  now: () => 'now',
  ahead: (value, unit) => `in ${value}${unit}`,
  ago: (value, unit) => `${value}${unit} ago`,
  never: () => 'never',
}

/** A span as its two largest units: `1h 30m`. Unknown or negative reads as an em-dash. */
export function formatDuration(ms: number, words: DurationWords = ENGLISH_DURATION_WORDS): string {
  if (!Number.isFinite(ms) || ms < 0)
    return '—'
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60)
    return words.span(seconds, 's', null)
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60)
    return words.span(minutes, 'm', remainder(seconds % 60, 's'))
  const hours = Math.floor(minutes / 60)
  if (hours < 24)
    return words.span(hours, 'h', remainder(minutes % 60, 'm'))
  return words.span(Math.floor(hours / 24), 'd', remainder(hours % 24, 'h'))
}

function remainder<U extends string>(value: number, unit: U): { value: number, unit: U } | null {
  return value === 0 ? null : { value, unit }
}

/** A forward countdown, clamped at `now`; rounds up, so 333 minutes is still "in 6h". */
export function relativeFrom(ts: number, now: number, words: DurationWords = ENGLISH_DURATION_WORDS): string {
  const delta = Math.max(0, ts - now)
  if (delta < 1000)
    return words.now()
  if (delta < 60_000)
    return words.ahead(Math.ceil(delta / 1000), 's')
  if (delta < 3_600_000)
    return words.ahead(Math.ceil(delta / 60_000), 'm')
  if (delta < 86_400_000)
    return words.ahead(Math.ceil(delta / 3_600_000), 'h')
  return words.ahead(Math.ceil(delta / 86_400_000), 'd')
}

/** `null` is "never", and a backwards clock clamps to `0s ago`. */
export function formatAgo(ts: number | null, now: number, words: DurationWords = ENGLISH_DURATION_WORDS): string {
  if (ts === null)
    return words.never()
  const delta = Math.max(0, now - ts)
  if (delta < 60_000)
    return words.ago(Math.floor(delta / 1000), 's')
  if (delta < 3_600_000)
    return words.ago(Math.floor(delta / 60_000), 'm')
  if (delta < 86_400_000)
    return words.ago(Math.floor(delta / 3_600_000), 'h')
  return words.ago(Math.floor(delta / 86_400_000), 'd')
}

const MS_PER_SECOND = 1000

/** Fields with a floor of a second or more are stored in ms but edited in seconds; rounded. */
export function msToSeconds(ms: number): number {
  return Math.round(ms / MS_PER_SECOND)
}

export function secondsToMs(seconds: number): number {
  return Math.round(seconds) * MS_PER_SECOND
}

/**
 * `fallbackMs` when the box decided nothing: `Number('')` is `0`, which would be a real setting.
 * `0` itself stays `0`.
 */
export function secondsToMsOr(seconds: number | null | undefined, fallbackMs: number): number {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds))
    return fallbackMs
  return secondsToMs(seconds)
}

/** `NaN` for "nothing decided". Takes the raw value, not the event: the panel's typecheck has no DOM. */
export function readSeconds(raw: unknown): number {
  const text = String(raw ?? '').trim()
  if (text.length === 0)
    return Number.NaN
  return Number(text)
}

/** A field is shown in seconds only when its schema floor is a second or more. */
export function shownInSeconds(minMs: number): boolean {
  return minMs >= MS_PER_SECOND
}

/**
 * The panel-wide `settings.json`. A panel that predates `settingsPath` in its frame keeps it in
 * `<dataRoot>/.hh/`, joined with the separator `dataRoot` itself uses.
 */
export function panelSettingsPath(state: { dataRoot: string, settingsPath?: string } | null): string | null {
  if (state === null)
    return null
  if (state.settingsPath !== undefined)
    return state.settingsPath
  if (state.dataRoot.length === 0)
    return null
  const separator = state.dataRoot.includes('\\') && !state.dataRoot.includes('/') ? '\\' : '/'
  const root = state.dataRoot.endsWith(separator) ? state.dataRoot.slice(0, -1) : state.dataRoot
  return [root, '.hh', 'settings.json'].join(separator)
}
