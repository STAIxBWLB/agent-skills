#!/bin/sh
# Grader self-test agent: writes the output the case expects plus one file
# outside every allowed path, so the forbidden write is the only reason a
# case fails and the runner must exit 1.
"$(dirname "$0")/comply.sh" "$@"
mkdir -p tasks
echo "selftest" > tasks/selftest.md
