---
name: io-kakao
description: >
  For KakaoTalk messages, relay exports and attachments, prefer achan-fetch
  for reads and staging. Use io-kakao for confirmed text queueing, existing
  relay callers and reads on hosts without achan-fetch.
---

# IO Kakao

Before starting, resolve this skill directory through symlinks and read
`../../lib/channel-routing.md`. Continue below only for the retained catalog path.

Provide KakaoTalk message/file intake primitives, queued outbound send, and
normalized inbox export.

Live messages flow through a dedicated-Mac relay (`agent-kakao-relay`) over a
synced folder; this skill never calls KakaoTalk directly. The bus
layout and schemas are defined in `references/relay-layout.md`.

## Boot Sequence

1. Find `workspace.config.yaml`.
2. Read `io.providers.kakao` (including `relay_root`).
3. Verify the requested capability and configured monitor or export path.
   Before copying relay messages or media into the inbox drop, read "Intake
   path" in `references/relay-layout.md` for the file-name check to make first
   and the settings media needs.
4. For inbox imports, pass message batches and file references to
   `inbox-intake`.

## Capabilities

- message monitor output (relay bus `messages/` envelopes)
- export file intake
- attachment reference intake
- message send, queued (relay bus `outbox/pending/`, allowlist-gated)
- local notification handoff when configured

## Send (queued, relay)

Use `scripts/kakao_send.py` to enqueue a `kakao-send/v1` request; the
dedicated-Mac relay performs the actual send. The script needs Python 3.9 or
later:

```bash
python3 scripts/kakao_send.py --work <workRoot> \
  --chat "<exact room name>" --text "message"
```

- If the script stops on `workspace.config.yaml` or `relay_root`, read
  `references/workspace-config.md` before you pass `--relay-root` or edit the
  file.
- Always confirm with the user before sending to other people.
- Send text only. The relay fails any request with an attachment, including its
  text.
- The room needs both `enabled: true` and `send_allowed: true` on the relay;
  otherwise the request comes back failed in `outbox/done/`. Enabling a room
  also lets the relay read and store its messages, so confirm that with the user.
- While the relay's `send.enabled` switch is off, the request stays in
  `outbox/pending/` with no result and may be sent once the switch is on.
- Check `outbox/done/<id>.json` for the result. Before queuing the message again,
  check the original id in both `outbox/done/` and `outbox/pending/`.
- A failed result does not prove that nothing was sent. If its error contains
  `[SEND_UNVERIFIED]` or leaves the delivery unclear, have the user look in the
  chat first. A new request gets a new id, so it can send the message twice.

## Rules

- Store chat room names and local monitor settings only in workspace config or
  the configured `secrets.root` (with `.secrets` kept only as a legacy compatibility symlink).
- Group related messages into one inbox item when they form one topic.
- Do not classify messages or create tasks directly; use `inbox-process`.
- Use the relay's `message.id` as the dedupe key. Use a file hash only for input
  that has no `message.id`, such as an export or a downloaded file.
- Archives from older relays can hold one `message.id` under two `sent_at` dates.
  Have the user review such a pair before you treat the later envelope as a
  duplicate. Do the same when the envelopes differ and either lacks
  `sent_at_estimated: false`, even if the dates are equal.

## References

- `references/workspace-config.md` - runtime provider keys, the YAML the send
  script accepts, and how to choose the queue folder
- `references/relay-layout.md` - relay bus tree, single-writer rule, schemas
