import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import {
  boundContextSummary,
  createUserMessage,
  lastAssistantStreamChunk,
  type ContextFormed,
  type TokenUsage,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import { SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-token-meter'
import type { ResolvedFreehandConfig } from './config.ts'

export const PLUGIN_SOURCE_KIND = '@megapandas/dsh-freehand'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    '@megapandas/dsh-freehand': { kind: '@megapandas/dsh-freehand' } & ContextFormed
  }
}

/** Usage and wall-time metrics captured from the latest model step. */
export interface StepUsageSnapshot {
  readonly turn: number
  readonly step: number
  readonly inputTokens: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly durationMs?: number
}

/** Incremental per-session fold state derived solely from committed session events. */
export interface MeterFoldState {
  observedSeq: number
  currentTurn: number | null
  turnStartTime: number | null
  openStep: { turn: number; step: number; startTime: number } | null
  totalTokens: number
  lastStepUsage: { turn: number; step: number; totalTokens: number } | null
  latestSample: StepUsageSnapshot | null
  lastAssistantHadToolCalls: boolean
}

/** Inputs required to render one single-line `[meter]` footer. */
export interface MeterRenderInput {
  readonly sample: StepUsageSnapshot
  readonly cumulativeTokens: number
  readonly contextTokens?: number
  readonly contextWindow?: number
  readonly turnElapsedMs?: number
  readonly showContextRatio: boolean
}

/** Create an empty initial fold state for a session. */
export function createMeterFoldState(): MeterFoldState {
  return {
    observedSeq: 0,
    currentTurn: null,
    turnStartTime: null,
    openStep: null,
    totalTokens: 0,
    lastStepUsage: null,
    latestSample: null,
    lastAssistantHadToolCalls: false,
  }
}

function billedUsageTokens(usage: TokenUsage): number {
  return usage.inputTokens
    + (usage.cacheReadTokens ?? 0)
    + (usage.cacheWriteTokens ?? 0)
    + usage.outputTokens
}

function extractUsage(event: SessionEvent): TokenUsage | undefined {
  if (event.type === 'assistant/message' && event.data.usage !== undefined) {
    return event.data.usage
  }
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') {
    return undefined
  }
  return lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
}

/** Advance fold state with one committed session event in log order. */
export function applyMeterEvent(state: MeterFoldState, event: SessionEvent): void {
  switch (event.type) {
    case 'turn/start':
      state.currentTurn = event.data.turn
      state.turnStartTime = event.time
      state.lastAssistantHadToolCalls = false
      break

    case 'step/start':
      state.openStep = {
        turn: event.data.turn,
        step: event.data.step,
        startTime: event.time,
      }
      break

    case 'assistant/attempt':
    case 'assistant/message': {
      if (event.type === 'assistant/message') {
        state.lastAssistantHadToolCalls = event.data.message.content.some(
          block => block.type === 'tool-call',
        )
      }
      const usage = extractUsage(event)
      if (usage === undefined) break
      const { turn, step } = event.data
      const stepTotal = billedUsageTokens(usage)
      const previous = state.lastStepUsage?.turn === turn && state.lastStepUsage.step === step
        ? state.lastStepUsage.totalTokens
        : 0
      state.totalTokens = Math.max(0, state.totalTokens - previous + stepTotal)
      state.lastStepUsage = { turn, step, totalTokens: stepTotal }

      const durationMs = state.openStep?.turn === turn && state.openStep.step === step
        ? Math.max(0, event.time - state.openStep.startTime)
        : undefined
      state.latestSample = {
        turn,
        step,
        inputTokens: usage.inputTokens,
        ...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
        ...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
        outputTokens: usage.outputTokens,
        totalTokens: stepTotal,
        ...(durationMs === undefined ? {} : { durationMs }),
      }
      break
    }

    case 'step/end':
      if (state.openStep?.turn === event.data.turn && state.openStep.step === event.data.step) {
        const stepDurationMs = Math.max(0, event.time - state.openStep.startTime)
        if (state.latestSample?.turn === event.data.turn && state.latestSample.step === event.data.step) {
          state.latestSample = { ...state.latestSample, durationMs: stepDurationMs }
        }
        state.openStep = null
      }
      break

    case 'turn/end':
      state.openStep = null
      state.lastAssistantHadToolCalls = false
      break

    default: {
      // `llm/retry-started` is declared by optional `@deepseek-ai/dsh-llm-retry`;
      // resetting the replacement slot ensures retried attempts count separately.
      const retryEvent = event as { type: string; data?: { turn?: unknown; step?: unknown } }
      if (
        retryEvent.type === 'llm/retry-started'
        && state.lastStepUsage !== null
        && retryEvent.data?.turn === state.lastStepUsage.turn
        && retryEvent.data?.step === state.lastStepUsage.step
      ) {
        state.lastStepUsage = null
      }
      break
    }
  }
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

  const promptTokens = input.sample.inputTokens
    + (input.sample.cacheReadTokens ?? 0)
    + (input.sample.cacheWriteTokens ?? 0)
  const inLabel = formatCompactTokens(promptTokens)
  const outLabel = formatCompactTokens(input.sample.outputTokens)
  if (input.sample.cacheReadTokens !== undefined && promptTokens > 0) {
    const cachePct = Math.round((input.sample.cacheReadTokens / promptTokens) * 100)
    parts.push(`step ${input.sample.step}: +${inLabel} in (${cachePct}% cached) / ${outLabel} out`)
  } else {
    parts.push(`step ${input.sample.step}: +${inLabel} in / ${outLabel} out`)
  }

  parts.push(`total: ${formatCompactTokens(input.cumulativeTokens)}`)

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

function syncSessionFold(session: Session, states: WeakMap<Session, MeterFoldState>): MeterFoldState {
  let state = states.get(session)
  if (state === undefined) {
    state = createMeterFoldState()
    states.set(session, state)
  }
  while (state.observedSeq < session.seq) {
    // oxlint-disable-next-line typescript/no-deprecated -- Incremental replay over durable session events.
    const event = session.eventAt(SessionSeq(state.observedSeq))
    if (event !== undefined) applyMeterEvent(state, event)
    state.observedSeq += 1
  }
  return state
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
export function registerMeter(ctx: Context, meterConfig: ResolvedFreehandConfig['meter']): void {
  const states = new WeakMap<Session, MeterFoldState>()

  // Prepend so our read after `await next()` observes post-compaction surface pressure.
  ctx.on('agent/pre-step', async (
    { agent, turn, step, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision

    const fold = syncSessionFold(agent.session, states)
    // Preserve the loop's empty-initial-turn and empty-post-stop fast paths without waking the model.
    if (decision.messages.length === 0 && (step === 1 || !fold.lastAssistantHadToolCalls)) {
      return decision
    }
    if (fold.latestSample === null) return decision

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
    const turnElapsedMs = step > 1 && fold.currentTurn === turn && fold.turnStartTime !== null
      ? Math.max(0, Date.now() - fold.turnStartTime)
      : undefined

    const line = formatMeterLine({
      sample: fold.latestSample,
      cumulativeTokens: fold.totalTokens,
      ...(contextTokens === undefined ? {} : { contextTokens }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(turnElapsedMs === undefined ? {} : { turnElapsedMs }),
      showContextRatio: meterConfig.showContextRatio,
    })

    return {
      ...decision,
      messages: [...decision.messages, buildMeterNotice(line)],
    }
  }, { prepend: true })
}
