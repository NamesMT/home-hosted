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

interface Unclosed { error: string, quote: string }

/** One step per line; a line break inside quotes belongs to the argument. */
export function splitStepLines(text: string): LineWord[][] | Unclosed {
  const steps: LineWord[][] = []
  let words: LineWord[] = []
  let word: LineWord | null = null
  let quote: string | null = null
  const endWord = (): void => {
    if (word !== null)
      words.push(word)
    word = null
  }
  const endStep = (): void => {
    endWord()
    if (words.length > 0)
      steps.push(words)
    words = []
  }
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (quote === null && /\s/.test(char)) {
      if (char === '\n')
        endStep()
      else
        endWord()
      continue
    }
    const current: LineWord = word ??= { text: '', quoted: false }
    if (quote === null && (char === '"' || char === '\'')) {
      quote = char
      current.quoted = true
    }
    else if (char === quote) {
      quote = null
    }
    else if (quote === '"' && char === '\\' && text[index + 1] === '"') {
      current.text += '"'
      index += 1
    }
    else {
      current.text += char
    }
  }
  if (quote !== null)
    return { error: `a ${quote} is never closed`, quote }
  endStep()
  return steps
}

/** The words of one step; a line break is a space. */
export function splitStepLine(line: string): LineWord[] | Unclosed {
  const steps = splitStepLines(line)
  return Array.isArray(steps) ? steps.flat() : steps
}

/** The line `splitStepLine` reads back as exactly these words. */
export function joinStepLine(words: readonly string[]): string {
  return words.map(word => word.length > 0 && !/[\s"']/.test(word) ? word : `'${word.replaceAll('\'', `'"'"'`)}'`).join(' ')
}
