# Kakao Relay Bus Layout

Contract between the dedicated-Mac relay (`agent-kakao-relay`) and consumers
(Maru on the work Mac, this skill's send script). The bus is a plain folder
kept in sync by an external tool (Dropbox/iCloud/Syncthing).

There is no shared default. Set `io.providers.kakao.relay_root` in
`workspace.config.yaml` to this machine's copy of the folder that the relay's
own `sync_root` names. The paths may differ between machines (for example
`~/Dropbox/work/inbox/kakao-bridge`), but both must be the same synced
folder; otherwise requests are queued where the relay never looks.

## Tree

```
kakao-bridge/
  status/relay.json                      # relay writes: state=running|paused, heartbeat_at,
                                         #   last cycle, per-room counts, kakao.ready, last error
  rooms/rooms.json                       # relay writes: scanned chat list + managed /
                                         #   send_allowed / priority flags
  messages/<room-slug>/YYYY-MM-DD/<hhmmss>-<hash8>.json
                                         # relay writes: one kakao-msg/v1 envelope per message
  media/_incoming/                       # KakaoTalk download folder points here directly
  outbox/pending/<uuid>.json             # CONSUMERS write (atomic tmp+rename): kakao-send/v1
  outbox/attachments/<uuid>-<name>       # CONSUMERS write: unused; the relay sends text only
  outbox/done/<uuid>.json                # relay writes: request + result appended
```

## Single-writer rule

Exactly one machine ever writes a given file. The relay owns `status/`,
`rooms/`, `messages/`, `media/`, and `outbox/done/`. Consumers own
`outbox/pending/` and `outbox/attachments/`. No file is ever edited by both
sides, so sync "conflicted copy" files cannot arise. Relay-local state
(dedupe rings, cursors, logs, paused flag) lives outside the bus.

## Reading rules (tolerate partial sync)

- Skip JSON files that fail to parse; retry on the next cycle.
- Ignore media files whose mtime is newer than ~10 seconds (still syncing).

## Schemas

### kakao-msg/v1 — message envelope

Shaped so a literal copy into `inbox/drop/kakao/` is a valid staged message
file (mirrors `inbox_drop::stage_message_json`'s `{provider, kind, message}`).
`message.id` is a `sha256:` value the relay makes from room, minute, sender and
text, because KakaoTalk shows no message ID. Identical messages in one minute
get different ids, so use the supplied `id` as the inbox `dedupe_key`
(`dedupe: sha256`) and never recompute it.

```json
{
  "schema": "kakao-msg/v1",
  "provider": "kakao",
  "kind": "message",
  "message": {
    "id": "sha256:...",
    "chat": "RISE1-...",
    "room_slug": "rise1-...",
    "sender": "...",
    "is_me": false,
    "text": "...",
    "sent_at": "2026-07-30T09:12:00+09:00",
    "sent_at_estimated": false,
    "captured_at": "2026-07-30T09:15:02+09:00",
    "engine": "agent-kakao-driver",
    "attachments": [{ "type": "photo|file", "name": null, "path": null }]
  }
}
```

Notes: `sent_at` has minute precision. When `sent_at_estimated` is `true`, the
date or time was inferred; do not treat it as observed. Envelopes from earlier
relays may carry `maru-kakao-driver` or `kmsg` as `engine`. Room slugs are
stable ASCII; the original Korean room name is preserved in `chat` and
`rooms/rooms.json`.

### kakao-send/v1 — send request (`outbox/pending/<uuid>.json`)

```json
{
  "schema": "kakao-send/v1",
  "id": "<uuid>",
  "chat": "RISE1-...",
  "text": "...",
  "attachment": null,
  "requested_by": "work-mac",
  "requested_at": "2026-07-30T09:20:00+00:00"
}
```

Requests are text only. The relay fails any request whose `attachment` is not
null, and does not send its text either.

### Send result (`outbox/done/<uuid>.json`)

The request object plus:

```json
{ "result": { "ok": true, "error": null, "sent_at": "2026-07-30T09:20:08+00:00" } }
```

Idempotency: a request id present in `outbox/done/` is never re-sent.

## Send safety rails (relay side)

- `send.enabled` master switch, default off. While it is off the relay leaves
  requests in `outbox/pending/` with no result, and may send them once it is
  turned on.
- The room needs both `enabled: true` and `send_allowed: true`. `enabled` also
  lets the relay read and store that room's messages; there is no send-only
  setting.
- Room re-resolved by exact display name against a fresh native chat scan before
  every send; no match = failed, never guessed.
- One send in flight; global pause blocks both polling and sending.
- Malformed or unknown-room requests land in `outbox/done/` marked failed.
- Requests with an attachment land in `outbox/done/` marked failed.

## Intake path (work Mac)

Envelopes are viewed read-only any time. On explicit "Process now", Maru
copies new envelopes into `inbox/drop/kakao/messages/` and stable media
files into `inbox/drop/kakao/files/` (matching the channel `source_kinds`
mapping); from there the normal `inbox-intake` → `inbox-process kakao`
pipeline runs (classification and routing stay confirmation-gated).

The copy keeps only the file name. Two new envelopes from different day folders
that share a name, possible in archives from older relays, leave only the later
one in the drop. Before the first "Process now" on such an archive, look for
names that repeat across `messages/` day folders and have the user review them.

The media step reads only files directly under `media/_incoming/`. It needs two
relay settings:

- `files.download_dir` names `media/_incoming` under the relay's `sync_root`,
  the same folder as KakaoTalk's "Download to:" setting. Write it as an absolute
  or `~/` path; the relay does not resolve it against `sync_root`.
- `files.room_folders` is `false`, the default. When it is `true`, the relay
  moves ordinary file downloads to `media/_incoming/<room-slug>/`, and this step
  skips the moved files. A finished download stays directly under
  `media/_incoming/` until a relay pass over its room moves it, so this step can
  still copy it. Captured photos stay there and are copied. A consumer that
  supports room folders finds each file through `saved_path` in
  `media/captured.jsonl`, a path on the relay machine.
