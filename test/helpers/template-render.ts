/** Every expression a template renders: `{{ }}` and bound attributes (`:value`, `v-bind`, `v-text`, ...). */

export interface RenderedExpression {
  attribute: string | null
  text: string
  source: string
}

/** Syntax-only: no field names and no zero test, so another surface can reuse it. */
export function renderedExpressions(template: string): RenderedExpression[] {
  const found: RenderedExpression[] = []
  const shape = /(\{\{([\s\S]*?)\}\}|(?:^|\s)(:[A-Za-z][\w.:-]*|v-bind(?::[\w.:-]+)?|v-text|v-html)="([^"]*)")/g
  for (const match of template.matchAll(shape)) {
    const attribute = match[3] ?? null
    const text = (match[2] ?? match[4] ?? '').trim()
    if (text.length === 0)
      continue
    found.push({ attribute, text, source: match[1]!.trim() })
  }
  return found
}

/** `:style` and `v-bind:style` are one binding, so both callers share this one predicate. */
export function isGeometry(expression: RenderedExpression): boolean {
  return expression.attribute !== null && /^(?::|v-bind:)(?:style|class)\b/.test(expression.attribute)
}

/** Self-closing and paired call sites alike; returns the opening tag only. */
export function openingTags(markup: string, component: string): string[] {
  const found: string[] = []
  for (const match of markup.matchAll(new RegExp(`<${component}(?![\\w.:-])`, 'g'))) {
    const end = tagEnd(markup, match.index + match[0].length)
    if (end >= 0)
      found.push(markup.slice(match.index, end + 1))
  }
  return found
}

export interface TemplateElement {
  tag: string
  opening: string
  body: string
  /** Class tokens from a literal `class` *and* from the string literals of a bound one. */
  classes: string[]
}

/** Each body runs to its matching close by depth; classes come from `class` and a bound `:class` alike. */
export function templateElements(markup: string): TemplateElement[] {
  const found: TemplateElement[] = []
  const opener = /<([a-z][a-z0-9-]*)(?=[\s/>])/g
  let consumed = 0
  for (const match of markup.matchAll(opener)) {
    const start = match.index
    if (start < consumed)
      continue
    const tag = match[1]!
    const end = tagEnd(markup, start + match[0].length)
    if (end < 0)
      break
    consumed = end + 1
    const opening = markup.slice(start, end + 1)
    const attributes = opening.slice(match[0].length, -1).replace(/\/\s*$/, '')
    const selfClosing = /\/\s*>$/.test(opening)
    let body = ''
    if (!selfClosing) {
      const close = closeTag(markup, tag, end + 1)
      if (close < 0)
        continue
      body = markup.slice(end + 1, close)
    }
    found.push({ tag, opening, body, classes: classTokens(attributes) })
  }
  return found
}

/** A bound class contributes its string literals; everything else resolves at render time. */
function classTokens(attributes: string): string[] {
  const tokens: string[] = []
  for (const match of attributes.matchAll(/(?<![\w:.-])(:class|v-bind:class|class)\s*=\s*"([^"]*)"/g)) {
    const [, attribute, value] = match
    if (attribute === 'class') {
      tokens.push(...value!.split(/\s+/))
    }
    else {
      for (const literal of value!.matchAll(/'([^']*)'|"([^"]*)"/g))
        tokens.push(...(literal[1] ?? literal[2] ?? '').split(/\s+/))
    }
  }
  return [...new Set(tokens.filter(Boolean))]
}

function closeTag(markup: string, tag: string, from: number): number {
  const pattern = new RegExp(`<(/?)${tag}(?=[\\s/>])`, 'g')
  pattern.lastIndex = from
  let depth = 0
  for (let match = pattern.exec(markup); match !== null; match = pattern.exec(markup)) {
    const end = tagEnd(markup, match.index + match[0].length)
    if (end < 0)
      return -1
    if (match[1] === '/') {
      if (depth === 0)
        return match.index
      depth -= 1
    }
    else if (!/\/\s*>$/.test(markup.slice(match.index, end + 1))) {
      depth += 1
    }
    pattern.lastIndex = end + 1
  }
  return -1
}

function tagEnd(markup: string, from: number): number {
  for (let at = from; at < markup.length; at += 1) {
    const char = markup[at]
    if (char === '"' || char === '\'') {
      const close = markup.indexOf(char, at + 1)
      if (close < 0)
        return -1
      at = close
    }
    else if (char === '>') {
      return at
    }
  }
  return -1
}
