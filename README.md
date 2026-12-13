# DSH FreeHand

`@megapandas/dsh-freehand` 是一个面向 DeepSeek Harness（DSH）的插件，灵感来自 [Microsoft FreeHand](https://github.com/microsoft/FreeHand)。

FreeHand 提供极简执行引导和每步资源反馈。DSH 负责工具选择、模型调用、用量统计和会话回放。

- **运行说明**只描述当前步骤可用的 Shell、输出截断和超时参数。优先介绍 `bash`，只有 `pwsh` 时介绍 PowerShell。两者均不可用时省略 Shell 说明。只有工具声明了 `timeoutMs` 时才说明其单位。模型自行决定执行方法和步骤。
- **资源反馈**在 `agent/pre-step` 读取 DSH 的会话投影，为下一次请求附加单行 `[meter]`。提示词与反馈可独立开关。

## 安装与使用

FreeHand 适配 DSH `0.3.0-rc.1`，声明的兼容范围为 `>=0.3.0-rc.1 <0.4.0`。DSH `0.2.x` 用户需要先升级。DSH `0.3.0-rc.1` 要求 Node.js `^24.22.3 || >=26.13.1`。

用 `node --version` 和 `dsh --version` 检查环境。如需通过 npm 安装指定版本的 DSH，运行 `npm install -g @deepseek-ai/dsh@0.3.0-rc.1`。

### 作为 DSH Bundle 安装（推荐 `web` profile）

```bash
dsh plugin --profile web add @megapandas/dsh-freehand
```

也可以在本地源码目录运行 `pnpm install` 和 `npm pack`，再安装生成的压缩包。

```bash
dsh plugin --profile web add ./megapandas-dsh-freehand-0.1.0.tgz
```

[cordis.patch.yml](cordis.patch.yml) 注册独立的 `freehand` 预设，保留其他预设。该模式使用 DSH 原生 Shell 工具（Windows 下为 `pwsh`，其他平台为 `bash`），文件工具只启用 `readImage`。预设在隔离组内加载 `compaction-basic` 和 `command-compact`。FreeHand 不选择压缩策略。

FreeHand 预设将运行说明和 Meter 说明合为唯一的系统提示词，省略 DSH 身份、Web 交付规范及其他插件的系统段落。`AGENTS.md` 和必需的工作目录信息仍作为独立消息提供。工具声明和权限检查由 DSH 管理。切换预设时建议新建会话，已有会话中的历史消息会保留。

### 启用与验证

安装后启动或重启 `dsh web`，新建会话并选择 **FreeHand** 预设。可让模型执行一个无敏感信息的任务，例如「用 Shell 计算 17 × 23，再告诉我结果」。

如果模型调用了工具，且提供商返回了用量，下一次发给模型的请求末尾应有一条 `[meter]`。可在请求记录中检查这条消息。它供模型参考，聊天回复中不一定可见。排查时只需查看这条消息，避免分享完整请求记录。

如果找不到预设，运行 `dsh web --dump-config`，在本地搜索 `preset-freehand`。若只安装了包，检查 Web profile 的 `package.json` 中 `dsh.profile.bundles` 是否包含 `@megapandas/dsh-freehand`。

### 更新与卸载

从 npm 更新到最新版后重启 DSH Web。

```bash
dsh plugin --profile web add @megapandas/dsh-freehand@latest
```

卸载时运行以下命令。若曾手动挂载插件，一并移除相应的自定义配置。

```bash
dsh plugin --profile web remove @megapandas/dsh-freehand
```

### 手动配置（`headless` 或自定义 `cordis.patch.yml`）

手动挂载默认保留宿主的其他系统段落和运行环境信息。

[手动挂载示例](examples/cordis.patch.yml) 保留默认压缩服务。[billion-context 示例](examples/cordis.billion.yml) 展示如何挂载外部上下文管理插件。两个示例都会禁用整个 `tool-fs` 和 `tool-fs-search`。

## 如何读懂 Meter

```text
[meter] ctx 42.1k/128k 33% step 2 1.4s in 1.8k cache 91% out 420 total 18.4k turn 8.5s
```

- `ctx` 是下一次请求的估算值，包括待提交消息。切换提供商或模型后，在 DSH 记录新窗口前只显示已用量。
- `step` 后是上一步的序号和耗时。同一轮内继续执行时，`turn` 显示本轮已用时间。
- `in` 包含缓存读写，优先按提供商给出的总量扣除输出 `out` 计算。`cache` 是缓存读取量占输入的比例，缺少明细时省略。
- `total` 是会话累计用量，包含已报告用量的重试。若某次调用缺失用量，后续累计值以 `≥` 标记。首次请求和上一步缺失用量时不追加通知。
- 反馈依赖 DSH 的 `sessionProjections` 和 `tokenMeter` 服务。缺少服务时不提供反馈，执行引导可独立使用。

FreeHand 每步最多在末尾追加一条通知，只有末尾的新通知代表当前反馈。已发送的消息前缀保持不变，便于模型服务复用缓存。历史通知会占用上下文，随其他消息一起由 DSH 和压缩插件管理。实际缓存命中取决于模型服务和最终请求内容。

## 配置项

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `prompt.enabled` | `boolean` | `true` | 是否向 `ctx.systemPrompt` 注册 FreeHand 引导段落 |
| `prompt.complete` | `boolean` | `false` | 启用引导时独占系统提示词并省略可选运行环境信息。FreeHand 预设设置为 `true` |
| `prompt.extra` | `string` | — | 可选附加环境说明，拼接在引导段落末尾 |
| `meter.enabled` | `boolean` | `true` | 是否在 `agent/pre-step` 注入单行 `[meter]` 状态 |
| `meter.showContextRatio` | `boolean` | `true` | 是否展示上下文估算用量、可用窗口和占用比例 |

包入口提供 Cordis 插件、`name`、`apply`、`Config`（别名 `schema`）和配置类型。计量、投影和提示词构建函数仅供插件内部使用。

## 开发与验证

```bash
pnpm install
pnpm test
```

`pnpm test` 会先编译源码，再运行 Node.js 测试。

`npm pack` 会通过 `prepack` 自动编译。FreeHand 在 npm 上只使用 `latest` 标签。需要固定版本时，在包名后添加版本号，例如 `@megapandas/dsh-freehand@0.1.0`。

## 许可证

[MIT](LICENSE)
