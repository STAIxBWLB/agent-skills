# Workspace Config

The `vault-extract` and `vault-connect` skills are installed by `vmem setup <host> --apply`.

`inbox-process` expects the same `inbox` section used by `inbox-intake`, plus
optional hooks:

```yaml
inbox:
  root: <workspace>/inbox
  filing: off
  paths:
    drop: drop
    items: items
    pending: items/pending
    done: items/done
    failed: items/failed
    duplicate: items/duplicate
    rejected: items/rejected
    state: _state
    receipts: _state/index.jsonl
  naming:
    item_id_template: "{date}-{channel}-{slug}"
    raw_dir: raw
    manifest_file: manifest.yaml
    extracted_file: extracted.md
    summary_file: summary.md
    route_file: route.md
  channels:
    kakao:
      provider: kakao
      skill: io-kakao
      kind: bundle
      drop_paths: [drop/kakao]
      source_kinds:
        messages: message
        files: attachment
      dedupe: sha256
  processing:
    require_confirm_before_route: true
    summary_schema: inbox-summary/v1
  hooks:
    residual_counter: [<read-only-counter>]
    route_validator: [<read-only-validator>]
    task_skill: task-management
    vault_extract_skill: vault-extract
    vault_connect_skill: vault-connect
    digest_output: _state/digests
    processed_source_cleanup: [~/Downloads]
    processed_inbox_cleanup: true
```

Live filing is off by default. Only the owner can enable `inbox.filing: live`
for `achan item apply` in a real inbox. It still requires a person's approval
of the exact plan and fingerprint. Leave the setting unchanged. Review,
proposals and intake do not require live filing.

For the argv hook contracts, read `../SKILL.md` §Hooks.

`ideation` handoff destinations are not configured here. The scratchpad already
declares its own root and collection names under `paths.scratchpad` and
`scratchpad.*_subdir`; resolve them through `../../lib/scratchpad_adapter.md`
(relative to the skill directory). Resolve `../..` from the skill directory's real path, with symlinks resolved (for example `cd -P <skill-dir>/../.. && pwd`).
Do this rather than adding an `inbox`-side key that names the same directory twice.
Those destinations are proposed to the user for confirmation, never written by
this skill.

Project classification must read the paths configured under `ssot`.

Processing must use `inbox.naming` for generated artifact names. Read manifests
from `manifest_file`; write extracted text, summaries, and route proposals to
the configured `extracted_file`, `summary_file`, and `route_file` inside each
item directory. Raw originals stay under `raw_dir`.

When invoked as `inbox-process <channel> [context...]`, `<channel>` must match
an `inbox.channels` root key. Remaining free text is processing context; tokens
with `key=value` shape are processing hints. These hints can influence summary
and route proposals, but they do not bypass route confirmation.
