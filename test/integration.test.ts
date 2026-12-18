import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { evaluatePluginCompatibility, loadOverlayPatches, readPluginMeta } from '@deepseek-ai/dsh-app-boot'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  LlmAdapter,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { name as PLUGIN_SOURCE_KIND } from '@megapandas/dsh-freehand'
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

function systemText(request: GenerateOptions) {
  return request.messages.filter(message => message.role === 'system')
    .flatMap(message => message.content)
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
}

function echoTool() {
  return defineTool({
    name: 'echo',
    description: 'Echo text.',
    parameters: { text: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(args) { return args.text },
  })
}

test('DSH integration: injects FreeHand guidance and per-step usage without modifying tool results', async t => {
  const adapter = new ScriptedLlmAdapter()
  const { ctx, agent } = await startAgent(t, adapter)
  ctx.systemPrompt.section({ name: 'host', order: 1, text: 'Host guidance' })
  ctx.tools.register(echoTool())

  agent.followup(user('Run echo'))
  await agent.whenIdle()
  assert.equal(adapter.requests.length, 2)
  const [first, second] = adapter.requests
  assert.match(systemText(first!), /Host guidance/)
  assert.match(systemText(first!), /You decide how to accomplish/)
  assert.match(systemText(first!), /trailing \[meter\].*estimated context occupancy/)
  assert.doesNotMatch(systemText(first!), /bash|pwsh|timeoutMs/)
  assert.deepEqual(meterLines(first!), [])
  const tool = second!.messages.find(message => message.role === 'tool')
  assert.deepEqual(tool?.content, [{ type: 'text', text: 'hello' }])
  const step2 = meterLines(second!)
  assert.equal(step2.length, 1)
  assert.match(step2[0]!, /^\[meter\] ctx \S+\/128k \d+% step 1 \S+s in 1k cache 0% out 80 total 1\.1k turn \S+s$/)

  agent.followup(user('Follow up'))
  await agent.whenIdle()
  assert.equal(adapter.requests.length, 3)
  const third = adapter.requests[2]!
  assert.deepEqual(third.messages.slice(0, second!.messages.length), second!.messages)
  const turn2 = meterLines(third)
  assert.equal(turn2.length, 2)
  assert.match(turn2[1]!, /^\[meter\] ctx \S+\/128k \d+% step 2 \S+s in 1\.2k cache 83% out 40 total 2\.3k$/)
})

class TextAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  onFirstCall?: () => void
  omitUsage = false
  usage = { inputTokens: 4_000, outputTokens: 100, totalTokens: 4_100 }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, context: { contextWindow: model === 'small' ? 8_000 : 128_000 } }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.requests.length === 1) this.onFirstCall?.()
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
    if (!this.omitUsage) yield { type: 'usage', usage: this.usage }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function meterLines(request: GenerateOptions) {
  return request.messages
    .filter(message => message.source?.kind === PLUGIN_SOURCE_KIND)
    .map(message => {
      const block = message.content[0]
      assert.equal(block?.type, 'text')
      return block.text
    })
}

test('30 turns preserve every previous request prefix and append one notice per sample', async t => {
  const adapter = new TextAdapter()
  const { ctx, agent } = await startAgent(t, adapter)
  const replacements: string[] = []
  ctx.on('session/event', (_, event) => {
    if (event.surfaceOp && event.surfaceOp !== 'append') replacements.push(event.type)
  })
  const inputs = []
  for (let turn = 1; turn <= 30; turn++) {
    const message = user(`Turn ${turn}`)
    inputs.push(message.id)
    agent.followup(message)
    await agent.whenIdle()
    assert.equal(adapter.requests.length, turn)
    const request = adapter.requests.at(-1)!
    const previous = adapter.requests.at(-2)
    if (previous) {
      assert.deepEqual(request.messages.slice(0, previous.messages.length), previous.messages)
      assert.equal(request.messages.at(-1)?.source?.kind, PLUGIN_SOURCE_KIND)
    }
    assert.equal(meterLines(request).length, turn - 1)
    assert.deepEqual(request.messages.filter(m => m.source?.kind === 'user').map(m => m.id), inputs)
    assert.equal(request.messages.filter(m => m.role === 'assistant').length, turn - 1)
  }
  assert.deepEqual(replacements, [])
  assert.match(meterLines(adapter.requests.at(-1)!).at(-1)!, /total 118\.9k$/)
})

test('route switches omit stale capacity and missing usage adds no new notice', async t => {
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
  assert.match(lines[1]![0]!, /^\[meter\] ctx 4k step /)
  assert.deepEqual(lines.map(items => items.length), [0, 1, 2, 2, 3])
  assert.match(lines[2]![1]!, /^\[meter\] ctx 4k\/8k 50% step /)
  assert.deepEqual(lines[3], lines[2])
  assert.match(lines[4]![2]!, /total ≥12\.3k$/)
})

test('pending input adds to the projected prompt even when billed output exceeds visible text', async t => {
  const adapter = new TextAdapter()
  const { ctx, agent } = await startAgent(t, adapter)
  agent.followup(user('first'))
  await agent.whenIdle()
  const pending = user('payload '.repeat(300))
  agent.followup(pending)
  await agent.whenIdle()
  assert.equal(adapter.requests.length, 2)
  const request = adapter.requests[1]!
  const reply = request.messages.find(message => message.role === 'assistant')
  assert.ok(reply)
  const next = 4_000 + ctx.tokenMeter.estimateMessage(reply) + ctx.tokenMeter.estimateMessage(pending)
  const line = meterLines(request)[0]!
  assert.equal(line.split('/')[0], `[meter] ctx ${(next / 1000).toFixed(1)}k`)
  assert.match(line, /out 100 total 4\.1k$/)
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
  assert.match(lines[0]!, /^\[meter\] step 1 .*total 8\.2k$/)
})

test('DSH resolves the plugin icon and both display languages', () => {
  const meta = readPluginMeta(PLUGIN_SOURCE_KIND, import.meta.url)
  assert.ok(meta)
  assert.equal(meta.error, undefined)
  assert.deepEqual(meta.title, { en: 'DSH FreeHand', zh: 'DSH FreeHand' })
  assert.ok(typeof meta.description === 'object')
  assert.match(meta.description.en, /token usage/i)
  assert.match(meta.description.zh!, /用量/)
  assert.match(meta.icon!, /^data:image\/svg\+xml;base64,/)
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
  assert.equal(evaluatePluginCompatibility(pkg, {}, '0.3.0-rc.1'), undefined)
  assert.equal(evaluatePluginCompatibility(pkg, {}, '0.3.0-rc.4'), undefined)

  const patches = loadOverlayPatches('dsh', resolve('cordis.patch.yml'))
  assert.ok(patches.length > 0)

  const patch = readFileSync(resolve('cordis.patch.yml'), 'utf8')
  assert.match(patch, /id:\s*preset-freehand/)
  assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-agent-preset['"]/)
  assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-tool-bash['"]/)
  assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-tool-pwsh['"]/)
  assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-compaction-basic['"]/)
  assert.match(patch, /name:\s*['"]@megapandas\/dsh-freehand['"]/)
  assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-tool-fs['"]/)
  assert.match(patch, /read:\s*false/)
  assert.match(patch, /readImage:\s*true/)
  assert.match(patch, /write:\s*false/)
  assert.match(patch, /edit:\s*false/)
  assert.doesNotMatch(patch, /tool-fs-search/)
  assert.doesNotMatch(patch, /@deepseek-ai\/dsh-persona/)
  assert.match(patch, /@deepseek-ai\/dsh-agent-instructions/)

  assert.ok(loadOverlayPatches('dsh', resolve('examples/cordis.patch.yml')).length > 0)
  assert.ok(loadOverlayPatches('dsh', resolve('examples/cordis.billion.yml')).length > 0)
})

test('the FreeHand preset sends one runtime section, required context and working tools', async t => {
  const [patch] = loadOverlayPatches('dsh', resolve('cordis.patch.yml'))
  const plugins: { name: string, config?: { prompt?: { complete?: boolean } } }[] = patch!.insert![0]!.config.plugins
  const config = plugins.find(plugin => plugin.name === PLUGIN_SOURCE_KIND)?.config
  assert.equal(config?.prompt?.complete, true)
  const adapter = new ScriptedLlmAdapter()
  const { ctx, agent } = await startAgent(t, adapter, config)
  ctx.systemPrompt.section({ name: 'host', order: 1, text: 'Host guidance' })
  ctx.systemPrompt.context({ name: 'optional', order: 1, text: 'Optional context' })
  ctx.systemPrompt.context({ name: 'required', order: 2, text: 'Required context', required: true })
  ctx.tools.register(echoTool())
  agent.followup(user('Run echo'))
  await agent.whenIdle()

  assert.equal(adapter.requests.length, 2)
  for (const request of adapter.requests) {
    const system = request.messages.filter(message => message.role === 'system')
    assert.equal(system.length, 1)
    assert.equal(system[0]!.content.length, 1)
    assert.match(systemText(request), /^You decide how to accomplish the task\.\nA trailing \[meter\]/)
    assert.doesNotMatch(systemText(request), /Host guidance|DeepSeek Harness/)
    const context = request.messages.filter(message => message.role === 'user')
      .flatMap(message => message.content)
      .filter(block => block.type === 'text')
      .map(block => block.text).join('\n')
    assert.match(context, /Required context/)
    assert.doesNotMatch(context, /Optional context/)
  }
  assert.equal(adapter.requests[1]!.messages.at(-1)?.source?.kind, PLUGIN_SOURCE_KIND)
})

test('plugin suppresses prompt section and meter notices when disabled', async t => {
  const adapter = new ScriptedLlmAdapter()
  const { ctx, agent } = await startAgent(t, adapter, {
    prompt: { enabled: false },
    meter: { enabled: false },
  })
  ctx.tools.register(echoTool())
  agent.followup(user('Run echo'))
  await agent.whenIdle()
  assert.equal(adapter.requests.length, 2)
  for (const request of adapter.requests) {
    assert.doesNotMatch(systemText(request), /You decide how to accomplish|\[meter\]/)
    assert.deepEqual(meterLines(request), [])
  }
})

test('guidance follows step-admitted shell tools and preserves literal extra instructions', async t => {
  const adapter = new TextAdapter()
  const { ctx, agent } = await startAgent(t, adapter, {
    prompt: { extra: '  Run {{checks}}.  ' }, meter: { enabled: false },
  })
  for (const name of ['bash', 'pwsh']) {
    ctx.tools.register(defineTool({
      name,
      description: 'Run a command.',
      parameters: { timeoutMs: { type: 'number' } },
      output: { schema: { type: 'string' }, render: () => [] },
      async execute() { return '' },
    }))
  }

  agent.followup(user('hi'))
  await agent.whenIdle()
  agent.ctx.tools.restrict({ deny: ['bash'] })
  agent.followup(user('again'))
  await agent.whenIdle()

  assert.equal(adapter.requests.length, 2)
  const first = adapter.requests[0]!
  const second = adapter.requests[1]!
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages)
  const bash = systemText(first)
  const pwsh = systemText({ ...second, messages: second.messages.slice(first.messages.length) })
  assert.match(bash, /Shell: `bash`/)
  assert.doesNotMatch(bash, /pwsh/)
  assert.match(pwsh, /Shell: `pwsh`/)
  assert.doesNotMatch(pwsh, /bash/)
  for (const text of [bash, pwsh]) {
    assert.match(text, /timeoutMs/)
    assert.match(text, /\nRun \{\{checks\}\}\./)
    assert.doesNotMatch(text, /\[meter\]|billion-context|compaction-basic|transcript\.json/i)
  }
  assert.deepEqual(adapter.requests.map(meterLines), [[], []])
})

test('guidance omits timeoutMs when the shell only accepts a command', async t => {
  const adapter = new TextAdapter()
  const { ctx, agent } = await startAgent(t, adapter)
  ctx.tools.register(defineTool({
    name: 'bash',
    description: 'Run a command.',
    parameters: { command: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: () => [] },
    async execute() { return '' },
  }))
  agent.followup(user('hi'))
  await agent.whenIdle()
  const text = systemText(adapter.requests[0]!)
  assert.match(text, /Shell: `bash`/)
  assert.doesNotMatch(text, /timeoutMs/)
})

test('meter guidance follows service availability independently of execution guidance', async t => {
  const adapter = new TextAdapter()
  const { ctx, agent } = await startAgent(t, adapter, { meter: { showContextRatio: false } }, false)
  agent.followup(user('before'))
  await agent.whenIdle()
  const meter = await ctx.plugin(TokenMeter)
  try {
    agent.followup(user('during'))
    await agent.whenIdle()
  } finally {
    await meter.dispose()
  }
  agent.followup(user('after'))
  await agent.whenIdle()
  assert.equal(adapter.requests.length, 3)
  const [before, during, after] = adapter.requests.map(systemText)
  assert.match(before!, /You decide how to accomplish/)
  assert.doesNotMatch(before!, /\[meter\]/)
  assert.match(after!, /You decide how to accomplish/)
  assert.match(after!, /The earlier instructions from @megapandas\/dsh-freehand:meter no longer apply\./)
  assert.match(during!, /\[meter\]/)
  assert.doesNotMatch(during!, /context occupancy/)
  assert.deepEqual(meterLines(adapter.requests[0]!), [])
  assert.match(meterLines(adapter.requests[1]!)[0]!, /^\[meter\] step 1 /)
  assert.deepEqual(meterLines(adapter.requests[2]!), meterLines(adapter.requests[1]!))
})

test('meter still supplies usage with prompt disabled', async t => {
  const adapter = new TextAdapter()
  const { agent } = await startAgent(t, adapter, { prompt: { enabled: false } })
  for (const text of ['first', 'second']) {
    agent.followup(user(text))
    await agent.whenIdle()
  }
  assert.equal(adapter.requests.length, 2)
  assert.doesNotMatch(systemText(adapter.requests[1]!), /You decide how to accomplish|\[meter\]/)
  assert.equal(meterLines(adapter.requests[1]!).length, 1)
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

test('meter skips emptied post-stop steering steps and counts pending decision messages in ctx', async t => {
  const adapter = new TextAdapter()
  adapter.usage = { inputTokens: 200, outputTokens: 20, totalTokens: 220 }
  const { ctx, agent } = await startAgent(t, adapter)
  let filtered = false
  ctx.on('agent/pre-step', ({ turn, step }, next) => {
    if (turn === 1 && step === 2) {
      filtered = true
      return Promise.resolve({ kind: 'enter' as const, messages: [] })
    }
    return next()
  })
  adapter.onFirstCall = () => agent.steer(user('transient steering'))
  agent.followup(user('Turn 1'))
  await agent.whenIdle()
  assert.equal(filtered, true)
  assert.equal(adapter.requests.length, 1)

  const preTurn2Total = ctx.tokenMeter.measure(agent.session).totalTokens
  const largeUserMessage = user('payload '.repeat(300))
  const pendingEstimate = ctx.tokenMeter.estimateMessage(largeUserMessage)
  agent.followup(largeUserMessage)
  await agent.whenIdle()
  assert.equal(adapter.requests.length, 2)
  const lines = meterLines(adapter.requests[1]!)
  assert.equal(lines.length, 1)
  const match = /^\[meter\] ctx (\d+(?:\.\d+)?)(k|M)?\//.exec(lines[0]!)
  assert.ok(match)
  const scale = match[2] === 'M' ? 1_000_000 : match[2] === 'k' ? 1_000 : 1
  const reportedCtxTokens = Number(match[1]) * scale
  assert.ok(reportedCtxTokens >= preTurn2Total + pendingEstimate - 50)
  assert.ok(reportedCtxTokens > preTurn2Total)
  const reply = adapter.requests[1]!.messages.find(message => message.role === 'assistant')
  assert.ok(reply)
  assert.equal(reportedCtxTokens, 200 + ctx.tokenMeter.estimateMessage(reply) + pendingEstimate)
})
