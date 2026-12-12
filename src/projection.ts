import { lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { TokenUsageProjection } from '@deepseek-ai/dsh-token-meter'
import { z } from 'zod'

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
})

export type MeterState = z.infer<typeof stateSchema>

// DSH owns replay, checkpoints, retry accounting and the four disjoint buckets.
// Only provider totals can account for prompt tokens missing from those buckets.
export const meterProjection = {
  key: '@megapandas/dsh-freehand:meter',
  stateVersion: 2,
  stateSchema,
  init: () => ({ turnStart: 0, stepStart: 0, sample: null, unitemized: 0, missingUsage: false }),
  apply(state, event) {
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
