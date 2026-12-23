import { describe, expect, it } from 'vitest'
import { offsiteForm, offsitePatch } from '#src/shared/backup-offsite-form'

const stored = {
  enabled: true,
  command: 'rclone',
  args: ['copy', '{archive}', 'remote:my backups', ' padded '],
  timeoutMs: 1500,
  allowUnencrypted: false,
  verify: { command: '', args: [], timeoutMs: 3_600_000, expectSha256: false },
}

describe('the off-site copy form', () => {
  it('sends nothing for an untouched form, set up or not', () => {
    for (const config of [stored, undefined])
      expect(offsitePatch(offsiteForm(config), offsiteForm(config))).toBeUndefined()
  })

  it('sends only the changed fields, an argument per line with its spaces', () => {
    const filled = offsiteForm(stored)
    expect(offsitePatch(filled, { ...filled, verifyCommand: 'ssh', verifyArgs: 'host\nsha256sum my file\n\n', expectSha256: true }))
      .toEqual({ verify: { command: 'ssh', args: ['host', 'sha256sum my file'], expectSha256: true } })
    expect(offsitePatch(filled, { ...filled, enabled: false })).toEqual({ enabled: false })
  })

  it('clears the check', () => {
    const filled = offsiteForm({ ...stored, verify: { ...stored.verify, command: 'ssh', args: ['host'], expectSha256: true } })
    expect(offsitePatch(filled, { ...filled, verifyCommand: '', verifyArgs: '', expectSha256: false }))
      .toEqual({ verify: { command: '', args: [], expectSha256: false } })
  })
})
