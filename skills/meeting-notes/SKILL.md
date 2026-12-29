---
name: meeting-notes
description: >
  Public-safe meeting notes skill. Use when turning any reviewed transcript,
  meeting memo, interview note, call note, or meeting-related inbox item into a
  structured meeting note. The source can be pasted text, a transcript file, or
  an inbox item; no vendor-specific transcript service is assumed. Before
  drafting, verifies high-risk facts against internal workspace sources and, as
  a last resort, web research, and supplements content the source cannot
  carry; corrections are proposed for user review, never silently applied.
---

# Meeting Notes

Create and file structured meeting notes from transcript-like inputs. This
skill is provider-neutral and does not require inbox staging.

## Boot Sequence

1. Find `workspace.config.yaml`.
2. Read `meeting_notes` for root, filename template, guide paths, and optional
   hooks.
3. Read only the local guide files needed for the current note.
4. If `meeting_notes.hooks.enrichment` is set, read `ssot.context_enrichment`
   (the context-enrichment procedure) and the `context.*` lookup paths it names
   (people/glossary fast caches plus the canonical vault MOCs).
5. Read `io.providers` to learn which calendar provider commands are available
   for the schedule lookup in workflow step 3.
6. If the input is an inbox item, read its `manifest.yaml` and `extracted.md`.

## Workflow

1. Accept pasted text, a local transcript file, a meeting memo, or an inbox item
   with `kind: transcript`.
2. Identify meeting date, type, topic, participants, venue, decisions, and action
   items from the provided material.
3. **Work-schedule lookup (`[phase:normalize]`, required before drafting).**
   Before calendar lookup read `../../lib/channel-routing.md` from the
   resolved skill directory. Use the selected reader for the meeting date and match the
   event for this meeting. Take its title, attendees, start/end time, and
   location as the primary metadata for the note, and read the same day's
   adjacent events for context the transcript cannot carry — the meeting's
   formal name, attendees who never spoke, and the preceding/follow-up
   meetings it belongs to. A calendar that is unreachable or has no matching
   event never blocks the draft: state that in the note and continue.
4. **Context enrichment (`[phase:normalize]`, Vault-First T2).** When
   `hooks.enrichment` is set, resolve people, orgs, and the project per the
   context-enrichment procedure §2 (fast cache → project-registry → vault
   `people.md`/`glossary.md` MOC; on conflict the vault MOC wins). Assemble the
   project context bundle per §3 (registry `vault_note`, recent meetings, open
   tasks, and — targeted only — matching calendar events) and use it to
   cross-check facts and enrich the draft. Surface unresolved entities as
   uncertainties; never invent a canonical name or a wiki-link. Without the
   hook, fall back to normalizing against the local guides only. Read
   `references/vault-handoff.md` during this phase to prepare and validate
   vault fields and separate vault targets from workspace links.
5. **Content verification & supplementation (`[phase:verify]`).** When
   `meeting_notes.hooks.verification` is set (e.g. `internal-external`), read
   `references/verification.md` before drafting and verify and supplement as it
   says; without the hook, skip this step.
6. Draft the note using `templates/meeting-note.md`. Set `type: meeting` and
   keep the localized kind in `meeting_kind`. Fill `title`, `date`, `topic`,
   `tags`, `attendees`, and the vault fields prepared in step 4, following
   `references/vault-handoff.md`. Keep the configured filename policy.
   Preserve unknown fields when updating an existing note. Populate resolved
   cross-links (`project`, `relatedMeetings`, `relatedTasks`, `source_doc`)
   according to that reference's namespaces. Structure action items as
   `{assignee, task, due}` rather than bare checkboxes.
7. Propose filing it under the configured meeting root, usually
   `YYYY/YYYY-MM/`; Maru applies the write only after user approval. The
   meeting root holds the **canonical** note. When a partner/project also needs a
   copy or reference, place it in that project's meeting subfolder per
   `ssot.naming_and_placement` §C (e.g. the partner's `*-meetings/` or
   `04-operations/meetings/YYYY/`), never the project's bare root.
8. If configured and explicitly requested, prepare task candidates for
   `task-management` or vault extraction candidates. Pre-fill each task
   candidate from the structured action items (`title`, `assignee`, `due`) and
   add a `meetingSourcePath` backref to this meeting note so the task links back
   to its origin (context-enrichment §4). Do not write vault notes directly;
   follow-ups are proposals only. For a vault extraction proposal, read
   `references/vault-handoff.md` §Extraction proposal and carry its inputs
   into both the structured follow-up and its self-contained `prompt`.

## Maru Run Contract

When Maru runs this skill in background/review mode, read
`references/maru-review.md` before starting; it defines the phase markers and
the `maru_meeting_review_v1` shape.

1. Emit concise human-readable progress logs with those phase markers.
2. Do not directly write files, update the vault, or run follow-up skills.
3. Return one `maru_skill_proposal_v1` JSON object with the meeting note file
   write proposal.
4. Return one `maru_meeting_review_v1` JSON object for user confirmation.

Install `vault-extract` and `vault-connect` with `vmem setup <host> --apply`.

Allowed follow-up skills are `vault-extract`, `vault-connect`, and
`task-management`. Follow-ups must be proposals for the user to review.

## Rules

- Do not assume a specific transcript vendor.
- Never apply a correction silently: every change to names, numbers,
  decisions, or attributions goes through the `corrections` list and user
  review.
- A correction needs evidence — an internal file path, a calendar event, or a
  source URL. No evidence means uncertainty, not a correction.
- External facts stay `web_unverified` with a source URL and are promoted
  only by explicit user confirmation (same rule as context-enrichment §2-7).
- Supplemented content is marked with its source, never blended in as if it
  came from the transcript.
- Never draft from the transcript alone when a calendar is configured: the
  matching calendar event is the meeting's primary metadata, and the note
  must say so when no event was found.
- Do not transcribe raw audio unless a configured `io-*` or transcriber tool
  has already produced text.
- Keep filename policy configurable; default to
  `YYMMDD-meeting-<slug>.md` (English lowercase kebab-case slug, no spaces/Hangul).
  The localized meeting kind and title are preserved in frontmatter
  `meeting_kind`/`title`, not the filename.
- If date, participants, or topic cannot be recovered from the input, leave a
  visible placeholder and state what is missing.
- Legal/accounting evidence meeting records are out of scope unless the user
  provides a local template and explicitly requests that format.

## References

- `references/workspace-config.md` - runtime config keys
- `references/verification.md` - workflow step 5 verification procedure
- `references/maru-review.md` - review-mode phase markers and review object
- `references/vault-handoff.md` - normalize-time vault fields and extraction inputs
- `templates/meeting-note.md` - neutral meeting note template
- `ssot.naming_and_placement` §C - destination subfolder for project/partner
  copies of the meeting note (`*-meetings/`); the canonical note stays in the
  meeting root
- `ssot.context_enrichment` - entity
  resolution + context bundle + cross-link contract (consulted when
  `meeting_notes.hooks.enrichment` is set); its §2-7 web-search contract also
  governs external verification in workflow step 5
