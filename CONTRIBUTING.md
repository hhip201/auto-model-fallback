# Contributing

Thanks for taking the time to contribute! This project aims to stay small,
readable and safe to run inside a live OpenCode session.

## Development setup

```bash
git clone https://github.com/hhip201/auto-model-fallback.git
cd auto-model-fallback
npm install
npm test
npm run typecheck
npm run build
```

`npm run dev` rebuilds the desktop panel on change. Plugin source edits hot-reload
in OpenCode; config and `opencode.json` changes need a reload.

## Project layout

| Path                     | Responsibility                                          |
| ------------------------ | ------------------------------------------------------- |
| `src/index.ts`           | Fallback engine, tools, `/fallback` command, RPC server |
| `src/report.ts`          | `/fallback` report formatting (en/vi), range parsing    |
| `src/rpc.ts`             | Typed RPC contract and history types (no dependencies)  |
| `src/gui.tsx`            | Panel, menu item and command registration               |
| `src/gui/HistoryPanel.tsx` | SolidJS panel UI                                      |
| `src/gui/styles.css`     | Panel styling and fixed colour palette                  |
| `dist/`                  | Built GUI bundle (`npm run build`)                      |

## Guidelines

- **Free-first.** Fallback targets must remain free unless the user opts in.
- **Never break a session.** History logging and handoff writes are best effort;
  a failure there must not abort a fallback.
- **No secrets, no prompts.** Never write credentials, prompt text or file
  contents to the history file or logs.
- **Small diffs.** One concern per pull request; keep unrelated refactors out.
- **Types over casts.** `npm run typecheck` must pass with no errors.
- **Test the panel in the desktop app.** Browser clients do not load plugin GUIs.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(panel): add reason filter chips
fix(engine): skip cooling providers during ranking
docs: clarify continuation handoff
chore(deps): bump vite
```

## Pull request checklist

- [ ] `npm test` passes
- [ ] `npm run typecheck` passes
- [ ] `npm run build` passes and `dist/` is updated when the GUI changed
- [ ] Manual test in the OpenCode desktop app (panel + one fallback)
- [ ] No personal paths, provider keys or history files in the diff
- [ ] README / CHANGELOG updated when behaviour changes

## Reporting bugs

Open an issue with the bug template. Include OpenCode version, OS, the relevant
config (redact keys and account names) and the history lines around the event.
