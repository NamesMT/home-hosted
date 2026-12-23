import type { SecretsStore } from '#src/config/secrets'
import type { DestinationStatusView, NotificationDefaults, NotificationsConfig, NotificationTarget, WebhookTarget } from '#src/shared/contracts'
import { logger } from '#src/helpers/logger'
import { formatTelegramMessage, listTelegramChats, sendTelegramMessage, verifyTelegramToken } from '#src/providers/telegram'
import { sendWebhook, targetProblem } from '#src/providers/webhook'
import { errorMessage } from '#src/shared/error-message'

export type NotificationReason = 'crash' | 'unhealthy' | 'forced-restart' | 'recovered' | 'restart-ok' | 'rss' | 'host' | 'host-recovered' | 'ddns' | 'ddns-error' | 'deploy' | 'job-failed' | 'backup-failed' | 'backup-recovered' | 'certificate-expiring' | 'certificate-renewed'

/** `unwanted`: no destination has this event switched on. */
export type AnnounceOutcome = 'sent' | 'failed' | 'unwanted'

export interface NotificationEvent {
  serverId: string
  label: string
  reason: NotificationReason
  detail: string
  /** The workspace the server or job belongs to: a server id is unique only inside it. */
  workspaceId?: string
}

const REASON_LABEL: Record<NotificationReason, string> = {
  'crash': 'gave up restarting',
  'unhealthy': 'health check failing',
  'forced-restart': 'force restarted',
  // Closes a `forced-restart`, so a reader can tell "fine now" from "still broken".
  'restart-ok': 'restarted and healthy again',
  'recovered': 'recovered',
  'rss': 'exceeded its memory limit',
  'host': 'host thresholds breached',
  'host-recovered': 'host thresholds recovered',
  'ddns': 'updated a dynamic DNS record',
  'ddns-error': 'hit a dynamic DNS error',
  'deploy': 'deploy failed',
  'job-failed': 'job run failed',
  'backup-failed': 'failed',
  'backup-recovered': 'is working again',
  'certificate-expiring': 'needs attention',
  'certificate-renewed': 'is valid again',
}

const TITLE: Record<NotificationReason, string> = {
  'crash': '🔴 server down',
  'unhealthy': '🟠 server unhealthy',
  'forced-restart': '🔁 server force restarted',
  'restart-ok': '🟢 server back up',
  'recovered': '🟢 server recovered',
  'rss': '🔴 server over its memory limit',
  'host': '🟠 host warning',
  'host-recovered': '🟢 host recovered',
  'ddns': '🌐 DNS updated',
  'ddns-error': '🌐 DNS update failed',
  'deploy': '🔴 deploy failed',
  'job-failed': '🔴 job run failed',
  'backup-failed': '🔴 scheduled backup failed',
  'backup-recovered': '🟢 scheduled backup recovered',
  'certificate-expiring': '🟠 certificate expiring',
  'certificate-renewed': '🟢 certificate renewed',
}

type NotificationPolicy = NotificationDefaults

/** Which toggles apply to a reason. `rss` rides the crash toggle: an out-of-memory restart is the same event to a reader. */
const COVERS: Record<NotificationReason, (policy: NotificationPolicy) => boolean> = {
  'crash': policy => policy.onCrash,
  'rss': policy => policy.onCrash,
  'unhealthy': policy => policy.onUnhealthy,
  'forced-restart': policy => policy.onForcedRestart,
  // The closure of a force restart rides the same toggle.
  'restart-ok': policy => policy.onForcedRestart,
  'recovered': policy => policy.onRecovered,
  'host': policy => policy.onHost,
  'host-recovered': policy => policy.onHost,
  'ddns': policy => policy.onDdns,
  'ddns-error': policy => policy.onDdns,
  // A failed deploy or job is crash-grade news to a reader.
  'deploy': policy => policy.onCrash,
  'job-failed': policy => policy.onCrash,
  'backup-failed': policy => policy.onBackup,
  'backup-recovered': policy => policy.onBackup,
  'certificate-expiring': policy => policy.onCertificate,
  'certificate-renewed': policy => policy.onCertificate,
}

/**
 * Reasons that are two halves of one state: the receiver's last message must describe the current
 * one. Each half keeps its own cooldown, so a recovery is never held back behind the alert it ends.
 */
const STATE_PAIR: Partial<Record<NotificationReason, string>> = {
  'unhealthy': 'health',
  'recovered': 'health',
  'host': 'host',
  'host-recovered': 'host',
}

interface DeliveryResult {
  lastResult: string | null
  lastResultAt: number | null
}

/**
 * Fans supervision events out to the configured destinations (Telegram chats and webhooks).
 *
 * The throttle is per destination, server and reason. A paired state change the throttle swallowed
 * is sent when its window ends, if the receiver would otherwise be left reading the opposite state.
 */
export class NotificationService {
  private readonly cooldowns = new Map<string, number>()
  private readonly results = new Map<string, DeliveryResult>()
  /** The paired reason each destination last received, per server: the state it believes. */
  private readonly delivered = new Map<string, NotificationReason>()
  /** The newest paired event a cooldown swallowed, waiting for that window to end. */
  private readonly trailing = new Map<string, { event: NotificationEvent, timer: ReturnType<typeof setTimeout> }>()

  constructor(
    private readonly secrets: SecretsStore,
    private readonly getConfig: () => NotificationsConfig,
    /** Whether the text names the workspace: only when the panel has more than one. */
    private readonly showWorkspace: () => boolean = () => false,
  ) {}

  /** Cancels the held trailing sends, so a removed workspace sends nothing later. */
  dispose(): void {
    for (const held of this.trailing.values()) clearTimeout(held.timer)
    this.trailing.clear()
  }

  defaults(): NotificationDefaults {
    return { ...this.getConfig().defaults }
  }

  /** Every destination with the policy it will actually use (inherited toggles, not the stale ones on disk). */
  destinations(): DestinationStatusView[] {
    return this.getConfig().destinations.map((target) => {
      const result = this.results.get(target.id) ?? { lastResult: null, lastResultAt: null }
      const common = {
        id: target.id,
        kind: target.kind,
        enabled: target.enabled,
        useOwnSettings: target.useOwnSettings,
        ...this.effectivePolicy(target),
        lastResult: result.lastResult,
        lastResultAt: result.lastResultAt,
      }
      if (target.kind === 'telegram') {
        return {
          ...common,
          chatId: target.chatId,
          tokenSet: this.secrets.telegramTokenSet(target.id),
          url: null,
          method: null,
          format: null,
          headers: null,
        }
      }
      return {
        ...common,
        chatId: null,
        tokenSet: false,
        url: target.url,
        method: target.method,
        format: target.format,
        headers: target.headers,
      }
    })
  }

  effectivePolicy(target: NotificationTarget): NotificationPolicy {
    if (target.useOwnSettings) {
      return {
        onCrash: target.onCrash,
        onUnhealthy: target.onUnhealthy,
        onForcedRestart: target.onForcedRestart,
        onRecovered: target.onRecovered,
        onHost: target.onHost,
        onDdns: target.onDdns,
        onBackup: target.onBackup,
        onCertificate: target.onCertificate,
        cooldownMs: target.cooldownMs,
      }
    }
    // No field merges: a half-inherited policy is one nobody can reason about.
    return { ...this.getConfig().defaults }
  }

  /** The destinations that would deliver this event right now. */
  targetsFor(event: NotificationEvent, now = Date.now()): NotificationTarget[] {
    return this.wanting(event).filter(target => !this.throttled(target, event, now))
  }

  private wanting(event: NotificationEvent): NotificationTarget[] {
    return this.getConfig().destinations.filter(target => target.enabled && COVERS[event.reason](this.effectivePolicy(target)))
  }

  private throttled(target: NotificationTarget, event: NotificationEvent, now: number): boolean {
    const until = this.cooldowns.get(this.cooldownKey(target, event)) ?? 0
    return this.effectivePolicy(target).cooldownMs > 0 && until > now
  }

  shouldNotify(event: NotificationEvent, now = Date.now()): boolean {
    return this.targetsFor(event, now).length > 0
  }

  markSent(event: NotificationEvent, now = Date.now()): void {
    for (const target of this.targetsFor(event, now))
      this.armCooldown(target, event, now)
  }

  /** Returns the deadline it set, so a failed send can undo it. */
  private armCooldown(target: NotificationTarget, event: NotificationEvent, now = Date.now()): number {
    const until = now + this.effectivePolicy(target).cooldownMs
    this.cooldowns.set(this.cooldownKey(target, event), until)
    return until
  }

  /**
   * Gives back the window a **failed** send took (armed before sending, so two in-flight events cannot
   * both go out). Only this send's deadline: a concurrent dispatch may have armed a later one.
   */
  private releaseCooldown(target: NotificationTarget, event: NotificationEvent, armed: number): void {
    const key = this.cooldownKey(target, event)
    if (this.cooldowns.get(key) === armed)
      this.cooldowns.delete(key)
  }

  /** Fire-and-forget by design: supervision must never wait on a chat or webhook API. */
  notify(event: NotificationEvent): void {
    void this.dispatch(event).catch((error: unknown) => {
      logger.warn(`notification failed: ${errorMessage(error)}`)
    })
  }

  async dispatch(event: NotificationEvent): Promise<boolean> {
    const now = Date.now()
    if (STATE_PAIR[event.reason] !== undefined) {
      for (const target of this.wanting(event)) {
        if (this.throttled(target, event, now))
          this.holdLatest(target, event, now)
        else
          this.dropTrailing(this.stateKey(target, event))
      }
    }
    // `targetsFor` owns the toggles and the cooldown, so the policy lives once.
    return this.sendTo(this.targetsFor(event, now), event)
  }

  /**
   * Sends a panel alert that `StandingAlerts` already limits to one per change of state, so the cooldown
   * does not apply, and says whether anyone got it.
   */
  async announce(event: NotificationEvent): Promise<AnnounceOutcome> {
    const targets = this.wanting(event)
    if (targets.length === 0)
      return 'unwanted'
    return await this.sendTo(targets, event) ? 'sent' : 'failed'
  }

  /** Keeps the newest swallowed state change, to send when the window ends: only the final state matters. */
  private holdLatest(target: NotificationTarget, event: NotificationEvent, now: number): void {
    const key = this.stateKey(target, event)
    this.dropTrailing(key)
    const until = this.cooldowns.get(this.cooldownKey(target, event)) ?? now
    const timer = setTimeout(() => {
      this.trailing.delete(key)
      // The receiver already reads this state (the flap ended where it began): nothing to correct.
      if (this.delivered.get(key) === event.reason)
        return
      const current = this.wanting(event).find(entry => entry.id === target.id)
      if (current === undefined)
        return
      if (this.throttled(current, event, Date.now())) {
        this.holdLatest(current, event, Date.now())
        return
      }
      void this.sendTo([current], event).catch((error: unknown) => {
        logger.warn(`notification failed: ${errorMessage(error)}`)
      })
    }, Math.max(0, until - now))
    timer.unref?.()
    this.trailing.set(key, { event, timer })
  }

  private dropTrailing(key: string): void {
    const held = this.trailing.get(key)
    if (held !== undefined) {
      clearTimeout(held.timer)
      this.trailing.delete(key)
    }
  }

  private async sendTo(targets: NotificationTarget[], event: NotificationEvent): Promise<boolean> {
    if (targets.length === 0)
      return false
    const armed = new Map(targets.map(target => [target.id, this.armCooldown(target, event)]))

    const title = TITLE[event.reason]
    const name = event.workspaceId !== undefined && this.showWorkspace() ? `${event.workspaceId}/${event.serverId}` : event.serverId
    const message = `${event.label} (${name}) ${REASON_LABEL[event.reason]}\n${event.detail}`
    // One destination failing must not stop the others, so each is settled on its own.
    const results = await Promise.all(targets.map(target => this.deliver(target, title, message, event, armed.get(target.id) ?? 0)))
    return results.includes(true)
  }

  private async deliver(target: NotificationTarget, title: string, message: string, event: NotificationEvent, armed: number): Promise<boolean> {
    try {
      const result = target.kind === 'telegram'
        ? await this.sendTelegram(target, title, message)
        : await sendWebhook(target, { title, message, reason: event.reason, serverId: event.serverId, label: event.label, workspaceId: event.workspaceId })
      this.remember(target.id, result.ok ? 'sent' : result.error ?? 'send failed')
      if (!result.ok)
        this.releaseCooldown(target, event, armed)
      else if (STATE_PAIR[event.reason] !== undefined)
        this.delivered.set(this.stateKey(target, event), event.reason)
      return result.ok
    }
    catch (error) {
      this.remember(target.id, errorMessage(error))
      this.releaseCooldown(target, event, armed)
      return false
    }
  }

  async sendTest(id: string, overrides: { chatId?: string, botToken?: string } = {}): Promise<{ ok: boolean, error?: string }> {
    const target = this.getConfig().destinations.find(entry => entry.id === id)
    if (target === undefined)
      return { ok: false, error: 'no such destination' }

    const result = target.kind === 'telegram'
      ? await this.testTelegram(id, target.chatId, overrides.chatId, overrides.botToken)
      : await this.testWebhook(target, id)
    this.remember(id, result.ok ? 'test message sent' : result.error ?? 'test failed')
    return result
  }

  /** The overrides let a token and chat be tried before they are saved. */
  private async testTelegram(id: string, chatId: string, overrideChatId?: string, overrideToken?: string): Promise<{ ok: boolean, error?: string }> {
    const chat = (overrideChatId ?? chatId).trim()
    if (chat.length === 0)
      return { ok: false, error: 'no chat id configured' }
    const token = overrideToken !== undefined && overrideToken.length > 0 ? overrideToken : this.secrets.telegramToken(id)
    if (token === null)
      return { ok: false, error: 'no bot token configured for this destination' }

    return sendTelegramMessage(token, chat, formatTelegramMessage('✅ home-hosted test', ['notifications are wired up correctly']))
  }

  /** A webhook probe, for a saved destination or an unsaved draft. */
  async testWebhook(target: Pick<WebhookTarget, 'url' | 'method' | 'format' | 'headers'>, id?: string): Promise<{ ok: boolean, error?: string }> {
    const problem = targetProblem(target, { requireUrl: true })
    if (problem !== null)
      return { ok: false, error: problem }

    const result = await sendWebhook(target, {
      title: 'home-hosted test',
      message: 'notifications are wired up correctly',
      reason: 'test',
      serverId: '',
      label: '',
    })
    if (id !== undefined)
      this.remember(id, result.ok ? 'test message sent' : result.error ?? 'test failed')
    return result
  }

  async detectChats(id: string, overrides: { botToken?: string } = {}): Promise<{ ok: boolean, chats: Array<{ id: number | string, title: string }>, error?: string }> {
    const token = (overrides.botToken ?? this.secrets.telegramToken(id) ?? '').trim()
    if (token.length === 0)
      return { ok: false, chats: [], error: 'no bot token configured for this destination' }

    const result = await listTelegramChats(token)
    this.remember(id, result.ok ? `${result.chats.length} chat(s) found` : result.error ?? 'detect failed')
    return result
  }

  async verifyToken(token: string): Promise<{ ok: boolean, username?: string, error?: string }> {
    return verifyTelegramToken(token)
  }

  private cooldownKey(target: NotificationTarget, event: NotificationEvent): string {
    return `${target.id}:${event.serverId}:${event.reason}`
  }

  private stateKey(target: NotificationTarget, event: NotificationEvent): string {
    return `${target.id}:${event.serverId}:${STATE_PAIR[event.reason] ?? event.reason}`
  }

  private async sendTelegram(target: Extract<NotificationTarget, { kind: 'telegram' }>, title: string, message: string): Promise<{ ok: boolean, error?: string }> {
    if (target.chatId.length === 0)
      return { ok: false, error: 'no chat id configured' }

    const token = this.secrets.telegramToken(target.id)
    if (token === null)
      return { ok: false, error: 'no bot token configured for this destination' }

    const body = message.split('\n').filter(line => line.length > 0)
    return sendTelegramMessage(token, target.chatId, formatTelegramMessage(title, body))
  }

  private remember(id: string, message: string): void {
    this.results.set(id, { lastResult: message, lastResultAt: Date.now() })
  }
}
