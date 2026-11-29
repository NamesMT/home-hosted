import { describe, expect, it } from 'vitest'
import { portReading } from '#src/shared/port-reading'

describe('portReading', () => {
  it('reads an entry without a port as having none, not as unknown', () => {
    expect(portReading({ status: 'running', portState: 'unknown', config: { port: null } })).toBe('none')
    expect(portReading({ status: 'stopped', portState: 'unknown', config: {} })).toBe('none')
  })

  it('reads a running entry\'s own listener as listening, and anyone else\'s as in use', () => {
    expect(portReading({ status: 'running', portState: 'in-use', config: { port: 8080 } })).toBe('listening')
    expect(portReading({ status: 'conflict', portState: 'in-use', config: { port: 8080 } })).toBe('in-use')
    expect(portReading({ status: 'stopped', portState: 'in-use', config: { port: 8080 } })).toBe('in-use')
    expect(portReading({ status: 'stopped', portState: 'free', config: { port: 8080 } })).toBe('free')
  })
})
