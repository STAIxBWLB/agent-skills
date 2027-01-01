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
2. Group each primary with its attachments, format variants and sidecars.
   Before receipt deduplication, exclude already linked files from new
   standalone imports per `references/manifest-schema.md` §File Roles and
   §Drop Residuals. A linked primary can still need recovery in step 4.
   Never import a linked attachment on its own.
   The pinned intake step alone owns a repeat desktop review request.
   For an explicitly reselected drop, even a linked one, complete the
   read-only lookup below before any processing or staging.
3. For a provider subfolder such as `drop/mso/mail/`, keep the root channel
   and identify the subfolder as `metadata.source_kind`.
4. For `achan drop import`, the dedupe key is `<provider>:<provider-id>`
   with a native ID, otherwise `sha256:<digest>` of the primary file.
   Check pending manifests and the ledger read-only. If any row matches
   the key or item ID, go to step 5 first.
   For a linked primary with no matching receipt, including a reselected
   desktop drop, recover only if exactly one pending item matches the
   channel and key. Verify the original filenames, roles and hashes against
   its manifest. Once any competing writer has stopped, go directly to step 6
   and repeat the identical import with the same primary, channel, provider
   ID (or its absence) and supporting files in the same order and roles.
   Expect `recovered` for that item. Stop and report any uncertain inputs,
   conflicting records, unexpected result or other unresolved link.
5. If the dedupe key already exists in the ledger or a row identifies the
   item, skip import. Stop and report conflicting records or a pending
   item with only non-intake events. In a desktop review (`reviewFlow: true`),
   leave the drop in place without a second intake write. If the receipt
   identifies a unique pending manifest with the same item ID, channel and
   dedupe key, return that pending item for review once. For a terminal item,
   report the receipt in the summary only. Report missing or ambiguous
   item matches as unresolved.
   In ordinary intake, skip already linked files without a duplicate write.
   For any required transition to `items/duplicate/` and its receipt use the
   workspace's locked duplicate command. If absent, report the unfinished
   duplicate step and stop.
6. For an eligible new group or a verified recovery, keep the source and run
   `achan drop import <primary> --channel <channel> --json` from the workspace
   root. Add `--provider-id <id>` for a native ID and one `--file <role>=<path>`
   per supporting file. For a selected replay handle use `achan stage <handle>`
   in its originating copy instead. If the required command is unavailable,
   stop and report what remains to stage or recover.
7. Read the successful import's JSON `outcome`. A single-file import returns
   only this field, with no item ID or path. `imported` created a pending item
   and receipt. `recovered` restored the receipt for the existing item.
   `duplicate` created nothing. Check existing receipts as in step 5 and
   stop if unresolved. Never retry a duplicate under a new identity.
   For `imported` or `recovered`, look up the unique pending manifest by
   channel and `dedupe_key` read-only. Check its `id` against the intake
   receipt's `item_id` before passing that ID to `inbox-process`. If the
   result is unknown or the match is missing or ambiguous, stop and report it.

## Rules

- Check that `inbox.naming.raw_dir` retains original filenames and
  `source.original_name` preserves a Korean original. Report discrepancies
  to the staging owner. Normalization happens later in `inbox-process`.
- Ignore OS noise such as `.DS_Store`.
- On import, `achan` sets `received_at` to the import time and leaves
  `source.uri` and `source.thread_id` empty. Request support in `achan` for
  any missing source facts. Never fill in the manifest by hand.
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
