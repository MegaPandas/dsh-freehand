import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { ResolvedFreehandConfig } from './config.ts'

export const PROMPT_SECTION_NAME = '@megapandas/dsh-freehand:guidance'
export const PROMPT_SECTION_ORDER = 100

const BASE_FREEHAND_LINES = [
  'You run inside a minimal bash-first loop; how you inspect, plan, edit, and verify is yours to decide. Work primarily through `bash` and standard shell utilities (`rg`, `sed`, `awk`, `python3`, `git`, scripts).',
  '- Keep command output focused with shell pipes or slicing; when output is truncated, inspect the reported spill file instead of repeating broad commands.',
  '- Set `timeoutMs` on `bash` calls to fit the expected runtime rather than relying on one fixed default.',
] as const

const METER_WITH_CONTEXT_LINE =
  '- A `[meter]` notice before each step reports context occupancy, step token/cache usage, cumulative tokens, and elapsed time; use it to pace work and avoid runaway loops or unnecessary bloat.'

const METER_WITHOUT_CONTEXT_LINE =
  '- A `[meter]` notice before each step reports step token/cache usage, cumulative tokens, and elapsed time; use it to pace work and avoid runaway loops or unnecessary bloat.'

/** Concise, compaction-neutral FreeHand execution guidance. */
export const DEFAULT_FREEHAND_PROMPT = [
  ...BASE_FREEHAND_LINES,
  METER_WITH_CONTEXT_LINE,
].join('\n')

function meterGuidanceLine(meterConfig: ResolvedFreehandConfig['meter']): string | undefined {
  if (!meterConfig.enabled) return undefined
  return meterConfig.showContextRatio ? METER_WITH_CONTEXT_LINE : METER_WITHOUT_CONTEXT_LINE
}

/** Build the final FreeHand guidance text from resolved prompt and meter settings. */
export function buildPromptText(
  promptConfig: ResolvedFreehandConfig['prompt'],
  meterConfig: ResolvedFreehandConfig['meter'] = { enabled: true, showContextRatio: true },
): string {
  const meterLine = meterGuidanceLine(meterConfig)
  const lines = [
    ...BASE_FREEHAND_LINES,
    ...(meterLine === undefined ? [] : [meterLine]),
    ...(promptConfig.extra === undefined ? [] : [promptConfig.extra]),
  ]
  return lines.join('\n')
}

/** Register the FreeHand guidance section on `ctx.systemPrompt`. */
export function registerPrompt(
  ctx: Context,
  promptConfig: ResolvedFreehandConfig['prompt'],
  meterConfig?: ResolvedFreehandConfig['meter'],
): void {
  const text = buildPromptText(promptConfig, meterConfig)
  ctx.systemPrompt.section({
    name: PROMPT_SECTION_NAME,
    order: PROMPT_SECTION_ORDER,
    text,
    interpolate: false,
  })
}
