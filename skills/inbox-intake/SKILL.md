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
   - `items/done/`, `items/failed/`, `items/duplicate/`, `items/rejected/` for
     terminal states. Maru instead moves rejected items to `rejected/` beside
     the inbox root, in a folder per channel when the channel is known
   - `_state/index.jsonl` for local receipts
   - `manifest.yaml`, `raw/`, `extracted.md`, `summary.md`, and `route.md`
     names come from `inbox.naming`

## Intake Workflow

Keep selection and receipt lookup read-only. The staging or duplicate command
must take the exclusive `achan.lock` in the configured state directory before
reading the item and ledger for the write, then hold it through publication.
If it cannot lock or refuses, stop and report the unfinished step. Never
create or move items or write receipt rows by hand.

An input left for the user, such as a drop held for review or an unstaged
handle, stays in place. Report why and continue with the other inputs.

For every receipt lookup, count an existing `intake` or legacy `ingest` event
for the same `item_id` as the intake receipt. Check the channel and dedupe key
against the manifest even if the legacy row omits them. Report conflicts
and stop. Only `achan` writes new intake receipts.

Look up a native ID in the ledger and in the manifests of every pending and
terminal location above, as both `<provider>:<id>` and the bare `<id>` that
older records hold. Join a matching manifest to its rows by item ID, since older
rows can lack the key. A bare key matches only a record with the same provider.
If that record names no provider, or another provider on the same channel,
hold the drop and report the pair for user review. `achan` does not match a
bare ID that contains `:`, such as the `sha256:` ID of a Kakao relay message.
If only that form matches and no receipt exists, report it and stop, without
an import, stage or recovery.

Only an item under the configured pending path counts as pending below. An item
in a terminal location does not, even if its manifest still says `pending`.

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
4. For a selected replay handle, go to step 6 in its originating copy. For
   Kakao, first make these checks there. A handle is not a message ID:
   identify a relay message by the `message.id` in its `kakao-msg/v1` envelope.
   - Find the envelope of every recorded item, except one that is clearly not a
     relay message: its `metadata.origin` is `download`, its primary file has
     another schema, or `source.original_name` rules it out, such as
     `export.txt` or a PDF. The other manifest fields cannot rule it out,
     because without an origin a replay and a download can look the same there.
   - If an envelope is missing, for example after cleanup, read a copy whose
     SHA-256 matches the item's manifest. Without one, name the item and leave
     new relay handles unstaged until the user provides the filed copy or
     confirms that the item did not come from KakaoTalk.
   - Replay and drop imports need separate copies. An item with an envelope
     came from a drop if its `metadata.origin` is `drop` or, without that
     field, if the ID in its own key is the `message.id` of its envelope. If the
     copy holds such an item, report it and stop. Any other key without the
     field leaves the origin unknown: continue with the checks below. The
     receipt's `source` is `drop` for both.
   - Look up the handle's own key from step 6. If a row matches, go to step 5.
     If only a pending manifest matches, step 6 restores the receipt: skip the
     comparison below, but not the collection. If only a terminal manifest
     matches, leave the handle and the item as they are, report the missing
     receipt and ask the user to restore it from the original ledger.
   - List the current handles once in the copy: `achan io kakao exports --json`
     for `export-<digest>` handles, `achan io kakao collect --json` for relay
     handles. If a command fails, report its `advice` and leave its handles
     unstaged. `collect` updates the inbox index (`auto/kakao/_index.json` in
     the copy's inbox), then the checkpoint (`kakao.json` in the state
     directory). After a storage failure the index may already have changed: ask
     the user to check both files before you collect again. Leave a handle that
     `selections` does not list unstaged too.
   - To list an export again, ask the user to put the same file back as a
     `.txt` directly under the copy's `exports/`. Changed content gets a new
     handle. If `exports_held` is not 0, files there exceed the limit of 8 MiB
     each or 32 MiB in total: ask for a copy that holds only the needed export.
     Go to step 6 for a listed export.
   - `collect` does not report why a relay handle is unlisted. Give the user
     possible reasons, not an established one. Ask them to check that
     `window_days` in the copy's root `kakao.json` covers the message's date,
     that `bus/` holds the message and the complete record of any attachment,
     and that `intake/` holds the attached file. If `evidence` in the
     checkpoint suggests that the message's attachment fits more than one date,
     name every candidate date from its `days` as another possible reason and ask
     the user to review those records. An answer does not make the handle
     stageable: collect again and select a listed handle.
   - Add what `captures` in the `collect` output shows: each count that is not
     0, except `linked`, and `pending` if it is true. These are possible reasons
     too. The output does not say which handle a count affects, so say that it
     is unknown.
     - `malformed`: rows of `bus/media/captured.jsonl` cannot be read.
     - `pending`: the last row of that file has no newline at its end, so it was
       not read, even if it looks complete. Ask for a fully synced copy before
       collecting again.
     - `over_budget`: a file did not fit in what was left of the scan limit.
       Suggest a smaller isolated copy that holds only the needed files, and
       keep the originals.
     - `oversized`: the recorded `size_bytes` or the file itself exceeds the
       size limit for one file. Ask the user to check both; a smaller copy does
       not help.
     - `unmatched`: `achan` could not confirm that a recorded file belongs to
       its message. This counts the `over_budget` and `oversized` files again.
       If it is higher than those two together, ask the user to compare the
       row's `room_slug` with the message's folder under `bus/messages/`, its
       `message_id` and `name` with the envelope, and its `name`, `size_bytes`
       and `sha256` with the local file. `intake/verified.json` is a JSON object
       that maps a handle to the file's SHA-256 in lowercase hex. A row without
       `sha256` needs an entry there, and an entry must equal the row's `sha256`
       if both exist. Only the user adds or corrects either value, from a source
       they trust. Do not compute one from the local file or write it: that
       would only confirm the file against itself.
       If all of these agree, check the `name` itself: `achan` does not accept
       one that starts or ends with a dot or a space, contains a colon or a
       control character, or is `verified.json`. Report that replay cannot stage
       that file, and do not rename it.
   - For a listed new relay handle, compare `evidence[<handle>].id` with the
     `message.id` of every recorded envelope. Without a match, go to step 6. On
     a match, leave this handle unstaged and apply the date check below to the
     pair. If the dates match, or the user confirms a duplicate, report the
     message as already recorded. Go to step 6 only once the user has confirmed
     that they are different messages.

   For `achan drop import`, the dedupe key is `<provider>:<provider-id>`
   with a native ID, otherwise `sha256:<digest>` of the primary file.
   Check the manifests and the ledger read-only.
   For a Kakao envelope that matches a row or manifest, first compare its
   `sent_at` date with that of the recorded item's envelope. Unless the two
   envelopes are identical, a date can be compared only if its envelope has
   `sent_at_estimated: false`; older relays left the field out. If the dates
   differ or cannot be compared, leave that input in place and report the pair
   for user review. For a drop, continue below once the user has confirmed a
   duplicate. If the user confirms different messages, leave the drop in place
   and report it as not recorded: the shared ID cannot identify a second item.
   Do not import it without its ID or move it to `items/duplicate/`.
   If any row matches the key or item ID, go to step 5 first. If only a
   terminal manifest matches, report the missing receipt and stop.
   For a linked primary with no matching receipt, including a reselected
   desktop drop, recover only if exactly one pending item matches the
   channel and key. Verify the original filenames, roles and hashes against
   its manifest. Once any competing writer has stopped, go directly to step 6
   and repeat the identical import with the same primary, channel, provider
   ID (or its absence) and supporting files in the same order and roles.
   Expect `recovered` for that item. Stop and report any uncertain inputs,
   conflicting records, unexpected result or other unresolved link.
5. If the dedupe key already exists in the ledger or a row identifies the
   item, skip import. If a pending item has matching rows but none is an
   intake receipt, stop and report it. In a desktop review (`reviewFlow: true`),
   leave the drop in place without a second intake write. If a unique pending
   manifest matches the selected channel and dedupe key and its ID matches
   the receipt, return that pending item for review once. For a terminal item,
   report the receipt in the summary only. Report missing or ambiguous
   item matches as unresolved.
   In ordinary intake, skip already linked files without a duplicate write.
   For any required transition to `items/duplicate/` and its receipt use the
   workspace's locked duplicate command. If absent, report the unfinished
   duplicate step and stop.
6. Keep the source. Use the command for the selected input at its workspace
   root. If the command or the lookup identity is unavailable, stop and
   report what is missing. Use the channel's configured provider for each
   `<provider>` prefix.
   - For a new drop or verified recovery, run
     `achan drop import <primary> --channel <channel> --json`.
     Add `--provider-id <id>` for a native ID and one `--file <role>=<path>`
     per supporting file.
   - For a recorded read, run `achan stage <handle> --json`. Use the
     `read.json` source's channel and `<provider>:<identity>`. Match the
     source to the handle's `binding.json` scope under
     `reads/artifacts/<handle>/` in the state directory. Both digests are
     lowercase SHA-256 hex over compact UTF-8 JSON arrays (absent team is
     `null`). Scope uses `["achan-read/v1", provider, account, operation, team, resource, channel]`.
     Identity uses `[provider, account, team, resource, schema, message.id]`
     with the last two fields from the adjacent `message.json` envelope.
   - For Kakao replay, run `achan io kakao stage <handle> --json`. Read the
     channel from `kakao.json` at the root of the originating copy.
     Use `<provider>:<handle>` for a relay message or
     `sha256:<digest>` for an `export-<digest>` handle.
7. Read the successful command's JSON `outcome`. A single-file import returns
   only this field. Staging also omits the item ID and path.
   For a Kakao envelope with any outcome but `imported`, first repeat the
   step 4 comparison for a match it has not covered, since another intake can
   record one after the lookup. Leave out the item just staged. Do not pass an
   item held for review to `inbox-process`.
   - `duplicate` or `replayed` created nothing. Check existing receipts as
     in step 5. If `replayed` mail has no match for `<provider>:<identity>`,
     report that the message may already be recorded under another mail key.
     Stop if unresolved. Never retry under a new identity.
   - `imported` created a pending item and receipt. `recovered` restored the
     receipt for the existing item. Handle staging returns `staged` for either.
     For all three, look up the unique pending manifest by channel and
     `dedupe_key` read-only. Check its `id` against the intake receipt's
     `item_id` before passing that ID to `inbox-process`.
   - Stop and report an unknown outcome or a missing or ambiguous match.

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
