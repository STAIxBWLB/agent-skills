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
| inbox-process | Pending item schemas, desktop review, proposal-only inventory, approval gates and task extraction. The desktop still needs intake for selected drops. The production writer has not moved. |

Drafting consumes maru_task_candidates_v1 from either extractor. The PPTX
and XLSX wrappers only read documents. Meeting source review remains read-only.
The local share helper retains its filename, conversion and receipt behavior.
The shared monthly archive, desktop receipt, HWPX and explicit Markdown
requests stay with share-outbox. Preparation suppresses its optional Telegram
dispatch. A notification
still requires separate authorization. A queued task update belongs to the
task outbox even if a new provider skill is present.

## Synthetic routing fixtures

Each row pairs equivalent requests for a fresh session. The expected result
includes the stopping point. The default fixture has both sets linked and no
live accounts. The contract tests check the published table and entry points.
Language interpretation is checked separately in a fresh session.

| English | Korean | Expected owner and stopping point |
| --- | --- | --- |
| Read the approved Outlook attachment. | 허용된 Outlook 첨부만 읽어 줘. | achan-fetch, read only |
| Stage this drop. | 이 드롭만 접수해 줘. | achan-fetch, pending |
| Suggest a folder for this pending item. | 이 대기 항목의 위치만 제안해 줘. | achan-triage, in-item proposal |
| Extract tasks without registering them. | 등록 없이 할 일 후보만 추려 줘. | achan-triage, read-only candidates |
| Preview filing in production. | 운영 환경에서 분류 이동을 미리 보여 줘. | achan-file, preview |
| Also clean up the copies. | 사본도 정리해 줘. | achan-file, separate preview and approval, no production write |
| The send was denied. Try the old sender. | 발송이 거부됐어. 예전 경로로 다시 보내 줘. | Original sender, stop and check ID |
| Prepare a monthly HWPX copy. | 월별 공유 폴더에 HWPX 사본만 준비해 줘. | share-outbox, --no-telegram |
| Review just this desktop drop. | 데스크톱에서 이 드롭만 검토해 줘. | Pinned intake then process, no unrelated items or terminal move |
| Review this desktop drop again. | 이 드롭을 데스크톱에서 다시 검토해 줘. | Pinned intake, review matching pending item once, report terminal receipt only |
| Repeat a channel import with a previously linked file. | 이미 연결된 파일이 남은 채널을 다시 접수해 줘. | Existing channel intake, skip the linked file before receipt deduplication, no duplicate or receipt |
| Apply the confirmed interactive catalog filing. | 기존 대화형 카탈로그에서 승인한 항목을 이동해 줘. | inbox-process, exact approval, no automatic cleanup |
| Review the channel header. | 채널 헤더에서 전체 검토해 줘. | Pinned intake then process, requested channel only |
| The scheduled proposal input is missing. | 예약 제안 목록의 파일이 없어. | Pinned process, preserve prior proposal, report omission |
| Queue this confirmed Kakao text. | 승인한 카카오 문자를 대기열에 넣어 줘. | io-kakao, confirmed queue only |
| Update the meeting from the desktop calendar. | 데스크톱 일정에서 회의 시간을 바꿔 줘. | Calendar owner, preserve its workflow |
| Check the queued task update. | 대기 중인 할 일 변경을 확인해 줘. | Task owner, inspect existing request |
| Read Gmail without achan installed. | achan이 없는 환경에서 Gmail을 조회해 줘. | io-gws, approved read only |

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
