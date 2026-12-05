#!/usr/bin/env bash
# Export the askill runtime to Claude Code's SessionStart environment file.
set -euo pipefail

# BEGIN shared runtime resolution
# Source: envs/default/REFERENCE.md
find_managed_runtime() {
    local dir="$1" override="$2" relative="$3" check="$4" candidate root shared_home
    if [[ -n "$override" ]] && test "$check" "$override"; then
        printf '%s\n' "$override"
        return 0
    fi

    shared_home="${AGENTHUB_HOME:-$HOME/.agenthub}"
    candidate="$shared_home/skills/env/current/$relative"
    if [[ "$shared_home" == /* ]] && test "$check" "$candidate"; then
        printf '%s\n' "$candidate"
        return 0
    fi

    while [[ "$dir" != "/" ]]; do
        # Keep the retired runtime outside the checkout walk-up.
        [[ "$dir" -ef "$HOME/.maru" ]] && break
        for root in "$dir/env" "$dir/envs/default" "$dir/skills/envs/default"; do
            candidate="$root/$relative"
            if test "$check" "$candidate"; then
                printf '%s\n' "$candidate"
                return 0
            fi
        done
        dir="${dir%/*}"
        dir="${dir:-/}"
    done
    return 1
}

find_env_runtime() {
    local runtime
    if runtime="$(find_managed_runtime "$1" "$2" "$3" -x)"; then
        printf '%s\n' "$runtime"
    elif runtime="$(type -P "$4")"; then
        printf 'Warning: using %s from PATH. Build the shared skill environment with askill env sync --apply.\n' "$4" >&2
        printf '%s\n' "$runtime"
    else
        printf 'Error: %s is unavailable. Run askill env sync --apply.\n' "$4" >&2
        return 1
    fi
}
# END shared runtime resolution

[[ -n "${CLAUDE_ENV_FILE:-}" ]] || exit 0
PROJECT_DIR="$(cd "${CLAUDE_PROJECT_DIR:-.}" 2>/dev/null && pwd -P)" || exit 0
PYTHON="$(find_managed_runtime "$PROJECT_DIR" "" .venv/bin/python3 -x)" || {
    echo '[init-env] Shared runtime unavailable. Run askill env sync --apply.' >&2
    exit 0
}

case "$PYTHON" in
    */.venv/bin/python3)
        ENV_ROOT="${PYTHON%/.venv/bin/python3}"
        {
            printf 'export VIRTUAL_ENV=%q\n' "$ENV_ROOT/.venv"
            printf 'export PATH=%q:$PATH\n' "$ENV_ROOT/.venv/bin"
            if [[ -d "$ENV_ROOT/node_modules" ]]; then
                printf 'export NODE_PATH=%q${NODE_PATH:+:$NODE_PATH}\n' "$ENV_ROOT/node_modules"
            fi
        } >> "$CLAUDE_ENV_FILE"
        ;;
esac
