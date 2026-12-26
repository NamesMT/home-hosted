import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isSignedBy, readDelivery } from '#src/helpers/git-push'

const reader = (headers: Record<string, string>) => (name: string): string | undefined => headers[name]
const bytes = (value: unknown): Uint8Array => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))
const sign = (body: Uint8Array, secret = 's3cret'): string => createHmac('sha256', secret).update(body).digest('hex')

describe('isSignedBy', () => {
  const body = bytes({ ref: 'refs/heads/main' })

  it('takes the signature each host sends, over the exact bytes', () => {
    const each: Record<string, string>[] = [{ 'x-hub-signature-256': `sha256=${sign(body)}` }, { 'x-gogs-signature': sign(body) }, { 'x-gitlab-token': 's3cret' }]
    for (const headers of each) {
      expect(isSignedBy('s3cret', reader(headers), body), JSON.stringify(headers)).toBe(true)
      expect(isSignedBy('other', reader(headers), body)).toBe(false)
    }
    expect(isSignedBy('s3cret', reader({ 'x-hub-signature-256': `sha256=${sign(body)}` }), bytes('{"ref": "refs/heads/main"}'))).toBe(false)
  })

  it('takes a form signed over its bytes, as GitHub does, or over the JSON in it, as Gitea does', () => {
    const json = JSON.stringify({ ref: 'refs/heads/main', text: 'é & +' })
    const form = bytes(new URLSearchParams({ payload: json }).toString())
    const accepts = (signature: string, type = 'application/x-www-form-urlencoded') => isSignedBy('s3cret', reader({ 'content-type': type, 'x-hub-signature-256': `sha256=${signature}` }), form)
    expect([accepts(sign(form)), accepts(sign(bytes(json)))]).toEqual([true, true])
    expect([accepts(sign(bytes(json), 'other')), accepts(sign(bytes(''))), accepts(sign(bytes(json)), 'application/json')]).toEqual([false, false, false])
  })

  it('refuses none, an empty one, and an empty secret', () => {
    expect(isSignedBy('s3cret', reader({}), body)).toBe(false)
    expect(isSignedBy('s3cret', reader({ 'x-hub-signature-256': '' }), body)).toBe(false)
    expect(isSignedBy('', reader({ 'x-hub-signature-256': `sha256=${createHmac('sha256', '').update(body).digest('hex')}` }), body)).toBe(false)
    expect(isSignedBy('', reader({ 'x-gitlab-token': '' }), body)).toBe(false)
  })

  it('does not fall back to another header when a signature is wrong', () => {
    expect(isSignedBy('s3cret', reader({ 'x-hub-signature-256': 'sha256=00', 'x-gitlab-token': 's3cret' }), body)).toBe(false)
  })
})

describe('readDelivery', () => {
  const push = { ref: 'refs/heads/main', after: 'abc', repository: { default_branch: 'main' } }
  const github = { 'x-github-event': 'push', 'content-type': 'application/json' }

  it('deploys a push to the default branch, or to the named one', () => {
    expect(readDelivery(reader(github), bytes(push))).toEqual({ push: true, branch: 'main' })
    expect(readDelivery(reader({ 'x-gitlab-event': 'Push Hook' }), bytes({ ref: 'refs/heads/main', project: { default_branch: 'main' } }))).toEqual({ push: true, branch: 'main' })
    expect(readDelivery(reader(github), bytes({ ...push, ref: 'refs/heads/feat/x' }), 'feat/x')).toEqual({ push: true, branch: 'feat/x' })
    expect(readDelivery(reader(github), bytes(push), 'release')).toEqual({ push: false, ignored: 'a push to another branch than release' })
  })

  it('reads the form GitHub sends by default', () => {
    const form = bytes(new URLSearchParams({ payload: JSON.stringify(push) }).toString())
    expect(readDelivery(reader({ ...github, 'content-type': 'application/x-www-form-urlencoded' }), form)).toEqual({ push: true, branch: 'main' })
  })

  it('ignores everything else a host sends', () => {
    const ignored = (headers: Record<string, string>, body: unknown) => (readDelivery(reader(headers), bytes(body)) as { ignored: string }).ignored
    expect(ignored({ 'x-github-event': 'ping' }, {})).toBe('ping')
    expect(ignored({ 'x-github-event': 'issues' }, push)).toBe('not a push')
    expect(ignored(github, { ...push, ref: 'refs/tags/v1' })).toBe('not a branch')
    expect(ignored(github, { ...push, deleted: true })).toBe('the branch was deleted')
    expect(ignored({ 'x-gitlab-event': 'Push Hook' }, { ...push, after: '0'.repeat(40) })).toBe('the branch was deleted')
    expect(ignored(github, { ref: 'refs/heads/main' })).toContain('hookBranch')
    expect(ignored(github, 'not json')).toBe('the push names no branch')
  })

  it('deploys for a script\'s own signed request', () => {
    expect(readDelivery(reader({}), bytes({}))).toEqual({ push: true })
  })
})
