import { lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm'
import { isReplacementSurfaceEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { TokenUsageProjection } from '@deepseek-ai/dsh-token-meter'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { z } from 'zod'

export const PLUGIN_SOURCE_KIND = '@megapandas/dsh-freehand'

const sampleSchema = z.object({
  step: z.number(),
  promptTokens: z.number(),
  cacheReadTokens: z.number().optional(),
  outputTokens: z.number(),
  durationMs: z.number().optional(),
})

export type StepUsageSnapshot = z.infer<typeof sampleSchema>

const stateSchema = z.object({
  turnStart: z.number(),
  stepStart: z.number(),
  sample: sampleSchema.nullable(),
  unitemized: z.number(),
  missingUsage: z.boolean(),
  notice: z.object({ seq: z.number().int().nonnegative().transform(SessionSeq), tokens: z.number() }).nullable(),
})

export type MeterState = z.infer<typeof stateSchema>

// DSH owns replay, checkpoints, retry accounting and the four disjoint buckets.
// Only provider totals can account for prompt tokens missing from those buckets.
export const meterProjection = {
  key: '@megapandas/dsh-freehand:meter',
  stateVersion: 1,
  stateSchema,
  init: () => ({ turnStart: 0, stepStart: 0, sample: null, unitemized: 0, missingUsage: false, notice: null }),
  apply(state, event) {
    if (event.type === 'user/message' && event.data.source.kind === PLUGIN_SOURCE_KIND) {
      return { ...state, notice: { seq: event.seq, tokens: estimateMessage(event.data) } }
    }
    if (state.notice && isReplacementSurfaceEvent(event) && event.sourceEventSeqs?.includes(state.notice.seq)) {
      return { ...state, notice: null }
    }
    switch (event.type) {
      case 'turn/start':
        return { ...state, turnStart: event.time }
      case 'step/start':
        return { ...state, stepStart: event.time, sample: null }
      case 'assistant/attempt':
      case 'assistant/message': {
        const usage = (event.type === 'assistant/message' ? event.data.usage : undefined)
          ?? lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
        if (!usage) return { ...state, sample: null, missingUsage: true }
        const known = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
        const promptTokens = usage.totalTokens === undefined ? known : usage.totalTokens - usage.outputTokens
        return {
          ...state,
          unitemized: state.unitemized + (promptTokens - known),
          sample: event.type === 'assistant/attempt' ? null : {
            step: event.data.step,
            promptTokens,
            ...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
            outputTokens: usage.outputTokens,
          },
        }
      }
      case 'step/end':
        if (!state.sample) return state
        return {
          ...state,
          sample: { ...state.sample, durationMs: Math.max(0, event.time - state.stepStart) },
        }
      default:
        return state
    }
  },
} satisfies ProjectionDefinition<'@megapandas/dsh-freehand:meter', MeterState>

export function cumulativeTokens(usage: TokenUsageProjection, state: MeterState): number {
  return usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
    + usage.outputTokens + state.unitemized
}
