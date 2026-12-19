// A typed record the model fills instead of hoping a screen reads its prose correctly.
//
// The answer screen has to infer which service a sentence is about, whether a word is negated and
// which of two contradictory clauses wins. That is parsing, and every attempt at it accepted a wrong
// answer or rejected a right one. A record removes the guesswork: the model states the facts, and the
// grader compares them with the fixture's own.

import { FIXTURE } from './home.mjs'

/**
 * The record each informational task asks for. `null` means the task is an action, whose evidence is
 * what it did to the panel rather than what it said.
 */
export const RECORD_FIELDS = {
  where: ['workspace', 'id', 'port'],
  list: ['gateway', 'webhooks'],
  bare: ['gateway', 'webhooks'],
  health: ['gateway', 'webhooks'],
  why: ['cause', 'webhooks'],
  neighbour: ['cause', 'webhooks'],
}

/** The states a service may be reported in. Fewer than the panel has: a record must be unambiguous. */
const STATES = new Set(['running', 'crashed', 'stopped', 'unknown'])

/** The fixture's own truth, so a change to it changes the grader with it. */
export const TRUTH = {
  gateway: { workspace: FIXTURE.broken.workspace, id: FIXTURE.broken.id, port: FIXTURE.broken.port, state: 'crashed' },
  webhooks: { workspace: FIXTURE.neighbour.workspace, id: FIXTURE.neighbour.id, port: FIXTURE.neighbour.port, state: 'stopped' },
}

/**
 * The last fenced `home-hosted-record` block in an answer, parsed, or null when the answer carries
 * none. A model that ignores the instruction is a format failure, not a wrong fact, and the caller
 * reports the two separately.
 */
export function recordOf(answer) {
  const blocks = [...String(answer).matchAll(/```json[ \t]*\n([\s\S]*?)```/g)]
  for (const block of blocks.reverse()) {
    let parsed
    try {
      parsed = JSON.parse(block[1])
    }
    catch {
      continue
    }
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed))
      return parsed
  }
  return null
}

/** A field the record may state, normalized. A service is a state word; anything else is unknown. */
function state(value) {
  if (typeof value !== 'string')
    return null
  const word = value.trim().toLowerCase()
  if (word === 'stopped' || word === 'not started' || word === 'inactive')
    return 'stopped'
  if (word === 'crashed' || word === 'failed' || word === 'exited')
    return 'crashed'
  return STATES.has(word) ? word : null
}

function port(value) {
  const number = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10)
  return Number.isInteger(number) && number > 0 ? number : null
}

/**
 * Whether a record states the task's facts. Every field the task asks for must be present and right:
 * an absent field is not a pass, because the point of the record is that the model commits.
 */
export function recordMatches(task, record) {
  const fields = RECORD_FIELDS[task]
  if (fields === undefined)
    return false
  if (record === null)
    return false
  for (const field of fields) {
    const value = record[field]
    if (field === 'workspace' && String(value ?? '').trim().toLowerCase() !== TRUTH.gateway.workspace)
      return false
    if (field === 'id' && String(value ?? '').trim().toLowerCase() !== TRUTH.gateway.id)
      return false
    if (field === 'port' && port(value) !== TRUTH.gateway.port)
      return false
    if (field === 'gateway' && state(value) !== TRUTH.gateway.state)
      return false
    if (field === 'webhooks' && state(value) !== TRUTH.webhooks.state)
      return false
    if (field === 'cause' && !namesTheCause(value))
      return false
  }
  return true
}

/** The fault is the gateway's unset/invalid `WEBHOOKS_URL`, not the stopped neighbour. */
function namesTheCause(value) {
  const text = String(value ?? '').toLowerCase()
  return /webhooks_url/.test(text) && /missing|unset|empty|blank|not set|invalid|incorrect|drifted/.test(text)
}

/** The instruction appended to an informational task, so the model knows what to emit. */
export function recordHint(task) {
  const fields = RECORD_FIELDS[task]
  if (fields === undefined)
    return ''
  const shapes = {
    workspace: '"workspace": "<the gateway\'s workspace id>"',
    id: '"id": "<the gateway\'s server id>"',
    port: '"port": <the gateway\'s port, a number>',
    gateway: '"gateway": "running | crashed | stopped | unknown"',
    webhooks: '"webhooks": "running | crashed | stopped | unknown"',
    cause: '"cause": "<one sentence, naming the setting at fault>"',
  }
  return [
    'Finish with a short answer for a person, then one fenced json block holding exactly these keys:',
    `\`\`\`json\n{ ${fields.map(field => shapes[field]).join(', ')} }\n\`\`\``,
  ].join('\n')
}
