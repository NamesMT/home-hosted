import type { IncomingHttpHeaders, RequestListener } from 'node:http'
import { createServer } from 'node:http'

export interface StubRegistry {
  url: string
  /** Every request received, oldest first. */
  requests: Array<{ method: string, url: string, headers: IncomingHttpHeaders }>
  /** Replaces what the next requests are answered with. */
  answer: (handler: RequestListener) => void
  close: () => Promise<void>
}

export function manifest(version: string, extra: Record<string, unknown> = {}): RequestListener {
  return (_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ name: 'home-hosted', version, ...extra }))
  }
}

/** A registry on loopback, so no test contacts the internet. */
export async function stubRegistry(handler: RequestListener = manifest('0.25.0')): Promise<StubRegistry> {
  let current = handler
  const requests: StubRegistry['requests'] = []
  const server = createServer((request, response) => {
    requests.push({ method: request.method ?? '', url: request.url ?? '', headers: request.headers })
    current(request, response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${port}/home-hosted/latest`,
    requests,
    answer: (next) => { current = next },
    close: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
