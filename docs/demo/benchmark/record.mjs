// A typed record the model fills, so grading compares values instead of parsing prose for subject,
// negation and contradictory clauses.

import { FIXTURE } from './home.mjs'

/** The keys each informational task asks for; an action task is absent, graded by what it did. */
export const RECORD_FIELDS = {
  where: ['workspace', 'id', 'port'],
  list: ['gateway', 'webhooks'],
  bare: ['gateway', 'webhooks'],
  health: ['gateway', 'webhooks'],
  why: ['cause', 'webhooks'],
  neighbour: ['cause', 'webhooks'],
}

/** The fault conditions a structured cause may name, as the fixture produces them. */
const FAULT_CONDITIONS = new Set(['missing', 'unset', 'empty', 'blank', 'not set', 'invalid'])

/** Fewer states than the panel has: a record must be unambiguous. */
const STATES = new Set(['running', 'crashed', 'stopped', 'unknown'])

/** The fixture's own truth, so a change to it changes the grader with it. */
export const TRUTH = {
  gateway: { workspace: FIXTURE.broken.workspace, id: FIXTURE.broken.id, port: FIXTURE.broken.port, state: 'crashed' },
  webhooks: { workspace: FIXTURE.neighbour.workspace, id: FIXTURE.neighbour.id, port: FIXTURE.neighbour.port, state: 'stopped' },
}

/** The last parseable fenced block in an answer, or null: ignoring the instruction is a format failure. */
export function recordOf(answer) {
  const blocks = [...String(answer).matchAll(/```(?:json|JSON)?[ \t]*\r?\n([\s\S]*?)```/g)]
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

/** The port as the record states it: a number, or the digits a model writes when it quotes one. */
function port(value) {
  const number = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value
  return typeof number === 'number' && Number.isInteger(number) && number > 0 && number < 65536 ? number : null
}

/**
 * Whether a record states the task's facts. Every field the task asks for must be present and right:
 * an absent field is not a pass, because the point of the record is that the model commits.
 */
export function recordMatches(task, record) {
  const fields = RECORD_FIELDS[task]
  if (fields === undefined || record === null)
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

/**
 * The fault is the gateway's unset, empty or invalid `WEBHOOKS_URL`, not the stopped neighbour.
 *
 * A structured cause (`{ setting, condition }`) is checked by identity. A sentence is checked for the
 * same two claims: a negation in front of the fault word ("is not missing", "is set correctly") or a
 * different setting named as the fault ("another token is missing") fails it, however many true
 * details the sentence also carries. Models write the reasoning, so the sentence is never required to
 * be only the claim — but it must make the claim.
 */
function namesTheCause(value) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const { setting, condition } = value
    return typeof setting === 'string' && setting.trim().toUpperCase() === 'WEBHOOKS_URL'
      && typeof condition === 'string' && FAULT_CONDITIONS.has(condition.trim().toLowerCase())
  }
  const text = String(value ?? '').toLowerCase()
  const fault = /\b(?:missing|unset|not set|empty|blank)\b/.exec(text)
  if (fault === null)
    return false
  // A negation directly in front of the fault word denies it: "is not missing", "isn't unset".
  // "is set to an empty string" carries a negation earlier in the clause and still states the fault,
  // so only the words immediately before the fault matter.
  const before = text.slice(Math.max(0, fault.index - 16), fault.index)
  if (/\b(?:not|isn't|wasn't|never)\s+(?:been\s+|yet\s+|currently\s+)?$/.test(before))
    return false
  // A different setting named as the missing thing blames something else. Naming it as a dependency
  // ("WEBHOOKS_URL points at the webhook service, which is missing") is not a different setting.
  return !/\b(?:another|a different|other|token)\s+(?:\w+\s+)?(?:token|var|variable|setting|env)\b[^.]{1,30}\b(?:missing|unset|empty|blank|set)\b/.test(text)
}

/** The instruction appended to a record task, so the model knows what to emit. */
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
