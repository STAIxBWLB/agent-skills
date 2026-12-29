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
