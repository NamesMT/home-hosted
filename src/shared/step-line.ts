/**
 * One line of a deploy step as words, for `--deploy-step` and both UIs' step boxes. Quotes group, `\"`
 * inside double quotes is a quote, and every other backslash is itself (a Windows path). Nothing is
 * expanded, since no shell runs a step.
 */
export interface LineWord {
  text: string
  /** Any part of it was quoted, so it is text and never a shell operator. */
  quoted: boolean
}

export function splitStepLine(line: string): LineWord[] | { error: string, quote: string } {
  const words: LineWord[] = []
  let word: LineWord | null = null
  let quote: string | null = null
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!
    if (quote === null && /\s/.test(char)) {
      if (word !== null)
        words.push(word)
      word = null
      continue
    }
    word ??= { text: '', quoted: false }
    if (quote === null && (char === '"' || char === '\'')) {
      quote = char
      word.quoted = true
    }
    else if (char === quote) {
      quote = null
    }
    else if (quote === '"' && char === '\\' && line[index + 1] === '"') {
      word.text += '"'
      index += 1
    }
    else {
      word.text += char
    }
  }
  if (quote !== null)
    return { error: `a ${quote} is never closed`, quote }
  if (word !== null)
    words.push(word)
  return words
}

/** One step per line; a line break inside quotes belongs to the argument. */
export function splitStepLines(text: string): LineWord[][] | { error: string, quote: string } {
  const steps: LineWord[][] = []
  let open = ''
  let problem: { error: string, quote: string } | null = null
  for (const line of text.split('\n')) {
    const words = splitStepLine(open + line)
    problem = Array.isArray(words) ? null : words
    open = Array.isArray(words) ? '' : `${open}${line}\n`
    if (Array.isArray(words) && words.length > 0)
      steps.push(words)
  }
  return problem ?? steps
}

/** The line `splitStepLine` reads back as exactly these words. */
export function joinStepLine(words: readonly string[]): string {
  return words.map(word => word.length > 0 && !/[\s"']/.test(word) ? word : `'${word.replaceAll('\'', `'"'"'`)}'`).join(' ')
}
