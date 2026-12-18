# DSH FreeHand

[FreeHand](https://www.npmjs.com/package/@megapandas/dsh-freehand) 是 DeepSeek Harness（DSH）的极简预设，灵感来自 [Microsoft FreeHand](https://github.com/microsoft/FreeHand)。模型自行决定执行步骤，FreeHand 提供一段运行说明和每步资源反馈。

## 安装

支持 DSH `>=0.3.0-rc.1 <0.4.0`。已验证 `0.3.0-rc.1` 和 `0.3.0-rc.4`，两者均要求 Node.js `^24.22.3 || >=26.13.1`。

```bash
dsh plugin --profile web add @megapandas/dsh-freehand
```

启动或重启 `dsh web`，新建会话并选择 **FreeHand**。若找不到预设，可在 `dsh web --dump-config` 输出中搜索 `preset-freehand`。

- 更新到最新版用 `dsh plugin --profile web add @megapandas/dsh-freehand@latest`。
- 卸载用 `dsh plugin --profile web remove @megapandas/dsh-freehand`。

## 预设行为

- [FreeHand 预设](cordis.patch.yml) 用单段系统提示词说明可用 Shell、输出截断、超时参数和 Meter。保留 `AGENTS.md`、必需的工作目录信息和 DSH 权限检查。
- Windows 使用 `pwsh`，其他平台使用 `bash`。文件工具仅启用图片读取。预设在隔离组内加载 `compaction-basic` 和 `command-compact`。
- 手动挂载默认保留宿主系统提示词。可参考[默认压缩示例](examples/cordis.patch.yml)或 [billion-context 示例](examples/cordis.billion.yml)。两者均禁用 `tool-fs` 和 `tool-fs-search`。

## Meter

上一步返回用量后，FreeHand 在下一次模型请求末尾追加一条反馈，保留已发送的消息前缀。反馈可在请求记录中查看，聊天界面不一定显示。

```text
[meter] ctx 42.1k/128k 33% step 2 1.4s in 1.8k cache 91% out 420 total 18.4k turn 8.5s
```

- `ctx` 表示预计上下文用量、窗口大小和占比。窗口未知时仅显示估算用量。
- `step` 表示上一步序号和耗时，`turn` 表示本轮已用时间。
- `in`、`out` 分别表示输入和输出 Token 数，`cache` 表示缓存读取量占输入的比例。
- `total` 包含会话中已报告的重试用量。若有用量缺失，`≥` 表示已知下限。

## 配置

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `prompt.enabled` | `true` | 启用运行说明 |
| `prompt.complete` | `false` | 独占系统提示词并省略可选运行环境信息。FreeHand 预设默认启用 |
| `prompt.extra` | — | 附加给模型的说明，请勿填写密钥 |
| `meter.enabled` | `true` | 启用每步反馈，依赖 DSH 的 `sessionProjections` 和 `tokenMeter` |
| `meter.showContextRatio` | `true` | 显示 `ctx` |

## 本地开发

```bash
pnpm install
pnpm test
npm pack
```

将生成的压缩包路径传给 `dsh plugin --profile web add` 即可本地安装。

[MIT 许可证](LICENSE)
