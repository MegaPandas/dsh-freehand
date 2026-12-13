import z from '@deepseek-ai/schemastery'

/** Configuration for the FreeHand system prompt contribution. */
export interface PromptConfig {
  /** Whether to contribute the FreeHand guidance section to `ctx.systemPrompt` (default `true`). */
  enabled?: boolean
  /** Use FreeHand as the entire system prompt in the dedicated preset. */
  complete?: boolean
  /** Optional extra environment instructions appended to the FreeHand guidance section. */
  extra?: string
}

/** Configuration for the per-step resource meter notice. */
export interface MeterConfig {
  /** Whether to inject a `[meter]` summary notice before each model step (default `true`). */
  enabled?: boolean
  /** Whether to include estimated context usage and the available window (default `true`). */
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
    readonly complete: boolean
    readonly extra?: string
  }
  readonly meter: {
    readonly enabled: boolean
    readonly showContextRatio: boolean
  }
}

export const Config: z<FreehandConfig> = z.object({
  prompt: z.object({
    enabled: z.boolean().default(true).i18n({
      en: 'Include guidance based on the shell tools available at each step.',
      zh: '根据每步可用的 Shell 工具提供执行引导。',
    }),
    complete: z.boolean().default(false).i18n({
      en: 'Use FreeHand as the entire system prompt and omit optional runtime context.',
      zh: '仅使用 FreeHand 系统提示词，省略可选运行环境上下文。',
    }),
    extra: z.string().i18n({
      en: 'Append these instructions to the guidance sent to the model. Omit secrets.',
      zh: '将附加说明随执行引导发送给模型。请勿填写密钥等敏感信息。',
    }),
  }).default({ enabled: true, complete: false }),
  meter: z.object({
    enabled: z.boolean().default(true).i18n({
      en: 'Include the previous step’s token usage and timing in the next model request.',
      zh: '在下次模型请求中附上上一步的 Token 用量和耗时。',
    }),
    showContextRatio: z.boolean().default(true).i18n({
      en: 'Include estimated context usage and, when known, the window size and percentage used.',
      zh: '显示上下文用量估算值，已知窗口大小时同时显示容量和占用比例。',
    }),
  }).default({ enabled: true, showContextRatio: true }),
})

/** Normalize optional plugin config fields into immutable resolved settings. */
export function resolveConfig(config: FreehandConfig = {}): ResolvedFreehandConfig {
  const rawExtra = config.prompt?.extra?.trim()
  return {
    prompt: {
      enabled: config.prompt?.enabled ?? true,
      complete: config.prompt?.complete ?? false,
      ...(rawExtra !== undefined && rawExtra.length > 0 ? { extra: rawExtra } : {}),
    },
    meter: {
      enabled: config.meter?.enabled ?? true,
      showContextRatio: config.meter?.showContextRatio ?? true,
    },
  }
}
