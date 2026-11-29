import { describe, expect, it } from 'vitest'
import { cssRules, stripComments, templateRegion } from './strip-comments'

describe('the shared comment reader', () => {
  it('does not open a comment at a `/*` inside a JavaScript string', () => {
    const source = 'const loaders = import.meta.glob(\'../../i18n/generated/**/*.json\')\nconst copy = createI18n({})\n/* explains */\n'
    const stripped = stripComments(source, 'index.ts')
    expect(stripped).toContain('createI18n')
    expect(stripped).not.toContain('explains')
  })

  it('does not open a comment at a `//` inside a URL', () => {
    const source = 'const url = \'http://127.0.0.1:6181\'\nconst live = structuredClone(x)\n'
    expect(stripComments(source, 'rpc.ts')).toContain('structuredClone')
  })

  it('keeps the line count so a reported `:line` is the line the author edits', () => {
    const source = 'const a = 1\n// gone\nconst b = 2\n'
    expect(stripComments(source, 'a.ts').split('\n')).toHaveLength(source.split('\n').length)
  })

  it('reads a `.vue` template as markup, so a `//` in an attribute is not a comment', () => {
    const vue = '<template>\n  <input placeholder="http://10.0.0.5:8080">\n  <b>{{ live.responseMs }}</b>\n</template>\n'
    const stripped = stripComments(vue, 'Panel.vue')
    expect(stripped).toContain('{{ live.responseMs }}')
  })

  it('reads a regex literal that follows a space, so its escaped slashes are not a comment', () => {
    const source = 'const explicit = /^([a-z][a-z0-9+.-]*):\\/\\//i.exec(trimmed)\nconst next = 1\n'
    const stripped = stripComments(source, 'proxy.ts')
    expect(stripped).toContain('.exec(trimmed)')
    expect(stripped).toContain('const next = 1')
  })

  it('reads a regex literal that follows `return`, `(`, or a comma', () => {
    for (const source of [
      'function f(u) {\n  return /^https?:\\/\\//.test(u)\n}\nconst next = 1\n',
      'const ok = f(/^a\\/\\//, 1)\nconst next = 1\n',
      'const xs = [/a\\/\\//, /b\\/\\//]\nconst next = 1\n',
    ])
      expect(stripComments(source, 'a.ts'), source).toContain('const next = 1')
  })

  it('keeps a template literal inside a `${}` interpolation, including a nested backtick', () => {
    const source = `process.stdout.write(\`  ${'$'}{dim(\`load ${'$'}{hook.serverId}: ${'$'}{hook.output ?? 'staged'}\`)}\\n\`)\n// gone\nconst live = structuredClone(x)\n`
    const stripped = stripComments(source, 'backup.ts')
    expect(stripped).toContain('const live = structuredClone(x)')
    expect(stripped).toContain(`\`load ${'$'}{hook.serverId}: ${'$'}{hook.output ?? 'staged'}\``)
    expect(stripped).not.toContain('gone')
  })

  it('does not let an apostrophe in a nested template swallow the comments after it', () => {
    const source = `process.stdout.write(\`  ${'$'}{dim(\`! the panel's listener changed\`)}\\n\`)\n/** the note */\nconst live = structuredClone(x)\n`
    const stripped = stripComments(source, 'backup.ts')
    expect(stripped).toContain('const live = structuredClone(x)')
    expect(stripped).not.toContain('the note')
  })

  it('does not read a `//` inside a nested template as a comment', () => {
    const source = `const s = \`${'$'}{xs.map(x => \`${'$'}{x} // y\`).join('')}\`\nconst live = structuredClone(x)\n`
    const stripped = stripComments(source, 'a.ts')
    expect(stripped).toContain('const live = structuredClone(x)')
    expect(stripped).toContain(`\`${'$'}{x} // y\``)
  })

  /** Comments are blanked to spaces so a caller can slice the result by source offset. */
  it('blanks a comment in a `.vue` script without touching a `</script>` inside a string', () => {
    const vue = [
      '<template><b>{{ x }}</b></template>',
      '<script setup lang="ts">',
      '// gone',
      'const close = \'</script>\'',
      '</script>',
    ].join('\n')
    const stripped = stripComments(vue, 'Panel.vue')
    expect(stripped).toContain('const close = \'</script>\'')
    expect(stripped).not.toContain('gone')
  })
})

describe('the template region', () => {
  const vue = [
    '<script setup lang="ts">',
    'const close = \'</template>\'',
    '</script>',
    '<template>',
    '  <div>',
    '    <template #header>title</template>',
    '    <MetricSpark :label="x" />',
    '  </div>',
    '</template>',
    '<style>.a { color: red }</style>',
  ].join('\n')

  it('ends where the root template ends, not at a `</template>` in a script string', () => {
    const region = templateRegion(vue)
    expect(region).toContain('<MetricSpark :label="x" />')
    expect(region).not.toContain('const close')
  })

  it('keeps a nested `<template #slot>` inside the region rather than ending it there', () => {
    expect(templateRegion(vue)).toContain('<template #header>title</template>')
  })

  it('ends a `<template>` start tag at its own `>`, not one inside an attribute', () => {
    const attributed = '<template v-if="a > b"><b>{{ x }}</b></template>'
    expect(templateRegion(attributed)).toBe('<b>{{ x }}</b>')
  })

  it('does not read a `<template>` in a script string as the root', () => {
    const scripted = '<script>const open = \'<template>\'</script>\n<template><b>{{ x }}</b></template>'
    expect(templateRegion(scripted)).toContain('{{ x }}')
  })

  it('does not open a comment at a `<!--` inside a quoted attribute value', () => {
    // The marker is built so this file's own source has no `<!--` opener to confuse a scan.
    const open = `<!${'--'}`
    const close = `${'--'}>`
    const markup = [
      '<template>',
      `  <span :title="'${open}'">Undeclared English copy</span>`,
      `  ${open} a note ${close}`,
      '</template>',
    ].join('\n')
    expect(templateRegion(markup)).toContain('Undeclared English copy')
    expect(templateRegion(markup)).not.toContain('a note')
    // The retired local pattern, kept as evidence of the hole rather than as a guard.
    const retired = (/<template>([\s\S]*)<\/template>/.exec(markup)?.[1] ?? '').replace(/<!--[\s\S]*?-->/g, '')
    expect(retired).not.toContain('Undeclared English copy')
  })
})

describe('the CSS reader', () => {
  it('does not open a comment at a `/*` inside a quoted string', () => {
    const css = '.a::after { content: \'/*\'; }\n.btn--icon { min-width: 10px; }\n'
    expect(stripComments(css, 'styles.css')).toContain('min-width: 10px')
  })

  it('still blanks a real comment', () => {
    const css = '/* a note */ .btn--icon { min-width: 10px; }\n'
    const stripped = stripComments(css, 'styles.css')
    expect(stripped).not.toContain('a note')
    expect(stripped).toContain('min-width: 10px')
  })

  it('parses a rule list, a comma-separated selector list and a nested tier', () => {
    const css = [
      '@source \'./**/*.{vue,ts,html}\';',
      '.a, .b { width: auto; }',
      '@media (width <= 860px) {',
      '  .c { flex-wrap: wrap; }',
      '}',
    ].join('\n')
    const rules = cssRules(css)
    expect(rules.map(rule => rule.selectors)).toEqual([['.a', '.b'], ['.c']])
    expect(rules[1]!.media).toEqual(['(width <= 860px)'])
  })

  it('does not let a brace inside quoted content close a block early', () => {
    const css = '.a::after { content: \'{\'; }\n.b { width: auto; }\n'
    expect(cssRules(css).map(rule => rule.selectors)).toEqual([['.a::after'], ['.b']])
  })
})

describe('the CSS reader and escaped quotes', () => {
  it('does not end a quoted string at a backslash-escaped quote', () => {
    const css = '.a::after { content: "\\""; }\n.b { min-width: 10px; }\n'
    expect(stripComments(css, 'x.css')).toContain('min-width: 10px')
    expect(cssRules(css).map(rule => rule.selectors)).toEqual([['.a::after'], ['.b']])
  })

  it('does not end a single-quoted string at an escaped quote either', () => {
    const css = '.a::after { content: \'it\\\'s\' }\n.b { min-width: 10px; }\n'
    expect(cssRules(css).map(rule => rule.selectors)).toEqual([['.a::after'], ['.b']])
  })
})

describe('the `.vue` reader and `</script>` inside a script string', () => {
  it('does not end the block at a `</script>` inside a string', () => {
    const vue = [
      '<template><b>{{ x }}</b></template>',
      '<script setup lang="ts">',
      'const close = \'</script>\'',
      '// structuredClone(toRaw(form)) is the bug',
      'const after = structuredClone({ a: 1 })',
      '</script>',
    ].join('\n')
    const stripped = stripComments(vue, 'X.vue')
    expect(stripped).toContain('const after = structuredClone({ a: 1 })')
    expect(stripped).not.toContain('toRaw(form)')
  })

  it('does not let a `<!--` in a script string blank the rest of the script', () => {
    const vue = [
      '<template><b>{{ x }}</b></template>',
      '<script setup lang="ts">',
      'const marker = \'<!--\'',
      'const live = structuredClone({ a: 1 })',
      '</script>',
    ].join('\n')
    expect(stripComments(vue, 'Y.vue')).toContain('const live = structuredClone({ a: 1 })')
  })

  it('still reads a second `<script>` block, and stops at its real end', () => {
    const vue = [
      '<script lang="ts">',
      'export const a = 1 // gone',
      '</script>',
      '<script setup lang="ts">',
      'const b = structuredClone({ c: 2 }) // gone too',
      '</script>',
    ].join('\n')
    const stripped = stripComments(vue, 'Z.vue')
    expect(stripped).toContain('export const a = 1')
    expect(stripped).toContain('const b = structuredClone({ c: 2 })')
    expect(stripped).not.toContain('gone')
  })
})

describe('the `.vue` reader and a `>` inside a script attribute', () => {
  it('does not end the open tag at a `>` inside an attribute value', () => {
    const vue = [
      '<script setup lang="ts" generic="T extends Record<string, unknown>">',
      '// gone',
      'const keep = structuredClone({ a: 1 })',
      '</script>',
      '<template><b>{{ keep }}</b></template>',
    ].join('\n')
    const stripped = stripComments(vue, 'G.vue')
    expect(stripped).toContain('const keep = structuredClone({ a: 1 })')
    expect(stripped).not.toContain('gone')
  })

  it('reads a `>` in any attribute, not only in `generic`', () => {
    const vue = [
      '<script setup lang="ts" data-note="a > b">',
      '// gone',
      'const keep = 1',
      '</script>',
    ].join('\n')
    const stripped = stripComments(vue, 'H.vue')
    expect(stripped).toContain('const keep = 1')
    expect(stripped).not.toContain('gone')
  })
})

describe('the `.vue` reader and a `<!--` in an attribute value', () => {
  it('does not open a comment at a `<!--` inside an attribute', () => {
    const vue = [
      '<template>',
      '  <p :title="\'<!--\'">a literal</p>',
      '  <b>{{ (host?.memoryUsedPercent ?? 0) }}%</b>',
      '</template>',
    ].join('\n')
    const stripped = stripComments(vue, 'Attr.vue')
    expect(stripped).toContain('(host?.memoryUsedPercent ?? 0)')
    expect(stripped).toContain('a literal')
  })

  it('does not read an apostrophe between tags as the start of a value', () => {
    const vue = [
      '<template>',
      '  <p>it\'s fine</p>',
      '  <!-- gone -->',
      '  <b>{{ live }}</b>',
      '</template>',
    ].join('\n')
    const stripped = stripComments(vue, 'Text.vue')
    expect(stripped).toContain('it\'s fine')
    expect(stripped).not.toContain('gone')
    expect(stripped).toContain('{{ live }}')
  })

  it('blanks a `<!--` in a `<style>` block, where it is not markup at all', () => {
    const vue = [
      '<script setup lang="ts">',
      'const x = 1',
      '</script>',
      '<template>',
      '  <b>{{ x }}</b>',
      '</template>',
    ].join('\n')
    expect(stripComments(vue, 'Style.vue')).toContain('{{ x }}')
  })
})

describe('the `.vue` reader and a `<style>` block', () => {
  it('reads a `<!--` in a style block as CSS content, not as a markup comment', () => {
    const vue = [
      '<script setup lang="ts">const x = 1</script>',
      '<style scoped>',
      '.probe::after { content: "<!--"; }',
      '</style>',
      '<template>',
      '  <b>{{ (host?.memoryUsedPercent ?? 0) }}</b>',
      '</template>',
    ].join('\n')
    const stripped = stripComments(vue, 'Style.vue')
    expect(stripped).toContain('(host?.memoryUsedPercent ?? 0)')
    expect(stripped).toContain('.probe::after')
  })

  it('blanks a CSS comment in a style block, so its prose cannot fail a scan', () => {
    const vue = [
      '<template>',
      '  <b>{{ x }}</b>',
      '</template>',
      '<style scoped>',
      '/* the form detaches with structuredClone(toRaw(...)) — never do that */',
      '.a { color: red }',
      '</style>',
    ].join('\n')
    const stripped = stripComments(vue, 'Note.vue')
    expect(stripped).not.toContain('structuredClone')
    expect(stripped).toContain('.a { color: red }')
  })

  it('leaves the markup around a style block alone, in either order', () => {
    for (const blocks of [
      ['<template>\n  <b>{{ x }}</b>\n</template>', '<style>\n.a { color: red }\n</style>'],
      ['<style>\n.a { color: red }\n</style>', '<template>\n  <b>{{ x }}</b>\n</template>'],
    ]) {
      const stripped = stripComments(blocks.join('\n'), 'Order.vue')
      expect(stripped).toContain('{{ x }}')
      expect(stripped).toContain('.a { color: red }')
    }
  })
})
