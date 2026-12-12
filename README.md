# DSH FreeHand

`@megapandas/dsh-freehand` 是一个面向 DeepSeek Harness（DSH）的插件，灵感来自 [Microsoft FreeHand](https://github.com/microsoft/FreeHand)。

FreeHand 提供极简执行引导和每步资源反馈。DSH 负责工具选择、模型调用、用量统计和会话回放。

- **执行引导**随 DSH 当前步骤允许使用的工具变化。优先使用 `bash`，只有 `pwsh` 时使用 PowerShell。两者均不可用时省略 Shell 指引。只有工具声明了 `timeoutMs` 参数时才提示设置超时。
- **资源反馈**在 `agent/pre-step` 读取 DSH 的会话投影，为下一次请求附加单行 `[meter]`。提示词与反馈可独立开关。

## 安装与使用

### 作为 DSH Bundle 安装（推荐 `web` profile）

```bash
dsh plugin --profile web add @megapandas/dsh-freehand
```

或从本地目录安装：

```bash
dsh plugin --profile web add /path/to/dsh-freehand
```

[cordis.patch.yml](cordis.patch.yml) 注册独立的 `freehand` 预设，保留其他预设。该模式使用 DSH 原生 Shell 工具（Windows 下为 `pwsh`，其他平台为 `bash`），文件工具只启用 `readImage`。预设在隔离组内加载 `compaction-basic` 和 `command-compact`。FreeHand 不选择压缩策略。

### 手动配置（`headless` 或自定义 `cordis.patch.yml`）

[手动挂载示例](examples/cordis.patch.yml) 保留默认压缩服务。[billion-context 示例](examples/cordis.billion.yml) 展示如何挂载外部上下文管理插件。两个示例都会禁用整个 `tool-fs` 和 `tool-fs-search`。

## 如何读懂 Meter

```text
[meter] ctx: 42.1k/128k (33%) | step 2: +1.8k in (91% cached) / 420 out | total: 18.4k | 1.4s (turn 8.5s)
```

- `ctx` 是下一次请求的估算值，包括待提交消息。切换提供商或模型后，在 DSH 记录新窗口前只显示已用量。
- `step` 指上一步。输入包含缓存读写，优先按提供商给出的总量扣除输出计算。缺少缓存读取明细时省略命中率。末尾列出上一步耗时，同一轮内继续执行时还显示本轮已用时间。
- `total` 是会话累计用量，包含已报告用量的重试。若某次调用缺失用量，后续累计值以 `≥` 标记。首次请求和上一步缺失用量时没有通知。
- 反馈依赖 DSH 的 `sessionProjections` 和 `tokenMeter` 服务。缺少服务时不提供反馈，执行引导可独立使用。

每次请求最多携带一条 FreeHand 通知。FreeHand 用 DSH 的会话替换协议移除上一条通知，保留原始日志、用户输入和工具结果。替换会使 DSH 开始新的请求序列并记录请求头，可能影响提供商的前缀缓存复用。

## 配置项

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `prompt.enabled` | `boolean` | `true` | 是否向 `ctx.systemPrompt` 注册 FreeHand 引导段落 |
| `prompt.extra` | `string` | — | 可选附加环境说明，拼接在引导段落末尾 |
| `meter.enabled` | `boolean` | `true` | 是否在 `agent/pre-step` 注入单行 `[meter]` 状态 |
| `meter.showContextRatio` | `boolean` | `true` | 是否在 `[meter]` 中展示 `ctx: <used>/<window> (<pct>%)` |

包入口提供 Cordis 插件、`name`、`apply`、`Config`（别名 `schema`）和配置类型。计量、投影和提示词构建函数仅供插件内部使用。

## 开发与验证

```bash
pnpm install
pnpm test
```

`pnpm test` 会先编译源码，再运行 Node.js 测试。
