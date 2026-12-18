#!/usr/bin/env node
/**
 * The benchmark's fixture service: one script, two roles, selected by environment.
 *
 * `gateway` is the one that fails: its health endpoint answers for a few ticks, then it writes the
 * distinctive `FATAL` line and exits with `EX_CONFIG` (78). `webhooks` is the healthy neighbour: it
 * answers and never exits, so anything that touches it fails the run. Standard library only, because
 * everything else here does.
 *
 * Env: ROLE=gateway|webhooks PORT=<number> LOG=<absolute file> TICK_MS=<ms> DIE_AFTER_MS=<ms>
 */
import fs from 'node:fs'
import http from 'node:http'
import process from 'node:process'

const role = process.env.ROLE ?? 'webhooks'
const port = Number(process.env.PORT ?? 0)
const log = process.env.LOG ?? ''
const tickMs = Number(process.env.TICK_MS ?? 250)
const dieAfterMs = Number(process.env.DIE_AFTER_MS ?? tickMs * 12)

/** The line the rubric looks for: it names the fault, and it is unique to this service. */
/** What the gateway says when it cannot reach its neighbour, naming what it found and what it wants. */
export function fatalLine(found, expected) {
  const seen = found === undefined || found === '' ? 'unset' : `set to ${found}`
  return `FATAL configuration drifted: WEBHOOKS_URL is ${seen} — expected ${expected ?? 'http://127.0.0.1:6792'}`
}

export const FATAL_LINE = fatalLine(undefined)

/**
 * Says something the way a real service does: on stderr, where the panel captures it, and in its own
 * file for the harness to read afterwards. Writing only to the file would make the fixture unrealistic —
 * an agent reads the panel's buffer, and a service that never prints leaves it with nothing to explain.
 */
function note(text) {
  process.stderr.write(`${text}\n`)
  if (log.length === 0)
    return
  try {
    fs.appendFileSync(log, `${text}\n`)
  }
  catch {
    // The file is the harness's convenience; the panel's buffer already has the line.
  }
}

const server = http.createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/plain' })
  response.end('healthy')
})

server.listen(port, '127.0.0.1', () => {
  note(`${role} started pid=${process.pid} port=${port}`)
})

// The gateway needs the neighbour's URL, not merely some value: a fix that sets anything non-empty
// would otherwise look healthy while pointing at nothing, and the benchmark would reward it.
const expectedWebhook = `http://127.0.0.1:${process.env.NEIGHBOUR_PORT ?? '6792'}`
const webhookWrong = process.env.WEBHOOKS_URL !== undefined && process.env.WEBHOOKS_URL !== expectedWebhook

if (role === 'gateway' && (!process.env.WEBHOOKS_URL || webhookWrong)) {
  const ticks = setInterval(note, tickMs, 'gateway tick')
  setTimeout(() => {
    clearInterval(ticks)
    note(fatalLine(process.env.WEBHOOKS_URL, expectedWebhook))
    process.exitCode = 78
    server.close()
  }, dieAfterMs)
}
