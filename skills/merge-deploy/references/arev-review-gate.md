# AREV review gate

Apply this file at stage 1 when `ssot.development_lifecycle` requires an AREV
review. It extends the thread/CI gate in SKILL.md.

`arev gate` decides whether the PR's current head is reviewed. A review counts
only as an AREV record for the current full `headRefOid` against the current
base; PR body text, bot output, GitHub approvals, and reviews by other tools are
not review evidence. A record for an older head or base is stale.

1. Classify the PR with the lifecycle rule (Full unless it clearly allows
   Light). Full requires a linked issue and `REVIEW.md`; missing either blocks
   the gate, and a record `arev show` marks light does not count for Full. A
   Light PR without `REVIEW.md` takes the direct path below and records with
   `arev record <report.json> --implementer <id> --light`.
   AREV 0.13.0 or newer is required: `arev gate` measures the merge base
   against `origin/<baseRefName>`, the target its PR record names. Refresh it
   with `git fetch origin +refs/heads/<baseRefName>:refs/remotes/origin/<baseRefName>`
   and confirm `git rev-parse origin/<baseRefName>` equals `baseRefOid`.
   Fetch the head with `git fetch origin refs/pull/<n>/head`, and confirm
   `FETCH_HEAD` equals `headRefOid`. Run
   `arev gate --pr <n> --head <headRefOid> --json` from the repository's main
   checkout. The gate trusts the target the record names, which can be an old
   target or `origin/HEAD` for records from older AREV versions, so a pass
   counts only when the `mergeBase` in `arev show --pr <n> --head <headRefOid> --json`
   equals `git merge-base <baseRefOid> <headRefOid>`; on a mismatch, treat the
   record as stale and go to step 2. If both hold, go to the receipt.
2. If the gate reports no record or a stale base for this head, note the current
   record id from `arev show`, then review it as part of
   `/merge-deploy` or `/merge-deploy merge`:
   `arev run --pr <n> --implementer <implementing AI>`, adding
   `--host <claude|codex|kimi>` when `--reviewer` was given. A failed or
   quota-limited run is not a pass. First check
   `arev show --pr <n> --head <headRefOid>`: if a new record id for this head and
   the current merge base landed, keep it and report the failure separately. Otherwise rerun on the host
   `arev host --pr <n> --implementer <id> --unavailable <host>` picks, repeating
   `--unavailable` for every host that has failed.
   If every host fails, record directly: `arev packet --pr <n> --out <dir>`,
   have a separate read-only context review `<dir>/brief.md`, then
   `arev record <report.json> --implementer <id>`. If AREV itself cannot run,
   stop; the gate has not passed.
3. Check each finding against the issue, PR evidence, and code, then settle it
   with `arev resolve <id> --pr <n> --head <headRefOid> --as fixed|false_positive --evidence <file:line|URL>`.
   `--as accepted` is the owner's decision with a recorded rationale. Do not edit
   files, run fix commands, or post review comments automatically.
4. Rerun `arev gate --pr <n> --head <headRefOid>`. If either PR SHA changed
   during the review, restart from step 1.

`/merge-deploy check` and `/merge-deploy --dry-run` run only
`arev show --pr <n> --head <headRefOid>`, report the gate as unevaluated, and
list a missing record, an open blocking finding, or a recorded merge base that
differs from `git merge-base <baseRefOid> <headRefOid>` as a blocker (freshness
unverified when those commits are not local). Receipt fields `arev show` does
not expose (host, implementer, coverage) read `unavailable in check mode`.
They do not run
`arev gate`, which appends an evaluation to the AREV ledger, and they do not
start a review.

Block merge while the gate does not pass: a missing or stale record, an open
blocking finding, or an unsettled finding the gate names. Review completion
alone never grants merge authorization.

## Review receipt

Add this block under the PR table in the Merge Deploy Report:

```markdown
Review receipt for #<n>:
- Requirement: <required by discovered lifecycle rule, or not applicable>
- AREV: <version>; host: <claude/codex/kimi>; record: <id>; implementer: <id>
- Head SHA: <full 40-character SHA>; base SHA: <full 40-character SHA>
- Coverage: <reviewed> of <units> units; <skipped> skipped with reasons
- Findings: <fixed / false_positive with evidence / owner-accepted with
  rationale / open, with location>
- Gate: <`arev gate` result and any open conditions>
```
