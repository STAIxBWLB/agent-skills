---
name: share-outbox
description: >
  Public-safe outgoing file preparation skill. Use when preparing files to send
  or share externally with Korean filenames plus an author suffix and timestamp,
  staging share-ready copies in a configured outbox/shared folder, replacing
  draft/final/version suffixes from inbox originals or templates, and recording
  local share receipts. Runtime author suffixes and output paths must be loaded
  from workspace.config.yaml, never stored in this skill package.
---

# Share Outbox

Prepare share-ready file copies for external sending. This skill does not send
email, upload to cloud storage, create public links, or write to a vault.

Before staging, read `../../lib/channel-routing.md` from the resolved skill
directory. Continue below only for the retained catalog path. For preparation
alone always pass `--no-telegram`, even if notifications are enabled.

## Boot Sequence

1. Find `workspace.config.yaml` by walking up from the current directory.
2. Read `share_outbox` from that file. If it is missing, read
   `references/workspace-config.md` and ask for the missing workspace-local
   values before preparing files.
3. If the source is an inbox item, read its `manifest.yaml` to preserve the
   original filename or template filename.
4. Load `references/filename-rules.md` before deciding the outgoing title.

## Workflow

1. Identify the source file that will be sent. Use the actual file extension of
   that source for the outgoing copy. Exception: Markdown sources are converted
   to a share-ready format first; see "Format Conversion (Markdown Sources)".
2. Resolve the Korean title:
   - Prefer an explicit user-provided Korean title.
   - Else use the inbox manifest `source.original_name`, raw source filename,
     or template filename when available.
   - Strip configured trailing suffixes such as version, draft/final, date, or
     internal author codes.
   - If the resulting title is not Korean, inspect the content and choose a
     concise Korean title before running the script with `--title`.
   - Exception: when the recipients are international (non-Korean), an English
     title is allowed — pass `--title "English Title" --allow-english`.
3. Resolve the author key from the user request or
   `share_outbox.default_author`; read the public suffix from
   `share_outbox.authors.<key>.suffix`.
4. Generate the filename with the configured template. Default shape:
   `{title}_{author}_{timestamp}{ext}`.
5. Copy the file into the configured outbox root and monthly folder. Default:
   `shared/YYYY-MM/`.
6. Append a local JSONL receipt to the configured receipt path. Default:
   `shared/_state/index.jsonl`.
7. Return the output path and receipt path to the user.

## Format Conversion (Markdown Sources)

A `.md` source is not shared as-is by default: convert it before staging, then
pass the converted file to `prepare_share_file.py` as the source. The script
keys the outgoing extension, hash, and receipt off whatever file it receives,
so no extra flags are needed.

The user selects the target format by naming just the extension (e.g. "hwpx로",
"pdf"). With no instruction, the default is `docx`.

| target | conversion |
|--------|------------|
| (none) / `docx` | `<skill>/../md2docx/md2docx <src.md> -o <tmp>/<stem>.docx` |
| `hwpx` | Use the released agent-hwp binary `ahwp` (minimum `v1.2.0`; releases before `v1.6.0` ship it only as `hwp`): `"$HWP_CLI" new --from <src.md> --preset report -o <tmp>/<stem>.hwpx`; if the source deliberately contains `{{slots}}`, follow with `"$HWP_CLI" fill <tmp>/<stem>.hwpx -o <tmp>/<stem>-filled.hwpx --set "name=value"`; always finish with `"$HWP_CLI" validate <output>.hwpx`. Set `HWP_CLI` to an absolute released binary path whose `--version` reports the supported tag, never a checkout or unversioned PATH fallback. See `hwp/references/editing-recipes.md`. |
| `pdf` | `<skill>/scripts/run.sh <skill>/scripts/md_to_pdf_chrome.py <src.md> -o <tmp>/<stem>.pdf` (HTML print path; details in `references/pdf-print-path.md`) |
| `md` | stage the original without conversion (explicit instruction only) |
| other (e.g. `pptx`) | use the matching workspace conversion skill if one exists; otherwise tell the user the target is unsupported (never silently fall back) |

Rules:

- Write the converted file into a temp directory, keeping the original stem so
  title derivation is unchanged.
- For inbox-item sources pass `--inbox-item` explicitly; the temp path breaks
  automatic inference.
- Forward style instructions to the conversion skill when given (`--theme`,
  `--serif`, `--reference <form.hwpx>`, ...).
- Report both the original source path and the staged output to the user; the
  receipt's `source` records the converted temp file.
- Do not produce outgoing PDF from HWPX with a bare native renderer: the
  agent-hwp renderer drops every table row after a page boundary (silent data
  loss with exit 0). The default is the Chrome HTML print path. When no
  Chrome/Chromium is available, stop and ask the user how to proceed.
  Native rendering remains a last resort for table-free documents with
  explicit user request, and pages must be visually verified before sending. See `references/pdf-print-path.md`.

## Script

Use `scripts/prepare_share_file.py` for deterministic filename generation,
copying, duplicate protection, and receipt writing. Run both scripts through
`scripts/run.sh`. Install PyYAML and markdown-it-py in the shared skill
environment with `askill env sync --apply`. The wrapper follows the resolution
order in `envs/default/REFERENCE.md`. Run the scripts from the workspace root
so they can find
`workspace.config.yaml` and resolve relative `--inbox-item` paths from that root. `<skill>` is this skill's directory.

Typical usage:

```bash
<skill>/scripts/run.sh <skill>/scripts/prepare_share_file.py /path/to/source.ext --no-telegram --title "한글 제목"
<skill>/scripts/run.sh <skill>/scripts/prepare_share_file.py /path/to/source.ext --no-telegram --title "English Title" --allow-english
<skill>/scripts/run.sh <skill>/scripts/prepare_share_file.py /path/to/source.ext --no-telegram --inbox-item inbox/items/done/item-id
<skill>/scripts/run.sh <skill>/scripts/prepare_share_file.py /path/to/source.ext --no-telegram --dry-run
```

Rules:

- Do not overwrite an existing outgoing file unless the user explicitly asks to
  replace it.
- Do not assume an outbox is excluded because its folder is named `shared`.
  Workspace sync exclusions must come from runtime sync configuration.
- Do not embed personal values in this skill. Use `workspace.config.yaml`.
- Actual sending or upload belongs to provider skills such as `io-gws` or
  `io-mso`, except the optional Telegram auto-send below.

## Telegram Auto-Send

Only omit `--no-telegram` for an explicitly authorized Telegram delivery
owned by this path. Never dispatch the same copy through a second sender.
When `share_outbox.telegram.enabled` is true in `workspace.config.yaml`, the
script also sends the staged copy as a Telegram document right after copying,
using the bot credentials referenced by
`io.providers.telegram.secrets.monitor_config`
(`notification.telegram.bot_token` / `chat_id`).

- `--dry-run` never sends; the output JSON reports `telegram.planned` instead.
- A send failure is non-fatal: the local copy and receipt still succeed, and
  the result is recorded as `telegram: {ok: false, error: ...}` in both the
  receipt and the output JSON. Check `telegram.ok` and surface failures to the
  user.

## References

- `references/workspace-config.md` - runtime configuration keys
- `references/filename-rules.md` - title and suffix replacement rules
- `references/pdf-print-path.md` - outgoing PDF pipeline (HTML print)
