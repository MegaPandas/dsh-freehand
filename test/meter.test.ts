import assert from 'node:assert/strict'
import test from 'node:test'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import {
  applyMeterEvent,
  createMeterFoldState,
  formatCompactTokens,
  formatElapsedMs,
  formatMeterLine,
} from '../lib/index.js'

function makeAssistantEvent(
  seq: number,
  time: number,
  turn: number,
  step: number,
  usage: { inputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; outputTokens: number },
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
      usage,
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

test('applyMeterEvent accumulates usage across steps and counts retries separately', () => {
  const state = createMeterFoldState()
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

  for (const event of events) applyMeterEvent(state, event)

  assert.equal(state.currentTurn, 1)
  assert.equal(state.turnStartTime, 1_000)
  assert.equal(state.lastAssistantHadToolCalls, false)
  // Step 1: 1200 + Step 2 attempt 1: 1450 + Step 2 retry: 2220 = 4870
  assert.equal(state.totalTokens, 4_870)
  assert.deepEqual(state.latestSample, {
    turn: 1,
    step: 2,
    inputTokens: 200,
    cacheReadTokens: 1_600,
    outputTokens: 420,
    totalTokens: 2_220,
    durationMs: 1_500,
  })
})

test('applyMeterEvent tracks lastAssistantHadToolCalls across tool-call, text, and turn/end events', () => {
  const state = createMeterFoldState()
  applyMeterEvent(state, { type: 'turn/start', seq: SessionSeq(0), time: 1_000, data: { turn: 1 } })
  applyMeterEvent(state, {
    type: 'assistant/message',
    seq: SessionSeq(1),
    time: 1_100,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'tool-call', id: 'call-1' as never, name: 'bash', arguments: '{}' }],
        source: { provider: 'mock', model: 'mock-model' },
      }),
      stream: [],
      usage: { inputTokens: 100, outputTokens: 20 },
    },
  })
  assert.equal(state.lastAssistantHadToolCalls, true)

  applyMeterEvent(state, makeAssistantEvent(2, 1_200, 1, 2, { inputTokens: 150, outputTokens: 10 }))
  assert.equal(state.lastAssistantHadToolCalls, false)

  applyMeterEvent(state, {
    type: 'assistant/message',
    seq: SessionSeq(3),
    time: 1_300,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 3,
      message: createAssistantMessage({
        content: [{ type: 'tool-call', id: 'call-2' as never, name: 'bash', arguments: '{}' }],
        source: { provider: 'mock', model: 'mock-model' },
      }),
      stream: [],
      usage: { inputTokens: 180, outputTokens: 20 },
    },
  })
  assert.equal(state.lastAssistantHadToolCalls, true)

  applyMeterEvent(state, {
    type: 'turn/end',
    seq: SessionSeq(4),
    time: 1_400,
    data: { turn: 1, reason: { kind: 'completed' } },
  })
  assert.equal(state.lastAssistantHadToolCalls, false)
})

test('formatMeterLine renders context ratio, cache percentage, and omits absent fields gracefully', () => {
  const full = formatMeterLine({
    sample: {
      turn: 1,
      step: 2,
      inputTokens: 162,
      cacheReadTokens: 1_638,
      outputTokens: 420,
      totalTokens: 2_220,
      durationMs: 1_400,
    },
    cumulativeTokens: 18_400,
    contextTokens: 42_100,
    contextWindow: 128_000,
    turnElapsedMs: 8_500,
    showContextRatio: true,
  })
  assert.equal(
    full,
    '[meter] ctx: 42.1k/128k (33%) | step 2: +1.8k in (91% cached) / 420 out | total: 18.4k | 1.4s (turn 8.5s)',
  )

  const minimal = formatMeterLine({
    sample: {
      turn: 1,
      step: 1,
      inputTokens: 500,
      outputTokens: 100,
      totalTokens: 600,
    },
    cumulativeTokens: 600,
    showContextRatio: false,
  })
  assert.equal(minimal, '[meter] step 1: +500 in / 100 out | total: 600')
})
