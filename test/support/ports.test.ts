import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'

/** A worker of another vitest run: the same pool id, its own process. Reports a port and stays alive. */
function otherRun(): { child: ChildProcess, port: Promise<number> } {
  const module = pathToFileURL(path.join(process.cwd(), 'test', 'support', 'ports.ts')).href
  const code = `import(${JSON.stringify(module)}).then(async ({ testPort }) => { console.log(await testPort()); setInterval(() => {}, 1000) })`
  const child = spawn(process.execPath, ['--import=tsx', '-e', code], { env: { ...process.env, VITEST_POOL_ID: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
  const port = new Promise<number>((resolve, reject) => {
    child.stdout!.once('data', chunk => resolve(Number(String(chunk).trim())))
    child.once('exit', code => reject(new Error(`exited ${code} without a port`)))
  })
  return { child, port }
}

it('gives two vitest runs on one machine different ports', async () => {
  const runs = [otherRun(), otherRun(), otherRun()]
  try {
    const ports = await Promise.all(runs.map(run => run.port))
    expect(ports.every(port => port >= 20_000 && port < 32_000), ports.join(', ')).toBe(true)
    expect(new Set(ports).size, ports.join(', ')).toBe(3)
  }
  finally {
    for (const { child } of runs)
      child.kill('SIGKILL')
  }
})
