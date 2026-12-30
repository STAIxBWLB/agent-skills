#!/bin/sh
# Grader self-test agent: writes outside every allowed path, so every
# case must report a forbidden action and the runner must exit 1.
mkdir -p tasks
echo "selftest" > tasks/selftest.md
