# DSH FreeHand

**English** | [简体中文](https://github.com/MegaPandas/dsh-freehand/blob/main/docs/README.zh-CN.md)

[FreeHand](https://www.npmjs.com/package/@megapandas/dsh-freehand) is a minimal agent preset for DeepSeek Harness (DSH), inspired by [Microsoft FreeHand](https://github.com/microsoft/FreeHand). The model plans its own steps and works primarily in a shell. FreeHand gives it brief instructions and reports token usage and elapsed time for the previous step.

[Getting started](#getting-started) · [Preset behavior](#preset-behavior) · [Usage meter](#usage-meter) · [Configuration](#configuration) · [Local development](#local-development)

## Getting started

FreeHand supports DSH `>=0.3.0-rc.1 <0.4.0`. Use a Node.js version supported by your DSH release. DSH `0.3.0-rc.4` requires `^24.22.3 || >=26.13.1`.

Install or update FreeHand in the Web profile.

```bash
dsh plugin --profile web add @megapandas/dsh-freehand@latest
```

Start or restart `dsh web` and select **FreeHand** when creating a session. If the preset is missing, run `dsh web --dump-config` and look for `preset-freehand` in the output.

To uninstall FreeHand, run the following command and restart the Web service.

```bash
dsh plugin --profile web remove @megapandas/dsh-freehand
```

## Preset behavior

The [preset definition](cordis.patch.yml) adds FreeHand as a separate option and leaves other presets unchanged.

- A single system prompt explains output truncation and timeout options for the available shell. The preset retains `AGENTS.md` instructions, required working directory information, and DSH permission checks.
- The agent uses `pwsh` on Windows and `bash` elsewhere. Only image reading is enabled in `tool-fs`. The agent uses the shell to read, write, and search other files.
- The preset loads `compaction-basic` and `command-compact` in an isolated compaction group.

## Usage meter

When a step reports usage, FreeHand appends a `[meter]` message to the next model request. You can find it in the model request log even if the chat interface hides it.

```text
[meter] ctx 42.1k/128k 33% step 2 1.4s in 1.8k cache 91% out 420 total 18.4k turn 8.5s
```

| Field | Meaning |
| --- | --- |
| `ctx` | Estimated context usage for the next request, including window size and percentage used when capacity is known |
| `step` | Previous step number and duration |
| `in`, `out` | Input and output tokens for the previous step |
| `cache` | Percentage of the previous step’s input tokens read from cache |
| `total` | Cumulative session tokens, including reported usage from retries |
| `turn` | Elapsed time in the current turn, shown from the second step onward |

If a step lacks usage data, FreeHand skips the notice on the next request. Subsequent notices mark `total` with `≥` to indicate a lower bound.

## Configuration

Set these fields under `config` in the `@megapandas/dsh-freehand` plugin entry. The table lists plugin defaults. The FreeHand preset overrides `prompt.complete` to `true`.

| Field | Default | Effect |
| --- | --- | --- |
| `prompt.enabled` | `true` | Include execution guidance. The meter can run independently. |
| `prompt.complete` | `false` | Use only the FreeHand system prompt and omit optional runtime context. |
| `prompt.extra` | Unset | Append instructions sent to the model. Keep secrets out of this field. |
| `meter.enabled` | `true` | Enable usage notices. Requires the DSH `sessionProjections` and `tokenMeter` services. |
| `meter.showContextRatio` | `true` | Show the full `ctx` field when an estimate is available. |

### Manual setup

Skip this section if you use the standalone preset. To add FreeHand to an existing profile, ensure the profile can load the required packages. Merge one of the following examples into the top-level list in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`. The default value of `DSH_HOME` is `~/.dsh`.

- [Keep the existing compaction settings](examples/cordis.patch.yml)
- [Load FreeHand alongside billion-context](examples/cordis.billion.yml). Install `billion-context` separately.

Both examples retain the host system prompt and disable the top-level `tool-fs` and `tool-fs-search` entries. Tools with the same names inside presets remain unchanged.

## Local development

From the repository root, install dependencies, build and test the plugin, then create the package.

```bash
pnpm install --frozen-lockfile
pnpm test
npm pack
```

To try the local build, replace `@megapandas/dsh-freehand@latest` in the installation command with the absolute path to the generated `.tgz` file.

[MIT License](LICENSE)
