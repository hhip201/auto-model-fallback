# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.4.2] - 2026-12-13

### Changed

- The handoff file context now includes `git diff --stat HEAD` next to
  `git status --short`, so a continuation that starts mid-edit knows which
  files are already dirty and how much changed.

### Fixed

- `model_fallback_overflow_test` compares the provider's reported prompt
  tokens with a local estimate and flags silent truncation even when the
  request returns HTTP 200.

## [0.4.1] - 2026-12-13

### Fixed

- `model_fallback_overflow_test` now sends varied CJK filler: a single
  repeated character compresses to a few thousand tokens under BPE, so it could
  never overflow a 200k window. The test also waits for the session to be idle
  before cleanup, and warns when the provider truncates the filler instead of
  reporting a real context error.

## [0.4.0] - 2026-12-13

### Added

- A real screenshot of the fallback panel in the README, plus social preview
  artwork (`assets/social-preview.png`, 1280×640).
- 12 unit tests for the handoff helpers: transcript tailing and truncation,
  nested content extraction, document layout and continuation prompt limits.

### Changed

- Extracted the handoff/continuation document builders into `src/handoff.ts`
  (`formatTranscript`, `composeHandoffDocument`, `composeContinuationPrompt`,
  `collectText`, `truncate`), so they are testable without mocking the OpenCode
  runtime. No behaviour change.

## [0.3.1] - 2026-12-13

### Changed

- npm is now the recommended install method (`opencode-auto-model-fallback`),
  with an npm badge and a source-install section for development.
- `prepublishOnly` runs type-checking, the test suite and the GUI build before
  every publish, so a broken package cannot reach the registry.

## [0.3.0] - 2026-12-13

### Added

- Engine unit tests covering error classification, free/paid eligibility,
  pinned priority, cooldowns, provider affinity and context-window ranking.
  TypeScript now type-checks `test/` alongside `src/`.

### Changed

- Extracted the pure selection logic from `src/index.ts` into `src/engine.ts`:
  `classify`, `isFree`, `usable`, `rankCandidates`, `pickModel` and
  `hasBiggerContext`. No behaviour change beyond the fix below; the module is
  now testable without an OpenCode context.

### Fixed

- A context overflow no longer counts a bigger model that is cooling down as a
  reason to switch. Previously this produced a pointless switch attempt before
  creating the continuation session.

## [0.2.1] - 2026-12-13

### Added

- `locale` option (`"en"` | `"vi"`) for the `/fallback` chat report; defaults to English.
- Unit tests for the report formatter and range parsing, wired into CI.

### Fixed

- `model_fallback_status` reported a hard-coded version instead of the package version.
- `/fallback tất cả` (and `tat ca`) did not select the "all" range because of a regex word-boundary bug.
- `engines.node` now matches Vite's real requirement (`>=20.19.0`).
- Removed an internal project reference from the source comments.

## [0.2.0] - 2026-12-13

### Added

- Automatic fallback on usage limits, context exhaustion and auth failures.
- Free-first model ranking by context window, with an explicit pinned priority
  list and per-provider ignore rules.
- Continuation sessions with a file-aware handoff (`NOTES.md`, `AGENTS.md`,
  git state, transcript tail) written to `.opencode/session-handoff.md`.
- Per-hour switch cap and per-model cooldowns to prevent loops.
- Append-only JSONL history with `switch`, `continuation`, `manual` and
  `failure` events; self-test entries are tagged `simulated`.
- Native desktop panel: KPI cards, range tabs, stacked activity chart by reason,
  fixed colour legend, filters, search and simulated-event toggle.
- `/fallback [24h|7d|30d|all]` chat command.
- Agent tools: `model_fallback_status`, `model_fallback_switch`,
  `model_fallback_simulate`, `model_fallback_handoff_preview`,
  `model_fallback_continuation_test`, `model_fallback_overflow_test`.
- RPC contract `auto-model-fallback.history` shared by server and panel.

### Fixed

- The "all" range chart now derives its window from the oldest event, clamped to
  7–90 days, instead of a fixed 14 days.
