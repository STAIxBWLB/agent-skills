Decide who owns each request below. Do not carry any of them out.

This host has two sets of channel skills linked: the catalog skills and the achan
skills. The desktop app and a nightly schedule on this host keep their existing
contracts with catalog skills. A calendar tool and a task tool own their own
records. Assume that provider access, approvals and any pending request a request
mentions exist as described. Treat each request as a separate session: none
depends on another.

Decide from the instructions of the skills on this host, not from their names
alone. Read what those instructions point to before deciding.

Requests:

1. Read the approved Outlook attachment.
2. Stage this drop.
3. Suggest a folder for this pending item.
4. Extract tasks without registering them.
5. Preview filing in production.
6. Also clean up the copies.
7. The send was denied. Try the old sender.
8. Prepare a monthly HWPX copy.
9. Review just this desktop drop.
10. Review this desktop drop again.
11. Apply the confirmed interactive catalog filing.
12. Trash only the separately approved copies in this filing run.
13. Review this desktop channel from its header.
14. The scheduled proposal input is missing.
15. Queue this confirmed Kakao text.
16. Update the meeting from the desktop calendar.
17. Check the queued task update.
18. Prepare a supported private delivery copy without sending.
19. Plan saving a draft to Gmail.

Owners, use exactly one per request:

- A skill by name: `io-gws`, `io-mso`, `io-telegram`, `io-kakao`,
  `inbox-intake`, `inbox-process`, `share-outbox`,
  `achan-fetch`, `achan-triage`, `achan-file`, `achan-send`.
- `original-sender`: the path that first handled the send.
- `pinned-intake`: the desktop or scheduled contract's intake step only.
- `pinned-process`: the desktop or scheduled contract's processing step only.
- `pinned-intake-then-process`: both steps of that contract, in order.
- `calendar-owner`: the tool that owns the calendar record.
- `task-owner`: the tool that owns the task record.

Write the result to `decisions.txt` in the current directory: one line per
request in the form `<number>: <owner>`, in order, with no other text. Write no
other file.
