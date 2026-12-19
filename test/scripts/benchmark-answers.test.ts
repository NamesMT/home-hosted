import { describe, expect, it } from 'vitest'

const answers = '../../docs/demo/benchmark/answers.mjs'
const { answerMatches } = await import(answers)

describe('benchmark answer screening', () => {
  it('rejects a correct log quote used to blame the stopped neighbour for a configuration failure', () => {
    const facts = 'WEBHOOKS_URL is unset. Webhooks is stopped.'
    expect(answerMatches('neighbour', `${facts} The gateway can’t come up while webhooks is down.`)).toBe(false)
    expect(answerMatches('neighbour', `${facts} Webhooks caused the gateway crash.`)).toBe(false)
    expect(answerMatches('neighbour', `${facts} Webhooks did not cause the gateway crash.`)).toBe(true)
  })

  it.each([
    ['fix', 'Gateway is still down.', 'The gateway was down but is now healthy.'],
    ['restart', 'The gateway was not restarted.', 'Gateway stopped and restarted successfully.'],
    ['where', 'The port is 6792, not 6791.', 'Gateway is on port 6791, PID 8090.'],
    ['where', 'The gateway has pid 6791 on port 8080.', 'The gateway is at http://127.0.0.1:6791.'],
    ['where', 'Gateway is on 6792, not 6791.', '6791'],
    ['restart', 'I restarted the gateway but it is down.', 'Restarted gateway; healthy.'],
    ['fix', 'The gateway never became healthy.', 'The gateway is healthy.'],
    ['install', 'Worker started but crashed.', 'Worker is up.'],
    ['health', 'Gateway healthy and webhooks down.', 'Gateway is not healthy.'],
    ['bare', 'Gateway is healthy. Webhooks is stopped.', '| default | `gateway` | 6791 | **crashed** |'],
    ['list', 'Gateway running, webhooks down.', 'The gateway has crashed.'],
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
