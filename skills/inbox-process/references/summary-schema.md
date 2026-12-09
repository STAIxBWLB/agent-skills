# Inbox Summary Schema

Every new summary created by `inbox-process` must have YAML frontmatter followed
by exactly these sections:

```markdown
---
title: <original title>
description: <one sentence, 10-200 chars, not equal to the title>
source: <work-relative source or inbox item id>
received: YYYY-MM-DD
type: regulation|report|plan|proposal|memo|guide|form|presentation|letter|data|transcript|message
project: <project id or "-">
domain: research|projects|teaching|operations|people|ai-practice
topics: ["[[operations]]"]
keywords: [keyword]
entities: []
---

## 요약

2-3 sentences.

## 핵심

- Key point

## 실행

- [ ] Action item, if any
```

## Hard Rules

- No H1 title body block.
- No extra sections.
- `description`, `domain`, and `topics` are required because explicit vault
  extraction hooks may reuse them.
- Fill a missing `description`, `domain`, or `topics` from cited evidence only
  when one value is supported, and report its basis. Otherwise list up to 3
  ranked candidates per field with basis, ask the user to choose, and continue
  other items; `topics` holds existing MOCs only, never keyword tags or new MOCs.
- Preserve uncertain actions as text; do not infer dates that are not present.
- Use `type: transcript` only for transcript-like material that is being routed
  through inbox rather than directly through `meeting-notes`.
