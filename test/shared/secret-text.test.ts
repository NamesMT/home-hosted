/* eslint-disable no-template-curly-in-string */
import { describe, expect, it } from 'vitest'
import { SECRET_MASK as M, maskSecretArgs } from '#src/shared/secret-text'

describe('secrets in arguments and text', () => {
  it.each([
    [['--token', 'abc', '--port', '80'], ['--token', M, '--port', '80']],
    [['--db-password=abc', '--apiKey', 'abc'], [`--db-password=${M}`, '--apiKey', M]],
    [['run', '-e', 'API_TOKEN=abc', '-e', 'MODE=dev'], ['run', '-e', `API_TOKEN=${M}`, '-e', 'MODE=dev']],
    [['-c', 'app --verbose --token "a b" --env DB_PASSWORD=abc && echo ok'], ['-c', `app --verbose --token ${M} --env DB_PASSWORD=${M} && echo ok`]],
    [['-H', 'Authorization: Bearer abc', 'X-Api-Key: abc'], ['-H', `Authorization: ${M}`, `X-Api-Key: ${M}`]],
    [['postgres://me:p@ss@db/app'], [`postgres://me:${M}@db/app`]],
    [['--token', '-abc123def456ghi', 'https://ghp_abc123def456ghi@github.com/o/r.git'], ['--token', M, `https://${M}@github.com/o/r.git`]],
    [['PGPASSWORD=abc', '-d', '{"password":"abc"}'], [`PGPASSWORD=${M}`, '-d', `{"password":${M}}`]],
  ])('hides them in %j', (args, shown) => expect(maskSecretArgs(args)).toEqual(shown))

  it.each([
    [['--token', '--port', '80', 'ssh://git@github.com/o/r2']],
    [['--token', '${TOKEN}', '--password-file', '/run/pw', '--max-tokens', '100']],
    [['server.js', '--host=0.0.0.0', 'https://example.com:8080/a@b', 'postgres://me:${DB_PASS}@db/app']],
  ])('leaves %j alone', args => expect(maskSecretArgs(args)).toEqual(args))

  it('hides a whole argument value, spaces and quotes included, and one in JSON', () => {
    expect(maskSecretArgs(['--password=correct horse battery', 'DB_PASSWORD=my pass phrase', `--token=it's-secret`, '{"password": "x", "port": 80}']))
      .toEqual([`--password=${M}`, `DB_PASSWORD=${M}`, `--token=${M}`, `{"password": ${M}, "port": 80}`])
  })

  it('hides a dotted name inside text, and a password the length limit cuts', () => {
    expect(maskSecretArgs(['-c', 'helm install x --set auth.password=abc'])).toEqual(['-c', `helm install x --set auth.password=${M}`])
    const [long] = maskSecretArgs([`${'x '.repeat(3980)}postgres://me:${'hunter2'.repeat(20)}@db/app`])
    expect(long).toMatch(/postgres:\/\/me:•+…$/)
  })

  it.each(['a=1&', '.-a', '-a ', 'a-', '://', '://a:', 'a: ', '-a  ', '"', 'authorization:', 'a_'])('reads a long value of %j quickly', (part) => {
    const started = performance.now()
    maskSecretArgs([part.repeat(40_000)])
    expect(performance.now() - started).toBeLessThan(500)
  })
})
