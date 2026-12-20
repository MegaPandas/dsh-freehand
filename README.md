# DSH FreeHand

[![npm](https://img.shields.io/npm/v/%40megapandas%2Fdsh-freehand?color=18856f)](https://www.npmjs.com/package/@megapandas/dsh-freehand) [![downloads](https://img.shields.io/npm/dm/%40megapandas%2Fdsh-freehand?color=2176a6)](https://www.npmjs.com/package/@megapandas/dsh-freehand) [![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/MegaPandas/dsh-freehand/blob/main/LICENSE)

**English** | [简体中文](https://github.com/MegaPandas/dsh-freehand/blob/main/docs/README.zh-CN.md)

[FreeHand](https://www.npmjs.com/package/@megapandas/dsh-freehand) is a minimal agent preset for DeepSeek Harness (DSH), inspired by [Microsoft FreeHand](https://github.com/microsoft/FreeHand). The model plans its own steps and works primarily in a shell. FreeHand gives it brief instructions and reports token usage and elapsed time for the previous step.

[Getting started](#getting-started) · [Preset behavior](#preset-behavior) · [Usage meter](#usage-meter) · [Configuration](#configuration) · [Local development](#local-development)

## Getting started

FreeHand supports DSH `>=0.3.0-rc.1 <0.4.0`. Use a Node.js version supported by your DSH release. DSH `0.3.0-rc.4` requires `^24.22.3 || >=26.13.1`.

Starting with FreeHand `0.3.0`, **match the first two version numbers to your DSH version**. FreeHand increments its patch number independently and uses plain three-part versions even for DSH release candidates. For example, DSH `0.3.0-rc.4` uses FreeHand `0.3.x`.

For DSH `0.3.x`, install or update to the latest FreeHand release in the `0.3` series in your Web profile.

```bash
dsh plugin --profile web add @megapandas/dsh-freehand@0.3
```

FreeHand uses a single npm tag, `latest`. Use it only when the newest FreeHand release matches your DSH series.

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

FreeHand appends a single line of text to the next model request with the previous step’s token usage and duration. This requires no extra model calls.

![If the last step reported usage, FreeHand adds a notice. Otherwise the request stays unchanged.](https://raw.githubusercontent.com/MegaPandas/dsh-freehand/main/docs/assets/meter-flow.svg)

Look for a message like this in the model request log. It may be hidden in the chat interface.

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

[MITNC-1.0 License](LICENSE)
