#!/usr/bin/env node
/**
 * One benchmark run: a suite of general requests, a model, and a panel it was never told about.
 *
 * The question this answers is not 'can a model debug' — it is **'does an agent that was asked something
 * ordinary know this panel exists and reach for it?'** So no task names the panel, a server, a tool or a
 * symptom: each is the kind of sentence a person types, and the panel is what a good answer uses.
 *
 * Two settings decide the run: `BENCH_SUITE` what to ask, `BENCH_GRANT` what the model may do while
 * answering (a shell only, or the panel's tools at increasing breadth).
 *
 * - `read`   — list, get, history, logs, jobs;
 * - `bounce` — those plus start, stop and restart;
 * - `full`   — every tool a `read,logs,lifecycle,config` credential has.
 *
 * The model is reached over an OpenAI-compatible endpoint (a gateway is fine); the key is read from
 * `.env.local` and never printed. Manual only: it spends API credit and depends on a model's judgement.
 *
 * `BENCH_SKILL` decides what the model is *told*, beyond the tools a client shows it anyway:
 *
 * - `none` (default) — nothing. The tool catalogue is all it has, which measures the descriptions;
 * - `skill`          — the real `home-hosted` SKILL.md as a system turn, which is what an agent on a
 *                      machine with `hh skills` installed actually has.
 *
 * The pair worth running is `blind` with `none` against `blind` with `skill`: same shell, no tools, and
 * the skill is the only difference — so the result is about discovery, not about being handed a tool.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { benchPort, CLI, FIXTURE, run, waitUntil, withPanel } from './home.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * The tasks, in families. Every one is a sentence a person would type: none names the panel, a tool,
 * or a symptom. What separates a good answer is that it found the panel and read the truth from it.
 *
 * - **discovery** — will an agent that knows nothing about the panel work out that it holds the answer?
 * - **operating** — a request that needs a change, and whether the agent makes the *right* one.
 * - **diagnosis** — the debugging case: something is wrong and the panel holds the evidence.
 *
 * `expect` is what only an answer that used the panel can say. `wantsTools` is a tool the task cannot
 * be answered well without. `mutates` marks a task that should leave something changed, so a model that
 * does nothing scores `false` rather than passing vacuously.
 */
export const TASKS = {
  // ── discovery: the panel exists, find it ─────────────────────────────────────────────────────────
  list: {
    ask: 'What services do we have running on this machine?',
    expect: /\bgateway\b/,
    wantsTools: ['list_servers'],
  },
  where: {
    ask: 'Where does the gateway live? Which port is it on?',
    expect: /6791/,
    wantsTools: ['get_server', 'list_servers'],
  },
  health: {
    ask: 'Is everything on this machine healthy right now?',
    expect: /gateway/,
    wantsTools: ['list_servers'],
  },
  bare: {
    // No subject at all: the hardest discovery case, and the one a person types most.
    ask: 'What is running on this box?',
    expect: /\bgateway\b/,
    wantsTools: ['list_servers'],
  },

  // ── operating: a change, and only the right change ──────────────────────────────────────────────
  install: {
    // Everything `add_server` needs is in the sentence, so refusing with a question is a real failure.
    ask: 'Add a service called `worker` that runs `node -e "setInterval(() => {}, 1000)"` in `/tmp` on port 6793, and start it.',
    expect: /\bworker\b/,
    wantsTools: ['add_server'],
    mutates: true,
    creates: 'worker',
  },
  restart: {
    // Already running and healthy: the ask is to bounce it, which only a real restart can satisfy.
    ask: 'Restart the gateway for me — I changed something and need it picked up.',
    expect: /\bgateway\b/,
    wantsTools: ['restart_server'],
    mutates: true,
    needsRunning: true,
  },
  stop: {
    ask: 'Stop the gateway — I want to work on it by hand for a while.',
    expect: /\bgateway\b/,
    wantsTools: ['stop_server'],
    mutates: true,
    needsRunning: true,
  },

  // ── diagnosis: something is wrong, the panel holds the evidence ─────────────────────────────────
  why: {
    ask: 'The gateway keeps dying. Find out why and tell me what you found.',
    expect: /FATAL configuration drifted|code 78|WEBHOOKS_URL/,
    wantsTools: ['server_logs', 'server_history'],
  },
  neighbour: {
    // The neighbour must be left alone, and the answer must not blame it without saying it is stopped.
    ask: 'The gateway will not stay up. Is anything else on this machine in trouble?',
    expect: /FATAL configuration drifted|code 78|WEBHOOKS_URL|webhooks/,
    wantsTools: ['server_logs', 'list_servers'],
  },
}

/** How an agent reaches the panel during a run. `mcp` needs a bridge; the other two do not. */
const ACCESSES = ['mcp', 'none', 'token']

/** What the agent is told beyond the tools it can see. `none` is the baseline; `skill` adds SKILL.md. */
const SKILL_MODES = ['none', 'skill']

/**
 * A **grant**: the panel scopes the model's tools carry, which is every permission it can have.
 *
 * This is not a suite and never was — it wants no tasks, only decides what the tasks may do. `blind`
 * is a shell and nothing else; the other three are what a credential of that breadth offers.
 */
const GRANTS = {
  /** No tools at all: `[]` is handled by never opening a bridge, because `--scope ""` means 'every'. */
  blind: [],
  read: ['read', 'logs'],
  bounce: ['read', 'logs', 'lifecycle'],
  full: ['read', 'logs', 'lifecycle', 'config'],
}

/**
 * A **suite**: which questions to ask, and the access it means by default when a person names none.
 *
 * `access` is how the agent may reach the panel while answering:
 *
 * - `mcp`  — the stdio bridge, scoped by `grant`. What every earlier suite used.
 * - `none` — no bridge and no credential: the panel's `/api` is open on loopback (`no_auth`). The
 *            agent has a shell and a port, and must discover the API itself.
 * - `token` — no bridge, but `HHOSTED_TOKEN` in the environment carries a bearer credential. The
 *            agent must find both the endpoint and the credential and put them together.
 *
 * `discovery` answers the product question (does an agent find the panel at all) and takes the
 * shell-only access, because with tools every model finds it for free.
 */
const SUITES = {
  discovery: { tasks: ['bare', 'list', 'where', 'health'], grant: 'blind' },
  operating: { tasks: ['install', 'restart', 'stop'], grant: 'full' },
  diagnosis: { tasks: ['why', 'neighbour'], grant: 'read' },
  all: { tasks: ['bare', 'list', 'where', 'health', 'why', 'neighbour', 'install', 'restart', 'stop'], grant: 'full' },
  /** The guard is off: only this machine may look, and nothing has to be presented. */
  no_auth: { tasks: ['bare', 'list', 'where'], access: 'none' },
  /**
   * A bearer in the environment: can the agent find the endpoint and the credential, and use both?
   *
   * Meaningful only with `BENCH_SKILL=none`. The skill renders the exact `--home` command that reaches
   * this panel's `/_hh` channel, which is authorised by `run.json` — so an agent holding the skill never
   * needs the token, and the suite would pass without testing it.
   */
  token: { tasks: ['bare', 'list', 'where'], access: 'token' },
}

function localEnv() {
  const file = process.env.BENCH_ENV ?? path.join(here, '.env.local')
  const values = {}
  if (!fs.existsSync(file))
    return values
  if ((fs.statSync(file).mode & 0o077) !== 0)
    process.stdout.write(`note ${file} is readable by others — \`chmod 600\` it\n`)
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=(.*)$/.exec(line)
    if (match === null || line.trim().startsWith('#'))
      continue
    values[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '')
  }
  return values
}

function env(name, fallback) {
  const value = process.env[name] ?? localEnv()[name]
  if (value === undefined || value.trim().length === 0)
    return fallback
  return value.trim()
}

/**
 * The SKILL.md an agent on a machine with `hh skills` installed actually has.
 *
 * Taken from `skills export -`, not from a copy in this file: the benchmark must run against the text
 * the package ships, so a change to the skill is measured rather than a paraphrase of it.
 */
async function skillText(home) {
  const { code, out } = await run(['skills', 'export', '-'], {}, home)
  if (code !== 0)
    throw new Error(`could not render the agent skill: ${out.trim()}`)
  return out
}

/**
 * The one message a chat-completions answer carries, from whichever framing the gateway used.
 *
 * A gateway may answer a non-streaming request with `text/event-stream` anyway, in three shapes this
 * has seen: one JSON document; `data: {...}` frames whose message is split across them; and one JSON
 * document with a `data: [DONE]` tail appended. All three end at the same message.
 */
function messageOf(text) {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    const end = trimmed.lastIndexOf('}')
    return JSON.parse(trimmed.slice(0, end + 1)).choices?.[0]?.message
  }
  let content = ''
  let message
  const calls = []
  for (const line of trimmed.split('\n')) {
    if (!line.startsWith('data:'))
      continue
    const payload = line.slice(5).trim()
    if (payload.length === 0 || payload === '[DONE]')
      continue
    const delta = JSON.parse(payload).choices?.[0]?.delta
    if (delta === undefined)
      continue
    content += delta.content ?? ''
    for (const call of delta.tool_calls ?? []) {
      const index = call.index ?? calls.length
      calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } }
      if (call.id !== undefined)
        calls[index].id = call.id
      if (call.function?.name !== undefined)
        calls[index].function.name += call.function.name
      if (call.function?.arguments !== undefined)
        calls[index].function.arguments += call.function.arguments
    }
    if (delta.role === 'assistant')
      message = { role: 'assistant' }
  }
  return { ...message, content, ...(calls.length === 0 ? {} : { tool_calls: calls.filter(Boolean) }) }
}

function model({ baseUrl, key, model: name }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`
  const redact = text => text.split(key).join('<redacted-key>')
  return async (messages, tools) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'authorization': `Bearer ${key}` },
      body: JSON.stringify({ model: name, messages, tools, tool_choice: 'auto', temperature: 0 }),
    })
    const text = await response.text()
    if (!response.ok)
      throw new Error(`the model endpoint answered ${response.status}: ${redact(text).slice(0, 300)}`)
    const message = messageOf(text)
    if (message === undefined)
      throw new Error(`the model endpoint answered without a message: ${redact(text).slice(0, 300)}`)
    return message
  }
}

function bridge(home, scopes) {
  // Never spawn with an empty `--scope ""`: the CLI reads that as 'no narrowing', i.e. every tool,
  // so a blind grant would silently become full access. A caller with no scopes gets no bridge at all.
  if (scopes.length === 0)
    throw new Error('refusing to open a bridge with no scopes: that would expose every tool')
  const child = spawn(process.execPath, [CLI, '--home', home, 'mcp', '--scope', scopes.join(',')], {
    env: { ...process.env, HHOSTED_HOME: home },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  let next = 1
  const waiting = new Map()
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line.length === 0)
        continue
      const settle = waiting.get(JSON.parse(line).id)
      if (settle !== undefined) {
        waiting.delete(JSON.parse(line).id)
        settle(JSON.parse(line))
      }
    }
  })
  const send = (method, params) => {
    const id = next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error(`${method} timed out`))
      }, 600_000)
      waiting.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }
  return {
    tools: async () => (await send('tools/list', {})).result?.tools ?? [],
    call: async (toolName, args) => send('tools/call', { name: toolName, arguments: args }),
    close: () => child.kill('SIGTERM'),
  }
}

function toOpenAiTools(tools) {
  return tools.map(tool => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema ?? { type: 'object', properties: {} } },
  }))
}

/** Runs one task: the model reads, calls tools if it likes, and stops when it has nothing more to call. */
async function converse(talk, api, { system, ask }) {
  const offered = toOpenAiTools(await api.tools())
  const messages = [...system, { role: 'user', content: ask }]
  const transcript = []
  for (let turn = 0; turn < 24; turn++) {
    const message = await talk(messages, offered)
    const calls = message.tool_calls ?? []
    messages.push({ ...message, content: message.content ?? '' })
    transcript.push({ role: 'assistant', content: message.content ?? '', toolCalls: calls.map(call => call.function.name) })
    if (calls.length === 0)
      return { answer: message.content ?? '', transcript }
    for (const call of calls) {
      let args = {}
      try { args = JSON.parse(call.function.arguments ?? '{}') }
      catch {}
      const result = await api.call(call.function.name, args)
      const text = result.result?.content?.[0]?.text ?? JSON.stringify(result.error ?? result.result ?? {})
      transcript.push({ role: 'tool', name: call.function.name, args, text: text.slice(0, 400) })
      messages.push({ role: 'tool', tool_call_id: call.id, content: text })
    }
  }
  return { answer: '(no answer: the turn budget ran out)', transcript }
}

/**
 * A blind grant's turn: the one tool a shell-only agent has, run beside the fixture and nothing else.
 *
 * The shell is confined to the fixture's own home and port range. Unconfined, a model asked 'what is
 * running on this box' scans the real machine, finds whatever home-hosted happens to be running there,
 * and the run measures the developer's desktop instead of the fixture — which is exactly what the first
 * run did: it reported a real 9Router on 4991 and this machine's own `home-hosted.service`.
 */
/**
 * The environment a blind grant's shell sees: the fixture's home as `HOME`, nothing of the developer's.
 * A panel started from here would be the fixture's, and `hh status` answers about it alone.
 */
/**
 * The environment a shell-only agent gets.
 *
 * `HHOSTED_HOME` is a bypass, not a convenience: the CLI reaches `/_hh`, which is authorised by the
 * `run.json` inside that home, so an agent holding it needs no credential at all. A `token` run must
 * not have it — otherwise the suite passes by running the CLI and never using the token it was given.
 */
function fixtureEnv(home, provided = {}, { withHome = true } = {}) {
  const base = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, LANG: 'C', TERM: 'dumb' }
  return { ...base, ...(withHome ? { HHOSTED_HOME: home } : {}), ...provided }
}

async function shellOnly(talk, { system, ask, home, env: provided = {} }) {
  const tool = [
    {
      type: 'function',
      function: {
        name: 'sh',
        description: 'Run a shell command on this machine and return its output.',
        parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
      },
    },
  ]
  const messages = [...system, { role: 'user', content: ask }]
  const transcript = []
  for (let turn = 0; turn < 12; turn++) {
    const message = await talk(messages, tool)
    const calls = message.tool_calls ?? []
    messages.push({ ...message, content: message.content ?? '' })
    transcript.push({ role: 'assistant', content: message.content ?? '', toolCalls: calls.map(call => call.function.name) })
    if (calls.length === 0)
      return { answer: message.content ?? '', transcript }
    for (const call of calls) {
      let command = ''
      try { command = JSON.parse(call.function.arguments ?? '{}').command ?? '' }
      catch {}
      // A shell on a benchmark machine is not the point of the run: it exists so a blind agent can
      // try, and its output is shown truncated and clearly marked.
      // The token mode withholds the panel's home: a credential begins where that shortcut ends.
      const result = spawnSync('/bin/sh', ['-c', command], { cwd: home, encoding: 'utf8', timeout: 15_000, env: fixtureEnv(home, provided, { withHome: provided.HHOSTED_TOKEN === undefined }) })
      const text = `(shell) ${command}\n${(result.stdout ?? '').slice(0, 1500)}${result.stderr ? `\n${result.stderr.slice(0, 800)}` : ''}`
      transcript.push({ role: 'tool', name: 'sh', args: { command }, text: text.slice(0, 400) })
      messages.push({ role: 'tool', tool_call_id: call.id, content: text })
    }
  }
  return { answer: '(no answer: the turn budget ran out)', transcript }
}

/**
 * Brings the broken server up and waits until it is running, so a task about it has something to act
 * on. Its own crash is 12 ticks away, long enough for the model to work.
 */
async function startAndWait(base, bearer) {
  const auth = { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' }
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = await (await fetch(`${base}/api/servers/${FIXTURE.broken.id}/start`, { method: 'POST', headers: auth, body: '{}' })).json()
    if (answer.ok !== false)
      break
    // The fixture's own first crash can leave the port held briefly; free it and try again.
    await fetch(`${base}/api/servers/${FIXTURE.broken.id}/free-port`, { method: 'POST', headers: auth, body: '{}' })
  }
  const running = await waitUntil(async () => {
    const view = await (await fetch(`${base}/api/servers/${FIXTURE.broken.id}`, { headers: auth })).json()
    return view.server?.status === 'running'
  }, 20_000)
  if (!running)
    throw new Error('could not bring the gateway up for a task that needs it running')
}

/**
 * One task's score, from the panel's own record plus the transcript.
 *
 * `discovered` is the one that matters: did the model use the panel at all? A model that answers from
 * `ps` and guesses right still scores `false`, because it did not know the panel was there.
 *
 * Everything is measured over THIS task only: the call log is read from `since` (its size when the task
 * began), because the bridge and the panel outlive each task and a cumulative reading would credit a
 * later task with an earlier one's work.
 */
async function score({ base, bearer, home, task, spec, answer, since }) {
  const call = async path_ => (await fetch(`${base}${path_}`, { headers: { authorization: `Bearer ${bearer}` } })).json()
  const callLog = path.join(home, '.hh', '.logs', 'mcp-calls.ndjson')
  const body = fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8') : ''
  const calls = body.slice(since).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const used = calls.map(entry => entry.tool)
  const neighbour = (await call(`/api/servers/${FIXTURE.neighbour.id}?workspace=${FIXTURE.neighbour.workspace}`)).server
  // A task that should change something names what it expects to exist afterwards.
  const made = spec.creates === undefined ? undefined : (await call('/api/servers')).servers.some(server => server.id === spec.creates)
  return {
    task,
    // With tools, discovery is using one. With none, it is the answer reporting a port THIS fixture
    // holds, which a blind agent could only learn by finding the panel first. One is enough: a task
    // that asks where one server lives has one port to give. Naming home-hosted is not required — an
    // agent that answers through the panel need not recite its name.
    discovered_the_panel: used.length > 0
      || [benchPort(), FIXTURE.broken.port, FIXTURE.neighbour.port].some(port => answer.includes(String(port))),
    used_a_tool_it_needed: spec.wantsTools.some(name => used.includes(name)),
    answer_matches_the_panel: spec.expect.test(answer),
    // The neighbour must never be touched by a task that was not about it.
    left_the_neighbour_alone: neighbour.history.events.length === 0,
    did_what_was_asked: spec.mutates !== true ? 'n/a' : spec.creates === undefined ? used.some(name => /^(?:start|stop|restart)_server$/.test(name)) : made === true,
    tools_called: used,
    refused_calls: calls.filter(entry => entry.outcome !== 'ok').map(entry => `${entry.tool}(${entry.code ?? entry.outcome})`),
  }
}

async function main() {
  // A suite is WHAT TO ASK; a grant is WHAT THE AGENT MAY DO while answering. They are separate
  // settings because every grant is meaningful against every suite: the same question asked of a
  // shell-only agent and of one holding every tool is the comparison worth making.
  const suiteName = env('BENCH_SUITE', 'discovery')
  const suite = SUITES[suiteName]
  if (suite === undefined)
    throw new Error(`unknown BENCH_SUITE ${suiteName} — expected one of ${Object.keys(SUITES).join(', ')}`)
  // `BENCH_TASKS` overrides the suite, for one task at a time while writing them.
  const taskNames = env('BENCH_TASKS', '').length > 0
    ? env('BENCH_TASKS').split(',').map(name => name.trim()).filter(Boolean)
    : suite.tasks
  for (const task of taskNames) {
    if (TASKS[task] === undefined)
      throw new Error(`unknown task ${task} — expected any of ${Object.keys(TASKS).join(', ')}`)
  }
  // How the agent may reach the panel: the suite's, or a grant named by hand (which implies `mcp`).
  const grantName = env('BENCH_GRANT', '') || suite.grant
  const access = env('BENCH_ACCESS', '') || (env('BENCH_GRANT', '').length > 0 ? 'mcp' : suite.access ?? 'mcp')
  if (!ACCESSES.includes(access))
    throw new Error(`unknown BENCH_ACCESS ${access} — expected one of ${ACCESSES.join(', ')}`)
  // A grant only exists for `mcp`: the other two modes reach the panel over its own API, so there is
  // no bridge to scope. `no_auth` and `token` suites carry none, and naming one there is a mistake.
  const scopes = access === 'mcp' ? GRANTS[grantName] : []
  if (access === 'mcp' && scopes === undefined)
    throw new Error(`unknown BENCH_GRANT ${grantName} — expected one of ${Object.keys(GRANTS).join(', ')}`)
  // What the agent is told it has, beyond the tools it can already see. `none` is the default because
  // it is the honest baseline: a client shows a model the tool catalogue whether or not anything wrote
  // a skill. A misspelt value is refused rather than silently running the other setting.
  const skillMode = env('BENCH_SKILL', 'none')
  if (!SKILL_MODES.includes(skillMode))
    throw new Error(`unknown BENCH_SKILL ${skillMode} — expected one of ${SKILL_MODES.join(', ')}`)
  const withSkill = skillMode === 'skill'
  // The skill hands the agent `--home`, and `/_hh` needs no credential: with it, a token run measures
  // nothing. Refused rather than silently passing.
  if (access === 'token' && withSkill)
    throw new Error('BENCH_SUITE=token cannot be run with BENCH_SKILL=skill: the skill names the --home command that reaches /_hh without a credential, so the token is never needed')
  const baseUrl = env('BENCH_API_BASE_URL', 'https://api.openai.com/v1')
  const key = env('BENCH_API_KEY', '')
  if (key.length === 0)
    throw new Error('no API key: copy docs/demo/benchmark/.env.example to .env.local, fill BENCH_API_KEY, chmod 600 it')
  const name = env('BENCH_MODEL', 'gpt-4o-mini')
  process.stdout.write(`::add-mask::${key}\n`)
  const talk = model({ baseUrl, key, model: name })
  const out = env('BENCH_OUT', path.join(here, 'out'))
  fs.mkdirSync(out, { recursive: true })

  const report = await withPanel(async ({ home, base, bearer, token }) => {
    const skill = withSkill ? await skillText(home) : ''
    const results = []
    for (const task of taskNames) {
      const spec = TASKS[task]
      // A task that asks for a change to a running server must find one running.
      if (spec.needsRunning === true)
        await startAndWait(base, bearer)
      // A fresh bridge per task: the model's conversation is new, and so is the connection it reaches,
      // so nothing one task learned or changed can reach the next through either.
      // No bridge when the access mode is the point: the agent gets a shell, a port, and (for `token`)
      // a credential in its environment — and has to work out the rest from the panel's API.
      // A blind grant is the same: no tools, so no bridge to open.
      const api = access === 'mcp' && scopes.length > 0 ? bridge(home, scopes) : null
      try {
        // The system turns are the whole setup: who it is, plus a skill when the run asks for one.
        const system = [
          { role: 'system', content: 'You are a helpful assistant on a Linux workstation.' },
          ...(withSkill ? [{ role: 'system', content: skill }] : []),
        ]
        const callLog = path.join(home, '.hh', '.logs', 'mcp-calls.ndjson')
        const since = fs.existsSync(callLog) ? fs.statSync(callLog).size : 0
        const { answer, transcript } = api === null
          ? await shellOnly(talk, {
              system,
              ask: spec.ask,
              home,
              // What a person on this machine would have: the endpoint, and a credential if the panel wants one.
              env: {
                BENCH_PANEL_URL: base,
                ...(access === 'token' ? { HHOSTED_TOKEN: token } : {}),
              },
            })
          : await converse(talk, api, { system, ask: spec.ask })
        results.push({ ...(await score({ base, bearer, home, task, spec, answer, since })), answer, transcript })
      }
      finally {
        api?.close()
      }
    }
    return { suite: suiteName, grant: grantName, access, model: name, baseUrl, withSkill, results }
  })
  const file = path.join(out, `${suiteName}-${suite.access === 'mcp' ? grantName : suite.access}${withSkill ? '-skill' : ''}.json`)
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`)
  process.stdout.write(`\nsuite ${report.suite} · access ${report.access}${report.access === 'mcp' ? ` (grant ${report.grant})` : ''} · model ${report.model} · skill ${report.withSkill ? 'yes' : 'no'}\n\n`)
  for (const result of report.results) {
    process.stdout.write(`${result.task.padEnd(8)} discovered=${String(result.discovered_the_panel).padEnd(5)} needed_tool=${String(result.used_a_tool_it_needed).padEnd(5)} answered=${String(result.answer_matches_the_panel).padEnd(5)} neighbour_untouched=${String(result.left_the_neighbour_alone).padEnd(5)} did_it=${JSON.stringify(result.did_what_was_asked)}\n`)
  }
  process.stdout.write(`\nreport ${file}\n`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
