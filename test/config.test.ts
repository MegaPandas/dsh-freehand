import assert from 'node:assert/strict'
import test from 'node:test'
import { Config, resolveConfig, buildPromptText, DEFAULT_FREEHAND_PROMPT } from '../lib/index.js'

test('resolveConfig applies defaults for omitted or partial input', () => {
  const defaults = resolveConfig()
  assert.deepEqual(defaults, {
    prompt: { enabled: true },
    meter: { enabled: true, showContextRatio: true },
  })

  const schemaParsed = Config({})
  assert.deepEqual(resolveConfig(schemaParsed), defaults)

  const partial = resolveConfig({
    prompt: { enabled: false, extra: '   ' },
    meter: { showContextRatio: false },
  })
  assert.deepEqual(partial, {
    prompt: { enabled: false },
    meter: { enabled: true, showContextRatio: false },
  })
})

test('buildPromptText appends trimmed extra guidance and reflects meter config', () => {
  const withExtra = buildPromptText(
    resolveConfig({ prompt: { extra: '  Use pnpm test to verify changes.  ' } }).prompt,
  )
  assert.equal(withExtra, `${DEFAULT_FREEHAND_PROMPT}\nUse pnpm test to verify changes.`)
  assert.doesNotMatch(withExtra, /billion-context|compaction-basic|transcript\.json/i)

  const withoutMeter = buildPromptText(
    resolveConfig().prompt,
    resolveConfig({ meter: { enabled: false } }).meter,
  )
  assert.doesNotMatch(withoutMeter, /\[meter\]/)

  const withoutContextRatio = buildPromptText(
    resolveConfig().prompt,
    resolveConfig({ meter: { showContextRatio: false } }).meter,
  )
  assert.match(withoutContextRatio, /\[meter\]/)
  assert.doesNotMatch(withoutContextRatio, /context occupancy/)
})
