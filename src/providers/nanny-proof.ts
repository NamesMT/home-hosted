import type { Socket } from 'node:net'
import type { NannyState } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'

/** The panel opts in explicitly. An older panel still expects heartbeat timestamps. */
export const NANNY_PROOF_ENV = 'HHOSTED_NANNY_PROOF'
const HELLO = Buffer.from('HH-NANNY-1\n')
const NONCE_BYTES = 32
const SIGNATURE_BYTES = 64
const HOST = '127.0.0.1'
const TIMEOUT_MS = 2000

type Proof = NonNullable<NannyState['proof']>
type Identity = Pick<NannyState, 'serverId' | 'nannyPid' | 'childPid' | 'startedAt' | 'logFile'>

/** The nanny signs its own launch details, never identity fields supplied by the client. */
function message(identity: Identity, proof: Proof, nonce: Buffer, file: string): Buffer {
  const scope = path.resolve(file)
  return Buffer.from(JSON.stringify([
    'home-hosted/nanny/v1',
    process.platform === 'win32' ? scope.toLowerCase() : scope,
    identity.serverId,
    identity.nannyPid,
    identity.childPid,
    identity.startedAt,
    identity.logFile,
    proof.port,
    nonce.toString('hex'),
  ]))
}

/** Accept a single bounded frame including when split over multiple TCP reads. */
function receive(socket: Socket, length: number, accept: (frame: Buffer) => void): void {
  const frame = Buffer.alloc(length)
  let offset = 0
  const read = (chunk: Buffer): void => {
    if (chunk.length + offset > length) {
      socket.destroy()
      return
    }
    offset += chunk.copy(frame, offset)
    if (offset === length) {
      socket.off('data', read)
      accept(frame)
    }
  }
  socket.on('data', read)
}

export async function serveNannyProof(identity: () => Identity, file: string): Promise<{ proof: Proof, close: () => void }> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const proof: Proof = { version: 1, port: 0, key: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }
  const server = net.createServer((socket) => {
    socket.on('error', () => socket.destroy())
    const deadline = setTimeout(() => socket.destroy(), TIMEOUT_MS)
    socket.once('close', () => clearTimeout(deadline))
    receive(socket, NONCE_BYTES, (nonce) => {
      try {
        socket.end(sign(null, message(identity(), proof, nonce, file), privateKey))
      }
      catch {
        socket.destroy()
      }
    })
    socket.write(HELLO)
  })
  server.maxConnections = 16
  await new Promise<void>((resolve, reject) => {
    server.on('error', reject)
    server.listen({ host: HOST, port: 0, exclusive: true }, () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('no loopback address for nanny identity proof')
  }
  proof.port = address.port
  return { proof, close: () => server.close() }
}

/** A missed proof is inconclusive. The caller must keep the record until death is established. */
export async function verifyNannyProof(state: NannyState, file: string): Promise<boolean> {
  const proof = state.proof
  if (!proof || state.lastExit)
    return false
  return new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: HOST, port: proof.port })
    const timer = setTimeout(finish, TIMEOUT_MS, false)
    function finish(ok: boolean): void {
      clearTimeout(timer)
      resolve(ok)
      socket.destroy()
    }
    socket.once('error', () => finish(false))
    socket.once('close', () => finish(false))
    // A different listener may now own the port. Send nothing until the protocol greeting.
    receive(socket, HELLO.length, (greeting) => {
      if (!greeting.equals(HELLO))
        return finish(false)
      const nonce = randomBytes(NONCE_BYTES)
      receive(socket, SIGNATURE_BYTES, (signature) => {
        try {
          const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(proof.key, 'base64') })
          finish(key.asymmetricKeyType === 'ed25519' && verify(null, message(state, proof, nonce, file), key, signature))
        }
        catch {
          finish(false)
        }
      })
      socket.write(nonce)
    })
  })
}
