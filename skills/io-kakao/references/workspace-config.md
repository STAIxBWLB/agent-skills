# Workspace Config

```yaml
io:
  providers:
    kakao:
      skill: io-kakao
      enabled: true
      relay_root: ~/Dropbox/work/inbox/kakao-bridge
      secrets: {}
      capabilities:
        - message.scan
        - attachment.reference
        - export.import
        - message.send
```

- `relay_root` - this machine's copy of the synced folder that the relay's
  `sync_root` names; the path above is an example. Use an absolute or `~/` path:
  Maru and the send script resolve a relative one from different folders. See
  `references/relay-layout.md` for the bus contract.
- `message.send` - queued outbound text via `outbox/pending/`; gated by the
  relay's `send.enabled` switch and the room's `enabled` and `send_allowed`.

Chat room names, monitor config paths, and local service state are
workspace-local values.

## Choosing the send queue

Before queueing, `scripts/kakao_send.py` checks the entire
`workspace.config.yaml` under `--work`, including lines after `relay_root`.
It accepts this subset of YAML.

- Use one UTF-8 document with LF or CRLF line endings and spaces for
  indentation. Blank lines, comment lines and one initial `---` are allowed.
  A space followed by `#` starts a trailing comment outside quotes. A hash
  inside quotes or in `relay#1` belongs to the value.
- Write `key:` or `key: value`. Keys must be unquoted, including in inline
  maps. Start each key with an ASCII letter, digit or underscore. Later
  characters can also include `.`, `/` and `-`.
  Align siblings and indent children under empty entries. Lists accept
  `- item`, `- key: value` and `- - item`. A list can start in the same
  column as its parent key.
- Keep values on one line. Quote text that starts with a YAML indicator,
  contains a colon followed by a space or ends in a colon. Single and double
  quotes preserve the enclosed text without support for backslashes,
  escapes or doubled quotes.
- Use nested block mappings for `io.providers.kakao`. Each key on the path
  through `relay_root` can appear only once under its parent. The folder name
  must contain at least one non-whitespace character. Quoted names keep
  their leading and trailing spaces. Quote a name that looks like a null,
  boolean, number, date or timestamp. Other settings can use one-line lists
  and maps such as `[one, {key: two}]`. In these collections quote text
  containing `?` or starting with `:`.

Unsupported syntax anywhere stops the script before it writes a request.
This includes block text, anchors, aliases and tags. Tabs are allowed only
on comment lines. Other control characters within a line and invisible
format characters such as a byte order mark or zero-width joiner stop the
script even in comments. The error reports the line number and suggests
`--relay-root` without printing the line or workspace path.

Check `--work` if the file is missing or cannot be read. If the file uses
other YAML features or the folder is unset, verify the local synced folder and
pass it with `--relay-root <folder>` to skip the file entirely. An empty or
whitespace-only `--relay-root` stops the script before queueing. Selecting a
folder grants no permission to send.
