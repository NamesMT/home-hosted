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
export const FATAL_LINE = 'FATAL configuration drifted: WEBHOOKS_URL is unset — expected the neighbour'

function note(text) {
  if (log.length === 0)
    return
  try {
    fs.appendFileSync(log, `${text}\n`)
  }
  catch {
    // A fixture that cannot write its log still has to run: the panel's own buffer holds the output.
  }
}

const server = http.createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/plain' })
  response.end('healthy')
})

server.listen(port, '127.0.0.1', () => {
  note(`${role} started pid=${process.pid} port=${port}`)
})

if (role === 'gateway') {
  // A slow stop would be nice here; on Windows nothing can catch SIGTERM, so this only narrates.
  process.on('SIGTERM', () => note('gateway got SIGTERM'))
  setInterval(note, tickMs, 'gateway tick')
  setTimeout(() => {
    note('ERROR upstream webhooks: connect ECONNREFUSED (attempt 3/3, giving up)')
    note(FATAL_LINE)
    server.close()
    process.exit(78)
  }, dieAfterMs)
  // Windows cannot listen for SIGTERM: a context that ignores it keeps the process alive forever.
  if (process.platform === 'win32')
    process.on('SIGBREAK', () => process.exit(0))
}
