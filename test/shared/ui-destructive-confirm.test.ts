import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../helpers/strip-comments'
import { uiNames } from '../support/uis'

const root = fileURLToPath(new URL('../..', import.meta.url))

/** Reads the armed-button shape from every `.vue`: a mount sees only the component someone thought to mount. */
function vueFiles(): string[] {
  const out: string[] = []
  for (const ui of uiNames()) {
    const dir = path.join(root, 'uis', ui, 'src')
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.vue'))
        out.push(path.join(entry.parentPath, entry.name))
    }
  }
  return out.sort()
}

const rel = (file: string): string => path.relative(root, file).replaceAll('\\', '/')

/** A button whose visible label is picked by a confirmation flag: the armed-button shape. */
function armedLabels(source: string): string[] {
  const template = templateRegion(source)
  const found: string[] = []
  for (const button of template.matchAll(/<(?:button|AppButton)\b([^>]*)>([\s\S]{0,400}?)<\/(?:button|AppButton)>/g)) {
    for (const slot of (button[2] ?? '').matchAll(/\{\{([\s\S]*?)\}\}/g)) {
      // A bare `confirmLabel` is the separate button inside the popover, the pattern the rule asks for.
      if (/\bconfirming\w*\s*\?/.test(slot[1] ?? '') || /\bconfirm\w*\s*\?\s*t\(/.test(slot[1] ?? ''))
        found.push(`{{ ${(slot[1] ?? '').trim().replace(/\s+/g, ' ')} }}`)
    }
  }
  return found
}

/** Vue treats a function declaration and both arrow forms as the same click handler. */
function functions(script: string): Array<{ name: string, body: string }> {
  const found: Array<{ name: string, body: string }> = []
  const heads = [
    /(?:async\s+)?function\s+(\w+)\s*\([^)]*\)[^{]*\{/g,
    /(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?(?:function\s*)?\([^)]*\)\s*(?::[^{}=]+)?=>\s*\{/g,
    /(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?(?:function\s*)?\w+\s*=>\s*\{/g,
  ]
  const seen = new Set<number>()
  for (const head of heads) {
    for (const match of script.matchAll(head)) {
      if (seen.has(match.index!))
        continue
      seen.add(match.index!)
      const start = match.index! + match[0].length
      let depth = 1
      let index = start
      for (; index < script.length && depth > 0; index++) {
        if (script[index] === '{')
          depth++
        else if (script[index] === '}')
          depth--
      }
      found.push({ name: match[1]!, body: script.slice(start, index) })
    }
  }
  return found
}

function armingActions(source: string): string[] {
  const script = source.slice(0, source.indexOf('</script>'))
  // Any ref whose name carries the word, with or without a type argument: a fixed spelling list breaks on a rename.
  const flags = [...script.matchAll(/const\s+(\w*(?:confirm|arm)\w*)\s*=\s*(?:shallowRef|ref)\s*(?:<[^>]*>)?\(/gi)]
    .map(match => match[1]!)
  if (flags.length === 0)
    return []
  const found: string[] = []
  for (const { name, body } of functions(script)) {
    const raised = flags.filter(flag => new RegExp(`\\b${flag}(?:\\.value)?\\s*=\\s*true`).test(body))
    if (raised.length === 0)
      continue
    // Only a handler that acts after raising the flag is a finding; an emit hands the action to a parent.
    const acted = /(?:await\s+)?(?:api|control|workspace|props)\??\.\w+\(/.test(body)
      || /\b(?:revertUi|uploadUi|remove|delete|destroy|clear|forget)\w*\s*\(/.test(body)
      || /\bemit\s*\(\s*['"](?:remove|delete|destroy|clear|forget|revert)\w*['"]/.test(body)
    if (acted)
      found.push(`${name} raises ${raised.join(', ')} and then acts`)
  }
  return found
}

/** Name-agnostic: `if (!flag.value) { flag.value = true; return }` followed by the action, however the ref is spelled. */
function armedFirstPress(source: string): string[] {
  const script = source.slice(0, source.indexOf('</script>'))
  const acted = /(?:await\s+)?(?:api|control|workspace|props)\??\.\w+\(/
  const found: string[] = []
  for (const { name, body } of functions(script)) {
    for (const branch of body.matchAll(/if\s*\(\s*!\s*(\w+)(?:\.value)?\s*\)\s*\{([\s\S]*?)\breturn\b/g)) {
      const flag = branch[1]!
      if (!new RegExp(`\\b${flag}(?:\\.value)?\\s*=\\s*true\\b`).test(branch[2]!))
        continue
      const after = body.slice(branch.index! + branch[0].length)
      // The action has to be in the *second* press: a branch that acts before returning is a
      // guarded no-op, not an armed button.
      if (acted.test(branch[2]!))
        continue
      if (acted.test(after))
        found.push(`${name}: the first press raises \`${flag}\` and returns, the second acts`)
    }
  }
  return found
}

describe('a destructive action confirms in a popover, not by arming its own button', () => {
  it('finds the components to check, so a broken glob cannot pass for free', () => {
    expect(vueFiles().length).toBeGreaterThan(60)
  })

  it('never renames a button into its own confirmation', () => {
    const offenders = vueFiles()
      .flatMap(file => armedLabels(fs.readFileSync(file, 'utf8')).map(found => `${rel(file)}: ${found}`))
    expect(offenders, 'an armed button puts the destructive action under the second click of a double click').toEqual([])
  })

  it('never raises an arming flag and performs the action in the same click', () => {
    const offenders = vueFiles()
      .flatMap(file => armingActions(fs.readFileSync(file, 'utf8')).map(found => `${rel(file)}: ${found}`))
    expect(offenders, 'the second press is a different target — the popover — or it is a double click away').toEqual([])
  })

  it('never arms on the first press and acts on the second, under any flag name', () => {
    const offenders = vueFiles()
      .flatMap(file => armedFirstPress(fs.readFileSync(file, 'utf8')).map(found => `${rel(file)}: ${found}`))
    expect(offenders, 'an armed button needs no `confirm` in its name to fire on a double click').toEqual([])
  })

  it('sees every spelling of an arming handler, so a green run means something', () => {
    const shapes: Record<string, string> = {
      'a function declaration': 'function askRemove(): void {\n  confirming.value = true\n  void api.deleteWorkspace(id)\n}',
      'an arrow const': 'const askRemove = (): void => {\n  confirming.value = true\n  void api.deleteWorkspace(id)\n}',
      'an async arrow with a bare parameter': 'const askRemove = async (workspace) => {\n  confirming.value = true\n  await api.deleteWorkspace(workspace.id)\n}',
      'a handler that hands the action to its parent': 'const askRemove = (): void => {\n  confirming.value = true\n  emit(\'remove\', selected)\n}',
      'a typed ref': 'const confirming = ref<boolean>(false)\nfunction askRemove(): void {\n  confirming.value = true\n  void api.deleteWorkspace(id)\n}',
    }
    const missed = Object.entries(shapes)
      .filter(([, source]) => armingActions(`<script setup lang="ts">\nconst confirming = ref(false)\nconst workspaceId = ref('x')\n${source}\n</script>`).length === 0)
      .map(([shape]) => shape)
    expect(missed, 'a handler shape the scan cannot see is the next armed button').toEqual([])

    const popover = '<script setup lang="ts">\nconst open = ref(false)\nfunction confirm(): void {\n  open.value = false\n  emit(\'confirm\')\n}\n</script>'
    expect(armingActions(popover)).toEqual([])
  })

  it('sees the armed branch even when the flag is not called `confirm…`', () => {
    const armed = [
      'const asking = ref(false)',
      'async function revert(): Promise<void> {',
      '  if (!asking.value) {',
      '    asking.value = true',
      '    setTimeout(() => { asking.value = false }, 5000)',
      '    return',
      '  }',
      '  asking.value = false',
      '  busy.value = true',
      '  try { await api.revertUi() } finally { busy.value = false }',
      '}',
    ].join('\n')
    expect(armedFirstPress(`<script setup lang="ts">\n${armed}\n</script>`)).toHaveLength(1)

    // A handler that guards itself with a flag but never arms a *second* press is not this defect:
    // `if (!canSubmit) { notice = '…'; return }` is a refusal, and it must stay clear.
    const refusal = [
      'function submit(): void {',
      '  if (!canSubmit.value) {',
      '    error.value = true',
      '    return',
      '  }',
      '  void api.save()',
      '}',
    ].join('\n')
    expect(armedFirstPress(`<script setup lang="ts">\n${refusal}\n</script>`)).toEqual([])
  })

  it('fails the armed branch planted back into the component that was fixed', () => {
    const file = path.join(root, 'uis', 'stock', 'src', 'components', 'settings', 'InterfaceSection.vue')
    const source = fs.readFileSync(file, 'utf8')
    expect(source, 'the fix is still in place: the revert delegates to ConfirmButton').toContain('ConfirmButton')
    // The pre-fix handler, put back where it was, with the flag renamed and the popover's template
    // left alone: nothing but the branch shape marks this as armed.
    const armed = source.replace(
      /async function revert\(\): Promise<void> \{/,
      'async function revert(): Promise<void> {\n  if (!asking.value) {\n    asking.value = true\n    return\n  }\n  asking.value = false\n  void api.revertUi()',
    )
    expect(armed, 'the revert handler was found to plant into').not.toBe(source)
    expect(armedFirstPress(armed), 'a planted armed revert must be visible to this scan').toHaveLength(1)
  })
})

/** A palette entry cannot host the confirmation popover, so stop-all is reached from the views only. */
describe('the command palette', () => {
  it('offers no stop-all that bypasses the views\' confirmation', () => {
    const source = fs.readFileSync(path.join(root, 'uis/stock/src/components/shell/CommandPalette.vue'), 'utf8')
    expect(source).not.toMatch(/\.stopAll\(/)
  })
})
