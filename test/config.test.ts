import assert from 'node:assert/strict'
import test from 'node:test'
import { Config } from '@megapandas/dsh-freehand'
import { resolveConfig } from '../src/config.ts'

test('resolveConfig applies defaults for omitted or partial input', () => {
  const defaults = resolveConfig()
  assert.deepEqual(defaults, {
    prompt: { enabled: true, complete: false },
    meter: { enabled: true, showContextRatio: true },
  })

  const schemaParsed = Config({})
  assert.deepEqual(resolveConfig(schemaParsed), defaults)

  const partial = resolveConfig({
    prompt: { enabled: false, extra: '   ' },
    meter: { showContextRatio: false },
  })
  assert.deepEqual(partial, {
    prompt: { enabled: false, complete: false },
    meter: { enabled: true, showContextRatio: false },
  })
})

test('extra guidance is trimmed before registration', () => {
  const { prompt } = resolveConfig({ prompt: { extra: '  Use pnpm test to verify changes.  ' } })
  assert.equal(prompt.extra, 'Use pnpm test to verify changes.')
})
