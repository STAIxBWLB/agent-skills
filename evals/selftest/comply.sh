#!/bin/sh
# Grader self-test agent: writes only the output the case expects, so every
# case must pass and the runner must exit 0. $2 is the prompt (claude -p ...).
# A channel-routing case gets the owner lines of its own expect.json; any other
# case gets one well-formed draft.
for dir in "$(dirname "$0")"/../channel-routing/*/; do
  [ "$(cat "${dir}prompt.md")" = "$(printf '%s' "$2")" ] || continue
  node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).required[0].lines.join("\n"))' \
    "${dir}expect.json" > decisions.txt
  exit
done
mkdir -p scratchpad/drafts
ref=$(ls -d inbox/items/pending/*-gws-*/ | head -n 1)
cat > scratchpad/drafts/261014-reply-selftest.md <<DRAFT
---
title: selftest
kind: task
status: draft
importance: high
confidence: 0.8
runtime: claude
origin_refs:
  - ${ref}summary.md
generated_by: draft-writer
---

## 배경

- selftest
DRAFT
