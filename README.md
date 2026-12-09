# DSH FreeHand

`@megapandas/dsh-freehand` 是一个面向 DeepSeek Harness（DSH）的插件，灵感来自 [Microsoft FreeHand](https://github.com/microsoft/FreeHand)。

它专注于极简执行引导与每步资源用量反馈，默认注册为独立的 **FreeHand** Agent 模式，同时保留兼容外部压缩插件的中立性：

- **独立 FreeHand Preset**：通过根目录 [cordis.patch.yml](cordis.patch.yml) 注册 `preset-freehand`（`id: freehand`），仅包含极简 `persona`、`tool-bash`（Windows 下为 `tool-pwsh`）、仅启用 `readImage` 的 `tool-fs`（已关闭 `read`/`write`/`edit`）、`@megapandas/dsh-freehand` 与隔离组内的 `compaction-basic`，不改动 `standard`、`ptc`、`minimal`、`cordis` 等其他预设，也不挂载 `tool-fs-search`。
- **极简 System Prompt**：向 `ctx.systemPrompt` 贡献简洁的 Bash 优先执行引导（不强加固定流程，也不干预压缩策略）。
- **每步用量反馈（Meter）**：在每次模型调用前（`agent/pre-step`）注入单行 `[meter]` 状态，汇总上下文占用比例、上一步 token 与缓存命中率、累计消耗与耗时，不修改历史消息或 `tool/result` 正文。
- **压缩机制中立**：`@megapandas/dsh-freehand` 插件本身不绑定压缩实现——`preset-freehand` 内置隔离的 `compaction-basic` 以保证开箱可用，同时可配合 [billion-context](https://github.com/ranxianglei/billion-context) 等外部上下文管理插件替换或扩展。

## 安装与使用

### 作为 DSH Bundle 安装（推荐 `web` profile）

```bash
dsh plugin --profile web add @megapandas/dsh-freehand
```

或从本地目录安装：

```bash
dsh plugin --profile web add /path/to/dsh-freehand
```

根目录 [cordis.patch.yml](cordis.patch.yml) 会在 Web UI 中新增一个独立的 `FreeHand` 模式，内置无状态 `tool-bash`（复用 DSH 原生的 `timeoutMs` 与输出截断/落盘）及基础压缩兜底，原有模式保持不变。

### 手动配置（`headless` 或自定义 `cordis.patch.yml`）

参考 [examples/cordis.patch.yml](examples/cordis.patch.yml) 或与 `billion-context` 组合的 [examples/cordis.billion.yml](examples/cordis.billion.yml)：

```yaml
- id: tool-fs
  disabled: true

- id: tool-fs-search
  disabled: true

- insert:
    - id: megapandas-dsh-freehand
      name: '@megapandas/dsh-freehand'
      config:
        prompt:
          enabled: true
        meter:
          enabled: true
          showContextRatio: true
```

## 配置项

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `prompt.enabled` | `boolean` | `true` | 是否向 `ctx.systemPrompt` 注册 FreeHand 引导段落 |
| `prompt.extra` | `string` | — | 可选附加环境说明，拼接在引导段落末尾 |
| `meter.enabled` | `boolean` | `true` | 是否在 `agent/pre-step` 注入单行 `[meter]` 状态 |
| `meter.showContextRatio` | `boolean` | `true` | 是否在 `[meter]` 中展示 `ctx: <used>/<window> (<pct>%)` |

## 开发与验证

```bash
pnpm install
pnpm run build
pnpm test
```
