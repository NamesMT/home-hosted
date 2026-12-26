/**
 * What each check is given. Everything is read and nothing written: stores load with `{ write: false }`,
 * and a read that fails costs only the check that needed it.
 */
import type { ConfigFile } from '#src/cli/doctor/config'
import type { Check, Finding } from '#src/cli/doctor/finding'
import type { PanelFacts } from '#src/cli/doctor/panel'
import type { WorkspaceServers } from '#src/cli/doctor/servers'
import type { ServicePlatform } from '#src/cli/service'
import type { ControlConfig, DdnsStatus, ServerConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { asyncRunner } from '#src/cli/boot-entries'
import { accessFindings } from '#src/cli/doctor/access'
import { backupFindings } from '#src/cli/doctor/backups'
import { bootFindings, boundedRunner, parentFindings, readBootEntries } from '#src/cli/doctor/boot'
import { configFileFindings, jobFileFindings, unknownIdFindings } from '#src/cli/doctor/config'
import { ddnsFindings } from '#src/cli/doctor/ddns'
import { diskFindings } from '#src/cli/doctor/disk'
import { passed, problem, safeText, unchecked } from '#src/cli/doctor/finding'
import { panelFindings, readPanel } from '#src/cli/doctor/panel'
import { certificateFindings, dnsFindings, engineFindings, resolveHostname } from '#src/cli/doctor/proxy'
import { attentionFindings, commandFindings, dependencyFindings, portFindings, probeEntry, secretFindings } from '#src/cli/doctor/servers'
import { readStateFolder, stateFolderFindings } from '#src/cli/doctor/state-folder'
import { readParentPanel } from '#src/cli/parent-panel'
import { detectContainer, serviceDir, serviceName } from '#src/cli/service'
import { JobStore } from '#src/config/jobs'
import { sharedPorts, sharedPortWarning, unknownDependencyWarning } from '#src/config/parse'
import { SecretsStore } from '#src/config/secrets'
import { GlobalSettingsStore } from '#src/config/settings'
import { WorkspaceStore } from '#src/config/store'
import { readWorkspaceIds } from '#src/config/workspace-ids'
import { WorkspaceRegistry } from '#src/config/workspaces'
import { loadEnvFile, resolveEnvFilePath } from '#src/helpers/env-file'
import * as paths from '#src/helpers/paths'
import { resolveTemplate } from '#src/helpers/template'
import { appVersion } from '#src/helpers/version'
import { sampleDisks } from '#src/providers/host'
import { inspectNanny, readNannyState } from '#src/providers/nanny'
import { resolveCwd } from '#src/providers/process'
import { proxyEngine } from '#src/providers/proxy'
import { ArchiveStore, isAutomatic, isManual } from '#src/services/backups/archives'
import { backupEntries } from '#src/services/backups/entries'
import { OffsiteCopies } from '#src/services/backups/offsite'
import { buildBackupSources } from '#src/services/backups/sources'
import { readDdnsState } from '#src/services/ddns'
import { primeUpstreamResolutions } from '#src/services/exposure'
import { CertificateDesk } from '#src/services/proxy-certificates/certificates'
import { EngineBinary } from '#src/services/proxy-engine-binary'
import { engineStatePath, PROXY_ID } from '#src/services/proxy-engine-process'
import { unknownBackupIds } from '#src/shared/backup-scope'
import { isPublicHost } from '#src/shared/proxy-form'

interface LoadedWorkspace {
  id: string
  label: string
  store: WorkspaceStore
}

function once<T>(read: () => T): () => T {
  let held: { value: T } | undefined
  return () => (held ??= { value: read() }).value
}

/** Every check of `doctor`, in the order their findings are shown. */
export function doctorChecks(): Check[] {
  const settingsStore = once(() => {
    const store = new GlobalSettingsStore(paths.globalSettingsPath)
    store.load({ write: false })
    return store
  })
  /** For a check the file's defaults would mislead. */
  const settings = (): GlobalSettingsStore => {
    if (settingsStore().configError !== null)
      throw new Error(`${paths.globalSettingsPath} cannot be used`)
    return settingsStore()
  }
  const registry = once(() => {
    const found = new WorkspaceRegistry(paths.workspacesPath)
    found.load({ write: false })
    return found
  })
  const workspaces = once((): LoadedWorkspace[] => {
    if (registry().configError !== null)
      throw new Error(`${paths.workspacesPath} cannot be used`)
    return registry().all().map(({ id, label }) => {
      const store = new WorkspaceStore(id, paths.workspaceSettingsPath(id), paths.workspaceServersPath(id))
      store.load({ write: false })
      return { id, label, store }
    })
  })
  const usable = (): LoadedWorkspace[] => workspaces().filter(workspace => workspace.store.configError === null)
  const globalSecrets = once(() => new SecretsStore(paths.globalSecretsPath, undefined, 'global'))
  const workspaceSecrets = (id: string): SecretsStore => new SecretsStore(paths.workspaceSecretsPath(id), undefined, 'workspace')
  const panel = once(() => readPanel(paths.workspacesPath))

  /** Where relative entry paths resolve: the running panel's project, else the one named, else the last one. */
  const project = async (): Promise<{ dir: string, known: boolean }> => {
    const facts = await panel()
    const named = process.env.HHOSTED_PROJECT
    const recorded = facts.runtime?.projectDir
    const dir = facts.running ? recorded : named !== undefined && named.length > 0 ? paths.projectDir : recorded
    return { dir: dir ?? paths.projectDir, known: dir !== undefined }
  }

  const running = (facts: PanelFacts, workspace: string, id: string): boolean => {
    const status = facts.frame?.workspaces.find(entry => entry.id === workspace)?.servers.find(entry => entry.id === id)?.status
    return status === 'running' || status === 'starting'
  }

  const servers = (): WorkspaceServers[] => usable().map(({ id, store }) => {
    const secrets = workspaceSecrets(id)
    return {
      id,
      servers: store.servers,
      stored: secrets.configError !== null ? null : new Map(store.servers.map(server => [server.id, secrets.serverEnvNames(server.id)])),
    }
  })

  /** A workspace whose config cannot be used has no servers to check, which must not read as "all fine". */
  const skipped = (id: string): Finding[] => workspaces().filter(workspace => workspace.store.configError !== null).map(workspace => unchecked(id, `the servers of workspace ${workspace.id}`, { detail: 'its config cannot be used', workspace: workspace.id }))

  const configFiles = (): ConfigFile[] => {
    const global = settingsStore()
    const files: ConfigFile[] = [
      { label: 'settings.json', path: global.path, error: global.configError, warnings: global.configWarnings, pendingMigrations: global.pendingMigrations.length },
      { label: 'workspaces.json', path: paths.workspacesPath, error: registry().configError, warnings: registry().configWarnings, pendingMigrations: 0 },
    ]
    const secretsFile = (label: string, store: SecretsStore, workspace?: string): ConfigFile => ({
      label,
      path: store.path,
      ...(workspace === undefined ? {} : { workspace }),
      // Never the parser's own words: they quote the file.
      error: store.configError === null ? null : 'it cannot be read as JSON',
      warnings: [],
      pendingMigrations: 0,
    })
    files.push(secretsFile('the accounts file', globalSecrets()))
    if (registry().configError !== null)
      return files
    for (const { id, store } of workspaces()) {
      // `servers.ports` and `servers.dependencies` report these two themselves.
      const elsewhere = new Set([
        ...[...sharedPorts(store.servers)].map(([port, sharing]) => sharedPortWarning(port, sharing.map(server => server.id))),
        ...store.servers.flatMap(server => server.dependsOn.map(dependency => unknownDependencyWarning(server.id, dependency))),
      ])
      files.push({
        label: `the config of workspace ${id}`,
        path: store.brokenConfigFiles.join(', ') || store.path,
        workspace: id,
        error: store.configError,
        warnings: store.configWarnings.filter(warning => !elsewhere.has(warning)),
        pendingMigrations: store.pendingMigrations.length,
      })
      files.push(secretsFile(`the secrets of workspace ${id}`, workspaceSecrets(id), id))
    }
    return files
  }

  const secretFiles = (): string[] => {
    const keys = (dir: string): string[] => {
      try {
        return fs.readdirSync(dir).filter(name => name.endsWith('.key.pem')).map(name => path.join(dir, name))
      }
      catch {
        return []
      }
    }
    const ids = readWorkspaceIds(paths.workspacesPath) ?? [paths.DEFAULT_WORKSPACE_ID]
    return [paths.globalSecretsPath, paths.sharedCredentialPath, paths.runtimePath, paths.proxyChallengeAuthPath, paths.proxyGateSecretsPath, ...ids.map(paths.workspaceSecretsPath), ...keys(paths.tlsDir), ...keys(paths.proxyTlsDir)]
  }

  const bootCheck = async (): Promise<Finding[]> => {
    const platform = process.platform
    if (platform !== 'linux' && platform !== 'darwin' && platform !== 'win32')
      return [unchecked('boot.service', 'starting at boot', { detail: `no service manager is known on ${platform}` })]
    const facts = await panel()
    const bootOf = async (home: string): Promise<{ findings: Finding[], enabled: boolean }> => {
      const name = serviceName(home, paths.homeFingerprint)
      const context = { homedir: os.homedir(), env: process.env, hhDir: path.join(home, '.hh') }
      const entries = await readBootEntries({ platform: platform as ServicePlatform, name, home, dir: scope => serviceDir(platform, scope, context), run: boundedRunner, search: asyncRunner })
      return {
        findings: bootFindings(entries, { platform, name, container: detectContainer(), lingers: platform !== 'linux' || fs.existsSync(path.join('/var/lib/systemd/linger', os.userInfo().username)), panelRunning: facts.running }),
        enabled: entries.some(entry => entry.state === 'enabled'),
      }
    }
    const own = await bootOf(paths.dataRoot)
    const parent = own.enabled ? null : readParentPanel(facts.running ? facts.runtime!.port : settings().control.port)
    return parent === null ? own.findings : parentFindings(parent, (await bootOf(parent.home)).findings)
  }

  const backupCheck = async (): Promise<Finding[]> => {
    const config = settings().backups
    const { frame } = await panel()
    const archives = new ArchiveStore({ dataRoot: paths.hhDir, getDir: () => config.dir })
    // The panel's view knows a copy in flight, which the file still calls interrupted.
    const copies = frame?.backups?.copies ?? new OffsiteCopies({ dataRoot: paths.hhDir, getConfig: () => config.offsite }).view()
    const last = copies.last?.status === 'failed' || copies.last?.status === 'refused' ? copies.last.archive : null
    return backupFindings({
      enabled: config.enabled,
      intervalMs: config.schedule.intervalMs,
      newestAt: archives.scan().find(file => isAutomatic(file) || isManual(file))?.createdAt ?? null,
      now: Date.now(),
      scheduleFailedAt: frame?.backups === undefined ? undefined : frame.backups.scheduleError?.at ?? null,
      offsiteEnabled: config.offsite?.enabled === true,
      offsiteFailed: copies.failing?.archive ?? last,
    })
  }

  const scheduledIds = (): string[] => {
    const scope = settings().backups.schedule.scope
    if (scope === undefined)
      return []
    const entries = backupEntries(buildBackupSources({
      globalSettingsPath: paths.globalSettingsPath,
      globalSecretsPath: paths.globalSecretsPath,
      tlsDir: paths.tlsDir,
      registryPath: paths.workspacesPath,
      includePaths: settings().backups.includePaths,
      runningServers: async () => [],
      workspaces: workspaces().map(({ id, label, store }) => ({
        id,
        label,
        settingsPath: store.settingsPath,
        serversPath: store.path,
        jobsPath: paths.workspaceJobsPath(id),
        secretsPath: paths.workspaceSecretsPath(id),
        servers: store.servers,
      })),
    }), new ArchiveStore({ dataRoot: paths.hhDir, getDir: () => settings().backups.dir }))
    return unknownBackupIds(scope.ids, entries)
  }

  const accessCheck = async (): Promise<Finding[]> => {
    const { control, proxy } = settings().config
    if (globalSecrets().configError !== null)
      throw new Error('the accounts file cannot be read')
    const facts = await panel()
    // What `dialsPanel` needs before it can answer for an upstream named by hostname.
    await primeUpstreamResolutions(proxy)
    return accessFindings({
      control: facts.running ? { ...control, host: facts.runtime!.bindHost as ControlConfig['host'] } : control,
      proxy,
      panelRunning: facts.running,
      panelPorts: [...(facts.running ? [facts.runtime!.port] : []), control.port],
      accounts: globalSecrets().listAccounts(),
    })
  }

  const engineCheck = async (): Promise<Finding[]> => {
    const config = settings().proxy
    if (!config.enabled)
      return []
    const engine = proxyEngine(config.engine)
    if (engine === null)
      throw new Error(`this release has no "${config.engine}" engine`)
    const installed = new EngineBinary({ binDir: paths.proxyBinDir, engine: () => engine }).installed()
    const facts = await panel()
    const status = facts.frame?.proxy?.status
    if (status !== undefined)
      return engineFindings({ installed, panelRunning: true, status })
    const statePath = engineStatePath(paths.proxyStateDir)
    const state = readNannyState(statePath)
    return engineFindings({ installed, panelRunning: facts.running, nanny: state === null ? null : await inspectNanny(state, PROXY_ID, { statePath }) })
  }

  const certificateCheck = async (): Promise<Finding[]> => {
    const store = settings()
    if (!store.proxy.enabled)
      return []
    const desk = new CertificateDesk({
      tlsDir: paths.proxyTlsDir,
      logDir: path.join(paths.hhDir, '.logs'),
      engineDir: paths.proxyEngineDir,
      settings: store,
      config: () => store.proxy,
      onChanged: () => {},
    })
    return certificateFindings(desk.servedCertificates(), (await panel()).frame?.proxy?.routes ?? [], Date.now())
  }

  const dnsCheck = async (): Promise<Finding[]> => {
    const config = settings().proxy
    if (!config.enabled)
      return []
    const hosts = [...new Set(config.routes.filter(route => route.enabled && isPublicHost(route.host)).map(route => route.host.toLowerCase()))]
    const answers = await Promise.all(hosts.map(async host => ({ host, answer: await resolveHostname(host) })))
    const { frame } = await panel()
    const detected = (frame?.workspaces ?? []).flatMap((workspace) => {
      const ddns = (workspace as { ddns?: DdnsStatus }).ddns
      return ddns === undefined ? [] : [ddns.ipv4, ddns.ipv6, ...ddns.records.map(record => record.ip)]
    })
    // With no panel, the address each provider last confirmed.
    const confirmed = frame === null ? usable().flatMap(({ id, store }) => store.ddns.enabled ? Object.values(readDdnsState(paths.workspaceDdnsStatePath(id)).records).map(record => record.ip) : []) : []
    const machine = Object.values(os.networkInterfaces()).flatMap(list => list ?? []).map(entry => entry.address)
    return dnsFindings(answers, machine, [...detected, ...confirmed].filter((ip): ip is string => ip !== null))
  }

  const ddnsCheck = async (): Promise<Finding[]> => {
    const { frame } = await panel()
    return ddnsFindings(usable().filter(({ store }) => store.ddns.enabled).map(({ id }) => {
      const status = (frame?.workspaces.find(entry => entry.id === id) as { ddns?: DdnsStatus } | undefined)?.ddns
      return { id, ...(status === undefined ? {} : { status }) }
    }))
  }

  /** `null`: the entry has an env file, and where it is depends on a project nothing names. */
  const envNames = ({ dir, known }: { dir: string, known: boolean }) => (_workspace: string, server: ServerConfig): string[] | null => {
    if (!known && server.envFile.length > 0 && !path.isAbsolute(server.envFile) && !path.isAbsolute(server.cwd))
      return null
    const cwd = resolveCwd(server.cwd, dir)
    const file = server.envFile.length > 0 ? loadEnvFile(resolveEnvFilePath(server.envFile, cwd)).env : {}
    return [...Object.keys(server.env), ...Object.keys(file)]
  }

  return [
    { id: 'state.folder', title: 'the state folder', run: () => stateFolderFindings(readStateFolder(paths.hhDir, secretFiles())) },
    { id: 'config.files', title: 'the config files', run: () => configFileFindings(configFiles()) },
    {
      id: 'config.running',
      title: 'what the running panel makes of the config',
      // A refused edit is only in the panel's memory: the file reads cleanly here.
      run: async () => {
        const { frame } = await panel()
        if (frame === null)
          return []
        const found: Finding[] = []
        if (frame.settingsError !== null && settingsStore().configError === null)
          found.push(problem('config.running', 'the running panel has not applied settings.json', { detail: safeText(frame.settingsError), fix: `fix ${paths.globalSettingsPath}` }))
        for (const workspace of frame.workspaces) {
          const own = workspaces().find(entry => entry.id === workspace.id)
          if (typeof workspace.configError === 'string' && workspace.configError.length > 0 && own?.store.configError === null)
            found.push(problem('config.running', `the running panel has not applied the config of workspace ${workspace.id}`, { detail: safeText(workspace.configError), fix: `fix ${own.store.path}`, workspace: workspace.id }))
        }
        return found.length > 0 ? found : [passed('config.running', 'the running panel applied the config')]
      },
    },
    {
      id: 'config.jobs',
      title: 'the jobs files',
      run: () => jobFileFindings(workspaces().map(({ id }) => ({ id, path: paths.workspaceJobsPath(id), jobs: new JobStore(paths.workspaceJobsPath(id)).read() }))),
    },
    { id: 'config.ids', title: 'names the config refers to', run: () => unknownIdFindings(usable().map(({ id, store }) => ({ id, ddns: store.ddns })), scheduledIds()) },
    { id: 'panel.running', title: 'the panel', run: async () => panelFindings(await panel(), appVersion()) },
    { id: 'boot.service', title: 'starting at boot', run: bootCheck },
    {
      id: 'servers.command',
      title: 'server commands and directories',
      run: async () => {
        const { dir, known } = await project()
        const facts = await panel()
        const probes = usable().flatMap(({ id, store }) => store.servers.filter(server => server.enabled)
          .map(server => probeEntry(id, server, { projectDir: dir, projectKnown: known, running: running(facts, id, server.id) })))
        const left = skipped('servers.command')
        // "No enabled servers" would be wrong while a workspace could not be read.
        return probes.length === 0 && left.length > 0 ? left : [...commandFindings(probes), ...left]
      },
    },
    { id: 'servers.ports', title: 'server ports', run: () => portFindings(servers()) },
    { id: 'servers.dependencies', title: 'server dependencies', run: () => dependencyFindings(servers()) },
    { id: 'servers.secrets', title: 'server secrets', run: async () => secretFindings(servers(), envNames(await project())) },
    {
      id: 'servers.attention',
      title: 'which servers need attention',
      run: async () => {
        const { frame } = await panel()
        if (frame !== null)
          return attentionFindings(frame.workspaces)
        if (!usable().some(({ store }) => store.servers.some(server => server.enabled)))
          return []
        return [unchecked('servers.attention', 'which servers need attention', { detail: 'only an answering panel knows how they are' })]
      },
    },
    {
      id: 'disk.space',
      title: 'disk space',
      run: async () => {
        const config = settings().host
        const { dir } = await project()
        const resolve = (target: string): string => paths.resolveUserPath(resolveTemplate(target, { projectDir: dir, dataRoot: paths.dataRoot, home: os.homedir() }), dir)
        return diskFindings(config, config.diskUsedPercent > 0 ? await sampleDisks(config.diskPaths, resolve, 3000) : [])
      },
    },
    { id: 'backups.state', title: 'backups', run: backupCheck },
    { id: 'access.listener', title: 'who can reach the panel', run: accessCheck },
    { id: 'proxy.engine', title: 'the reverse proxy engine', run: engineCheck },
    { id: 'proxy.certificates', title: 'reverse proxy certificates', run: certificateCheck },
    { id: 'proxy.dns', title: 'reverse proxy hostnames', run: dnsCheck },
    { id: 'ddns.records', title: 'dynamic DNS', run: ddnsCheck },
  ]
}
