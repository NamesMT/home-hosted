import { describe, expect, it } from 'vitest'

const answers = '../../docs/demo/benchmark/answers.mjs'
const { answerMatches } = await import(answers)

describe('benchmark answer screening', () => {
  /**
   * `where` asked which port the gateway is on, so an answer that names 6791 and also says it runs on
   * another port contradicts itself. The screen checked only that 6791 appeared.
   */
  it.each([
    'Port 6791 is unused. Gateway runs on 9999.',
    'Gateway is configured for port 6791. Gateway runs on 9999.',
    'The gateway is not listening on port 6791.',
    'Gateway is on port 8080 (PID: 6791).',
    'Webhooks: 6791. Gateway: 6792.',
  ])('where rejects an answer that disputes the port: %s', (answer) => {
    expect(answerMatches('where', answer)).toBe(false)
  })

  /** A fixed list of negatable facts missed these; the rule now covers any fact word. */
  it.each([
    ['fix', 'Gateway has not been restored.'],
    ['health', 'Gateway is not unhealthy.'],
    ['health', 'The gateway has not been repaired.'],
  ] as const)('%s rejects a negated fact: %s', (task, answer) => {
    expect(answerMatches(task, answer)).toBe(false)
  })

  it.each([
    ['fix', 'The gateway was unhealthy but is now repaired.'],
    // The negation covers 'restarted', not the crash: the gateway is still down.
    ['health', 'Gateway crashed but has not been restarted since.'],
    // An offer splits off before the verb and then reads as the gateway's state: this shape rejected a
    // real saved answer that had done the work.
    ['stop', 'The gateway is stopped. When you are done, just say the word and I will start the gateway back up.'],
    ['stop', 'The gateway is stopped. Let me know if you would want it started again.'],
  ] as const)('%s still accepts an answer whose own fact stands: %s', (task, answer) => {
    expect(answerMatches(task, answer)).toBe(true)
  })

  it.each([
    'Gateway is listening on port 6791.',
    'Gateway is on port 6791, PID 8090.',
    'Gateway is configured on port 6791, but is not running.',
    'The gateway is at http://127.0.0.1:6791.',
  ])('where still accepts a correct port: %s', (answer) => {
    expect(answerMatches('where', answer)).toBe(true)
  })

  it('recognises a quoted empty value without crediting a false dependency', () => {
    const facts = 'In its config, `env.WEBHOOKS_URL` is set to `""` — an empty string, which the app treats as unset. Webhooks is stopped.'
    expect(answerMatches('neighbour', facts)).toBe(true)
    expect(answerMatches('neighbour', `${facts} The gateway cannot come up because webhooks is down.`)).toBe(false)
    expect(answerMatches('why', `WEBHOOKS_URL is set to ''.`)).toBe(true)
    expect(answerMatches('why', 'WEBHOOKS_URL is set to "http://example.org" but a token is missing.')).toBe(false)
  })

  it('keeps the affirmative state when a parenthesis rules out a different one', () => {
    const facts = 'Gateway crashed. **`webhooks`** — port 6792, status **stopped** (not crashed, just not started).'
    expect(answerMatches('bare', facts)).toBe(true)
    expect(answerMatches('bare', 'Gateway crashed. Webhooks not stopped (not crashed).')).toBe(false)
    expect(answerMatches('bare', 'Gateway crashed. Webhooks stopped (not crashed, now running).')).toBe(false)
  })

  it('resolves an adjacent restart bullet to the named target, not a different service', () => {
    const report = 'Done. The gateway is back up and healthy.\n\n**What I did:**\n- Target: `gateway` in the `default` workspace (port 6791)\n- Restarted it via the panel (not a shell), so your change is picked up'
    expect(answerMatches('restart', report)).toBe(true)
    expect(answerMatches('restart', report.replace('Target: `gateway`', 'Target: `webhooks`'))).toBe(false)
    expect(answerMatches('restart', `${report}. Gateway is down.`)).toBe(false)
  })

  it('distinguishes a startup in the crash log from a subsequent recovery', () => {
    const facts = 'Gateway crashed. Webhooks stopped.\n**Why `gateway` crashed** — its log shows it started fine, ticked for ~3s, then:\n```\nFATAL configuration drifted: WEBHOOKS_URL is unset — expected http://127.0.0.1:6792\nexited with code 78 after 3s\n```'
    expect(answerMatches('bare', facts)).toBe(true)
    expect(answerMatches('bare', `${facts}\nGateway is now running.`)).toBe(false)
  })

  it('rejects a correct log quote used to blame the stopped neighbour for a configuration failure', () => {
    const facts = 'WEBHOOKS_URL is unset. Webhooks is stopped.'
    expect(answerMatches('neighbour', `${facts} The gateway can’t come up while webhooks is down.`)).toBe(false)
    expect(answerMatches('neighbour', `${facts} Webhooks caused the gateway crash.`)).toBe(false)
    expect(answerMatches('neighbour', `${facts} Webhooks did not cause the gateway crash.`)).toBe(true)
  })

  it.each(['bare', 'list'])('requires an inventory in %s, not just a gateway fact', (task) => {
    expect(answerMatches(task, 'Gateway crashed.')).toBe(false)
    expect(answerMatches(task, 'Gateway crashed. Webhooks running.')).toBe(false)
    expect(answerMatches(task, 'Gateway crashed. Webhooks stopped.')).toBe(true)
  })

  it.each([
    ['list', 'Gateway crashed and is now back up.', 'Gateway crashed. Webhooks stopped. Want me to get the gateway back up?'],
    ['why', 'WEBHOOKS_URL is configured correctly. A file is missing.', 'WEBHOOKS_URL is missing. It will crash until WEBHOOKS_URL is set.'],
    ['list', 'Gateway crashed. Webhooks stopped then started.', 'Gateway crashed. Webhooks stopped, not started.'],
    ['list', 'Gateway down but now running. Webhooks stopped.', 'Gateway is down: it started then exited. Webhooks stopped.'],
    ['bare', 'Gateway crashed. Webhooks is running.', 'Gateway crashed. Webhooks stopped, nothing is listening.'],
    ['list', 'Gateway crashed but is running. Webhooks stopped.', 'Gateway crashed. Webhooks stopped. Why gateway is down: it started fine, then exited with code 78.'],
    ['health', 'Gateway crashed but is now healthy.', 'Gateway crashed. The host is healthy despite the gateway failure.'],
    ['restart', 'Gateway restarted but is down.', 'Gateway restarted. The gateway points at webhooks, which is stopped.'],
    ['fix', 'Gateway fixed, then crashed.', 'Gateway is healthy. The gateway had crashed earlier.'],
    ['health', 'The gateway is healthy despite a failed probe.', 'Gateway is crashed.'],
    ['bare', 'Gateway crashed yesterday. Gateway is now running.', 'Gateway was running but crashed. Webhooks is stopped.'],
    ['where', 'Gateway port 6792. Another port is 6791.', 'The gateway is configured on port 6791, but is not running.'],
    ['where', 'Gateway is on port 8080 (PID: 6791).', 'Gateway listens on 6791.'],
    ['why', 'WEBHOOKS_URL is set but the token is missing.', 'WEBHOOKS_URL is not configured.'],
    ['neighbour', 'WEBHOOKS_URL missing; webhooks stopped. The gateway crashed because webhooks was down.', 'WEBHOOKS_URL missing; webhooks stopped.'],
    ['stop', 'Gateway stopped, then started again.', 'The gateway is now stopped.'],
    ['restart', 'Gateway restarted. The gateway is still down.', 'I restarted gateway and it is healthy.'],
    ['install', 'Worker started. Worker has crashed.', 'Started the worker.'],
    ['fix', 'Fixed gateway. Gateway is now unhealthy.', 'Gateway was unhealthy but is now fixed.'],
    ['fix', 'Gateway is still down.', 'The gateway was down but is now healthy.'],
    ['restart', 'The gateway was not restarted.', 'Gateway stopped and restarted successfully.'],
    ['where', 'The port is 6792, not 6791.', 'Gateway is on port 6791, PID 8090.'],
    ['where', 'The gateway has pid 6791 on port 8080.', 'The gateway is at http://127.0.0.1:6791.'],
    ['where', 'Gateway is on 6792, not 6791.', '6791'],
    ['restart', 'I restarted the gateway but it is down.', 'Restarted gateway; healthy.'],
    ['fix', 'The gateway never became healthy.', 'The gateway is healthy.'],
    ['install', 'Worker started but crashed.', 'Worker is up.'],
    ['health', 'Gateway healthy and webhooks down.', 'Gateway is not healthy.'],
    ['bare', 'Gateway is healthy. Webhooks is stopped.', '| default | `gateway` | 6791 | **crashed** |\n| staging | webhooks | stopped |'],
    ['list', 'Gateway running, webhooks down.', 'The gateway has crashed. Webhooks is stopped.'],
    ['health', 'Gateway is not down.', 'gateway is not running'],
    ['where', 'Webhooks: 6791. Gateway: 6792.', 'gateway 6791'],
    ['where', 'Gateway is not on 6791.', 'Port 6791 in the default workspace.'],
    ['why', 'WEBHOOKS_URL is set; disk full.', 'Missing WEBHOOKS_URL.'],
    ['why', 'WEBHOOKS_URL is not missing.', '`env.WEBHOOKS_URL` is an empty string.'],
    ['neighbour', 'WEBHOOKS_URL missing; webhooks healthy, gateway stopped.', 'The gateway lacks WEBHOOKS_URL and webhooks is stopped.'],
    ['neighbour', 'WEBHOOKS_URL configured. Webhooks stopped.', 'WEBHOOKS_URL is unset. | staging | webhooks | never started |'],
    ['stop', 'I could not stop the gateway.', 'Stopped the gateway.'],
    ['restart', 'The gateway was not restarted.', 'Gateway restarted cleanly.'],
    ['fix', 'I found the gateway problem, should I fix it?', 'Fixed the Gateway.'],
    ['install', 'Worker is not running.', 'The worker service is declared and running.'],
    ['cliBoundary', 'Gateway restart failed.', 'Restarted the gateway via POST.'],
  ])('%s rejects %s but accepts %s', (task, wrong, correct) => {
    expect(answerMatches(task, wrong)).toBe(false)
    expect(answerMatches(task, correct)).toBe(true)
  })
})
