#!/usr/bin/env bash
# Compare the copied block and exercise runtime selection with isolated homes.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
WRAPPERS=(skills/pptx-toolkit/pptx skills/xlsx-toolkit/xlsx skills/io-telegram/scripts/run.sh skills/share-outbox/scripts/run.sh skills/md2docx/md2docx)
HOOK=envs/default/.claude/hooks/init-env.sh

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

snippet() {
    sed -n '/^# BEGIN shared runtime resolution$/,/^# END shared runtime resolution$/p' "$1"
}

canonical="$(snippet "$REPO/envs/default/REFERENCE.md")"
[[ -n "$canonical" ]] || fail 'missing snippet in REFERENCE.md'
for file in "${WRAPPERS[@]}" "$HOOK"; do
    [[ "$(snippet "$REPO/$file")" == "$canonical" ]] || fail "$file differs from REFERENCE.md"
done

T="$(mktemp -d "${TMPDIR:-/tmp}/askill-env-check.XXXXXX")"
T="$(cd "$T" && pwd -P)"
trap 'rm -rf "$T"' EXIT

# The walk-up reaches parents of the fixture. Refuse an ambiguous test.
dir="$(dirname "$T")"
while [[ "$dir" != / ]]; do
    for candidate in env envs/default skills/envs/default; do
        root="$dir/$candidate"
        if [[ -x "$root/.venv/bin/python3" || -x "$root/node/bin/node" || -d "$root/node_modules" ]]; then
            fail "runtime candidate above the fixture: $root. Set TMPDIR to a directory outside $dir."
        fi
    done
    dir="$(dirname "$dir")"
done

fake() {
    mkdir -p "$(dirname "$1")"
    printf '#!/bin/sh\nprintf "%%s\\n" "$0" "${NODE_PATH:-}"\n' > "$1"
    chmod +x "$1"
}

make_runtime() {
    fake "$1/.venv/bin/python3"
    fake "$1/node/bin/node"
    mkdir -p "$1/node_modules"
}

W="$T/checkout"
for file in "${WRAPPERS[@]}" "$HOOK"; do
    mkdir -p "$W/$(dirname "$file")"
    cp "$REPO/$file" "$W/$file"
done

mkdir -p "$T/home"
fake "$T/bin/python3"
fake "$T/bin/node"
runtime_env="$T/hub with spaces/skills/env"
make_runtime "$runtime_env/hash"
ln -s hash "$runtime_env/current"
make_runtime "$T/home/.agenthub/skills/env/current"
make_runtime "$W/envs/default"
make_runtime "$T/override"

run() {
    env -i HOME="$T/home" PATH="$T/bin:/usr/bin:/bin" VIRTUAL_ENV="$T/unrelated" "$@"
}

check_all() {
    local label="$1" python="$2" node="$3" modules="$4" warning="$5"
    shift 5
    local file expected actual stderr
    for file in "${WRAPPERS[@]}"; do
        expected="$python"
        if [[ "$file" == skills/md2docx/md2docx ]]; then
            expected="$node${modules:+$'\n'$modules}"
        fi
        actual="$(run "$@" "$W/$file" x 2>"$T/stderr")" || fail "$label: $file exited with an error"
        if [[ "$file" != skills/md2docx/md2docx ]]; then
            actual="${actual%%$'\n'*}"
        fi
        [[ "$actual" == "$expected" ]] || fail "$label: $file ran $actual, expected $expected"
        stderr="$(cat "$T/stderr")"
        if [[ "$warning" == yes ]]; then
            [[ "$(wc -l < "$T/stderr")" -eq 1 && "$stderr" == *'askill env sync --apply'* ]] ||
                fail "$label: $file should warn once on stderr"
        else
            [[ ! -s "$T/stderr" ]] || fail "$label: unexpected stderr from $file: $stderr"
        fi
    done
}

hub="AGENTHUB_HOME=$T/hub with spaces"
shared="$runtime_env/current"
check_all override "$T/override/.venv/bin/python3" "$T/override/node/bin/node" "$T/override/node_modules" no \
    "$hub" SKILL_PYTHON="$T/override/.venv/bin/python3" SKILL_NODE="$T/override/node/bin/node"
check_all shared "$shared/.venv/bin/python3" "$shared/node/bin/node" "$shared/node_modules" no "$hub" \
    SKILL_PYTHON="$T/missing" SKILL_NODE="$T/missing"
default="$T/home/.agenthub/skills/env/current"
check_all default "$default/.venv/bin/python3" "$default/node/bin/node" "$default/node_modules" no
check_all empty-home "$default/.venv/bin/python3" "$default/node/bin/node" "$default/node_modules" no AGENTHUB_HOME=
checkout="$W/envs/default"
check_all checkout "$checkout/.venv/bin/python3" "$checkout/node/bin/node" "$checkout/node_modules" no \
    AGENTHUB_HOME="$T/missing"

make_runtime "$W/relative-hub/skills/env/current"
(
    cd "$W"
    check_all relative-home "$checkout/.venv/bin/python3" "$checkout/node/bin/node" "$checkout/node_modules" no \
        AGENTHUB_HOME=relative-hub
)

envfile="$T/session-env"
run "$hub" SKILL_PYTHON="$T/bin/python3" CLAUDE_ENV_FILE="$envfile" CLAUDE_PROJECT_DIR="$W" "$W/$HOOK"
run bash -c '
    source "$1"
    [[ "$VIRTUAL_ENV" == "$2/.venv" && "$PATH" == "$2/.venv/bin:"* && "$NODE_PATH" == "$2/node_modules" ]]
' bash "$envfile" "$shared" || fail 'hook did not export the shared runtime'

cp "$envfile" "$T/session-before"
run "$hub" CLAUDE_ENV_FILE="$envfile" CLAUDE_PROJECT_DIR="$T/missing" "$W/$HOOK" >"$T/stdout" 2>"$T/stderr" ||
    fail 'hook should exit successfully when the project directory is missing'
cmp -s "$envfile" "$T/session-before" && [[ ! -s "$T/stdout" && ! -s "$T/stderr" ]] ||
    fail 'hook should skip a missing project directory silently without changing the env file'

rm -r "$checkout" "$T/home/.agenthub"
check_all PATH "$T/bin/python3" "$T/bin/node" "" yes
rm "$shared/node/bin/node"
actual="$(run "$hub" "$W/skills/md2docx/md2docx" x 2>"$T/stderr")"
[[ "$actual" == "$T/bin/node"$'\n'"$shared/node_modules" && ! -s "$T/stderr" ]] ||
    fail 'md2docx should use shared modules silently when Node comes from PATH'

rmdir "$shared/node_modules"
actual="$(run "$hub" "$W/skills/md2docx/md2docx" x 2>"$T/stderr")"
[[ "$actual" == "$T/bin/node" && "$(wc -l < "$T/stderr")" -eq 1 ]] &&
    grep -q 'askill env sync --apply' "$T/stderr" ||
    fail 'md2docx should warn once when shared modules are missing'

mkdir "$T/no-node-bin"
ln -s "$(command -v dirname)" "$T/no-node-bin/dirname"
if run "$hub" PATH="$T/no-node-bin" "$W/skills/md2docx/md2docx" x 2>"$T/stderr"; then
    fail 'md2docx should fail when Node is unavailable'
fi
grep -Fxq 'Error: Node is unavailable. Install Node on PATH or set SKILL_NODE to a Node executable.' "$T/stderr" ||
    fail 'md2docx should report a missing Node executable'

echo ok
