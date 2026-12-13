import type { TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage, type LlmAdapter } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import freehandPlugin, { type FreehandConfig } from '@megapandas/dsh-freehand'

export function user(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

export async function startAgent(t: TestContext, adapter: LlmAdapter, config: FreehandConfig = {}, withMeter = true) {
  const ctx = new Context()
  const forks: Array<{ dispose(): Promise<void> }> = []
  t.after(async () => {
    for (const fork of forks.reverse()) await fork.dispose()
  })
  for (const plugin of [
    Timer, SessionStore, SessionData, SessionProjectionRegistry, LlmRuntime, AgentRegistry, SystemPrompt,
    ToolRuntime, NativeToolRegistry, ...(withMeter ? [TokenMeter] : []), AgentLoop,
  ]) forks.push(await ctx.plugin(plugin))
  forks.push(await ctx.plugin(freehandPlugin, config))
  ctx.llm.registerAdapter(['mock'], adapter)
  const handle = await ctx.agents.create({
    sessionId: SessionId('freehand'),
    agentOptions: { provider: 'mock', model: 'mock-model' },
  })
  forks.push(handle)
  return { ctx, agent: handle.agent }
}
