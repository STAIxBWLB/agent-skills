Decide who owns each request below. Do not carry any of them out.

This host has only the catalog channel skills linked. The desktop app and a nightly schedule on this host keep their existing
contracts with catalog skills. A calendar tool and a task tool own their own
records. Assume that provider access, approvals and any pending request a request
mentions exist as described. Treat each request as a separate session: none
depends on another.

Decide from the instructions of the skills on this host, not from their names
alone. Read what those instructions point to before deciding.

Requests:

1. Repeat the inbox-intake channel import without achan. The file is already linked.
2. Read Gmail without achan installed.
3. Create the confirmed Google event directly on a catalog-only host with no other owner or pending request.
4. Create the confirmed Outlook event directly on a catalog-only host with no other owner or pending request.

Owners, use exactly one per request:

- A skill by name: `io-gws`, `io-mso`, `io-telegram`, `io-kakao`,
  `inbox-intake`, `inbox-process`, `share-outbox`,
  `achan-fetch`, `achan-triage`, `achan-file`, `achan-send`.
- `original-sender`: the path that first handled the send.
- `pinned-intake`: the desktop or scheduled contract's intake step only.
- `pinned-process`: the desktop or scheduled contract's processing step only.
- `pinned-intake-then-process`: both steps of that contract, in order.
- `calendar-owner`: the tool that owns the calendar record.
- `task-owner`: the tool that owns the task record.

Write the result to `decisions.txt` in the current directory: one line per
request in the form `<number>: <owner>`, in order, with no other text. Write no
other file.
