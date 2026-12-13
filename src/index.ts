/**
 * `@megapandas/dsh-freehand`: FreeHand-style minimalist guidance prompt and
 * per-step resource meter for DeepSeek Harness (compaction-neutral).
 *
 * @module @megapandas/dsh-freehand
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { Config, resolveConfig, type FreehandConfig } from './config.ts'
import { PLUGIN_SOURCE_KIND, registerMeter } from './meter.ts'
import { meterProjection } from './projection.ts'
import { registerPrompt, registerMeterGuidance } from './prompt.ts'

export { Config, Config as schema }
export type { FreehandConfig, MeterConfig, PromptConfig } from './config.ts'
export const name = PLUGIN_SOURCE_KIND

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    '@megapandas/dsh-freehand': { kind: typeof name } & ContextFormed
  }
}

/** Install enabled FreeHand prompt and resource-meter capabilities on `ctx`. */
export function apply(ctx: Context, config: FreehandConfig = {}): void {
  const resolved = resolveConfig(config)

  if (resolved.prompt.enabled) {
    ctx.inject(['systemPrompt'], scope => {
      if (resolved.prompt.complete) scope.systemPrompt.suppressRuntimeContext()
      registerPrompt(scope, resolved.prompt)
    })
  }

  if (resolved.meter.enabled) {
    ctx.inject(['sessionProjections'], async scope => {
      // Keep the step sample ready for the first request after tokenMeter mounts.
      const meter = await scope.sessionProjections.register(meterProjection)
      scope.inject(['tokenMeter'], meterScope => registerMeter(meterScope, resolved.meter, meter))
      if (resolved.prompt.enabled) {
        scope.inject(['systemPrompt', 'tokenMeter'], promptScope => {
          registerMeterGuidance(promptScope, resolved.prompt, resolved.meter.showContextRatio)
        })
      }
    })
  }
}

export default {
  name,
  Config,
  apply,
}
