# Choose a channel skill

Select one owner per requested effect before loading provider settings or touching items.
For a request with multiple effects, pass only the result needed by the next owner.
A request to read, stage or propose does not authorize a later effect.

| Requested effect | Linked skill | Limit |
| --- | --- | --- |
| Read a provider or download | achan-fetch | Read within the approved scope |
| Stage a file or message | achan-fetch | Stop at pending |
| Propose a route or prepare a review | achan-triage | Write proposal files only inside selected pending items |
| Extract task candidates | achan-triage | Read only, return maru_task_candidates_v1 |
| Review a filing | achan-file | Preview only in production, approved application only in a marked synthetic workspace |
| Clean up copies | achan-file | Separate preview and separate approval, synthetic writes only |
| Prepare a share copy | achan-send | Stage locally and stop |
| Draft remotely, send, upload or change a remote record | achan-send | Prepare the exact change for separate approval |

A scheduled or desktop caller pinned to an existing writer or output contract
keeps that owner until explicitly migrated. Preserve its schema, confirmation
steps and write limits. A pinned proposal, review or extraction never stages,
files, cleans up or sends. A plan fingerprint is not approval.

For other calls use the linked skill when the current host exposes it. Read its SKILL.md and
stop the legacy workflow for that effect. An installed binary or MCP registration
alone does not show that a skill is linked. A host missing the matching skill
keeps its existing authorized catalog path. If availability is uncertain, check
the host inventory first. Never install a missing skill during the request.

Stop on refusal, unsupported operations, missing grants or uncertain outcomes.
Never retry through another path. Check an existing request by ID. For KakaoTalk
only the current relay owner can enqueue confirmed text. Keep the text-only queue
and room allowlist. A queued request is not delivery.
