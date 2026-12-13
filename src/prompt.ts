import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type { ResolvedFreehandConfig } from './config.ts'

const GUIDANCE_ORDER = 100

export function registerPrompt(ctx: Context, prompt: ResolvedFreehandConfig['prompt'], meterText?: string): void {
  ctx.systemPrompt.section({
    name: '@megapandas/dsh-freehand:guidance',
    order: GUIDANCE_ORDER,
    complete: prompt.complete,
    interpolate: false,
    text({ toolStep }) {
      const tools = toolStep?.declarations
      const shell = tools?.find(tool => tool.name === 'bash') ?? tools?.find(tool => tool.name === 'pwsh')
      const lines = ['You decide how to accomplish the task.']
      if (shell) {
        lines.push(`Shell: \`${shell.name}\`. Long output may be truncated with a path to the full output.`)
        const properties = shell.parameters.properties
        if (properties && typeof properties === 'object' && 'timeoutMs' in properties) {
          lines.push('`timeoutMs` sets the command timeout in milliseconds.')
        }
      }
      if (meterText) lines.push(meterText)
      if (prompt.extra) lines.push(prompt.extra)
      return lines.join('\n')
    },
  })
}

export function registerMeterGuidance(ctx: Context, prompt: ResolvedFreehandConfig['prompt'], showContextRatio: boolean): void {
  const context = showContextRatio ? 'estimated context occupancy, ' : ''
  const text = `A trailing [meter] reports ${context}last-step usage and session totals.`
  // DSH admits only the complete section. Shadow its base registration while the meter is mounted.
  if (prompt.complete) return registerPrompt(ctx, prompt, text)
  ctx.systemPrompt.section({
    name: '@megapandas/dsh-freehand:meter',
    order: GUIDANCE_ORDER + 1,
    text,
  })
}
