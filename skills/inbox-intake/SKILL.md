---
name: inbox-intake
description: >
  For inbox imports, deduplication and staging drops, files or messages,
  prefer achan-fetch. This entry serves existing intake callers and hosts
  without that skill.
---

# Inbox Intake

Before starting, resolve this skill directory through symlinks and read
`../../lib/channel-routing.md`. Continue below only for the retained catalog path.

Normalize any external or channel-root input into a file-backed inbox item. This
skill does not summarize, route, extract tasks, or write to a vault.

## Boot Sequence

1. Find `workspace.config.yaml` by walking up from the current directory.
2. Read `inbox`, including `inbox.paths` and `inbox.naming`, and
   `io.providers` from that file.
3. Load `references/manifest-schema.md` before creating or editing a manifest,
   and `references/receipt-schema.md` before appending a receipt.
4. Use the configured inbox root. Default layout:
   - `drop/<channel>/` for channel-root or connector drop aliases
   - `items/pending/` for new normalized items
   - `items/done/`, `items/failed/`, `items/duplicate/` for terminal states
   - `_state/index.jsonl` for local receipts
   - `manifest.yaml`, `raw/`, `extracted.md`, `summary.md`, and `route.md`
     names come from `inbox.naming`

## Intake Workflow

1. Identify the root source channel from the user request, file path, or
   connector result. If the channel is absent from config, stop and show the
   missing channel key.
2. Group files or records read-only. Keep multi-format variants and sidecar
   metadata together. Before receipt deduplication, exclude already linked
   files from standalone drop scans per `references/manifest-schema.md`
   §File Roles and §Drop Residuals. Skip them without creating a duplicate
   item or receipt. Keep attachments with their parent. Only an explicitly
   reselected desktop drop proceeds to the review lookup in step 5 even
   when linked. Complete the lookup before staging or copying anything.
3. If the source path is under a provider-specific subfolder such as
   `drop/mso/mail/`, store that folder name as `metadata.source_kind`; do not
   change the manifest `channel` away from the root channel.
4. Compute the configured dedupe key. Prefer provider IDs such as message ID or
   file ID; fall back to SHA-256 of attached files. For a linked desktop
   drop with no matching receipt, report it as unresolved and stop for that drop.
5. If the dedupe key already exists in `_state/index.jsonl`, stop intake for
   this source. In a desktop review (`reviewFlow: true`), leave the drop in
   place without a second intake write. If the receipt identifies a unique
   pending manifest with the same item ID, channel and dedupe key, return
   that pending item for review. For a terminal item, report the receipt in
   the summary only. Report missing or ambiguous item matches as unresolved.
   In ordinary intake, create or move the item under `items/duplicate/` and
   record the existing receipt.
6. For new sources, apply the standalone eligibility and attachment rules in
   `references/manifest-schema.md` §File Roles. For each eligible item create
   `<inbox.paths.pending>/<item-id>/<inbox.naming.manifest_file>` from
   `templates/manifest.yaml`. Build `<item-id>` with
   `inbox.naming.item_id_template`; the default is `{date}-{channel}-{slug}`.
7. Copy or move raw inputs into the item `inbox.naming.raw_dir` directory
   according to the caller's explicit request. For channel-root imports,
   default to copy. When an inbound attachment filename is Korean, write the
   Korean filename to manifest `source.original_name` (the raw copy MAY keep
   the Korean name because `inbox/items/**` is exempt per
   `ssot.naming_and_placement` §A4).
8. Append one JSONL receipt to `_state/index.jsonl` using
   `references/receipt-schema.md`.

## Rules

- Keep original filenames inside `inbox.naming.raw_dir`; normalization happens
  later in `inbox-process`.
- Ignore OS noise such as `.DS_Store`.
- Store channel-specific but non-secret facts under manifest `metadata`.
- Never embed tokens, account IDs, tenant IDs, chat IDs, or private URLs in this
  skill package.
- Do not call external providers directly. Provider fetch/search/download work
  belongs to `io-*` skills.
- Do not write to a vault. If an item has knowledge value, leave it for
  `inbox-process` or an explicit vault skill.

## References

- `references/manifest-schema.md` - normalized inbox item schema
- `references/receipt-schema.md` - receipt schema and event vocabulary
- `references/workspace-config.md` - expected runtime config keys
- `templates/manifest.yaml` - manifest starter template
