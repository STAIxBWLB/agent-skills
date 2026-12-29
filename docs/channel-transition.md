# Channel skill compatibility

The runtime selection rules are in [channel-routing.md](../lib/channel-routing.md).
The catalog keeps its existing names. Suite owns the achan links. A package,
an MCP registration and a linked skill represent different availability.

## Caller inventory

| Catalog entry | Dependency retained during coexistence |
| --- | --- |
| io-gws | Configured gws provider and approved commands. Meeting calendar lookup and task conflict checks use the selected reader. |
| io-mso | Configured Microsoft 365 CLI and account scope. Desktop event lookup and inbox exports still consume provider records. |
| io-telegram | scripts/run.sh, scripts/auth.py and scripts/telegram_monitor.py for local setup and existing polling callers. |
| io-kakao | scripts/kakao_send.py and the existing relay bus. The current owner alone enqueues confirmed text. No attachments. |
| inbox-intake | Item templates, manifest and receipt schemas, source deduplication and configured staging hooks. |
| inbox-process | Pending item schemas, desktop review, proposal-only inventory, approval gates and task extraction. The production writer has not moved. |

Drafting consumes maru_task_candidates_v1 from either extractor. The PPTX
and XLSX wrappers only read documents. Meeting source review remains read-only.
The local share helper retains its filename, conversion and receipt behavior.
Preparation examples suppress its optional Telegram dispatch. A notification
still requires separate authorization. A queued task update belongs to the
task outbox even if a new provider skill is present.

## Coverage and retirement evidence

The readiness record for each host consists of the installed catalog version,
the Suite sync preview for each linked skill, a fresh-session routing check in
both languages and the disposition of every retained helper caller. Coverage
also includes the desktop's review and approval formats and the scheduler's
pinned proposal and extraction prompts. A link preview alone cannot establish
that a caller has migrated.

Retirement is a separate change after those callers have an equivalent or an
explicitly retained dependency, one writer per effect and a tested rollback.
Rollback restores the previous catalog release through Suite, re-links only
the affected catalog entries through askill and restores the earlier Suite
link selection from the recorded preview. In-flight operations keep their IDs
and their original owner. No queue replay or provider switch is involved.
