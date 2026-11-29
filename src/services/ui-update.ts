import type { UiSourceContext } from '#src/providers/ui-release'
import type { UiInstallResult, UiService } from '#src/services/ui'
import fs from 'node:fs'
import process from 'node:process'
import { logger } from '#src/helpers/logger'
import { appVersion } from '#src/helpers/version'
import {
  assetDownloadUrl,
  DEFAULT_REPO,
  downloadHeaders,
  downloadToTemp,
  fetchRelease,
  isOwnRepo,
  isUiAsset,
  matchAsset,
  parseRepoSlug,
  verifyAssetDigest,
} from '#src/providers/ui-release'
import { errorMessage } from '#src/shared/error-message'

/**
 * Keeps an *official* UI on the panel's own release tag; someone else's UI is left alone. Installs by
 * tag only, and every failure is a log line: a UI problem must never stop the panel serving.
 */

export type UiSyncResult = { kind: 'not-custom' }
  | { kind: 'foreign' }
  | { kind: 'no-identity' }
  | { kind: 'current', tag: string }
  | { kind: 'updated', tag: string }
  | { kind: 'failed', error: string }

/** Only an official UI that declares its repo; anything else is left for `home-hosted ui-update`. */
export function officialTagFor(
  meta: { repo?: string, tag?: string } | null,
  runningVersion: string,
): { tag: string, repo: string } | null {
  if (meta === null || typeof meta.repo !== 'string')
    return null
  const repo = parseRepoSlug(meta.repo)
  if (repo === null || !isOwnRepo(repo))
    return null
  return { tag: `v${runningVersion}`, repo: `${repo.owner}/${repo.name}` }
}

export interface ReleaseAssetInstall {
  url: string
  /** The install's name when the archive carries no `ui.json`. */
  fallbackName: string
  /** The release the asset came from, recorded instead of the one inside the archive. */
  tag?: string
  /** The asset's `digest` from the release metadata, verified when present. */
  digest?: string | null
  context: UiSourceContext
  unlessChanged?: () => string | null
}

/** The one download-and-install path `ui-switch`, `ui-update` and the startup sync share. */
export async function installReleaseAsset(ui: UiService, install: ReleaseAssetInstall): Promise<UiInstallResult> {
  const download = await downloadToTemp(install.url, downloadHeaders(install.url, install.context), install.context)
  try {
    await verifyAssetDigest(download.file, install.digest)
    return await ui.install(download.file, install.fallbackName, install.tag, { unlessChanged: install.unlessChanged })
  }
  finally {
    fs.rmSync(download.dir, { recursive: true, force: true })
  }
}

export async function syncOfficialUi(ui: UiService, runningVersion = appVersion()): Promise<UiSyncResult> {
  if (!ui.custom)
    return { kind: 'not-custom' }

  const meta = ui.readMeta()
  if (meta === null)
    return { kind: 'no-identity' }

  const repo = meta.repo === undefined ? null : parseRepoSlug(meta.repo)
  if (repo === null)
    return { kind: 'no-identity' }
  if (!isOwnRepo(repo))
    return { kind: 'foreign' }

  const target = `v${runningVersion}`
  if (meta.tag === target)
    return { kind: 'current', tag: target }

  const context: UiSourceContext = {
    io: { write: () => {}, style: { bold: (t: string) => t, dim: (t: string) => t, green: (t: string) => t } },
    version: runningVersion,
    // Without a token, a shared or CI address hits GitHub's 60/hour unauthenticated limit.
    token: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? null,
    quiet: true,
  }

  try {
    const release = await fetchRelease(repo, target, context)
    const names = release.assets.map(asset => asset.name ?? '').filter(isUiAsset)

    const failure = (error: string): UiSyncResult => ({ kind: 'failed', error })

    if (names.length === 0)
      return failure(`no UI asset in ${DEFAULT_REPO}@${release.tag}`)

    // The asset this UI came from, or the only one on offer when it never said.
    const wanted = meta.asset ?? ''
    const matched = wanted.length > 0 ? matchAsset(names, wanted) : { ok: true as const, name: names[0]! }
    if (!matched.ok)
      return failure(matched.error)

    const asset = release.assets.find(entry => entry.name === matched.name)
    if (asset === undefined)
      return failure(`no asset named ${matched.name} in ${release.tag}`)

    // A UI a person installs while this downloads wins: the swap is refused if the meta changed.
    const decidedOn = JSON.stringify(meta)
    const result = await installReleaseAsset(ui, {
      url: assetDownloadUrl(asset),
      fallbackName: matched.name.replace(/\.zip$/i, ''),
      // The tag is the release we just fetched, never what the archive claims.
      tag: release.tag,
      digest: asset.digest,
      context,
      unlessChanged: () => JSON.stringify(ui.readMeta()) === decidedOn ? null : 'the installed UI changed while the update downloaded — it was kept',
    })
    if (!result.ok)
      return failure(result.error)

    return { kind: 'updated', tag: release.tag }
  }
  catch (error) {
    return { kind: 'failed', error: errorMessage(error) }
  }
}

/** The startup hook: never awaited, never throws; the next request picks up the new UI. */
export function autoUpdateOfficialUi(ui: UiService, runningVersion = appVersion()): void {
  if (!ui.custom)
    return

  const meta = ui.readMeta()
  const plan = officialTagFor(meta, runningVersion)
  if (plan === null || meta?.tag === plan.tag)
    return

  logger.info(`ui:      ${meta?.name ?? 'custom UI'} ${meta?.version ?? ''} came from ${meta?.tag ?? 'an unknown release'}; this panel is ${plan.tag} — updating`)

  void syncOfficialUi(ui, runningVersion).then((result) => {
    if (result.kind === 'updated')
      logger.info(`ui:      updated to ${result.tag} — refresh the browser`)
    else if (result.kind === 'failed')
      logger.warn(`ui:      could not update to ${plan.tag}: ${result.error}`)
  }).catch((error: unknown) => {
    logger.warn(`ui:      could not update: ${errorMessage(error)}`)
  })
}
