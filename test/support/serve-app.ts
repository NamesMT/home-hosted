import type net from 'node:net'
import { Buffer } from 'node:buffer'
import http from 'node:http'

interface App { request: (url: string, init: RequestInit) => Response | Promise<Response> }

/**
 * A `makeFixture` app behind a real port, so a spawned CLI meets the routes' own validation. The
 * CLI's token is swapped for the fixture's. `before` sees each request first; return a body to answer it,
 * with `status` in it for one other than 200 (500 for a refusal).
 */
export async function serveApp(app: App, servers: http.Server[], before: (method: string, path: string) => object | undefined | Promise<object | undefined> = () => undefined): Promise<string> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req)
      chunks.push(chunk as Buffer)
    const canned = await before(req.method!, req.url!)
    const answer = canned !== undefined
      ? Response.json(canned, { status: 'status' in canned && typeof canned.status === 'number' ? canned.status : 'code' in canned ? 500 : 200 })
      : await app.request(`http://127.0.0.1${req.url}`, {
          method: req.method,
          headers: { 'x-home-hosted-token': 'runtime-token', 'content-type': 'application/json' },
          ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
        })
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text())
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
}
