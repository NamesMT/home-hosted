import { describe, expect, it } from 'vitest'
import { displayHost } from '#src/helpers/bind'
import { urlAfterMove } from '#src/helpers/moved-url'

const live = { host: 'local', port: 3999, bindHost: '127.0.0.1', url: 'http://127.0.0.1:3999', protocol: 'http' } as const

describe('urlAfterMove', () => {
  it.each([
    ['local to lan keeps the address in use', 'http://127.0.0.1:3999', { host: 'lan', port: 3999, protocol: 'http' }, 'http://127.0.0.1:3999'],
    ['a new port keeps the name', 'http://localhost:3999', { host: 'local', port: 4000, protocol: 'http' }, 'http://localhost:4000'],
    ['a machine name survives a lan bind', 'http://box.lan:3999', { host: 'lan', port: 4000, protocol: 'http' }, 'http://box.lan:4000'],
    ['https keeps the name', 'http://localhost:3999', { host: 'local', port: 3999, protocol: 'https' }, 'https://localhost:3999'],
    ['lan to local leaves a name that stops answering', 'http://192.168.1.5:3999', { host: 'local', port: 3999, protocol: 'http' }, 'http://127.0.0.1:3999'],
    ['one interface leaves loopback', 'http://localhost:3999', { host: '192.168.1.5', port: 3999, protocol: 'http' }, 'http://192.168.1.5:3999'],
    ['one interface keeps its own address', 'http://192.168.1.5:3999', { host: '192.168.1.5', port: 4000, protocol: 'http' }, 'http://192.168.1.5:4000'],
    ['a proxy in front does not move', 'https://panel.example.com', { host: 'local', port: 4000, protocol: 'http' }, 'https://panel.example.com'],
  ] as const)('%s', (_name, origin, next, expected) => {
    expect(urlAfterMove(origin, live, next)).toBe(expected)
  })

  it('names the bind for a caller that is not a page', () => {
    for (const origin of [undefined, 'null'])
      expect(urlAfterMove(origin, live, { host: 'lan', port: 3999, protocol: 'http' })).toBe(`http://${displayHost('lan')}:3999`)
  })
})
