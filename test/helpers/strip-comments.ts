/** Strips comments while tracking strings, regexes and templates, so `//` or `/*` inside a string survives. */

const REGEX_AFTER = new Set('=(,:;[!&|?{}+\-*/%<>~^')

const REGEX_KEYWORDS = new Set(['await', 'case', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'of', 'return', 'throw', 'typeof', 'void', 'yield'])

/** What the scanner is inside of; a `${}` interpolation pushes a nested `code` frame. */
type Frame
  = { kind: 'code', braces: number }
    | { kind: 'string', quote: string }
    | { kind: 'template' }
    | { kind: 'regex', inClass: boolean }

/** Blank comments from `start`, stopping at `stopAt` (consulted only in code); offsets are preserved. */
function scanJavaScript(source: string, from = 0, stopAt?: (index: number) => boolean): { out: string[], end: number } {
  const out = source.split('')
  const blank = (start: number, to: number): void => {
    for (let at = start; at < to && at < source.length; at += 1) {
      if (source[at] !== '\n')
        out[at] = ' '
    }
  }

  const frames: Frame[] = [{ kind: 'code', braces: 0 }]
  let lastCode = ''
  let lastCodeAt = -1
  const wordBefore = (): string => {
    if (!/[\w$]/.test(lastCode))
      return ''
    let from = lastCodeAt
    while (from > 0 && /[\w$]/.test(source[from - 1] ?? ''))
      from -= 1
    return source.slice(from, lastCodeAt + 1)
  }
  const regexCanFollow = (): boolean =>
    lastCode === '' || REGEX_AFTER.has(lastCode) || REGEX_KEYWORDS.has(wordBefore())

  let index = from
  while (index < source.length) {
    const char = source[index]!
    const frame = frames[frames.length - 1]!
    if (frame.kind === 'code' && stopAt?.(index) === true)
      break

    if (frame.kind === 'string') {
      if (char === '\\') {
        index += 2
      }
      else {
        if (char === frame.quote) {
          frames.pop()
          // A closed string is a value, so a `/` after it is division, not a regex.
          lastCode = char
          lastCodeAt = index
        }
        index += 1
      }
      continue
    }

    if (frame.kind === 'template') {
      if (char === '\\') {
        index += 2
      }
      else if (char === '`') {
        frames.pop()
        lastCode = '`'
        lastCodeAt = index
        index += 1
      }
      else if (char === '$' && source[index + 1] === '{') {
        frames.push({ kind: 'code', braces: 0 })
        lastCode = '{'
        lastCodeAt = index + 1
        index += 2
      }
      else {
        index += 1
      }
      continue
    }

    if (frame.kind === 'regex') {
      if (char === '\\') {
        index += 2
      }
      else if (char === '[') {
        // A `/` inside a character class does not close the literal.
        frame.inClass = true
        index += 1
      }
      else if (char === ']' && frame.inClass) {
        frame.inClass = false
        index += 1
      }
      else if (char === '/' && !frame.inClass) {
        frames.pop()
        lastCode = '/'
        lastCodeAt = index
        index += 1
      }
      else {
        index += 1
      }
      continue
    }

    if (char === '/' && source[index + 1] === '/') {
      let stop = index
      while (stop < source.length && source[stop] !== '\n')
        stop += 1
      blank(index, stop)
      index = stop
      continue
    }
    if (char === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2)
      const stop = end < 0 ? source.length : end + 2
      blank(index, stop)
      index = stop
      continue
    }
    if (char === '"' || char === '\'') {
      frames.push({ kind: 'string', quote: char })
      index += 1
      continue
    }
    if (char === '`') {
      frames.push({ kind: 'template' })
      index += 1
      continue
    }
    if (char === '/' && regexCanFollow()) {
      frames.push({ kind: 'regex', inClass: false })
      index += 1
      continue
    }
    if (char === '{') {
      frame.braces += 1
    }
    else if (char === '}') {
      if (frame.braces > 0) {
        frame.braces -= 1
      }
      else if (frames.length > 1) {
        frames.pop()
        index += 1
        continue
      }
    }
    if (char.trim().length > 0) {
      lastCode = char
      lastCodeAt = index
    }
    index += 1
  }
  return { out, end: index }
}

/** CSS: comments and quoted-string bodies blanked, so `content: '{'` cannot close a block early. */
function stripCss(source: string): string {
  const out = source.split('')
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '\'' || char === '"') {
      for (index += 1; index < source.length && source[index] !== char; index += 1) {
        if (source[index] === '\\')
          index += 1
        if (source[index] !== '\n')
          out[index] = ' '
      }
      continue
    }
    if (char === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2)
      const stop = end < 0 ? source.length : end + 1
      for (let blank = index; blank <= stop && blank < source.length; blank += 1) {
        if (source[blank] !== '\n')
          out[blank] = ' '
      }
      index = stop
    }
  }
  return out.join('')
}

/** `.vue` markup: `<!-- -->` blanked; a quoted attribute value is data, but text between tags is not quoted. */
function stripMarkup(source: string, opaque: Array<[number, number]> = []): string {
  const out = source.split('')
  let inTag = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    const region = opaque.find(([from, to]) => index >= from && index < to)
    if (region !== undefined) {
      index = region[1] - 1
      continue
    }
    if (!inTag && source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4)
      const stop = end < 0 ? source.length : end + 2
      for (let blank = index; blank <= stop && blank < source.length; blank += 1) {
        if (source[blank] !== '\n')
          out[blank] = ' '
      }
      index = stop
      continue
    }
    if (char === '<') {
      if (/[a-z/]/i.test(source[index + 1] ?? ''))
        inTag = true
      continue
    }
    if (char === '>' && inTag) {
      inTag = false
      continue
    }
    if (inTag && (char === '"' || char === '\'')) {
      const close = source.indexOf(char, index + 1)
      index = close < 0 ? source.length : close
    }
  }
  return out.join('')
}

/** The end of a block is the first `</script>` the script reader meets in code, as the Vue compiler does. */
interface VueScan {
  text: string
  opaque: Array<[number, number]>
}

function scanVue(source: string): VueScan {
  const out = source.split('')
  const scriptRanges: Array<[number, number]> = []
  const tagEnd = (from: number): number => {
    for (let at = from; at < source.length; at += 1) {
      const char = source[at]
      if (char === '"' || char === '\'') {
        const close = source.indexOf(char, at + 1)
        if (close < 0)
          return source.length
        at = close
      }
      else if (char === '>') {
        return at
      }
      else if (char === '\n') {
        return -1
      }
    }
    return -1
  }
  const opener = /<script\b/g
  for (let match = opener.exec(source); match !== null; match = opener.exec(source)) {
    const tagClosed = tagEnd(match.index + match[0].length)
    if (tagClosed < 0)
      continue
    const start = tagClosed + 1
    const scanned = scanJavaScript(source, start, index => source.startsWith('</script>', index))
    // Only this block's span: copying the whole fresh copy would put an earlier block's comments back.
    for (let offset = start; offset < scanned.end; offset += 1)
      out[offset] = scanned.out[offset]!
    const close = source.indexOf('</script>', scanned.end)
    const end = close < 0 ? source.length : close + '</script>'.length
    scriptRanges.push([match.index, end])
    opener.lastIndex = end
  }
  // A `<style>` block is CSS, read by the CSS reader and stepped over by the markup one.
  const styleRanges: Array<{ body: number, end: number }> = []
  const styleOpener = /<style\b/g
  for (let match = styleOpener.exec(source); match !== null; match = styleOpener.exec(source)) {
    const tagClosed = tagEnd(match.index + match[0].length)
    if (tagClosed < 0)
      continue
    const body = tagClosed + 1
    const close = source.indexOf('</style>', body)
    const end = close < 0 ? source.length : close
    styleRanges.push({ body, end })
    styleOpener.lastIndex = end
  }
  const markup = stripMarkup(source, styleRanges.map(range => [range.body, range.end]))
  for (let index = 0; index < out.length; index += 1) {
    if (scriptRanges.some(([from, to]) => index >= from && index < to))
      continue
    out[index] = markup[index]!
  }
  for (const { body, end } of styleRanges) {
    const scanned = stripCss(source.slice(body, end))
    for (let offset = 0; offset < scanned.length; offset += 1)
      out[body + offset] = scanned[offset]!
  }
  return {
    text: out.join(''),
    opaque: [
      ...scriptRanges,
      ...styleRanges.map(({ body, end }): [number, number] => [body, end]),
    ],
  }
}

function stripVue(source: string): string {
  return scanVue(source).text
}

export function stripComments(source: string, file = ''): string {
  if (file.endsWith('.css'))
    return stripCss(source)
  return file.endsWith('.vue') ? stripVue(source) : scanJavaScript(source).out.join('')
}

/** The root `<template>`, found by depth over real tags, not by slicing to a `</template>` string. */
export function templateRegion(source: string): string {
  const { text, opaque } = scanVue(source)
  const out = text.split('')
  for (const [from, to] of opaque) {
    for (let at = from; at < to; at += 1) {
      if (out[at] !== '\n')
        out[at] = ' '
    }
  }
  const markup = out.join('')
  let depth = 0
  let start = -1
  for (let at = 0; at < markup.length; at += 1) {
    if (markup[at] !== '<' || !/[a-z/]/i.test(markup[at + 1] ?? ''))
      continue
    const end = tagClose(markup, at + 1)
    if (end < 0)
      break
    const tag = markup.slice(at, end + 1)
    at = end
    if (!/^<\s*(?:\/\s*)?template\b/i.test(tag))
      continue
    if (/^<\s*\//.test(tag)) {
      if (depth === 0)
        continue
      depth -= 1
      if (depth === 0)
        return text.slice(start, end + 1 - tag.length)
      continue
    }
    if (tag.endsWith('/>'))
      continue
    if (depth === 0)
      start = end + 1
    depth += 1
  }
  return start < 0 ? '' : text.slice(start)
}

function tagClose(source: string, from: number): number {
  for (let at = from; at < source.length; at += 1) {
    const char = source[at]
    if (char === '"' || char === '\'') {
      const close = source.indexOf(char, at + 1)
      if (close < 0)
        return -1
      at = close
    }
    else if (char === '>') {
      return at
    }
    else if (char === '<') {
      return at - 1
    }
  }
  return -1
}
export interface CssRule {
  /** Enclosing at-rule conditions in source order, e.g. `['(width <= 860px)']` at top level `[]`. */
  media: string[]
  selectors: string[]
  body: string
}

/** Every rule in a stylesheet, parsed with braces counted over the blanked source; at-rules become `media`. */
export function cssRules(css: string): CssRule[] {
  const source = stripCss(css)
  return cssRulesIn(source, [])
}

function cssRulesIn(source: string, media: string[]): CssRule[] {
  const rules: CssRule[] = []
  let index = 0
  let prelude = ''
  for (; index < source.length; index += 1) {
    const char = source[index]
    if (char === ';') {
      prelude = ''
      continue
    }
    if (char === '}') {
      prelude = ''
      continue
    }
    if (char !== '{') {
      prelude += char
      continue
    }
    let depth = 1
    let close = index + 1
    for (; close < source.length && depth > 0; close += 1) {
      if (source[close] === '{')
        depth += 1
      else if (source[close] === '}')
        depth -= 1
    }
    if (depth !== 0)
      break
    const body = source.slice(index + 1, close - 1)
    const head = prelude.trim()
    prelude = ''
    index = close - 1
    if (head.length === 0)
      continue
    if (head.startsWith('@')) {
      rules.push(...cssRulesIn(body, [...media, head.replace(/^@[\w-]+\s*/, '').trim()]))
      continue
    }
    rules.push({ media, selectors: head.split(',').map(part => part.trim()).filter(part => part.length > 0), body })
  }
  return rules
}
