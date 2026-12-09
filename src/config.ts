import z from '@deepseek-ai/schemastery'

/** Configuration for the FreeHand system prompt contribution. */
export interface PromptConfig {
  /** Whether to contribute the FreeHand guidance section to `ctx.systemPrompt` (default `true`). */
  enabled?: boolean
  /** Optional extra environment instructions appended to the FreeHand guidance section. */
  extra?: string
}

/** Configuration for the per-step resource meter notice. */
export interface MeterConfig {
  /** Whether to inject a `[meter]` summary notice before each model step (default `true`). */
  enabled?: boolean
  /** Whether to include `ctx: <used>/<window> (<pct>%)` in the meter line (default `true`). */
  showContextRatio?: boolean
}

/** Root configuration for `@megapandas/dsh-freehand`. */
export interface FreehandConfig {
  prompt?: PromptConfig
  meter?: MeterConfig
}

/** Fully resolved configuration with all defaults applied. */
export interface ResolvedFreehandConfig {
  readonly prompt: {
    readonly enabled: boolean
    readonly extra?: string
  }
  readonly meter: {
    readonly enabled: boolean
    readonly showContextRatio: boolean
  }
}

export const Config: z<FreehandConfig> = z.object({
  prompt: z.object({
    enabled: z.boolean().default(true),
    extra: z.string(),
  }).default({ enabled: true }),
  meter: z.object({
    enabled: z.boolean().default(true),
    showContextRatio: z.boolean().default(true),
  }).default({ enabled: true, showContextRatio: true }),
})

/** Normalize optional plugin config fields into immutable resolved settings. */
export function resolveConfig(config: FreehandConfig = {}): ResolvedFreehandConfig {
  const rawExtra = config.prompt?.extra?.trim()
  return {
    prompt: {
      enabled: config.prompt?.enabled ?? true,
      ...(rawExtra !== undefined && rawExtra.length > 0 ? { extra: rawExtra } : {}),
    },
    meter: {
      enabled: config.meter?.enabled ?? true,
      showContextRatio: config.meter?.showContextRatio ?? true,
    },
  }
}
