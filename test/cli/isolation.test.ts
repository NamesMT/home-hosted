import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * A test calling a CLI command in-process must point `HHOSTED_HOME` at a temp dir first,
 * or it drives the developer's live panel.
 */
const root = fileURLToPath(new URL('../..', import.meta.url))

/** Symbols a test may take from these host-acting modules without isolating the state dir: they read only their argument. */
const PURE_SYMBOLS: Record<string, Set<string>> = {
  'down': new Set(['persistentLabel', 'exitCodeForStops']),
  'restart': new Set(),
  'up': new Set(['buildDaemonArgv', 'toUpFlags', 'alreadyRunningConflict']),
  'server': new Set(),
  'status': new Set(['serverLines', 'problemLines', 'statusServer']),
  // `readPanelState` asks the runtime it is handed; the rest read only their arguments.
  'panel-state': new Set(['readPanelState', 'isServerList', 'panelProblems', 'reasonOf', 'oneLine', 'serverNeedsAttention', 'isUnhealthy', 'StateServer', 'StateWorkspace', 'stateFrom', 'STATE_PATH']),
  'edit-preview': new Set(['previewValues']),
  'incident-resources': new Set(['resourceLines']),
  'logs': new Set(),
  'backup': new Set(),
  'backup-offsite': new Set(['copyLine']),
  'backup-test': new Set(),
  'migrate': new Set(),
  'init': new Set(),
  'nanny': new Set(),
  'setup-temp': new Set(['flagProblem', 'sourceFromFlags', 'clearTemperatureSource', 'setupTempArgs']),
  // `skills` takes the home directory and the skill to write as arguments (`runSkills(flags, context)`,
  // `refreshSkillsOnUp(context)`), so neither reads `os.homedir()` itself; `skillsCommand` does.
  'skills': new Set(['runSkills', 'parseSkillsFlags', 'refreshSkillsOnUp', 'SkillsFlags', 'SkillsAction', 'SkillsContext', 'ParsedSkillsFlags']),
  // `runBridge` takes its streams and its panel as arguments, and the config renderers take the launch;
  // `mcpCommand` reads run.json.
  'patch-args': new Set(['buildPatch', 'parseValue', 'repeatedFlag', 'validatePatch', 'hasPatchFlags', 'flattenFields']),
  'mcp': new Set(['runBridge', 'mcpLaunch', 'mcpScopes', 'BridgeDeps', 'mcpArgs', 'mcpClient', 'mcpClientConfig', 'MCP_CLIENTS', 'McpClient']),
  'add': new Set(['buildServerEntry', 'commandAfterDashes', 'declarationAfterDashes', 'secretEnvFlags']),
  'ls': new Set(['lsLines', 'rowFromView', 'otherWorkspacesLine', 'portLine']),
  'usage': new Set(['usageLines', 'historyLines', 'sparkline', 'sinceWindow']),
  'server-ref': new Set(['readRef', 'plainId']),
  'entry-ref': new Set(['parseEntryRef', 'workspaceFlag', 'EntryRef']),
  'snooze': new Set(['snoozeMinutes']),
  'doctor/panel': new Set(['panelFindings', 'PanelFacts']),
  'log-filter': new Set(['parseLogFilter', 'parseSearch', 'parseSince']),
  'service': new Set(['systemdUnit', 'launchdPlist', 'scheduledTaskXml', 'renderService', 'serviceDir', 'serviceEntry', 'managerCommands', 'serviceArgv', 'launchdLabel', 'runService', 'ServicePlatform', 'ServiceRunner', 'ServiceSpec', 'servicePath', 'serviceUser', 'isServiceOurs', 'markerLine', 'validateServiceSpec', 'SERVICE_MARKER', 'detectContainer', 'windowsArg', 'CONTAINER_RESTART_HINT', 'startupCmd', 'startupCommandLine', 'startupFolderDir']),
}

/**
 * `import-plan` is the pure half of `import`: no `#src` value import, only an erased `import type`.
 * Each `doctor/*` judges the facts it is handed; `doctor/gather` reads the home, so it is not here.
 */
const ALWAYS_PURE = new Set(['io', 'nearest', 'args', 'backup-offline', 'boot-entries', 'import-plan', 'account', 'deploy-limit', 'update-notice', 'values', ...['access', 'backups', 'boot', 'config', 'ddns', 'disk', 'finding', 'print', 'proxy', 'servers', 'state-folder'].map(name => `doctor/${name}`)])

function cliImports(text: string): Array<{ specifier: string, symbols: string[] }> {
  const found: Array<{ specifier: string, symbols: string[] }> = []
  const named = /import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+'#src\/cli\/([^']+)'/g
  for (const match of text.matchAll(named)) {
    const symbols = match[1]!.split(',').map(part => part.trim().split(/\s+as\s+/)[0]!.trim()).filter(Boolean)
    found.push({ specifier: `#src/cli/${match[2]}`, symbols })
  }
  const dynamic = /const\s+\{([^}]+)\}\s*=\s*await\s+import\('(#src\/cli\/[^']+)'\)/g
  for (const match of text.matchAll(dynamic)) {
    const symbols = match[1]!.split(',').map(part => part.trim().split(':')[0]!.trim()).filter(Boolean)
    found.push({ specifier: match[2]!, symbols })
  }
  return found
}

function testFiles(): string[] {
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory())
        walk(full)
      else if (entry.name.endsWith('.test.ts'))
        found.push(full)
    }
  }
  walk(path.join(root, 'test'))
  return found
}

describe('the pure-symbol table covers the files that exist', () => {
  /** Every `src/cli/*.ts` module, as the table and `ALWAYS_PURE` name them. */
  function cliModules(): string[] {
    return fs.readdirSync(path.join(root, 'src', 'cli'))
      .filter(name => name.endsWith('.ts'))
      .map(name => name.slice(0, -3))
  }

  it('names no module that has been renamed or removed', () => {
    const listed = [...Object.keys(PURE_SYMBOLS), ...ALWAYS_PURE]
    const missing = listed.filter(module => !fs.existsSync(path.join(root, 'src', 'cli', `${module}.ts`)))
    // A stale entry is not a hole in the guard (an unknown module is treated as state-touching), but it
    // is a signal that nobody re-read this table while the CLI was being split up.
    expect(missing, 'a listed module that no longer exists').toEqual([])
  })

  it('accounts for every module, so a new one is classified rather than silently defaulting', () => {
    const classified = new Set([...Object.keys(PURE_SYMBOLS), ...ALWAYS_PURE])
    const unclassified = cliModules().filter(module => !classified.has(module))
    /**
     * Each of these is deliberately unclassified: it either acts on state through `#src/helpers/paths`
     * or was never given a pure half. The guard treats them as state-touching, which is the safe default.
     * Listing them here means a *newly added* module fails this test until someone decides.
     */
    const known = new Set([
      'account',
      'account-shared',
      'args',
      'audit',
      'backup-offline',
      'bulk',
      'ddns',
      'deploy-hook',
      'discover',
      'doctor',
      'history',
      'host',
      'import',
      'import-plan',
      'import-write',
      'inspect',
      'io',
      'job',
      'job-config',
      'nearest',
      'notify',
      'offline-store',
      'panel-api',
      'parent-panel',
      'proxy',
      'run-deploy',
      'secret',
      'server-config',
      'settings',
      'survivors',
      'ui-revert',
      'ui-switch',
      'ui-update',
      'workspace',
    ])
    expect(unclassified.filter(module => !known.has(module)), 'a new CLI module needs a decision here').toEqual([])
    expect([...known].filter(module => !cliModules().includes(module)), 'and this list must not go stale').toEqual([])
  })
})

describe('a CLI command is only called in-process against an isolated home', () => {
  it('requires HHOSTED_HOME in any test that imports a state-touching command symbol', () => {
    const offenders: string[] = []

    for (const file of testFiles()) {
      const text = fs.readFileSync(file, 'utf8')
      const touching = cliImports(text)
        .filter((entry) => {
          const module = entry.specifier.replace('#src/cli/', '')
          if (ALWAYS_PURE.has(module))
            return false
          const pure = PURE_SYMBOLS[module]
          // An unknown command module is treated as state-touching: a new one defaults to safe.
          if (pure === undefined)
            return true
          return entry.symbols.some(symbol => !pure.has(symbol))
        })

      if (touching.length === 0)
        continue
      if (/process\.env\.HHOSTED_HOME\s*=/.test(text))
        continue
      offenders.push(`${path.relative(root, file)} imports ${touching.map(entry => `${entry.specifier} { ${entry.symbols.join(', ')} }`).join(', ')}`)
    }

    expect(offenders, 'set process.env.HHOSTED_HOME to a temp dir before importing, then vi.resetModules()').toEqual([])
  })
})

/**
 * `paths.ts` resolves `dataRoot` at import, so a static state import in `src/cli.ts` ignores `--home`.
 * A source check, because at runtime the wrong directory silently answers.
 */
describe('src/cli.ts stays path-free', () => {
  it('imports only path-free modules statically', () => {
    const source = fs.readFileSync(path.join(root, 'src/cli.ts'), 'utf8')
    const staticImports = [...source.matchAll(/^import\s[^\n]*from\s+'([^']+)'/gm)].map(match => match[1]!)
    const forbidden = staticImports.filter(specifier =>
      specifier === '#src/helpers/paths'
      || specifier.startsWith('#src/config/')
      || specifier.startsWith('#src/services/')
      || specifier.startsWith('#src/providers/')
      || specifier.startsWith('#src/api/'))
    expect(forbidden, 'a static state import makes --home apply too late').toEqual([])
  })
})
