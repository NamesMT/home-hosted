import type { ApiTokenScope } from '#src/shared/api-scopes'
import type { AccountView } from '#src/shared/contracts'
import type { SecretsStore } from './secrets'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { writeFileAtomic } from '#src/helpers/atomic'
import { acquireStateLock } from '#src/helpers/restore-lock'
import { PANEL_WIDE_SCOPES } from '#src/shared/api-scopes'
import { generateAccountSecret } from './accounts'

/**
 * One account every agent and tool of this OS user shares. The panel keeps only its hash, so the
 * credential itself sits beside the secrets file, 0600: whoever can read it can already run the owner
 * CLI, and it grants less. Backups are itemised and never carry it.
 */

export const SHARED_ACCOUNT_ID = 'agents'

/** Accounts programs sign in with: this one, and the one older dsh plugin releases made. */
export function isProgramAccount(id: string): boolean {
  return id === SHARED_ACCOUNT_ID || id === 'dsh-home-hosted'
}

/** Enough to install a server and publish it. Never `admin`: a person grants that by name. */
const SHARED_ACCOUNT_SCOPES: readonly ApiTokenScope[] = ['read', 'logs', 'lifecycle', 'config', 'proxy']

/** What the account gets when nobody names scopes. A workspace limit drops those that would ignore it. */
export function defaultSharedScopes(workspaceLimited: boolean): ApiTokenScope[] {
  return SHARED_ACCOUNT_SCOPES.filter(scope => !workspaceLimited || !(PANEL_WIDE_SCOPES as readonly string[]).includes(scope))
}

/**
 * - `none` — no such account;
 * - `ready` — the credential here signs in;
 * - `unheld` — the account exists, but its secret is not kept privately here (it was made another way,
 *   or others can read the file);
 * - `stale` — the credential here is not the account's any more;
 * - `disabled` — a person switched the account off.
 */
export type SharedAccountState = 'none' | 'ready' | 'unheld' | 'stale' | 'disabled'

export class SharedAccountError extends Error {}

/** A regular file only its owner can read. Windows has no such mode; the profile's ACL decides there. */
function isPrivate(stat: fs.Stats): boolean {
  if (!stat.isFile())
    return false
  const uid = process.getuid?.()
  return uid === undefined || ((stat.mode & 0o077) === 0 && (uid === 0 || stat.uid === uid))
}

export class SharedAccount {
  constructor(private readonly store: SecretsStore, readonly file: string) {}

  view(): AccountView | null {
    return this.store.listAccounts().find(account => account.id === SHARED_ACCOUNT_ID) ?? null
  }

  /** Written before the hash changes, so a crash between the two leaves a secret that still works. */
  private get staged(): string {
    return `${this.file}.next`
  }

  /** `<id>:<secret>`, or `null` for a file that is missing, malformed or not this user's alone. */
  private read(file: string): string | null {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat === undefined || !isPrivate(stat))
      return null
    const text = fs.readFileSync(file, 'utf8').trim()
    return /^[^\s:]+:\S+$/.test(text) && text.startsWith(`${SHARED_ACCOUNT_ID}:`) ? text : null
  }

  private accepted(text: string | null): text is string {
    return text !== null && this.store.verifyAccountSecret(SHARED_ACCOUNT_ID, text.slice(SHARED_ACCOUNT_ID.length + 1))
  }

  state(): SharedAccountState {
    const account = this.view()
    if (account === null)
      return 'none'
    if (!account.enabled)
      return 'disabled'
    const stored = this.read(this.file)
    if (this.accepted(stored))
      return 'ready'
    if (this.accepted(this.read(this.staged))) {
      this.promote()
      return 'ready'
    }
    return stored === null ? 'unheld' : 'stale'
  }

  /** Another process reading the state may have done it first. */
  private promote(): void {
    try {
      fs.renameSync(this.staged, this.file)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error
    }
  }

  /** The credential, only while the account accepts it. */
  credential(): string | null {
    return this.state() === 'ready' ? this.read(this.file) : null
  }

  create(input: { scopes: ApiTokenScope[], workspaces?: string[] }): void {
    this.locked('create the shared account', () => {
      if (this.view() !== null)
        throw new SharedAccountError(`the "${SHARED_ACCOUNT_ID}" account already exists`)
      // The panel makes a person's first account only while nothing can sign in: this one would lock them out.
      if (!this.store.anyAccountEnabled)
        throw new SharedAccountError('no account of your own can sign in yet — start the panel once first')
      const { secret } = this.store.createAccount({ id: SHARED_ACCOUNT_ID, label: 'Shared by local agents', ...input })
      try {
        this.write(secret)
      }
      catch (error) {
        this.store.revokeAccount(SHARED_ACCOUNT_ID)
        throw error
      }
    })
  }

  /**
   * A fresh secret for the same account; its scopes and limits stay as they are. An account whose
   * secret is not here may be someone's own, so one that is a person's way in is never taken over.
   */
  rotate(): void {
    this.locked('rotate the shared account', () => {
      const state = this.state()
      const account = this.view()
      if (account === null)
        throw new SharedAccountError(`there is no "${SHARED_ACCOUNT_ID}" account to rotate`)
      if (state === 'disabled')
        throw new SharedAccountError(`the "${SHARED_ACCOUNT_ID}" account is disabled`)
      if (state !== 'ready' && account.scopes.includes('admin'))
        throw new SharedAccountError(`the "${SHARED_ACCOUNT_ID}" account has the admin scope and its secret is not kept here, so it may be a person's — narrow it with \`account edit ${SHARED_ACCOUNT_ID} --scope …\` before sharing it`)
      if (!this.store.listAccounts().some(other => !isProgramAccount(other.id) && other.enabled))
        throw new SharedAccountError(`"${SHARED_ACCOUNT_ID}" is the only account that can sign in, programs aside — create one of your own first`)
      const secret = generateAccountSecret()
      this.write(secret, this.staged)
      try {
        if (this.store.setAccountSecret(SHARED_ACCOUNT_ID, secret, { generated: true }) === null)
          throw new SharedAccountError(`there is no "${SHARED_ACCOUNT_ID}" account to rotate`)
      }
      catch (error) {
        fs.rmSync(this.staged, { force: true })
        throw error
      }
      this.promote()
    })
  }

  /** `false` when there is no such account. Its credential goes with it. */
  revoke(): boolean {
    let revoked = false
    this.locked('revoke the shared account', () => {
      revoked = this.store.revokeAccount(SHARED_ACCOUNT_ID)
      if (revoked) {
        fs.rmSync(this.file, { force: true })
        fs.rmSync(this.staged, { force: true })
      }
    })
    return revoked
  }

  private write(secret: string, file = this.file): void {
    writeFileAtomic(file, `${SHARED_ACCOUNT_ID}:${secret}\n`, { mode: 0o600 })
  }

  /** Two agents asked at once must not leave one's hash beside the other's secret. */
  private locked(action: string, work: () => void): void {
    const lock = acquireStateLock(path.dirname(this.file), 'shared-account.lock', action)
    if ('heldBy' in lock)
      throw new SharedAccountError('another command is changing the shared account — try again in a moment')
    try {
      work()
    }
    finally {
      lock.release()
    }
  }
}
