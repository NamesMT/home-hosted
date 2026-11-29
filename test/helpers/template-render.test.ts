import { describe, expect, it } from 'vitest'
import { isGeometry, openingTags, renderedExpressions, templateElements } from './template-render'

describe('what a template renders', () => {
  it('collects interpolation, short bound attributes and the long `v-bind:` form alike', () => {
    const template = [
      '<p>{{ readings.tempCelsius }}</p>',
      '<Gauge :display="readings.tempCelsius" />',
      '<Gauge v-bind:display="readings.tempCelsius" />',
      '<p v-text="readings.tempCelsius" />',
      '<p v-html="readings.tempCelsius" />',
    ].join('\n')
    expect(renderedExpressions(template).map(expression => expression.text))
      .toEqual(Array.from({ length: 5 }).fill('readings.tempCelsius'))
    expect(renderedExpressions(template).map(expression => expression.attribute))
      .toEqual([null, ':display', 'v-bind:display', 'v-text', 'v-html'])
  })

  it('skips an attribute bound to nothing, which renders nothing', () => {
    expect(renderedExpressions('<Gauge :display="" />')).toEqual([])
  })
})

describe('what counts as geometry rather than text', () => {
  it('treats both spellings of a style or class binding as geometry', () => {
    for (const attribute of [':style', ':class', 'v-bind:style', 'v-bind:class']) {
      const [expression] = renderedExpressions(`<i ${attribute}="row.tone" />`)
      expect(expression?.attribute, attribute).toBe(attribute)
      expect(isGeometry(expression!), attribute).toBe(true)
    }
  })

  it('counts everything a person reads — including the argument-less object form', () => {
    for (const attribute of [null, ':value', ':display', ':title', 'v-bind:value', 'v-text', 'v-html', 'v-bind']) {
      const template = attribute === null ? '<p>{{ row.tone }}</p>' : `<i ${attribute}="row.tone" />`
      const [expression] = renderedExpressions(template)
      expect(expression, attribute ?? 'interpolation').toBeDefined()
      expect(isGeometry(expression!), attribute ?? 'interpolation').toBe(false)
    }
  })
})

describe('a component call site', () => {
  const markup = [
    '<MetricSpark :label="a" :empty-hint="b" />',
    '<MetricSpark :label="c"></MetricSpark>',
    '<MetricSpark v-if="count > 1" :label="d" />',
    '<MetricSparkLine :label="e" />',
  ].join('\n')

  it('reads the paired form as well as the self-closing one', () => {
    expect(openingTags(markup, 'MetricSpark')).toHaveLength(3)
    expect(openingTags(markup, 'MetricSpark')[1]).toContain(':label="c"')
  })

  it('reads a tag by its own `>`, not the first one in an attribute', () => {
    expect(openingTags(markup, 'MetricSpark')[2]).toBe('<MetricSpark v-if="count > 1" :label="d" />')
  })

  it('does not read a longer component name as this one', () => {
    expect(openingTags(markup, 'MetricSpark').join('\n')).not.toContain(':label="e"')
  })

  it('names the hole the self-closing matcher had', () => {
    const retired = /<MetricSpark\b([\s\S]*?)\/>/g
    expect([...markup.matchAll(retired)]).toHaveLength(2)
  })
})

describe('an element and its own class list', () => {
  it('reads a literal class and a bound one alike', () => {
    expect(templateElements('<div class="flex flex-wrap shrink-0">x</div>')[0]!.classes)
      .toEqual(['flex', 'flex-wrap', 'shrink-0'])
    expect(templateElements('<div :class="cn(\'flex flex-wrap\', row.active && \'shrink-0\')">x</div>')[0]!.classes)
      .toEqual(['flex', 'flex-wrap', 'shrink-0'])
    expect(templateElements('<div v-bind:class="[\'grid\']">x</div>')[0]!.classes).toEqual(['grid'])
  })

  it('gives an element its own body, not its sibling\'s', () => {
    const [first] = templateElements('<button class="grid size-4"><MoreHorizontal /></button><span>x</span>')
    expect(first!.body).toBe('<MoreHorizontal />')
  })

  it('counts nested elements of its own tag, so an outer div ends at its close', () => {
    const [outer] = templateElements('<div class="a"><div class="b">x</div>y</div>')
    expect(outer!.body).toBe('<div class="b">x</div>y')
  })

  it('skips an element with no close, rather than reading the rest of the file as its body', () => {
    expect(templateElements('<div :class="cn(\'x\')">').length).toBe(0)
  })
})
