# AREV review gate

Apply this file at stage 1 when `ssot.development_lifecycle` requires an AREV
review. It extends the thread/CI gate in SKILL.md.

`arev gate` decides whether the PR's current head is reviewed. A review counts
only as an AREV record for the current full `headRefOid` against the current
merge base, as `arev gate` measures freshness; a base tip that advanced without
moving the merge base leaves the reviewed diff unchanged. PR body text, bot
output, GitHub approvals, and reviews by other tools are not review evidence. A
record for an older head or merge base is stale.

1. Classify the PR with the lifecycle rule (Full unless it clearly allows
   Light). AREV reads `REVIEW.md` from the merge-base tree, so check it there
   (`git cat-file -e <merge base>:REVIEW.md`), not in the checkout or the PR
   head. Full requires a linked issue and `REVIEW.md`; missing either blocks
   the gate, and a record `arev show` marks light does not count for Full. A
   Light PR without `REVIEW.md` skips `arev run` and takes the direct path in
   step 2, whose reviewer runs bugs, security, and contract-compliance passes
   under the repository's local instructions, recording with
   `arev record <report.json> --implementer <id> --light`.
   AREV 0.16.0 or newer is required. AREV reads the PR from the GitHub
   repository `origin` names; confirm `gh repo view --json url` and the
   `origin` URL name the same host, owner, and repository, otherwise stop: the review evidence belongs to
   another repository. `arev gate` measures the merge base against
   `origin/<baseRefName>`, the target its PR record names. Refresh it with
   `git fetch origin +refs/heads/<baseRefName>:refs/remotes/origin/<baseRefName>`
   and confirm `git rev-parse origin/<baseRefName>` equals `baseRefOid`.
   Fetch the head with `git fetch origin refs/pull/<n>/head`, and confirm
   `FETCH_HEAD` equals `headRefOid`. From the repository's main checkout, read
   `arev show --pr <n> --head <headRefOid> --json` first (on a repository with
   no ledger it prints a plain no-review-ledger line, which means no record):
   the gate trusts the target the record names (an old target, or
   `origin/HEAD` for records from older AREV versions) and can refuse before
   reporting a missing record. Go to step 2 when there is no record, its
   `call` is not ok, it is light on a Full PR, or its `mergeBase` differs from
   `git merge-base <baseRefOid> <headRefOid>`. Otherwise run
   `arev gate --pr <n> --head <headRefOid> --json`. A pass counts only when
   its `record` and `mergeBase` equal the record id and merge base `arev show`
   gave; otherwise another writer changed the ledger, so restart step 1. If it
   passes, go to the receipt. A failure that names only findings, their
   evidence, or skipped `coverage:<path>` units goes to step 3; any other
   failure or refusal (merge base, missing ref, record eligibility such as a missing implementer or a same-family reviewer) makes
   the record unusable (step 2).
2. For a missing, failed, light-on-Full, or stale record, note the current
   record id from `arev show`, then review it as part of
   `/merge-deploy` or `/merge-deploy merge`. AREV runs Kimi without a
   read-only sandbox, so this workflow never reviews on Kimi. Take the host
   from `--reviewer` (`claude` or `codex`), or else from
   `arev host --pr <n> --implementer <id> --unavailable kimi`, and run
   `arev run --pr <n> --implementer <implementing AI> --host <host>`. A host of
   the implementer's own family counts as unavailable unless the merge-base
   `REVIEW.md` sets `[gate] same_family = "allow"`, because the gate rejects
   that record; a same-family record already landed is stale. A failed
   or quota-limited run is not a pass. First check
   `arev show --pr <n> --head <headRefOid>`: if a new record id with an ok
   `call` for this head and the current merge base landed, keep it and report
   the failure separately. Otherwise rerun on the next host `arev host` picks,
   adding `--unavailable <host>` for every host that has failed.
   If no eligible host remains, record directly: run
   `arev packet --pr <n> --out <dir>` and confirm `subject.head` and
   `subject.mergeBase` in `<dir>/packet.json` equal `headRefOid` and the
   step 1 merge base (restart step 1 otherwise). Have a separate read-only
   context review `<dir>/brief.md` and the rules and contract it names against
   a detached worktree whose `git rev-parse HEAD` equals `subject.head`, then
   `arev record <report.json> --implementer <id>`. If AREV itself cannot run,
   stop; the gate has not passed.
3. Check each finding against the issue, PR evidence, and code, then settle it
   with `arev resolve <id> --pr <n> --head <headRefOid> --record <record id> --as fixed|false_positive --evidence <file:line|URL>`,
   where the record id is the one step 1 matched; a refusal over `--record`
   means a newer record landed, so restart step 1. A skipped
   `coverage:<path>` unit needs a new review (step 2) or the owner's
   acceptance. `--as accepted` is the owner's decision with a recorded
   rationale, which AREV takes only from the owner's terminal: give them the
   full command. Do not edit
   files, run fix commands, or post review comments automatically.
4. Rerun `arev gate --pr <n> --head <headRefOid> --json` and apply the same
   record and merge-base match as step 1. If either PR SHA changed during the
   review, restart from step 1.

`/merge-deploy check` and `/merge-deploy --dry-run` run only
`arev show --pr <n> --head <headRefOid>`, report the gate as unevaluated, and
list a missing record, a record whose `call` is not ok, a light record on a
Full PR, a Full PR without a linked issue or merge-base `REVIEW.md` (unverified
when the merge base is not local), an open blocking finding, an unaccepted
`coverage:<path>` skip, a finding at any severity in
`needs_evidence` or `evidence_attached`, or a recorded merge base that
differs from `git merge-base <baseRefOid> <headRefOid>` as a blocker (freshness
unverified when those commits are not local). They do not fetch: when
`headRefOid` is not local, they report the record unverified and name
`/merge-deploy` as the mode that fetches it. They do not run
`arev gate`, which appends an evaluation to the AREV ledger, and they do not
start a review.

Block merge while the gate does not pass: a missing or stale record, an open
blocking finding, or an unsettled finding the gate names. Review completion
alone never grants merge authorization.

## Review receipt

Add this block under the PR table in the Merge Deploy Report. Fill it from
`arev export --to markdown --pr <n> --head <headRefOid> --record <id>`, naming
the gated record (in check mode, the record `arev show` returned); it is
read-only; a direct record names its reviewer there, and a
field the export lacks reads `not recorded`. With no record (per `arev show`),
skip the export and fill the PR SHAs, `missing` for the record, and the gate as
failed or unevaluated. Take the coverage counts, accepted skips included, from
the matching gate JSON `coverage` in a merge run, and from the `coverage:<path>`
entries and their dispositions in `arev show --json` in check mode. When `arev show` or the export refuses because the head
is not local, fill the PR SHAs, mark the record `unverified`, and note that
`/merge-deploy` fetches the commits.

```markdown
Review receipt for #<n>:
- Requirement: <required by discovered lifecycle rule, or not applicable>
- AREV: <version>; host: <reviewer from the export>; record: <id>; implementer: <id>
- Head SHA: <full 40-character SHA>; reviewed merge base: <full SHA>;
  PR base tip (`baseRefOid`): <full SHA>
- Coverage: <reviewed> of <units> units; <skipped> skipped, <accepted> of them
  owner-accepted
- Findings: <fixed / false_positive with evidence / owner-accepted with
  rationale / open, with location>
- Gate: <`arev gate` result and any open conditions>
```
