import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type { ResolvedFreehandConfig } from './config.ts'

const GUIDANCE_ORDER = 100

export function registerPrompt(ctx: Context, prompt: ResolvedFreehandConfig['prompt']): void {
  ctx.systemPrompt.section({
    name: '@megapandas/dsh-freehand:guidance',
    order: GUIDANCE_ORDER,
    interpolate: false,
    text({ scope, toolSet }) {
      const tools = toolSet?.view(scope)
      const shell = tools?.get('bash') ?? tools?.get('pwsh')
      const lines = ['Choose how to inspect, plan, edit, and verify. Keep output focused.']
      if (shell) {
        lines.push(`Work primarily through \`${shell.name}\`. Filter long output and inspect any reported spill file.`)
        const properties = shell.parameters.properties
        if (properties && typeof properties === 'object' && 'timeoutMs' in properties) {
          lines.push('Set `timeoutMs` to fit the expected runtime.')
        }
      }
      if (prompt.extra) lines.push(prompt.extra)
      return lines.join('\n')
    },
  })
}

export function registerMeterGuidance(ctx: Context, showContextRatio: boolean): void {
  const context = showContextRatio ? 'estimated context occupancy, ' : ''
  ctx.systemPrompt.section({
    name: '@megapandas/dsh-freehand:meter',
    order: GUIDANCE_ORDER + 1,
    text: `When available, use [meter] to pace work. It reports ${context}previous step usage, cache hits, cumulative tokens and elapsed time.`,
  })
}
