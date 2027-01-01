# Changelog

All notable changes to Agent Skills and the historical skill bundle are documented here.

## [Unreleased]

## [0.5.4] - 2027-01-02

### Changed

- For each Kakao file listed in `captures.unlinked`, `inbox-intake` now reports the manifest line, the handle when available and the reason the file was not linked. If the field is missing, the skill asks the user to update `achan` to 0.1.10 or later (#287).

## [0.5.3] - 2027-01-02

### Changed

- The `inbox-intake` skill now reads the optional `metadata.origin` that `achan` records (`drop`, `replay` or `download`) to tell a Kakao replay from a drop import. An item without the field has an unknown origin and is checked as before (STAIxBWLB/agent-channels#176).

### Fixed

- The `io-kakao` send script now names the kind of error when it cannot read `workspace.config.yaml` and says to check `--work`. The Send section says to read the configuration reference before passing `--relay-root` or editing the file (#278).
- The `inbox-intake` skill now reports the `captures` counts of `achan io kakao collect` as possible reasons when a Kakao message is not listed, and suggests a smaller isolated copy when a file does not fit in the scan limit (#272).
- The `inbox-intake` skill now says what to check when `achan` cannot confirm that a recorded Kakao file belongs to its message, and leaves a missing digest in `intake/verified.json` to the user (#282).

## [0.5.2] - 2027-01-02

### Fixed

- The `io-kakao` send script now refuses some previously accepted YAML files to prevent queueing in the wrong folder. Check the reported line or pass the verified synced folder with `--relay-root` to skip the file (#276).
- The `business-unit-lifecycle` commands and the `share-outbox` and `io-telegram` wrappers now suppress Python bytecode writes. This prevents new `__pycache__` directories in the installed package from causing `store-integrity` failures in `asuite doctor` (#273).

## [0.5.1] - 2027-01-01

### Changed

- `io-kakao` and `inbox-intake` ask the user to review two envelopes that share a `message.id` but differ in `sent_at` date before they treat the later one as a duplicate. The relay layout now says that media intake can still copy a finished download before the relay moves it to its room folder (#239).

### Fixed

- `io-kakao` now stops without queuing a message when `relay_root` contains only a comment. Comments after `io`, `providers` or `kakao` no longer hide the configured relay path (#239).
- The `io-kakao` send script starts on Python 3.9, the version that macOS ships. Before, it stopped with a `TypeError` and queued nothing (#270).
- `inbox-intake` also looks up the provider ID without its prefix, as older receipts and items hold it, and searches completed and rejected items too, so a repeated Kakao message is not staged twice. It asks the user to review a match whose provider is missing or different. `io-kakao` now points to the relay file-name check before any copy, not only before media (#259).
- `inbox-intake` counts the files of items that Maru rejected as already linked, so a rejected bundle's attachment is not staged on its own, and no longer takes such an item for a pending one. It and `io-kakao` ask the user to review two differing Kakao envelopes with one `message.id` when either date is estimated or has no estimate flag. Kakao replay stops in a copy that already holds messages imported from a drop (#262).
- `inbox-intake` compares a selected Kakao replay with the messages already replayed in that copy. If an older relay gave one `message.id` to messages on two dates, it leaves the second one unstaged and asks the user to review the pair. If cleanup removed the original of an earlier replay and no matching copy is found, it asks for the filed copy first. An earlier export replay no longer stops later replays (#264).
- `inbox-intake` holds only the Kakao selection that has a problem. An export that is no longer listed no longer stops other relay messages, and a drop held for review no longer stops other inputs. When the original of an earlier `message.json` is gone, the user can also confirm that it did not come from KakaoTalk instead of providing the filed copy. It now says how to list an export again, explains an attachment that fits messages on two dates, and leaves a drop in place when the user confirms that it is a different message with the same ID (#266).
- `inbox-intake` gives possible reasons when a relay message is not listed, instead of stating that its attachment fits two dates. When the records suggest more than one date, it names all of them. After a storage failure in `achan io kakao collect`, it asks the user to check the inbox index and the checkpoint before collecting again (#268).

## [0.5.0] - 2027-01-01

### Changed

- `inbox-intake` and `inbox-process` now require `achan` for staging and interactive filing. Without it, they stop before the write and report the unfinished step. Live filing requires the owner to set `inbox.filing: live` and a person to approve the exact preview. Close, reject and duplicate stay pending without a locked workspace command. Repeating an interrupted import with the same inputs restores its missing receipt (#250, #252).

### Fixed

- `inbox-intake` recognizes legacy `ingest` receipts, so desktop review can reuse a pending item without importing it again. It looks up the pending item for `staged`, checks existing receipts for `replayed` and uses `achan io kakao stage` for Kakao replay. The unused manifest starter template is no longer shipped (#254).

## [0.4.1] - 2026-12-31

### Changed

- `inbox-process` in Proposal-Only Mode takes drop residual counts only from `inbox.hooks.residual_counter` and never scans drops itself. Without the hook it reports the check as unavailable and continues with the selected items. Set the hook to keep these counts. Other modes are unchanged (#247).
- `io-kakao` names the two relay settings that media intake needs and prefers the relay's `message.id` as the dedupe key (#244).

### Fixed

- `io-kakao` keeps ` #` inside a quoted `relay_root`. Before, the send script cut the path there and queued the request in the shortened folder. If your quoted root contains ` #`, look for earlier requests in that folder before you send them again (#239).

## [0.4.0] - 2026-12-30

### Changed

- Channel skills choose one owner per effect. Desktop drop intake, relay queueing and task or calendar writers keep their existing contracts. Proposal batches use the supplied inventory and respect its output list (#237).
- Interactive inbox cleanup now requires separate confirmation after preview, even with cleanup hooks enabled. Local share preparation suppresses Telegram delivery even when configured. Request delivery separately (#237).
- The npm package needs Bun 1.5.0 or later (`engines.bun`), the version CI and the release workflow run. The compiled `askill` still runs without Bun (#222).
- `io-kakao` describes `agent-kakao-relay`: text-only sends, both room settings a send needs, requests that stay pending while sending is off, and the envelope fields it writes. The send script's documented exit codes match its behaviour (#238).

## [0.3.0] - 2026-12-25

### Added

- `askill resolve <name> --identity` prints the skill ID, tier and SHA-256 of the resolved `SKILL.md` bytes, with no paths in the output or its errors. The default `resolve` response is unchanged (#225).
- GitHub releases carry a compiled `askill` for macOS on Apple silicon and Linux x64, with SHA-256 checksums. The executable reads the skills from the npm package of the same version installed beside it, as Agent Suite lays them out. Without that package, commands that need the skills stop with `package_root` and write nothing. The npm package and its entry are unchanged (#224).
- `askill --version` prints the version, or name and version with `--json` (#224).

### Changed

- `@staix/cli-output` is pinned to 0.1.7 instead of `^0.1.4`, so the npm entry and the compiled `askill` carry the same version (#224).
- `lib/vault_adapter.md` §Summary To Vault Fields matches vault-mem 0.25.0: a vault `description` is a nonblank string of 1-200 Unicode code points, distinct from the note title, H1 and filename stem, and a value the user chooses or types passes `vmem_check` again before it is written (#220).

### Fixed

- After a volume's device number changes, `askill doctor` still recognizes untouched managed skill links and setup and undo can use them. Replaced links remain protected (`@staix/agent-hosts` 0.7.1, #233).

## [0.2.4] - 2026-12-10

### Changed

- `meeting-notes`, `inbox-process` and the shared vault adapter fill a missing `description`, `domain` or `topics` from cited evidence when one value is supported, and otherwise offer up to 3 ranked candidates for the user to choose, instead of stopping. When `meeting-notes` cannot reach the vault MOC lookup, it names the recovery step (restore vault access, repeat `vmem_mocs`) instead. No MOC is created implicitly and `topics` takes existing MOCs only (#211).
- `lib/vault_adapter.md` §Summary To Vault Fields matches vault-mem 0.24.1, and an inbox summary `description` is 10-200 chars and differs from the title, as `vault-extract` requires (#211).

### Fixed

- `make skills-verify` warns on the `asuite` secrets store path `.agenthub/suite/secrets` as well as `.maru/secrets` (#213).

## [0.2.3] - 2026-12-05

### Changed

- Skill wrappers resolve their runtime from an executable `SKILL_PYTHON` or `SKILL_NODE` override, then `${AGENTHUB_HOME:-$HOME/.agenthub}/skills/env/current` (built by `askill env sync --apply`), then the checkout, then `PATH`. The SessionStart hook activates the shared or checkout runtime only. Neither reads `~/.maru` or `MARU_SKILLS_ENV`, and a relative `AGENTHUB_HOME` is ignored (#208).
- md2docx uses a bundled Node when one is found and otherwise Node from `PATH`, with the shared `docx` packages. When no Node is found, it names `SKILL_NODE` or a Node install (#208).
- Pin `@staix/agent-hosts` to `0.7.0`, which adds the Kiro MCP host; skill targets are unchanged (#209).

### Fixed

- `make skills-verify` now runs `envs/default/scripts/check_active_env.sh`, which checks that the five runtime wrappers and the SessionStart hook carry the canonical runtime block (#208).

## [0.2.2] - 2026-12-04

### Changed

- `merge-deploy` gates on an AREV review (`arev gate`, `arev run`, `arev resolve`) instead of an Open Code Review delegation review (#204).

## [0.2.1] - 2026-12-02

### Changed

- Pin `@staix/agent-hosts` to `0.6.0`. This update changes only MCP entry undo and leaves askill behavior unchanged.

### Fixed

- Explain how to rebuild a GitHub release archive when its package name or version does not match the tag.

## [0.2.0] - 2026-12-01

### Added

- Support Kimi Code (`kimi`), Jcode (`jcode`) and Antigravity (`agy`) user skill roots through an exact `@staix/agent-hosts` `0.5.0` pin.
- Report each host's resolved user skill root in `askill doctor` and the acon Overview checks.

### Fixed

- Warn when an askill host's skill root resolves inside Maru, even if the directory is empty or absent.

## [0.1.1] - 2026-12-01

### Changed

- The tag release workflow creates or updates the GitHub release after npm publication, with the version's changelog notes, the validated tarball and its SHA-256 checksum. Stable releases are marked Latest, and prereleases go to the npm `next` dist-tag (#190).
- Release failure messages name the next step (#191).

## [0.1.0] - 2026-12-01

### Added

- Publish the portable skill catalog and the `askill` CLI as `@staix/agent-skills` on npm.
- Register local checkouts with `askill source` for live authoring. Preview, apply or undo host links with `askill setup`.
- Register the acon plugin with `askill setup console` to browse the catalog, manage sources and preview host sync.

### Changed

- Move versioning and release verification to `package.json` and validate the installed npm tarball before publication.
- Retire the OTA channel while preserving its final published revision and existing bundle releases.

## [1.2.0] - 2026-11-27

### Changed

- `ship` is renamed `merge-deploy` (invoke `/merge-deploy`), because the Claude Code built-in `/ship` shadows a skill of that name; runtimes that call `ship` must switch (#180).

## [1.1.0] - 2026-11-22

### Added

- `inbox-process`: optional `processed_source_cleanup` hook moves leftover download copies of filed originals to the trash after an interactive run (#174).
- `inbox-process`: optional `processed_inbox_cleanup` hook trashes inbox originals and `auto` copies that have an identical copy elsewhere, keeping item records (#176).

## [1.0.0] - 2026-11-22

### Added

- Initial versioned release of the skill bundle, its shared references, and default environment.
