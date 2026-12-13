<div align="center">

<img src="https://raw.githubusercontent.com/hhip201/auto-model-fallback/main/assets/banner.svg" alt="auto-model-fallback" width="100%" />

[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e.svg)](LICENSE)
[![CI](https://github.com/hhip201/auto-model-fallback/actions/workflows/ci.yml/badge.svg)](https://github.com/hhip201/auto-model-fallback/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/hhip201/auto-model-fallback?color=6ea8fe)](https://github.com/hhip201/auto-model-fallback/releases)
[![npm](https://img.shields.io/npm/v/opencode-auto-model-fallback?color=cb3837&logo=npm)](https://www.npmjs.com/package/opencode-auto-model-fallback)
[![Node](https://img.shields.io/node/v/opencode-auto-model-fallback)](https://nodejs.org/en/about/previous-releases)
[![OpenCode](https://img.shields.io/badge/opencode-%3E%3D2.0-6ea8fe.svg)](https://opencode.ai)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6.svg)](https://www.typescriptlang.org/)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-fbbf24.svg)](CONTRIBUTING.md)

[Features](#features) · [Install](#install) · [Configuration](#configuration) · [Tools](#tools) · [How it works](#how-it-works) · [Panel](#desktop-panel) · [Contributing](CONTRIBUTING.md)

`npm i -D opencode-auto-model-fallback`

</div>

---

## Demo

<p align="center">
  <img src="https://raw.githubusercontent.com/hhip201/auto-model-fallback/main/assets/demo.gif" width="720" alt="A free model hits its quota, the plugin switches to another free model, and the session resumes" />
</p>

## Why

Free model tiers are great until the moment they stop mid-task: a usage cap is
hit, the context window fills up, or a provider rejects the request. You are
left with a half-finished edit and a dead session.

`auto-model-fallback` is an [OpenCode](https://opencode.ai) plugin that watches
for those moments and moves the session to another **free** model on its own.
When the context window is the problem, it can also start a **continuation
session** with a file-aware handoff, so the new model picks up where the old one
stopped instead of asking you to re-explain everything.

## Features

- **Automatic fallback** on usage limits, context exhaustion and auth failures.
- **Free-first model ranking** — the largest usable context window wins; paid
  providers are excluded unless you opt in.
- **Continuation sessions** with a handoff built from `NOTES.md`, `AGENTS.md`,
  git state and the tail of the transcript. Your permissions carry over.
- **Pin your favourites** with an explicit priority list, or let the plugin rank
  every available free model.
- **Loop protection**: per-hour switch cap and per-model cooldowns.
- **Audit trail**: every switch, continuation and failure is appended to a JSONL
  history file.
- **Desktop panel** (native OpenCode side panel) with KPIs, a stacked activity
  chart, filters and search. Read it at a glance, no log spelunking.
- **Chat command** `/fallback [24h|7d|30d|all]` for a quick summary in-session.
- **Safe to test**: dry-run switching, simulation and self-tests that create no
  prompts and touch nothing in your project.

## Install

> Requires **OpenCode 2.x** (desktop app recommended for the panel) and Node **20.19+**.

### From npm (recommended)

```bash
bun add -d opencode-auto-model-fallback
# or: npm install -D opencode-auto-model-fallback
```

```json
{
  "plugins": ["opencode-auto-model-fallback"]
}
```

The package exposes three entry points used by OpenCode:

| Export              | Purpose                                  |
| ------------------- | ---------------------------------------- |
| `.`                 | Server plugin (fallback engine + tools)  |
| `./rpc`             | Typed RPC contract shared with the panel |
| `./gui-experimental`| Desktop panel bundle (`dist/`)           |

### From source (development)

```bash
git clone https://github.com/hhip201/auto-model-fallback.git
cd auto-model-fallback
npm install
npm run build
```

Then register the local directory in `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["C:/path/to/auto-model-fallback"]
}
```

Reload OpenCode after changing the plugin list (`opencode-cli reload` in the
desktop app or restart it).

## Quick start

Create `~/.config/opencode/auto-model-fallback.json` (all keys optional):

```json
{
  "models": [
    "opencode/subq-savant-1.4-free",
    "opencode/another-free-model"
  ],
  "cooldownMinutes": 10,
  "maxSwitchesPerHour": 8,
  "autoResume": true,
  "overflowNewSession": true,
  "notify": true,
  "locale": "en"
}
```

With no config file the plugin ranks all available free models by context size.
An explicit `models` list only sets the **priority order**; a listed model is
still skipped when it is paid, cooling down or out of quota.

## Configuration

Config file: `~/.config/opencode/auto-model-fallback.json`
(override with `OC_FALLBACK_CONFIG`). History file:
`~/.config/opencode/auto-model-fallback.history.jsonl`
(override with `OC_FALLBACK_HISTORY`).

| Key                   | Type       | Default | Description                                                                 |
| --------------------- | ---------- | ------- | --------------------------------------------------------------------------- |
| `models`              | `string[]` | `[]`    | Explicit priority list as `provider/model`. Empty = auto-rank free models.   |
| `ignoreProviders`     | `string[]` | `[]`    | Provider IDs that must never be selected.                                   |
| `includePaid`         | `boolean`  | `false` | Allow non-free models as fallback targets.                                  |
| `includeAutoProviders`| `boolean`  | `false` | Allow providers with `activation: "auto"`.                                  |
| `maxSwitchesPerHour`  | `number`   | `8`     | Hard cap on automatic switches per session per hour.                        |
| `cooldownMinutes`     | `number`   | `10`    | Time a model is skipped after it failed.                                    |
| `notify`              | `boolean`  | `true`  | Show a chat notice when the session switches models.                        |
| `autoResume`          | `boolean`  | `false` | Re-send the failed turn after a usage-limit switch.                         |
| `overflowNewSession`  | `boolean`  | `false` | Start a continuation session when the context window is full.               |
| `locale`              | `"en" \| "vi"` | `"en"` | Language of the `/fallback` chat report. The desktop panel follows the app language. |
| `debug`               | `boolean`  | `false` | Append extra diagnostics to the history file.                               |

## Tools

The plugin registers agent tools you can call from chat:

| Tool                             | What it does                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `model_fallback_status`          | Show the resolved config, ranked candidates and recent switches.                                     |
| `model_fallback_switch`          | Plan or perform a switch. `dryRun` defaults to `true`; supports `kind` and an explicit `to` target.   |
| `model_fallback_simulate`        | Record a simulated usage/context/auth event to exercise the panel — no model calls.                  |
| `model_fallback_handoff_preview` | Preview the handoff a continuation session would receive. Creates no session, writes no file.         |
| `model_fallback_continuation_test` | End-to-end self-test of the continuation path, then cleans up sessions and temp files.             |
| `model_fallback_overflow_test`   | Generate filler context and verify overflow handling end to end.                                     |

## Commands

| Command                        | Description                                       |
| ------------------------------ | ------------------------------------------------- |
| `/fallback`                    | Last 24 hours of fallback history.                |
| `/fallback 7d`                 | History for the selected range (`24h`, `7d`, `30d`, `all`). |

## How it works

```mermaid
flowchart LR
  A[OpenCode event] --> B{Limit detected?}
  B -- no --> A
  B -- usage / auth --> C[Rank free models]
  B -- context full --> D[Build handoff]
  C --> E[Switch model, write history]
  D --> F[Start continuation session]
  F --> E
  E --> G[Optional autoResume]
  E --> H[Panel / /fallback]
```

1. The plugin listens for retry, failed-step and failed-compaction events.
2. It classifies the failure as `usage`, `context` or `auth`.
3. Candidate models are filtered (free unless opted in, not ignored, not cooling
   down), then ranked — explicit pins first, then context window size.
4. The session switches, a history entry is appended, and the user gets a short
   notice (unless `notify` is off).
5. On context exhaustion with `overflowNewSession`, a new session is created
   from a handoff document so no work is lost.

## Continuation & handoff

When a continuation session is created, the handoff is written to
`.opencode/session-handoff.md` (or passed inline for read-only projects) and
includes:

- `NOTES.md` — durable project memory, if present
- `AGENTS.md` — project instructions, if present
- `git log` / `git status` summary
- the tail of the current transcript

The new session keeps the model, the working directory and your permissions.
`NOTES.md` is the durable memory; the handoff file is a snapshot and can be
deleted after the continuation starts.

## Desktop panel

The plugin ships a native OpenCode panel (SolidJS, bundled as
`dist/gui-experimental.cjs`) with:

- KPI cards: switches, continuation sessions, failures, most-used fallback
- Range tabs (`24h`, `7d`, `30d`, `all`) and a stacked activity chart by reason
  (quota / context / auth / other) with a fixed colour legend
- Filter chips, search, and a "show simulated" toggle
- An event list with from → to models, reasons and timestamps

<p align="center">
  <img src="https://raw.githubusercontent.com/hhip201/auto-model-fallback/main/assets/panel.png" width="462" alt="Fallback history panel in the OpenCode desktop app: KPI cards, stacked activity chart, range tabs, filters and event list" />
</p>

Open it from the side panel tab, the `+` session panel menu, or the
`open-history` command. The panel reads data through the
`auto-model-fallback.history` RPC — the window process never touches the file
system.

> The panel renders inside the OpenCode **desktop app**. Browser clients do not
> load plugin GUIs.

## History format

One JSON object per line, append-only:

```json
{"v":1,"ts":"2026-01-01T10:00:00.000Z","event":"switch","from":"provider/a-free","to":"provider/b-free","kind":"usage","reason":"quota exceeded"}
```

`event` is one of `switch`, `continuation`, `manual` or `failure`. Entries
created by the self-tests carry `"simulated": true` so they can be hidden in the
panel. No prompts, credentials or file contents are written to history.

## Troubleshooting

| Symptom | Fix |
| ------- | --- |
| Switches repeat every message | Pick the fallback model in the app's model picker; the client sends its own model with each message. |
| Panel missing | Make sure `dist/` exists (`npm run build`) and you are in the desktop app, then reload OpenCode. |
| No candidates found | Check that free providers are enabled and not listed in `ignoreProviders`; try `model_fallback_status`. |
| Config changes ignored | Config is read at plugin setup — reload OpenCode. Plugin source edits hot-reload. |
| Panel shows nothing | Verify the history file path and run `model_fallback_simulate` once. |

## Development

```bash
npm install
npm test            # node:test suite via tsx
npm run typecheck   # tsc --noEmit
npm run build       # vite build -> dist/gui-experimental.cjs
npm run dev         # rebuild the GUI on change
```

Layout:

```
src/
  index.ts            plugin wiring: events, tools, command, handoff and RPC
  engine.ts           pure error classification, eligibility and candidate ranking
  handoff.ts          pure handoff/continuation document builders
  report.ts           /fallback report formatting (en/vi) and range parsing
  rpc.ts              typed RPC contract + history types
  gui.tsx             panel / menu / command entry
  gui/HistoryPanel.tsx SolidJS panel
  gui/styles.css      panel styling
test/
  engine.test.ts      classification, eligibility, ranking and context tests
  handoff.test.ts     transcript, handoff document and continuation prompt tests
  report.test.ts      report and range-parsing tests
```

Questions and ideas: [GitHub Discussions](https://github.com/hhip201/auto-model-fallback/discussions).

See [CONTRIBUTING.md](CONTRIBUTING.md) for the PR workflow.

## License

[MIT](LICENSE) © 2026 hhip201
