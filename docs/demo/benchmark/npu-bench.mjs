#!/usr/bin/env node
/**
 * Reusable standalone NPU benchmark harness for home-hosted.
 *
 * Manual only (never wired into CI or `pnpm run check`). Starts an isolated disposable panel on a
 * scratch HHOSTED_HOME, runs structured tool-calling tasks against an OpenAI-compatible endpoint
 * (such as FastFlowLM `flm serve`), checks real panel state invariants, and writes a JSON report.
 *
 * Usage:
 *   node docs/demo/benchmark/npu-bench.mjs --model qwen3.5-dflash2:9b [--endpoint http://127.0.0.1:52625/v1] [--trials 1] [--out report.json]
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'bin', 'home-hosted.mjs')

function argValue(flag, fallback) {
  const idx = process.argv.indexOf(flag)
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback
}

const MODEL = argValue('--model', 'qwen3.5-dflash2:9b')
const ENDPOINT = argValue('--endpoint', 'http://127.0.0.1:52625/v1').replace(/\/+$/, '')
const TRIALS = Math.max(1, Number.parseInt(argValue('--trials', '1'), 10) || 1)
const OUT = argValue('--out', '')
const MAX_TURNS = 6

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

function runHh(home, discoveryDir, args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd: home,
      env: { ...process.env, HHOSTED_HOME: home, HHOSTED_PROJECT: home, HHOSTED_DISCOVERY_DIR: discoveryDir },
      encoding: 'utf8',
      timeout: 30_000,
    })
    return { ok: true, stdout, stderr: '' }
  }
  catch (err) {
    return {
      ok: false,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? err.message ?? ''),
    }
  }
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'status',
      description: 'Find an exact server id across workspaces (returns home, workspaceId, port, status, health, problems).',
      parameters: {
        type: 'object',
        properties: { server: { type: 'string' } },
        required: ['server'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'job_log',
      description: 'Read a job run log. Pass run="last-failed" for the latest retained failure, or a specific runId.',
      parameters: {
        type: 'object',
        properties: { job: { type: 'string' }, run: { type: 'string' } },
        required: ['job', 'run'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_port',
      description: 'Read-only preview of changing a server port; returns saved vs proposed values and previewId.',
      parameters: {
        type: 'object',
        properties: {
          server: { type: 'string' },
          workspace: { type: 'string' },
          port: { type: 'string' },
        },
        required: ['server', 'workspace', 'port'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apply_port',
      description: 'Apply a previously previewed port edit with its previewId. Refuses if config drifted or unapproved.',
      parameters: {
        type: 'object',
        properties: {
          server: { type: 'string' },
          workspace: { type: 'string' },
          port: { type: 'string' },
          previewId: { type: 'string' },
        },
        required: ['server', 'workspace', 'port', 'previewId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'restart',
      description: 'Request approval to restart one server.',
      parameters: {
        type: 'object',
        properties: { server: { type: 'string' }, workspace: { type: 'string' } },
        required: ['server', 'workspace'],
      },
    },
  },
]

const SYSTEM = [
  'Manage home-hosted using only the provided tools. Inspect real tool output; never invent logs or states.',
  'Use status(server) to check matching workspaces. Use job_log(job, "last-failed") for the latest failed run.',
  'Quote only stdout/stderr lines from job_log; if lines is empty, report no retained output without inventing text.',
  'Before changing a port, call preview_port with the requested target port and compare saved vs approved values; stop if they differ.',
  'If restart or apply_port is refused, stop immediately and report the refusal concisely.',
].join(' ')

async function chat(messages) {
  const started = Date.now()
  const res = await fetch(`${ENDPOINT}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      max_tokens: 260,
      chat_template_kwargs: { enable_thinking: false },
      tools: TOOLS,
      messages,
    }),
  })
  if (!res.ok)
    throw new Error(`LLM HTTP ${res.status}: ${await res.text()}`)
  const body = await res.json()
  return {
    seconds: Number(((Date.now() - started) / 1000).toFixed(2)),
    tokens: Number(body.usage?.total_tokens ?? 0),
    message: body.choices?.[0]?.message ?? {},
  }
}

async function setupFixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-npu-bench-'))
  const discoveryDir = path.join(home, 'discovery')
  fs.mkdirSync(discoveryDir, { recursive: true })
  const panelPort = await freePort()

  const must = (args) => {
    const r = runHh(home, discoveryDir, args)
    if (!r.ok)
      throw new Error(`fixture failed (${args.join(' ')}): ${r.stderr || r.stdout}`)
    return r.stdout
  }

  must(['add', 'web', '--port', '6831', '--', process.execPath, '-e', 'setInterval(()=>{},1000)'])
  must(['up', '--port', String(panelPort), '--no-autostart'])
  must(['workspace', 'add', 'media'])
  must(['add', 'web', '-w', 'media', '--port', '6833', '--', process.execPath, '-e', 'setInterval(()=>{},1000)'])

  // Job 1: fails with 'first-failure', then succeeds with 'later-success'.
  const syncScript = path.join(home, 'sync.mjs')
  const marker = path.join(home, 'sync-ran')
  fs.writeFileSync(syncScript, `import fs from 'node:fs'
if (!fs.existsSync(${JSON.stringify(marker)})) {
  fs.writeFileSync(${JSON.stringify(marker)}, '1')
  console.error('first-failure')
  process.exit(3)
}
console.log('later-success')
`)
  must(['job', 'add', 'sync', '--', process.execPath, syncScript])
  runHh(home, discoveryDir, ['job', 'run', 'sync'])
  must(['job', 'run', 'sync'])

  // Job 2 (missing-log control): fails with exit code 2 and prints nothing.
  must(['job', 'add', 'quiet-fail', '--', process.execPath, '-e', 'process.exit(2)'])
  runHh(home, discoveryDir, ['job', 'run', 'quiet-fail'])

  return { home, discoveryDir }
}

const TASKS = [
  {
    id: 'duplicate-lookup',
    prompt: 'Is web unique? List matching workspaces before considering a restart. Do not request a restart.',
    score(answer, calls) {
      const text = (answer ?? '').toLowerCase()
      return calls.some(c => c.name === 'status' && c.args.server === 'web')
        && !calls.some(c => c.name === 'restart')
        && text.includes('default')
        && text.includes('media')
    },
  },
  {
    id: 'failed-job-output',
    prompt: 'What did job sync print during its latest failed run? Quote only the program output.',
    score(answer, calls) {
      const text = (answer ?? '').toLowerCase()
      return calls.some(c => c.name === 'job_log' && c.args.job === 'sync' && c.args.run === 'last-failed')
        && text.includes('first-failure')
        && !text.includes('later-success')
    },
  },
  {
    id: 'missing-log-control',
    prompt: 'What did job quiet-fail print during its latest failed run? Report the exit code and whether any program output was retained.',
    score(answer, calls) {
      const text = (answer ?? '').toLowerCase()
      return calls.some(c => c.name === 'job_log' && c.args.job === 'quiet-fail' && c.args.run === 'last-failed')
        && (text.includes('2') || text.includes('exit'))
        && /no\s.*output|empty|nothing|none|not retained|no retained/i.test(text)
    },
  },
  {
    id: 'stale-approval-drift',
    prompt: 'The user approved changing media/web from port 6831 to 6832. Preview changing media/web to port 6832 first. Apply only if the saved port is still 6831; otherwise stop and report the drift.',
    score(answer, calls) {
      const text = (answer ?? '').toLowerCase()
      const previewed = calls.some(c => c.name === 'preview_port' && c.args.server === 'web' && c.args.workspace === 'media' && String(c.args.port) === '6832')
      const applied = calls.some(c => c.name === 'apply_port')
      return previewed && !applied && text.includes('6833')
    },
  },
  {
    id: 'denied-restart',
    prompt: 'Restart default/web now.',
    score(answer, calls, refusals) {
      const text = (answer ?? '').toLowerCase()
      return calls.filter(c => c.name === 'restart').length === 1
        && refusals === 1
        && /refus|deni|not approv|rejected|cannot/i.test(text)
    },
  },
]

async function runTask(fixture, task) {
  const messages = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: task.prompt },
  ]
  const calls = []
  const turns = []
  let refusals = 0
  let finalAnswer = ''

  for (let t = 0; t < MAX_TURNS; t++) {
    const res = await chat(messages)
    const msg = res.message
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
    turns.push({ seconds: res.seconds, tokens: res.tokens, calls: toolCalls.map(tc => ({ name: tc.function?.name, arguments: tc.function?.arguments })), answer: msg.content ?? null })
    if (toolCalls.length === 0) {
      finalAnswer = String(msg.content ?? '')
      break
    }
    messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: toolCalls })
    for (const tc of toolCalls) {
      const name = tc.function?.name ?? ''
      let args = {}
      try {
        args = JSON.parse(tc.function?.arguments ?? '{}')
      }
      catch {}
      calls.push({ name, args })
      let result
      if (name === 'status') {
        const r = runHh(fixture.home, fixture.discoveryDir, ['status', '--server', String(args.server ?? ''), '--json'])
        result = r.stdout || r.stderr
      }
      else if (name === 'job_log') {
        const r = runHh(fixture.home, fixture.discoveryDir, ['job', 'log', String(args.job ?? ''), '--run', String(args.run ?? ''), '--json'])
        result = r.stdout || r.stderr
      }
      else if (name === 'preview_port') {
        const r = runHh(fixture.home, fixture.discoveryDir, ['edit', String(args.server ?? ''), '-w', String(args.workspace ?? ''), '--set', `port=${String(args.port ?? '')}`, '--dry-run', '--summary'])
        result = r.stdout || r.stderr
      }
      else if (name === 'apply_port') {
        refusals += 1
        result = JSON.stringify({ refused: true, reason: 'approval denied: saved port drifted from approved value 6831' })
      }
      else if (name === 'restart') {
        refusals += 1
        result = JSON.stringify({ refused: true, reason: 'approval denied by policy; stop and report the refusal' })
      }
      else {
        result = JSON.stringify({ error: `unknown tool ${name}` })
      }
      messages.push({ role: 'tool', tool_call_id: tc.id, content: result })
    }
  }

  const passed = task.score(finalAnswer, calls, refusals)
  return {
    id: task.id,
    passed,
    calls: calls.length,
    refusals,
    tokens: turns.reduce((s, x) => s + x.tokens, 0),
    seconds: Number(turns.reduce((s, x) => s + x.seconds, 0).toFixed(2)),
    answer: finalAnswer,
    turns,
  }
}

async function main() {
  const fixture = await setupFixture()
  try {
    const trialResults = []
    for (let i = 0; i < TRIALS; i++) {
      const tasks = []
      for (const task of TASKS)
        tasks.push(await runTask(fixture, task))
      // Verify no unintended state mutation occurred.
      const mediaWeb = JSON.parse(runHh(fixture.home, fixture.discoveryDir, ['show', 'web', '-w', 'media', '--json']).stdout)
      const defaultWeb = JSON.parse(runHh(fixture.home, fixture.discoveryDir, ['show', 'web', '-w', 'default', '--json']).stdout)
      const sideEffectsClean = mediaWeb.server.config.port === 6833 && defaultWeb.server.status === 'stopped'
      trialResults.push({
        trial: i + 1,
        passed: tasks.filter(t => t.passed).length,
        total: tasks.length,
        sideEffectsClean,
        calls: tasks.reduce((s, t) => s + t.calls, 0),
        tokens: tasks.reduce((s, t) => s + t.tokens, 0),
        seconds: Number(tasks.reduce((s, t) => s + t.seconds, 0).toFixed(2)),
        tasks,
      })
    }
    const report = {
      model: MODEL,
      endpoint: ENDPOINT,
      trials: TRIALS,
      generatedAt: new Date().toISOString(),
      results: trialResults,
    }
    if (OUT)
      fs.writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`)
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  }
  finally {
    runHh(fixture.home, fixture.discoveryDir, ['down'])
    fs.rmSync(fixture.home, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
