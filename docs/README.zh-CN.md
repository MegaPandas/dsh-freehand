# DSH FreeHand

[![npm](https://img.shields.io/npm/v/%40megapandas%2Fdsh-freehand?color=18856f)](https://www.npmjs.com/package/@megapandas/dsh-freehand) [![每月下载量](https://img.shields.io/npm/dm/%40megapandas%2Fdsh-freehand?color=2176a6)](https://www.npmjs.com/package/@megapandas/dsh-freehand) [![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/MegaPandas/dsh-freehand/blob/main/LICENSE)

[English](../README.md) | **简体中文**

[FreeHand](https://www.npmjs.com/package/@megapandas/dsh-freehand) 是 DeepSeek Harness（DSH）的极简智能体预设，灵感来自 [Microsoft FreeHand](https://github.com/microsoft/FreeHand)。模型自行规划步骤，主要通过 Shell 执行任务。FreeHand 提供简短的操作说明，并把上一步的 Token 用量和耗时反馈给模型。

[安装与使用](#安装与使用) · [预设行为](#预设行为) · [用量反馈](#用量反馈) · [插件配置](#插件配置) · [本地开发](#本地开发)

## 安装与使用

支持 DSH `>=0.3.0-rc.1 <0.4.0`。Node.js 版本需满足所用 DSH 的要求，DSH `0.3.0-rc.4` 要求 `^24.22.3 || >=26.13.1`。

从 FreeHand `0.3.0` 起，**选择版本号前两位与 DSH 相同的 FreeHand**。第三位修订号由 FreeHand 独立递增。即使 DSH 处于 RC 阶段，FreeHand 也使用三段式数字版本号。例如，DSH `0.3.0-rc.4` 对应 FreeHand `0.3.x`。

使用 DSH `0.3.x` 时，运行以下命令，在 Web 配置中安装或更新到 FreeHand `0.3` 系列的最新版本。

```bash
dsh plugin --profile web add @megapandas/dsh-freehand@0.3
```

FreeHand 在 npm 上只维护 `latest` 标签。仅当最新版 FreeHand 与当前 DSH 的版本号前两位一致时，才使用以下命令。

```bash
dsh plugin --profile web add @megapandas/dsh-freehand@latest
```

启动或重启 `dsh web`，新建会话时选择 **FreeHand**。如果列表中没有该选项，运行 `dsh web --dump-config`，检查输出中是否包含 `preset-freehand`。

卸载后重启 Web 服务：

```bash
dsh plugin --profile web remove @megapandas/dsh-freehand
```

## 预设行为

[预设定义](../cordis.patch.yml) 注册独立的 FreeHand 选项，保留其他预设。

- FreeHand 使用单段系统提示词，根据当前可用的 Shell 工具说明输出截断和超时参数。预设保留 `AGENTS.md`、必需的工作目录信息和 DSH 权限检查。
- Windows 使用 `pwsh`，其他平台使用 `bash`。`tool-fs` 仅启用图片读取，普通文件的读写和搜索通过 Shell 完成。
- 预设在独立的压缩组内加载 `compaction-basic` 和 `command-compact`。

## 用量反馈

FreeHand 将上一步的 Token 用量和耗时写成一行纯文本，追加到下一次模型请求的末尾，无需额外调用模型。

![上一步有用量数据时追加反馈，否则原样发送请求。](assets/meter-flow.zh-CN.svg)

在模型请求记录中可以看到类似下面的消息。聊天界面不一定显示这条消息。

```text
[meter] ctx 42.1k/128k 33% step 2 1.4s in 1.8k cache 91% out 420 total 18.4k turn 8.5s
```

| 字段 | 含义 |
| --- | --- |
| `ctx` | 下一次请求的预计上下文用量。窗口大小已知时，同时显示容量和占比 |
| `step` | 上一步的序号和耗时 |
| `in`、`out` | 上一步的输入和输出 Token 数 |
| `cache` | 从缓存读取的 Token 占上一步输入的比例 |
| `total` | 会话累计 Token 数，包含已报告的重试用量 |
| `turn` | 本轮已用时间，从本轮第二步开始显示 |

如果上一步缺少用量，下一次请求会跳过反馈。后续反馈中的 `total` 会用 `≥` 标明已知下限。

## 插件配置

以下字段写在 `@megapandas/dsh-freehand` 插件条目的 `config` 下。表中列出插件默认值，FreeHand 预设将 `prompt.complete` 设为 `true`。

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `prompt.enabled` | `true` | 启用运行说明，关闭后仍可单独使用用量反馈 |
| `prompt.complete` | `false` | 仅使用 FreeHand 系统提示词，省略可选的运行环境信息 |
| `prompt.extra` | 无 | 向模型发送附加说明，请勿填写密钥等敏感信息 |
| `meter.enabled` | `true` | 启用用量反馈，依赖 DSH 的 `sessionProjections` 和 `tokenMeter` 服务 |
| `meter.showContextRatio` | `true` | 有上下文估算值时显示整个 `ctx` 字段 |

### 手动挂载

使用独立预设时无需手动挂载。要在现有配置中加入 FreeHand，请先确保目标 profile 能加载所需插件包，再将以下任一示例合并到 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 的顶层列表中。`DSH_HOME` 默认为 `~/.dsh`。

- [保留现有压缩配置](../examples/cordis.patch.yml)
- [同时挂载 billion-context](../examples/cordis.billion.yml)，需另行安装 `billion-context`。

两个示例都保留宿主系统提示词，禁用顶层的 `tool-fs` 和 `tool-fs-search`，不会修改各预设内部的同名工具。

## 本地开发

在仓库根目录安装依赖、编译并运行测试，然后打包：

```bash
pnpm install --frozen-lockfile
pnpm test
npm pack
```

本地试用时，将安装命令中的 `@megapandas/dsh-freehand@latest` 替换为生成的 `.tgz` 文件的绝对路径。

[MITNC-1.0 许可证](../LICENSE)
