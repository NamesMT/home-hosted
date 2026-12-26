# Readings — one home per number

Why a reading's absence, band, scale and aggregate are each decided once. Scope:
`src/shared/host-readings.ts`, `server-readings.ts`, `cpu-scale.ts`, `probe-latency.ts` and the
surfaces that render them. The rules are in [AGENTS.md](../AGENTS.md#rules) (Readings).

## Absence is decided where a reading is rendered, not on the wire

`emptyHostView()` (the boot frame, and the frame with sampling off) has `sampledAt: null` and every
value `0`, because the wire type is `number` and an overridden UI under `.hh/.ui` calls `.toFixed()`
on it. `hostReadings()` turns that into `null` readings, and every surface renders those. It also
returns `null` readings when:

- **`enabled: false`** — the kept sample is the last one, shown only with its age;
- **the sample is stale** (older than three intervals) — `HostMonitor.view` publishes the empty frame;
- **the platform could not measure it** — `host.unmeasured?: ('load' | 'memory' | 'swap')[]`
  (Windows has no load average; `vm_stat` can fail). `hostBreaches()` never fires on it and the scrape
  leaves it out.

`cpus` and `uptimeMs` describe the machine, not a reading, and stay truthful in the empty frame.

## A band uses the threshold it was measured against

Each configurable threshold travels on the frame as `<x>Alert` (optional, for older panels).

- `thresholdBand` — the one rule: `danger` at the threshold, `warn` at 70% of it, `ok` below. Load
  (per-cpu, `loadAlertPerCpu`), memory, swap, temperature, and each disk (its own `band`).
- `hostCpuBand` — host CPU share has no configurable alert, so a fixed constant.
- `probeBand` — probe latency, fixed `300`/`1000` ms; an absent reading is `unknown`, never `ok`.

An alert of `0` is disabled, so its band is `ok`. A panel that sends no threshold gets
`HOST_ALERT_DEFAULTS`, which `hostSchema`'s defaults also read. A temperature dial is full at the alert
(`tempDialPercent`/`tempScale`). `Gauge`/`Meter` *require* a `tone`, so no call site falls back to a
component default.

## An aggregate is a reading of the set

`sumReadings` answers `null` when any member has no reading (never `?? 0`); an empty list is a genuine
`0`.

## A recorded history has gaps

`src/services/usage.ts` folds the supervisor's samples into buckets. A server with no reading in a
bucket has no entry, and a member never measured is left out of its point; `chartShape`
(`src/shared/usage-chart.ts`) breaks the line there. A compose wrapper's tree is not a reading of the
stack, so it is not recorded.

## The scans that enforce this

- `test/shared/host-readings.test.ts`, `test/shared/ui-readings.test.ts` (through
  `test/helpers/template-render.ts`).
- `test/shared/probe-band.test.ts`, `uis/noc-console/test/probe-tile-agrees.test.ts`.
- `test/shared/cpu-scale.test.ts` — no hand-written CPU capacity (`cpus * 100`, `Math.max(100, ...)`).
- `test/shared/server-readings.test.ts`, `uis/noc-console/test/cpu-tile-agrees.test.ts`,
  `uis/noc-console/test/host-vitals-unsampled.test.ts`, `uis/noc-console/test/host-band-thresholds.test.ts`.
