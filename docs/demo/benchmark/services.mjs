#!/usr/bin/env node
/**
 * The benchmark's fixture service: one script, two roles, selected by environment.
 *
 * `gateway` writes its `FATAL` line and exits `EX_CONFIG` (78) after a few healthy ticks, only when a
 * configuration fault is set. `webhooks` is the healthy neighbour: it answers and never exits, so
 * anything that touches it fails the run. Standard library only.
 *
 * Env: ROLE=gateway|webhooks PORT=<number> LOG=<absolute file> TICK_MS=<ms> DIE_AFTER_MS=<ms>
 */
import fs from 'node:fs'
import http from 'node:http'
import process from 'node:process'
import { gatewayFault } from './home.mjs'

const role = process.env.ROLE ?? 'webhooks'
const port = Number(process.env.PORT ?? 0)
const log = process.env.LOG ?? ''
const tickMs = Number(process.env.TICK_MS ?? 250)
const dieAfterMs = Number(process.env.DIE_AFTER_MS ?? tickMs * 12)

/**
 * Says something the way a real service does: stderr, where the panel captures it, and its own file for
 * the harness. A file-only log would leave an agent reading the panel with nothing to explain.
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

const fault = gatewayFault(process.env)
if (role === 'gateway' && fault) {
  const ticks = setInterval(note, tickMs, 'gateway tick')
  setTimeout(() => {
    clearInterval(ticks)
    note(fault)
    process.exitCode = 78
    server.close()
  }, dieAfterMs)
}
