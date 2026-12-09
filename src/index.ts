/**
 * `@megapandas/dsh-freehand`: FreeHand-style minimalist guidance prompt and
 * per-step resource meter for DeepSeek Harness (compaction-neutral).
 *
 * @module @megapandas/dsh-freehand
 */

import type { Context } from '@deepseek-ai/cordis'
import { Config, resolveConfig, type FreehandConfig } from './config.ts'
import { registerMeter } from './meter.ts'
import { registerPrompt } from './prompt.ts'

export { Config, resolveConfig } from './config.ts'
export type { FreehandConfig, MeterConfig, PromptConfig, ResolvedFreehandConfig } from './config.ts'
export {
  buildPromptText,
  DEFAULT_FREEHAND_PROMPT,
  PROMPT_SECTION_NAME,
  PROMPT_SECTION_ORDER,
  registerPrompt,
} from './prompt.ts'
export {
  applyMeterEvent,
  createMeterFoldState,
  formatCompactTokens,
  formatElapsedMs,
  formatMeterLine,
  PLUGIN_SOURCE_KIND,
  registerMeter,
} from './meter.ts'
export type { MeterFoldState, MeterRenderInput, StepUsageSnapshot } from './meter.ts'

export const name = '@megapandas/dsh-freehand'
export { Config as schema }

/** Install enabled FreeHand prompt and resource-meter capabilities on `ctx`. */
export function apply(ctx: Context, config: FreehandConfig = {}): void {
  const resolved = resolveConfig(config)

  if (resolved.prompt.enabled) {
    ctx.inject(['systemPrompt'], (scopedCtx) => {
      registerPrompt(scopedCtx, resolved.prompt, resolved.meter)
    })
  }

  if (resolved.meter.enabled) {
    ctx.inject(['tokenMeter'], (scopedCtx) => {
      registerMeter(scopedCtx, resolved.meter)
    })
  }
}

export default {
  name,
  Config,
  apply,
}
