---
name: io-telegram
description: >
  For Telegram messages, exports and attachments, prefer achan-fetch for reads
  and staging or achan-send for notifications. This entry serves existing
  monitor and session callers and hosts without the matching skill.
---

# IO Telegram

Before starting, resolve this skill directory through symlinks and read
`../../lib/channel-routing.md`. Continue below only for the retained catalog path.

Provide Telegram primitives and normalized inbox export.

## Boot Sequence

1. Find `workspace.config.yaml`.
2. Read `io.providers.telegram`.
3. Verify the requested capability and the configured secrets reference.
4. For inbox imports, pass message batches and attachments to `inbox-intake`.

## Capabilities

- message/export scan
- attachment download
- bot notification when configured
- session-backed read when configured

## Shared runtime

Install `telethon` in the shared skill environment with `askill env sync --apply`.
Launch these scripts through `scripts/run.sh`, which selects the interpreter in
the order documented in `envs/default/REFERENCE.md`.

- `scripts/run.sh scripts/telegram_monitor.py --output-json --once --session-file <absolute>`
  prints normalized recent messages to stdout and does not write to the inbox.
- `scripts/run.sh scripts/auth.py --session-file <absolute>` runs interactive
  Telethon login in a terminal. API id/hash and tokens must come from
  environment or workspace-local runtime config.

## Rules

- Use chat/message IDs only in workspace-local manifests or receipts.
- Never store bot tokens, chat IDs, session paths, or monitored room names in
  this skill package.
- Group related messages into one inbox item when they form one topic.
- Do not classify messages or create tasks directly; use `inbox-process`.

## References

- `references/workspace-config.md` - expected runtime provider keys
