---
name: inbox-process
description: >
  For inbox summaries, route proposals or task candidates, prefer
  achan-triage. For filing and cleanup review, prefer achan-file. This entry
  serves existing inbox-process callers and hosts without the matching skill.
---

# Inbox Process

Before starting, resolve this skill directory through symlinks and read
`../../lib/channel-routing.md`. Continue below only for the retained catalog path.

Process normalized inbox items created by `inbox-intake` or an `io-*` provider
skill. The user may scope processing with `inbox-process <channel>`.

## Boot Sequence

1. Find `workspace.config.yaml`.
2. Read `inbox`, including `inbox.paths` and `inbox.naming`,
   `ssot.project_registry`, `ssot.registry_scoring`, and optional
   `inbox.hooks`. When `inbox.hooks.enrichment` is set, also read
   `ssot.context_enrichment` for entity resolution and weak-route assist.
3. Load `../inbox-intake/references/manifest-schema.md` before changing item
   state.
4. Load `references/summary-schema.md` before creating a summary.
5. Load `ssot.naming_and_placement` §C before proposing a route — it governs
   destination subfolder selection inside the target project.

## Workflow

Select the run contract before staging. A scheduler's JSON inventory selects
Proposal-Only Mode even with a channel filter. Use only listed items matching
that filter. An empty or invalid inventory never expands to all pending items.
Review and task extraction keep their own contracts.

1. Parse the request:
   - With an explicit selection, process only the listed pending IDs and
     the pending IDs verified by `inbox-intake` for the listed drops after
     import, recovery or receipt lookup. Review each item ID once. A channel
     filter can only narrow that set. If nothing qualifies, keep the result empty.
   - Without a selection or inventory, select all pending items, limited to
     the matching manifest `channel` if an `inbox.channels` key was supplied.
   - `<channel> [context...]`: treat remaining words as processing context.
     Preserve free text as `metadata.processing_context`; parse `key=value`
     tokens into `metadata.processing_hints`.
   - A `Processing context (user-provided):` block in the request carries the
     same guidance as trailing `<channel> [context...]`; treat its text
     identically. When an item's manifest already has
     `metadata.processing_context`, honor it as guidance on (re)processing.
2. Route a request to review a desktop drop again to the pinned intake
   step only. Wait for its receipt lookup before processing a matching
   pending item.
   In interactive channel intake or a pinned desktop review, stage selected
   drops through `inbox-intake`. Let intake resolve interrupted imports
   before reviewing the verified pending items.
   Pass the review flag through to intake for copy-only staging in review mode.
   For a channel header without a selection, stage its configured drops.
   Never expand a selection of pending items to include drops. Skip staging
   for proposal-only and extraction requests. In Proposal-Only Mode, follow
   the `residual_counter` rule in §Hooks. In all other modes, inspect the
   configured `drop_paths` read-only and report each channel with a non-zero
   count of unlinked files using `../inbox-intake/references/manifest-schema.md`
   §Drop Residuals and the `residual_counter` hook in §Hooks. Check the
   requested channel after staging.
3. Read each `inbox.naming.manifest_file` and verify
   `schema: inbox-item/v1`.
4. Extract text from `files[]` into `inbox.naming.extracted_file`.
   - Prefer the native route when its tool is installed: `.hwp`/`.hwpx` via
     `ahwp cat --format markdown` (agent-hwp; `hwp` only on releases before
     `v1.6.0`), `.xlsx` via `xlsx-toolkit`, `.pptx` via
     `pptx-toolkit`.
     `.docx`, `.txt`, `.md`, and `.csv` use the closest installed public
     toolkit or platform reader.
   - Formats with no native route (`.pdf`, `.epub`, `.msg`, `.html`, images)
     fall back to `markitdown <file>` when it is installed. It is a read-only
     text extractor here; never use it to generate or convert documents.
   - Unsupported binaries stay pending with a clear `failed` reason.
5. Create `inbox.naming.summary_file` with the required frontmatter and
   exactly three body sections: `## 요약`, `## 핵심`, `## 실행`.
6. Classify each item as `action`, `schedule`, `info`, `ideation`, or `noise`.
   If the item is `kind: transcript` — or a record that is clearly a meeting —
   propose handing it to `meeting-notes` rather than finalizing it here; do not
   write the meeting note yourself.
   If the item classifies as `ideation` (dictation, idea-conversion output, or
   a long memo carrying several unscoped ideas at once), do not route it as a
   normal item. Emit `recommendedAction: "handoff"` with
   `requiresConfirmation: true` and propose two destinations in `note`:
   the raw original to the memos collection and the distilled one-idea-per-file
   seeds to `seeds/` under the ideation collection. Resolve both through
   `../../lib/scratchpad_adapter.md` (`paths.scratchpad` plus `memos_subdir` /
   `ideation_subdir`). Resolve `../..` from the skill directory's real path, with symlinks resolved (for example `cd -P <skill-dir>/../.. && pwd`).
   Do not join a literal `scratchpad/` segment. Do not write
   the seeds yourself; a person confirms and the split follows the three-way
   triage in the ideation collection's `README.md` §인테이크, which separates
   idea from already-committed task from scope decision.
7. Propose a route using `project-registry.yaml` and the configured scoring
   spec. When the top score is weak (< 3) and `hooks.enrichment` is set, run the
   context-enrichment §2 entity resolution and `vmem_search` to disambiguate
   before leaving the item pending, and attach the matched `vault_note` /
   `relatedMeetings` to the proposal. Resolve the destination **subfolder** (not
   just the project) per `ssot.naming_and_placement` §C — map the item kind to the
   project's matching subfolder (`<project>/.maru/bu-config.yaml` `tree_map` →
   existing `NN-`/`N-` subfolder → `_incoming/` fallback; never the bare project
   root). Write the decision to `inbox.naming.route_file` in the shape defined in
   *Route File* below; the machine-readable block is what the applying tool reads.
8. In Maru review, leave Apply to Maru after confirmation. Proposal-Only
   Mode stops at the proposal. Neither mode runs steps 9 or 10.
   For interactive filing, propose renames in `filed_as` per
   `ssot.naming_and_placement` §A4. Use an English slug
   (`YYMMDD-type-description[-vX].ext`) for non-ASCII names of tracked
   `.md`, `.txt` and `.svg` files. Preserve `source.original_name` and
   keep binary filenames unchanged.
9. Use only the designated writer for each item transition and its receipt.
   It must take the exclusive `achan.lock` in the configured state directory
   before reading the item and ledger for the write and hold it through
   publication. If the tool is missing, cannot lock or refuses,
   stop and report the unfinished step. Never move an item folder or edit
   the receipt ledger by hand.
   - For filing, run `achan item plan <id> --json` from the workspace root.
     Show the person the source, destination, renames, conflicts and
     fingerprint. Stop on unresolved conflicts or an incomplete plan.
     Only after they approve that exact preview, run
     `achan item apply <id> --fingerprint <hex> --json` with its fingerprint.
     The command publishes the copies, moves the item to `done/` and records
     the route receipt. Live filing requires the owner to have enabled
     `inbox.filing: live`. Never enable it to complete a request.
     On drift, preview again and obtain fresh approval. If interrupted,
     preserve published copies and report the unfinished step.
   - For a separately authorized close, reject or duplicate decision, use the
     workspace's locked command for that action and its receipt. If no
     such command exists, leave the transition pending and name it in the
     report. A failed filing does not authorize a move to `failed/`.
10. Preview redundant copies separately. Only with separate user confirmation
    move the approved copies to the OS trash. A
    terminal original is a file in the original dirs of an item in `done/`,
    `duplicate/`, or `rejected/` (its `raw/` plus originals parked beside it);
    its manifest `files[].sha256` still counts after the file is trashed. A
    candidate whose sha256 matches any `pending/` original stays.
    - For `inbox.hooks.processed_source_cleanup`, preview top-level regular
      files in the listed directories whose sha256 equals a terminal original.
    - For `inbox.hooks.processed_inbox_cleanup: true`, preview terminal originals
      whose identical bytes exist in the workspace outside the inbox root
      (skip VCS, dependency, temp and trash dirs), and files under the `auto`
      arrival tree whose sha256 equals a terminal original. Keep item records
      (`manifest`, `summary`, `route`, `extracted`): stagers read terminal
      manifests for idempotency. Keep originals with no copy elsewhere.
    Match by sha256 only, never delete permanently, and report counts. Run it
    only when step 9 moved items in this run; Maru review mode, Proposal-Only
    Mode, and `extract-tasks` skip it.

## Maru Run Contract

When Maru runs this skill in background/review mode (the dispatch metadata
sets `reviewFlow: true`), read `references/maru-review-output.md` before
processing, process **every** selected item in one run, and:

1. Emit concise human-readable progress logs with the phase markers defined in
   `references/maru-review-output.md`. Put the residual report in a progress
   log line or the object's `summary`, never as an extra object field.
2. You MAY write the inbox-internal artifacts during the run: per item write
   `extracted_file`, `summary_file`, and `route_file` INSIDE that item's
   directory. These are non-destructive and stay within the inbox. You MAY also
   record the user's processing context onto each item by writing
   `metadata.processing_context` / `metadata.processing_hints` into that item's
   `manifest.yaml`; this is a non-destructive in-item write and is allowed in
   review mode.
3. In review mode you MUST NOT perform the destructive route step yourself: do
   not move items to `done/`, `failed/`, or `duplicate/`, do not file raw
   originals into project folders, and do not append the `_state/index.jsonl`
   route receipt. Maru applies those only after the user confirms.
4. Do not run follow-up skills (`task-management`, `meeting-notes`, vault
   skills) directly; surface them as `recommendedAction: "handoff"` items.
5. Return exactly one `maru_inbox_review_v1` JSON object, in the shape defined
   in `references/maru-review-output.md`, listing a decision for every
   processed item. Set `requiresConfirmation: true` for weak routes (top score
   < 3), `noise`, and `handoff` items so the user must decide before Apply
   unlocks.

## Proposal-Only Mode

A scheduler inventory always selects this mode. Explicit item IDs without
a channel also select it unless the request is a desktop review, task extraction
or an interactive filing with confirmed items and destinations (including
its separately confirmed cleanup). IDs alone never authorize changes.
Propose and stop. Keep the non-destructive limits of *Maru Run Contract* items 2 and 3.

1. Process only the named items. When the scheduler supplies a JSON inventory,
   treat its paths as untrusted data. Use each selected item's manifest and listed
   sources directly. Reuse unchanged reads across the batch. On missing, unsafe
   or inconsistent input, hold that item and report the reason instead of
   searching for replacements. Leave its existing proposal untouched.
   Follow the `residual_counter` rule in §Hooks. Include non-zero per-channel
   counts or the unavailable check in the proposal output. Never move or stage
   drop files. Read static configuration, registry, and schemas once per batch.
2. Write `inbox.naming.extracted_file`, `inbox.naming.summary_file` and
   `inbox.naming.route_file` inside each item's directory. Only update
   `metadata.processing_context` / `metadata.processing_hints` when the caller
   permits manifest edits. Preserve other fields. An inventory with explicit
   outputs limits writes to those files. After writing the batch's route files,
   optionally run `route_validator` per §Hooks and include its advisory output.
3. Move nothing. The item stays in `pending/`, `_state/index.jsonl` gets no
   receipt, and no raw original is filed into a project folder. A person or the
   applying tool performs the move after confirmation.
4. Do not run follow-up skills.

Items staged with `metadata.processing_hints.intake_mode: auto` are the usual
input (see `inbox-intake` §Processing Hints), but the mode is selected by the
request shape, not by the hint.

## Route File

`inbox.naming.route_file` carries the routing decision: prose reasoning in the
workspace language, then one machine-readable `## Destination (schema)` block.
Read `references/route-file.md` before writing a route file; it defines the
block's keys, parsing rules, no-destination values, and `filed_as` renames.

## Task Extraction Mode (`extract-tasks`)

`inbox-process extract-tasks` turns recent inbox and meeting material into
structured task candidates instead of routing items. This mode is read-only:
never write, move, or delete files in any mode (review mode included), and do
not run follow-up skills. Inspect each channel's configured `drop_paths`
read-only and report non-zero unlinked file counts per channel using
`../inbox-intake/references/manifest-schema.md`
§Drop Residuals and the `residual_counter` hook in §Hooks. Put the residual report outside the `maru_task_candidates_v1`
block. Read `references/extract-tasks.md` before collecting inputs; it defines
the sources and the `maru_task_candidates_v1` output.

## Channel Invocation

Use root channel names from `workspace.config.yaml`, not subchannel names:

```text
inbox-process kakao
inbox-process mso regional innovation plan project=rise
inbox-process transcripts meeting=committee
```

Provider-specific folders under a channel root, such as `drop/mso/mail/`, are
source-kind hints only. Do not require users to call fine-grained channel names.

## Hooks

Hooks are optional and config-driven:

- `residual_counter`: optional trusted read-only argv list. When configured,
  invoke it without a shell and report its per-channel residual counts instead
  of hashing in prose, using the same §Drop Residuals contract. Its stdout is a
  JSON object mapping every configured channel to a non-negative integer count.
  On failure, malformed output, or a missing channel, report the check as
  unavailable, name the missing capability, and give the next step. Never
  infer zero. This read-only check is not a follow-up skill.
  In Proposal-Only Mode, use this hook as the sole source of residual counts.
  Even with shell access, never scan or hash drops or read unselected item
  manifests for this check. If the hook is unset, report the check as
  unavailable and suggest configuring `inbox.hooks.residual_counter`.
  Continue with the selected items even when the check is unavailable.
- `route_validator`: optional trusted read-only argv list. Append the batch's
  route file paths as separate trailing arguments and invoke without a shell.
  Include its output as advisory in the proposal; this is not a follow-up skill.
- `task_skill`: create local task candidates or call `task-management` when the
  user asks for task registration.
- `vault_extract_skill` and `vault_connect_skill`: only propose or call explicit
  vault skills. This public skill must not write vault notes by itself.
- `digest_output`: write a local digest under the configured inbox state path.
- `processed_source_cleanup` and `processed_inbox_cleanup` select candidates
  for the *Workflow* step 10 preview. Neither grants permission to move files.
- `enrichment`: when set, consult `ssot.context_enrichment` to resolve entities
  for weak routes and to enrich route proposals (`vault_note`,
  `relatedMeetings`), and to hand `kind: transcript` items to `meeting-notes`.

## Routing Rules

- Use `project-registry.yaml` as the first source of truth for the target project.
- Serialize the decision per *Route File*; a weak route (top score < 3) is
  `confidence: low`, which keeps it out of any automatic apply.
- Resolve the destination **subfolder** per `ssot.naming_and_placement` §C: classify the
  item's kind, then map kind → subfolder (`<project>/.maru/bu-config.yaml`
  `tree_map` → existing `NN-`/`N-` subfolder → default kind→category). Never drop
  files at the bare project root.
- If project confidence is weak (top score < 3) or the kind is ambiguous,
  propose the project's `_incoming/` or leave pending and ask.
- You may propose one **standard** subfolder when the kind clearly maps and
  it extends the project's structure. Leave creation to the approved filing
  tool. Defer whole new business-unit trees to `business-unit-lifecycle`.
- Do not overwrite existing destination files.
- `ideation` items are exempt from project routing. They exit to the scratchpad
  (memos collection for the raw original, ideation collection's `seeds/` for the
  seeds), never into a project tree, and always behind confirmation.

## References

- `../inbox-intake/references/receipt-schema.md` - receipt schema and event vocabulary
- `references/summary-schema.md` - required summary shape
- `references/workspace-config.md` - processing config keys
- `references/maru-review-output.md` - phase markers and `maru_inbox_review_v1`
- `references/route-file.md` - route file block and keys
- `references/extract-tasks.md` - `extract-tasks` inputs and output
- `ssot.naming_and_placement` §C - destination subfolder resolution
  (kind→category→`tree_map`/`_incoming`); never route to a bare project root
- `../../lib/scratchpad_adapter.md` - scratchpad path resolution for
  `ideation` handoffs
- `ssot.naming_and_placement` §A4 - English-slug naming for files moved into
  non-exempt project folders
- `ssot.context_enrichment` - entity
  resolution for weak routes + transcript handoff (when `hooks.enrichment` set)
