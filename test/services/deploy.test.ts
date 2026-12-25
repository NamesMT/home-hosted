import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { runDeploy } from '#src/services/deploy'

const dirs: string[] = []

afterEach(async () => {
  // maxRetries: on Windows a just-killed step still holds its cwd open, so rm fails with EBUSY.
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })))
})

async function scratch(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-deploy-'))
  dirs.push(dir)
  return dir
}

function configWith(dir: string, steps: Array<{ command: string, args?: string[], cwd?: string, timeoutMs?: number }>, restart = true) {
  const lines: string[] = []
  return {
    lines,
    config: {
      id: 'app',
      command: process.execPath,
      args: [],
      cwd: dir,
      env: {},
      dataEnvs: {},
      deploy: { steps: steps.map(step => ({ args: [], timeoutMs: 15_000, ...step })), restart },
    } as never,
    context: {
      log: (_stream: string, text: string) => {
        lines.push(text)
      },
      env: () => ({}),
    },
  }
}

describe('running a deploy', () => {
  it('runs every step in order and reports success', async () => {
    const dir = await scratch()
    const out = path.join(dir, 'order.txt')
    const { config, context } = configWith(dir, [
      { command: process.execPath, args: ['-e', `require("node:fs").appendFileSync(${JSON.stringify(out)}, "one\\n")`] },
      { command: process.execPath, args: ['-e', `require("node:fs").appendFileSync(${JSON.stringify(out)}, "two\\n")`] },
    ])

    const outcome = await runDeploy(config as never, { cancelled: () => false }, context)

    expect(outcome.ok).toBe(true)
    expect(outcome.failedStep).toBeUndefined()
    expect(fs.readFileSync(out, 'utf8'), 'the steps ran in order').toBe('one\ntwo\n')
    expect(context.log).toBeDefined()
  })

  it('stops at the first failure and names the step', async () => {
    const dir = await scratch()
    const out = path.join(dir, 'after.txt')
    const { config } = configWith(dir, [
      { command: process.execPath, args: ['-e', 'process.exitCode = 3'] },
      { command: process.execPath, args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(out)}, "ran")`] },
    ])
    const lines: string[] = []

    const outcome = await runDeploy(config as never, { cancelled: () => false }, { log: (_s, text) => lines.push(text), env: () => ({}) })

    expect(outcome.ok).toBe(false)
    expect(outcome.failedStep).toBe(1)
    expect(outcome.error).toContain('code 3')
    expect(fs.existsSync(out), 'a failed deploy must not run the rest').toBe(false)
    expect(lines.join('\n')).toContain('deploy failed')
  })

  it('reports a step that cannot start, rather than throwing', async () => {
    const dir = await scratch()
    const { config } = configWith(dir, [{ command: 'hh-definitely-not-a-program' }])
    const outcome = await runDeploy(config as never, { cancelled: () => false }, { log: () => {}, env: () => ({}) })
    expect(outcome.ok).toBe(false)
    expect(outcome.failedStep).toBe(1)
    expect(outcome.error).toMatch(/hh-definitely-not-a-program|ENOENT|not found/i)
  })

  it('says a missing cwd may be the cause, not only the command', async () => {
    const dir = await scratch()
    const { config } = configWith(dir, [{ command: process.execPath, args: ['-e', '0'], cwd: path.join(dir, 'no-such-dir') }])
    const outcome = await runDeploy(config as never, { cancelled: () => false }, { log: () => {}, env: () => ({}) })
    expect(outcome.ok).toBe(false)
    expect(outcome.error, 'a valid command with a bad cwd must not read as a missing command').toMatch(/cwd|directory/i)
  })

  it('stops when the deploy is cancelled, even between steps', async () => {
    const dir = await scratch()
    const out = path.join(dir, 'never.txt')
    let cancels = 0
    const { config } = configWith(dir, [
      { command: process.execPath, args: ['-e', 'process.exitCode = 0'] },
      { command: process.execPath, args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(out)}, "ran")`] },
    ])

    const outcome = await runDeploy(config as never, { cancelled: () => cancels++ >= 2 }, { log: () => {}, env: () => ({}) })

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('stopped')
    expect(fs.existsSync(out)).toBe(false)
  })

  describe('the failed step\'s last lines', () => {
    const js = (code: string, more: Record<string, unknown> = {}) => ({ command: process.execPath, args: ['-e', code], ...more })

    async function failing(steps: Array<ReturnType<typeof js>>, secretEnv: string[] = [], context: Record<string, unknown> = {}) {
      const { config } = configWith(await scratch(), steps)
      const outcome = await runDeploy({ ...config as object, secretEnv, deploy: { ...(config as { deploy: object }).deploy, secretEnv } } as never, { cancelled: () => false }, { log: () => {}, env: () => ({}), ...context })
      expect(outcome.ok).toBe(false)
      return outcome.failure!
    }

    it('are its own, not an earlier step\'s, bounded, and include an unfinished last line', async () => {
      const failure = await failing([
        js('console.log("from step one")'),
        js('for (let i = 0; i < 100; i++) console.log("line " + i); process.stderr.write("the reason"); process.exitCode = 3'),
      ])
      expect(failure).toMatchObject({ step: 2, steps: 2, exitCode: 3 })
      expect(failure.command).toContain(process.execPath)
      expect(failure.output).toHaveLength(15)
      expect(failure.output).toContain('line 99')
      expect(failure.output).toContain('the reason')
      expect(failure.output!.join()).not.toContain('step one')

      const wide = await failing([js('for (let i = 0; i < 20; i++) console.log("\\u{1F600}".repeat(5000)); process.exitCode = 1')])
      expect(Buffer.byteLength(wide.output!.join('\n'))).toBeLessThanOrEqual(4096)
      expect(wide.output!.length).toBeGreaterThan(0)
      expect(Math.max(...wide.output!.map(line => line.length))).toBeLessThanOrEqual(401)
    })

    it('come with a timeout too, even when a process the step left behind holds its output open', async () => {
      const failure = await failing([js('console.log("still waiting"); setInterval(() => {}, 1000)', { timeoutMs: 1500 })])
      expect(failure).toMatchObject({ step: 1, timedOut: true, output: ['still waiting'] })
      expect(failure).not.toHaveProperty('exitCode')

      const started = Date.now()
      const held = await failing([js('require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 6000)"], { stdio: "inherit" }).unref(); console.log("left one"); process.exit(1)')])
      expect(held.output).toEqual(['left one'])
      expect(Date.now() - started).toBeLessThan(5000)
    }, 20_000)

    it('carry no terminal control sequence, and what a redrawn line ended as', async () => {
      const failure = await failing([js('console.log("\\x1b]0;title\\x07\\x1b[2J\\x1b[31mred\\x1b[0m"); console.log("10%\\r90%\\r"); process.exitCode = 1')])
      expect(failure.output).toEqual(['red', '90%'])
    })

    it('mask the secrets the step got and the ones it did not, before a long line is cut', async () => {
      const failure = await failing(
        [{ ...js(''), args: ['-e', 'console.log("x".repeat(395) + process.env.NPM_TOKEN); console.log(process.env.API_KEY + " stored-secret key-line-one key-line-two " + process.env.MODE); process.exitCode = 1', 'stored-secret'] }],
        ['NPM_TOKEN'],
        { env: () => ({ NPM_TOKEN: 'granted-value', API_KEY: 'plain-env-key', MODE: 'production' }), secrets: () => ['stored-secret', 'key-line-one\nkey-line-two'] },
      )
      expect(failure.output).toEqual([`${'x'.repeat(395)}***`, '*** *** *** *** production'])
      expect(failure.command).not.toContain('stored-secret')
    })

    it('mask a secret a very long line was cut inside, and one with several spaces in the command', async () => {
      const secret = 'two  spaces  value'
      const failure = await failing(
        [{ ...js(''), args: ['-e', 'process.stdout.write("x".repeat(65530) + "TORNSECRETVALUE1 the end"); process.exitCode = 1', secret] }],
        [],
        { secrets: () => ['TORNSECRETVALUE1', secret] },
      )
      expect(failure.output!.join('\n')).not.toMatch(/VALUE1|TORN/)
      expect(failure.output!.at(-1)).toBe('…*** the end')
      expect(failure.command).toMatch(/\*\*\*$/)
    })

    it('mask two secrets that overlap', async () => {
      const failure = await failing([js('console.log("a abcdefghijkl b"); process.exitCode = 1')], [], { secrets: () => ['abcdefgh', 'efghijkl'] })
      expect(failure.output).toEqual(['a *** b'])
      // One that starts a torn piece, whose first letters end another.
      const { maskSecrets } = await import('#src/services/step-output')
      expect(maskSecrets('hunter2xyz tail', ['hunter2xyz', 'openhunt'], { start: true, end: false })).toBe('*** tail')
    })

    it('mask a secret the step inherits from the panel, and the withheld ones of every layer', async () => {
      const dir = await scratch()
      const { config } = configWith(dir, [js('console.log([process.env.HH_TEST_TOKEN, process.env.HH_TEST_DB, "from-panel", "from-file", "from-plain", "file-key", "visible"].join(" ")); process.exitCode = 1')])
      fs.writeFileSync(path.join(dir, '.env'), 'HH_TEST_DB=from-file\nSOME_API_KEY=file-key\nMODE=visible\n')
      process.env.HH_TEST_TOKEN = 'inherited-token'
      process.env.HH_TEST_DB = 'from-panel'
      try {
        const entry = { ...config as object, envFile: '.env', env: { HH_TEST_DB: 'from-plain' }, secretEnv: ['HH_TEST_DB'] }
        const outcome = await runDeploy(entry as never, { cancelled: () => false }, { log: () => {}, env: () => ({}) })
        // The first `HH_TEST_DB` is empty: masking a value never hands it to the step.
        expect(outcome.failure!.output).toEqual(['***  *** *** *** *** visible'])
      }
      finally {
        delete process.env.HH_TEST_TOKEN
        delete process.env.HH_TEST_DB
      }
    })

    it('are not pushed out by lines that only hold control sequences', async () => {
      const failure = await failing([js('console.log("REAL ERROR"); for (let i = 0; i < 20; i++) console.log("\\x1b[0m"); process.exitCode = 1')])
      expect(failure.output).toEqual(['REAL ERROR'])
    })
  })

  it('refuses an entry with no steps', async () => {
    const dir = await scratch()
    const outcome = await runDeploy({ id: 'app', command: 'node', deploy: null } as never, { cancelled: () => false }, { log: () => {}, env: () => ({}) })
    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('no deploy steps')
    void dir
  })

  it('kills a step that outruns its timeout', async () => {
    const dir = await scratch()
    const { config } = configWith(dir, [
      { command: process.execPath, args: ['-e', 'setTimeout(() => {}, 60000)'], timeoutMs: 1000 },
    ])
    const started = Date.now()
    const outcome = await runDeploy(config as never, { cancelled: () => false }, { log: () => {}, env: () => ({}) })
    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('timed out')
    expect(Date.now() - started).toBeLessThan(10_000)
  })
})

describe('a stop during a step', () => {
  it('ends the step promptly instead of waiting for its timeout', async () => {
    const dir = await scratch()
    const { config } = configWith(dir, [
      { command: process.execPath, args: ['-e', 'setTimeout(() => {}, 60000)'], timeoutMs: 55_000 },
    ])

    let cancelled = false
    const started = Date.now()
    const timer = setTimeout(() => {
      cancelled = true
    }, 200)
    const outcome = await runDeploy(config, { cancelled: () => cancelled }, { log: () => {}, env: () => ({}) })
    clearTimeout(timer)
    const elapsed = Date.now() - started

    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('stopped')
    expect(elapsed, `took ${elapsed}ms — a stop must not wait out the step`).toBeLessThan(5_000)
  })

  it('still reports the step that failed when nothing cancelled it', async () => {
    const dir = await scratch()
    const { config } = configWith(dir, [{ command: process.execPath, args: ['-e', 'process.exitCode = 9'] }])
    const outcome = await runDeploy(config, { cancelled: () => false }, { log: () => {}, env: () => ({}) })
    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain('code 9')
    void dir
  })
})
