import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import {
  boundContextSummary,
  createUserMessage,
  type ContextFormed,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-token-meter'
import { cumulativeTokens, usageProjection, type StepUsageSnapshot } from './usage.ts'
import type { ResolvedFreehandConfig } from './config.ts'

export const PLUGIN_SOURCE_KIND = '@megapandas/dsh-freehand'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    '@megapandas/dsh-freehand': { kind: '@megapandas/dsh-freehand' } & ContextFormed
  }
}

/** Inputs required to render one single-line `[meter]` footer. */
export interface MeterRenderInput {
  readonly sample: StepUsageSnapshot
  readonly cumulativeTokens: number
  readonly missingUsage?: boolean
  readonly contextTokens?: number
  readonly contextWindow?: number
  readonly turnElapsedMs?: number
  readonly showContextRatio: boolean
}

/** Format token counts compactly (e.g. `850`, `1.8k`, `42.1k`, `1.25M`). */
export function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens))
  if (safe < 1000) return String(safe)
  if (safe < 999_950) {
    return `${(safe / 1000).toFixed(1).replace(/\.0$/, '')}k`
  }
  return `${(safe / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
}

/** Format elapsed milliseconds into a short human-readable duration. */
export function formatElapsedMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms))
  if (safe < 1000) return `${safe}ms`
  if (safe < 60_000) return `${(safe / 1000).toFixed(1)}s`
  const minutes = Math.floor(safe / 60_000)
  const seconds = Math.round((safe % 60_000) / 1000)
  return seconds === 60 ? `${minutes + 1}m0s` : `${minutes}m${seconds}s`
}

/** Render a concise single-line `[meter]` status notice for the model. */
export function formatMeterLine(input: MeterRenderInput): string {
  const parts: string[] = []

  if (input.showContextRatio && input.contextTokens !== undefined) {
    const used = formatCompactTokens(input.contextTokens)
    if (input.contextWindow !== undefined && input.contextWindow > 0) {
      const pct = Math.round((input.contextTokens / input.contextWindow) * 100)
      parts.push(`ctx: ${used}/${formatCompactTokens(input.contextWindow)} (${pct}%)`)
    } else {
      parts.push(`ctx: ${used}`)
    }
  }

  const { promptTokens } = input.sample
  const inLabel = formatCompactTokens(promptTokens)
  const outLabel = formatCompactTokens(input.sample.outputTokens)
  if (input.sample.cacheReadTokens !== undefined && promptTokens > 0) {
    const cachePct = Math.round((input.sample.cacheReadTokens / promptTokens) * 100)
    parts.push(`step ${input.sample.step}: +${inLabel} in (${cachePct}% cached) / ${outLabel} out`)
  } else {
    parts.push(`step ${input.sample.step}: +${inLabel} in / ${outLabel} out`)
  }

  parts.push(`total: ${input.missingUsage ? '≥' : ''}${formatCompactTokens(input.cumulativeTokens)}`)

  if (input.sample.durationMs !== undefined) {
    const stepTime = formatElapsedMs(input.sample.durationMs)
    if (input.turnElapsedMs !== undefined) {
      parts.push(`${stepTime} (turn ${formatElapsedMs(input.turnElapsedMs)})`)
    } else {
      parts.push(stepTime)
    }
  }

  return `[meter] ${parts.join(' | ')}`
}

function buildMeterNotice(line: string): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: line }],
    source: {
      kind: PLUGIN_SOURCE_KIND,
      form: 'notice',
      summary: boundContextSummary(line),
    },
  })
}

/** Register the pre-step resource meter listener on `ctx`. */
export async function registerMeter(ctx: Context, meterConfig: ResolvedFreehandConfig['meter']): Promise<void> {
  const usage = await ctx.sessionProjections.register(usageProjection)

  // Prepend so our read after `await next()` observes post-compaction surface pressure.
  ctx.on('agent/pre-step', async (
    { agent, messages, step, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    // Mirror DSH model-selection notices: never revive a filtered offer.
    if (!decision.messages.length && (step === 1 || messages.length > 0)) return decision

    const state = usage.stateOf(agent.session)
    if (!state.sample) return decision
    const { tokenUsage } = ctx.sessionProjections.snapshot(agent.session, ['tokenUsage']).values
    if (!tokenUsage) return decision

    let contextTokens: number | undefined
    let contextWindow: number | undefined
    if (meterConfig.showContextRatio) {
      const pendingTokens = decision.messages.reduce(
        (sum, message) => sum + ctx.tokenMeter.estimateMessage(message),
        0,
      )
      contextTokens = ctx.tokenMeter.measure(agent.session).totalTokens + pendingTokens
      contextWindow = ctx.tokenMeter.contextPressure(agent.session).contextWindow
    }
    const line = formatMeterLine({
      sample: state.sample,
      cumulativeTokens: cumulativeTokens(tokenUsage, state),
      missingUsage: state.missingUsage,
      ...(contextTokens === undefined ? {} : { contextTokens }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(step > 1 ? { turnElapsedMs: Math.max(0, Date.now() - state.turnStart) } : {}),
      showContextRatio: meterConfig.showContextRatio,
    })

    return {
      ...decision,
      messages: [...decision.messages, buildMeterNotice(line)],
    }
  }, { prepend: true })
}
