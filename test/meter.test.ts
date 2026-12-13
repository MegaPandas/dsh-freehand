import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionData from '@deepseek-ai/dsh-session-data-persisted'
import { Session, SessionStore } from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { cumulativeTokens, meterProjection } from '../src/projection.ts'
import {
  formatCompactTokens,
  formatElapsedMs,
  formatMeterLine,
} from '../src/meter.ts'

function makeAssistantEvent(
  seq: number,
  time: number,
  turn: number,
  step: number,
  usage?: { inputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; outputTokens: number; totalTokens?: number },
): SessionEvent<'assistant/message'> {
  return {
    type: 'assistant/message',
    seq: SessionSeq(seq),
    time,
    surfaceOp: 'append',
    data: {
      turn,
      step,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'ok' }],
        source: { provider: 'mock', model: 'mock-model' },
      }),
      stream: [],
      ...(usage ? { usage } : {}),
    },
  }
}

test('formatCompactTokens and formatElapsedMs format representative ranges', () => {
  assert.equal(formatCompactTokens(420), '420')
  assert.equal(formatCompactTokens(1840), '1.8k')
  assert.equal(formatCompactTokens(128_000), '128k')
  assert.equal(formatCompactTokens(999_949), '999.9k')
  assert.equal(formatCompactTokens(999_950), '1M')
  assert.equal(formatCompactTokens(1_250_000), '1.25M')

  assert.equal(formatElapsedMs(450), '450ms')
  assert.equal(formatElapsedMs(3240), '3.2s')
  assert.equal(formatElapsedMs(65_000), '1m5s')
})

test('DSH replay counts retries, preserves provider totals and clears missing samples', async t => {
  const ctx = new Context()
  for (const plugin of [SessionStore, SessionData, SessionProjectionRegistry, TokenMeter]) {
    const fork = await ctx.plugin(plugin)
    t.after(() => fork.dispose())
  }
  const reader = await ctx.sessionProjections.register(meterProjection)
  t.after(() => reader.dispose())
  const events: SessionEvent[] = [
    { type: 'turn/start', seq: SessionSeq(0), time: 1_000, data: { turn: 1 } },
    { type: 'step/start', seq: SessionSeq(1), time: 1_000, data: { turn: 1, step: 1 } },
    makeAssistantEvent(2, 2_200, 1, 1, { inputTokens: 1_000, cacheReadTokens: 0, outputTokens: 200 }),
    { type: 'step/end', seq: SessionSeq(3), time: 2_500, data: { turn: 1, step: 1 } },
    { type: 'step/start', seq: SessionSeq(4), time: 2_600, data: { turn: 1, step: 2 } },
    // Initial attempt before retry
    {
      type: 'assistant/attempt',
      seq: SessionSeq(5),
      time: 3_000,
      data: {
        turn: 1,
        step: 2,
        stream: [{ type: 'chunk', time: 3_000, chunk: { type: 'usage', usage: { inputTokens: 400, cacheReadTokens: 1_000, outputTokens: 50 } } }],
      },
    },
    // Retry marker opens a fresh billing slot for the same step
    {
      type: 'llm/retry-started',
      seq: SessionSeq(6),
      time: 3_100,
      data: { turn: 1, step: 2, attempt: 2 },
    } as unknown as SessionEvent,
    makeAssistantEvent(7, 4_000, 1, 2, { inputTokens: 200, cacheReadTokens: 1_600, outputTokens: 420 }),
    { type: 'step/end', seq: SessionSeq(8), time: 4_100, data: { turn: 1, step: 2 } },
  ]

  const data = await ctx.sessionData.create(SessionId('replay'), {}, { seed: events })
  const session = Session.fromData(data, { mode: 'restore' })
  t.after(() => data.close())
  function total() {
    const { tokenUsage } = ctx.sessionProjections.snapshot(session, ['tokenUsage']).values
    assert.ok(tokenUsage)
    return cumulativeTokens(tokenUsage, reader.stateOf(session))
  }
  // Step 1: 1200 + Step 2 attempt 1: 1450 + Step 2 retry: 2220 = 4870
  assert.equal(total(), 4_870)
  assert.deepEqual(reader.stateOf(session).sample, {
    step: 2, promptTokens: 1_800, cacheReadTokens: 1_600, outputTokens: 420, durationMs: 1_500,
  })

  session.append('step/start', { turn: 1, step: 3 })
  session.append('assistant/message', makeAssistantEvent(9, 5_000, 1, 3, {
    inputTokens: 100, outputTokens: 20, totalTokens: 1_020,
  }).data, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 3 })
  assert.equal(total(), 5_890)
  assert.equal(reader.stateOf(session).sample?.promptTokens, 1_000)

  session.append('step/start', { turn: 1, step: 4 })
  session.append('assistant/message', makeAssistantEvent(12, 6_000, 1, 4).data, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 4 })
  assert.equal(reader.stateOf(session).sample, null)
  assert.equal(reader.stateOf(session).missingUsage, true)
  assert.equal(total(), 5_890)
})

test('formatMeterLine renders context ratio, cache percentage, and omits absent fields gracefully', () => {
  const full = formatMeterLine({
    sample: {
      step: 2,
      promptTokens: 1_800,
      cacheReadTokens: 1_638,
      outputTokens: 420,
      durationMs: 1_400,
    },
    cumulativeTokens: 18_400,
    contextTokens: 42_100,
    contextWindow: 128_000,
    turnElapsedMs: 8_500,
  })
  assert.equal(
    full,
    '[meter] ctx 42.1k/128k 33% step 2 1.4s in 1.8k cache 91% out 420 total 18.4k turn 8.5s',
  )

  const minimal = formatMeterLine({
    sample: {
      step: 1,
      promptTokens: 500,
      outputTokens: 100,
    },
    cumulativeTokens: 600,
  })
  assert.equal(minimal, '[meter] step 1 in 500 out 100 total 600')
})
