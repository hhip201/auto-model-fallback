# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.2.x   | ✅        |
| < 0.2   | ❌        |

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use GitHub's private vulnerability reporting:
<https://github.com/hhip201/auto-model-fallback/security/advisories/new>

Include:

- affected version and OpenCode version
- impact (for example: unintended paid model usage, file write outside the
  project, secret disclosure)
- reproduction steps or a minimal config
- any suggested fix

You can expect an acknowledgement within 72 hours and a status update within
7 days. Credit is given in the release notes unless you prefer to stay anonymous.

## Scope notes

This plugin runs inside OpenCode with the same permissions as the session. It:

- reads provider/model metadata and session events
- writes the history file under `~/.config/opencode/`
- writes `.opencode/session-handoff.md` when creating a continuation session

It never sends prompts or file contents to third parties on its own.
