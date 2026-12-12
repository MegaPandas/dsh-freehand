import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { evaluatePluginCompatibility, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, {
  LlmAdapter,
  createUserMessage,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import { SessionId, SessionStore, type SessionSeq } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import freehandPlugin, { PLUGIN_SOURCE_KIND } from '../lib/index.js'
import { startAgent, user } from './harness.ts'

class ScriptedLlmAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private callIndex = 0

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, context: { contextWindow: 128_000 } }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    this.callIndex += 1

    if (this.callIndex === 1) {
      const callId = brandString<ToolCallId>('call-1')
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id: callId, name: 'echo', arguments: JSON.stringify({ text: 'hello' }) },
      }
      yield {
        type: 'usage',
        usage: { inputTokens: 1_000, cacheReadTokens: 0, outputTokens: 80 },
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }

    if (this.callIndex === 2) {
      yield { type: 'text-delta', index: 0, text: 'done step 2' }
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'text', text: 'done step 2' },
      }
      yield {
        type: 'usage',
        usage: { inputTokens: 200, cacheReadTokens: 1_000, outputTokens: 40 },
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }

    yield { type: 'text-delta', index: 0, text: 'done turn 2' }
    yield {
      type: 'block-end',
      index: 0,
      block: { type: 'text', text: 'done turn 2' },
    }
    yield {
      type: 'usage',
      usage: { inputTokens: 300, cacheReadTokens: 1_200, outputTokens: 30 },
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

test('DSH integration: injects FreeHand prompt and per-step meter notice without modifying tool results', async () => {
  const ctx = new Context()
  const adapter = new ScriptedLlmAdapter()
  const forks: Array<{ dispose(): Promise<void> }> = []

  try {
    forks.push(await ctx.plugin(Timer))
    forks.push(await ctx.plugin(SessionStore))
    forks.push(await ctx.plugin(SessionProjectionRegistry))
    forks.push(await ctx.plugin(LlmRuntime))
    forks.push(await ctx.plugin(AgentRegistry))
    forks.push(await ctx.plugin(SystemPrompt, { personaPrefix: 'Test agent.' }))
    forks.push(await ctx.plugin(ToolRuntime))
    forks.push(await ctx.plugin(NativeToolExecutor))
    forks.push(await ctx.plugin(TokenMeter))
    forks.push(await ctx.plugin(AgentLoop))
    forks.push(await ctx.plugin(freehandPlugin))

    ctx.llm.registerAdapter(['mock'], adapter)
    ctx.tools.register(defineTool({
      name: 'echo',
      description: 'Echo text.',
      parameters: {
        text: { type: 'string', required: true },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args) {
        return args.text
      },
    }))

    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-e2e-session'),
      agentOptions: { provider: 'mock', model: 'mock-model' },
    })

    try {
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Run echo' }],
        source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()

      // Turn 1 had 2 model steps (tool call -> final answer).
      assert.equal(adapter.requests.length, 2)

      // Step 1: system prompt includes FreeHand guidance; no meter notice yet before first LLM call.
      const req1 = adapter.requests[0]!
      const systemMsg = req1.messages.find(msg => msg.role === 'system')
      assert.ok(systemMsg)
      const systemText = systemMsg.content
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('\n')
      assert.match(systemText, /Work primarily through `bash`/)
      assert.equal(
        req1.messages.filter(msg => msg.role === 'user' && msg.source.kind === PLUGIN_SOURCE_KIND).length,
        0,
      )

      // Step 2: tool result remains untouched and a [meter] user notice is appended before the second call.
      const req2 = adapter.requests[1]!
      const toolMsg = req2.messages.find(msg => msg.role === 'tool')
      assert.ok(toolMsg)
      assert.deepEqual(toolMsg.content, [{ type: 'text', text: 'hello' }])

      const step2Meters = req2.messages.filter(
        msg => msg.role === 'user' && msg.source.kind === PLUGIN_SOURCE_KIND,
      )
      assert.equal(step2Meters.length, 1)
      const meterBlock = step2Meters[0]!.content[0]
      assert.equal(meterBlock?.type, 'text')
      assert.match(meterBlock.text, /^\[meter\] ctx: .*\/128k \(\d+%\) \| step 1: \+1k in \(0% cached\) \/ 80 out \| total: 1\.1k \| /)

      // Turn 2: single step after a tool-less turn still receives updated meter from step 2.
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Follow up' }],
        source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()

      assert.equal(adapter.requests.length, 3)
      const req3 = adapter.requests[2]!
      const turn2Meters = req3.messages.filter(
        msg => msg.role === 'user' && msg.source.kind === PLUGIN_SOURCE_KIND,
      )
      assert.equal(turn2Meters.length, 1)
      const latestMeterBlock = turn2Meters[0]!.content[0]
      assert.equal(latestMeterBlock?.type, 'text')
      assert.match(latestMeterBlock.text, /^\[meter\] ctx: .*\/128k \(\d+%\) \| step 2: \+1\.2k in \(83% cached\) \/ 40 out \| total: 2\.3k \| /)
    } finally {
      await handle.dispose()
    }
  } finally {
    for (const fork of [...forks].reverse()) {
      await fork.dispose()
    }
  }
})

class TextAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  omitUsage = false
  usage = { inputTokens: 4_000, outputTokens: 100, totalTokens: 4_100 }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, context: { contextWindow: model === 'small' ? 8_000 : 128_000 } }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
    if (!this.omitUsage) yield { type: 'usage', usage: this.usage }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function meterLines(request: GenerateOptions) {
  return request.messages
    .filter(message => message.source.kind === PLUGIN_SOURCE_KIND)
    .map(message => {
      const block = message.content[0]
      assert.equal(block?.type, 'text')
      return block.text
    })
}

test('30 turns retain the transcript with only the current notice in each model request', async t => {
  const adapter = new TextAdapter()
  const { agent } = await startAgent(t, adapter)
  const inputs = []
  for (let turn = 1; turn <= 30; turn++) {
    const message = user(`Turn ${turn}`)
    inputs.push(message.id)
    agent.followup(message)
    await agent.whenIdle()
    assert.equal(adapter.requests.length, turn)
    const request = adapter.requests.at(-1)!
    assert.equal(meterLines(request).length, turn === 1 ? 0 : 1)
    assert.deepEqual(request.messages.filter(m => m.source.kind === 'user').map(m => m.id), inputs)
    assert.equal(request.messages.filter(m => m.role === 'assistant').length, turn - 1)
  }
  assert.match(meterLines(adapter.requests.at(-1)!)[0]!, /total: 118\.9k/)
})

test('route switches omit stale capacity and missing usage retires the old notice', async t => {
  const adapter = new TextAdapter()
  // The provider reports an aggregate prompt of 4k with only 100 uncached tokens itemized.
  adapter.usage = { inputTokens: 100, outputTokens: 100, totalTokens: 4_100 }
  const { agent } = await startAgent(t, adapter)
  for (let turn = 1; turn <= 5; turn++) {
    if (turn === 2) agent.model.select({ provider: 'mock', model: 'small' })
    adapter.omitUsage = turn === 3
    agent.followup(user('hi'))
    await agent.whenIdle()
  }
  assert.equal(adapter.requests.length, 5)
  const lines = adapter.requests.map(meterLines)
  assert.match(lines[1]![0]!, /^\[meter\] ctx: 4k \|/)
  assert.match(lines[2]![0]!, /^\[meter\] ctx: 4k\/8k \(50%\)/)
  assert.deepEqual(lines[3], [])
  assert.match(lines[4]![0]!, /total: ≥12\.3k/)
})

test('a downstream replacement of the previous notice survives the next meter update', async t => {
  const adapter = new TextAdapter()
  const { ctx, agent } = await startAgent(t, adapter, { meter: { showContextRatio: false } })
  const summary = user('retained summary')
  let notice: SessionSeq | undefined
  ctx.on('session/event', (_, event) => {
    if (event.type === 'user/message' && event.data.source.kind === PLUGIN_SOURCE_KIND) notice = event.seq
  })
  ctx.on('agent/pre-step', async ({ turn }, next) => {
    if (turn === 3) {
      assert.ok(notice !== undefined)
      agent.session.append('user/message', summary, {
        surfaceOp: { op: 'replace', startSeq: notice, endSeq: notice },
        sourceEventSeqs: [notice],
      })
    }
    return next()
  })
  for (let turn = 1; turn <= 3; turn++) {
    agent.followup(user('hi'))
    await agent.whenIdle()
  }
  assert.equal(adapter.requests.length, 3)
  assert.ok(adapter.requests[2]!.messages.some(m => m.id === summary.id))
  const lines = meterLines(adapter.requests[2]!)
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /^\[meter\] step 1: .*total: 8\.2k/)
})

test('bundle manifest and cordis.patch.yml pass DSH compatibility and patch loading', () => {
  const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
    name: string
    dsh?: { bundle?: { patch?: string } }
    engines?: { dsh?: string }
  }
  assert.equal(pkg.name, '@megapandas/dsh-freehand')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.ok(pkg.engines?.dsh)
  assert.equal(evaluatePluginCompatibility(pkg, {}, '0.2.2-rc.5'), undefined)

  const patches = loadOverlayPatches('dsh', resolve('cordis.patch.yml'))
  assert.ok(patches.length > 0)

  const patch = readFileSync(resolve('cordis.patch.yml'), 'utf8')
  assert.match(patch, /id:\s*preset-freehand/)
  assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-agent-preset['"]/)
  assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-tool-bash['"]/)
  assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-compaction-basic['"]/)
  assert.match(patch, /name:\s*['"]@megapandas\/dsh-freehand['"]/)
  assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-tool-fs['"]/)
  assert.match(patch, /read:\s*false/)
  assert.match(patch, /readImage:\s*true/)
  assert.match(patch, /write:\s*false/)
  assert.match(patch, /edit:\s*false/)
  assert.doesNotMatch(patch, /tool-fs-search/)
  assert.doesNotMatch(patch, /complete:\s*true/)

  assert.ok(loadOverlayPatches('dsh', resolve('examples/cordis.patch.yml')).length > 0)
  assert.ok(loadOverlayPatches('dsh', resolve('examples/cordis.billion.yml')).length > 0)
})

test('plugin suppresses prompt section and meter notices when disabled', async () => {
  const ctx = new Context()
  const adapter = new ScriptedLlmAdapter()
  const forks: Array<{ dispose(): Promise<void> }> = []

  try {
    forks.push(await ctx.plugin(Timer))
    forks.push(await ctx.plugin(SessionStore))
    forks.push(await ctx.plugin(SessionProjectionRegistry))
    forks.push(await ctx.plugin(LlmRuntime))
    forks.push(await ctx.plugin(AgentRegistry))
    forks.push(await ctx.plugin(SystemPrompt, { personaPrefix: 'Test agent.' }))
    forks.push(await ctx.plugin(ToolRuntime))
    forks.push(await ctx.plugin(NativeToolExecutor))
    forks.push(await ctx.plugin(TokenMeter))
    forks.push(await ctx.plugin(AgentLoop))
    forks.push(await ctx.plugin(freehandPlugin, {
      prompt: { enabled: false },
      meter: { enabled: false },
    }))

    ctx.llm.registerAdapter(['mock'], adapter)
    ctx.tools.register(defineTool({
      name: 'echo',
      description: 'Echo text.',
      parameters: { text: { type: 'string', required: true } },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args) {
        return args.text
      },
    }))

    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-disabled-session'),
      agentOptions: { provider: 'mock', model: 'mock-model' },
    })

    try {
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Run echo' }],
        source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()

      assert.equal(adapter.requests.length, 2)
      for (const req of adapter.requests) {
        const systemMsg = req.messages.find(msg => msg.role === 'system')
        const systemText = (systemMsg?.content ?? [])
          .filter(block => block.type === 'text')
          .map(block => block.text)
          .join('\n')
        assert.doesNotMatch(systemText, /Work primarily through `bash`/)
        assert.equal(
          req.messages.filter(msg => msg.role === 'user' && msg.source.kind === PLUGIN_SOURCE_KIND).length,
          0,
        )
      }
    } finally {
      await handle.dispose()
    }
  } finally {
    for (const fork of [...forks].reverse()) {
      await fork.dispose()
    }
  }
})

test('meter does not restart a turn concluded by a tool after steering is filtered', async t => {
  const adapter = new ScriptedLlmAdapter()
  const { ctx, agent } = await startAgent(t, adapter)
  let calls = 0
  ctx.tools.register(defineTool({
    name: 'echo',
    description: 'Finish the turn.',
    parameters: { text: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(args, exec) {
      calls++
      agent.steer(user('transient steering'))
      exec.concludeTurn()
      return args.text
    },
  }))
  let filtered = false
  ctx.on('agent/pre-step', ({ step }, next) => {
    if (step !== 2) return next()
    filtered = true
    return Promise.resolve({ kind: 'enter' as const, messages: [] })
  })
  agent.followup(user('finish'))
  await agent.whenIdle()
  assert.equal(filtered, true)
  assert.equal(calls, 1)
  assert.equal(adapter.requests.length, 1)
})

test('meter skips emptied post-stop steering steps and counts pending decision messages in ctx', async () => {
  class StopThenTurn2Adapter extends LlmAdapter {
    readonly requests: GenerateOptions[] = []
    private callIndex = 0
    onFirstCall?: () => void

    override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return { provider, id: model, name: model, context: { contextWindow: 128_000 } }
    }

    override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      this.requests.push(options)
      this.callIndex += 1
      if (this.callIndex === 1) {
        this.onFirstCall?.()
        yield { type: 'text-delta', index: 0, text: 'first stop' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'first stop' } }
        yield { type: 'usage', usage: { inputTokens: 200, outputTokens: 20 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: 'second stop' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'second stop' } }
      yield { type: 'usage', usage: { inputTokens: 800, outputTokens: 20 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }

  const ctx = new Context()
  const adapter = new StopThenTurn2Adapter()
  const forks: Array<{ dispose(): Promise<void> }> = []

  try {
    forks.push(await ctx.plugin(Timer))
    forks.push(await ctx.plugin(SessionStore))
    forks.push(await ctx.plugin(SessionProjectionRegistry))
    forks.push(await ctx.plugin(LlmRuntime))
    forks.push(await ctx.plugin(AgentRegistry))
    forks.push(await ctx.plugin(SystemPrompt, { personaPrefix: 'Test agent.' }))
    forks.push(await ctx.plugin(ToolRuntime))
    forks.push(await ctx.plugin(NativeToolExecutor))
    forks.push(await ctx.plugin(TokenMeter))
    forks.push(await ctx.plugin(AgentLoop))
    forks.push(await ctx.plugin(freehandPlugin))

    ctx.llm.registerAdapter(['mock'], adapter)
    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-steering-pending-session'),
      agentOptions: { provider: 'mock', model: 'mock-model' },
    })

    // Filter out the transient next-step steering message in Turn 1 Step 2.
    ctx.on('agent/pre-step', ({ turn, step }, next) => {
      if (turn === 1 && step === 2) {
        return Promise.resolve({ kind: 'enter' as const, messages: [] })
      }
      return next()
    })

    adapter.onFirstCall = () => {
      handle.agent.steer(createUserMessage({
        content: [{ type: 'text', text: 'transient steering' }],
        source: { kind: 'user' },
      }))
    }

    try {
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Turn 1' }],
        source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()

      // Emptied post-stop steering step must NOT trigger an extra LLM call via [meter].
      assert.equal(adapter.requests.length, 1)

      const preTurn2Total = ctx.tokenMeter.measure(handle.agent.session).totalTokens
      const largeUserMessage = createUserMessage({
        content: [{ type: 'text', text: 'payload '.repeat(300) }],
        source: { kind: 'user' },
      })
      const pendingEstimate = ctx.tokenMeter.estimateMessage(largeUserMessage)

      handle.agent.followup(largeUserMessage)
      await handle.agent.whenIdle()

      assert.equal(adapter.requests.length, 2)
      const req2 = adapter.requests[1]!
      const meterMessages = req2.messages.filter(
        msg => msg.role === 'user' && msg.source.kind === PLUGIN_SOURCE_KIND,
      )
      assert.equal(meterMessages.length, 1)
      const block = meterMessages[0]!.content[0]
      assert.equal(block?.type, 'text')
      const match = /^\[meter\] ctx: (\d+(?:\.\d+)?)(k|M)?\//.exec(block.text)
      assert.ok(match)
      const scale = match[2] === 'M' ? 1_000_000 : match[2] === 'k' ? 1_000 : 1
      const reportedCtxTokens = Number(match[1]) * scale
      assert.ok(reportedCtxTokens >= preTurn2Total + pendingEstimate - 50)
      assert.ok(reportedCtxTokens > preTurn2Total)
    } finally {
      await handle.dispose()
    }
  } finally {
    for (const fork of [...forks].reverse()) {
      await fork.dispose()
    }
  }
})
