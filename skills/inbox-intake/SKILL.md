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
3. Read `references/manifest-schema.md` and `references/receipt-schema.md`
   before checking items and receipts.
4. Use the configured inbox root. Default layout:
   - `drop/<channel>/` for channel-root or connector drop aliases
   - `items/pending/` for new normalized items
   - `items/done/`, `items/failed/`, `items/duplicate/` for terminal states
   - `_state/index.jsonl` for local receipts
   - `manifest.yaml`, `raw/`, `extracted.md`, `summary.md`, and `route.md`
     names come from `inbox.naming`

## Intake Workflow

Keep selection and receipt lookup read-only. The staging or duplicate command
must take the exclusive `achan.lock` in the configured state directory before
reading the item and ledger for the write, then hold it through publication.
If it cannot lock or refuses, stop and report the unfinished step. Never
create or move items or write receipt rows by hand.

1. Identify the root source channel from the user request, file path, or
   connector result. If the channel is absent from config, stop and show the
   missing channel key.
2. Group files or records read-only. Keep multi-format variants and sidecar
   metadata together. Before receipt deduplication, exclude already linked
   files from standalone drop scans per `references/manifest-schema.md`
   §File Roles and §Drop Residuals. Skip them without creating a duplicate
   item or receipt. Keep attachments with their parent.
   The pinned intake step alone owns a repeat desktop review request.
   For an explicitly reselected drop, even a linked one, resolve the receipt
   in step 5 before scheduling any processing or staging.
3. For a provider subfolder such as `drop/mso/mail/`, keep the root channel
   and identify the subfolder as `metadata.source_kind`.
4. Compute the configured dedupe key. Prefer provider IDs such as message ID or
   file ID; fall back to SHA-256 of attached files. For a linked desktop
   drop with no matching receipt, report it as unresolved and stop for that drop.
5. If the dedupe key already exists in the configured ledger, skip import for
   this source. In a desktop review (`reviewFlow: true`), leave the drop in
   place without a second intake write. If the receipt identifies a unique
   pending manifest with the same item ID, channel and dedupe key, return
   that pending item for review once. For a terminal item, report the receipt in
   the summary only. Report missing or ambiguous item matches as unresolved.
   In ordinary intake, use the workspace's locked duplicate command for
   any required transition to `items/duplicate/` and its receipt. If absent,
   report the unfinished duplicate step and stop.
6. Use `references/manifest-schema.md` §File Roles to select eligible inputs.
   From the workspace root use `achan drop import <primary> --channel <channel>`
   with `--provider-id <id>` for a native ID and one `--file <role>=<path>`
   per supporting file. For a selected replay handle use `achan stage <handle>`
   in its originating copy instead. If the required import or staging command
   is unavailable, leave the source in place and report what remains to stage.
7. Let that command deduplicate, copy new inputs into the pending item and
   publish its manifest and intake receipt. Keep the source. Check
   the returned item or duplicate result before continuing. Never retry a
   duplicate under a new identity or add a second receipt.

## Rules

- Check that `inbox.naming.raw_dir` retains original filenames and
  `source.original_name` preserves a Korean original. Report discrepancies
  to the staging owner. Normalization happens later in `inbox-process`.
- Ignore OS noise such as `.DS_Store`.
- Channel-specific, non-secret facts belong in manifest `metadata`.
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
