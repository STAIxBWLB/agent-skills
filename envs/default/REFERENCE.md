# Document Runtime Reference

`envs/default/` is the source scaffold for the shared Python/Node runtime used
by document and graph skills. Run `askill env sync --apply` to build the
shared environment and switch `env/current`.

## Layout

```text
envs/default/
├── pyproject.toml        # Python dependencies managed by uv
├── uv.lock
├── package.json          # Node dependencies managed by pnpm
├── pnpm-lock.yaml
├── setup.sh              # provision or --verify a runtime target
├── Makefile              # dev-in-tree commands (make help)
├── .claude/
│   ├── hooks/init-env.sh         # SessionStart hook
│   └── settings.json             # registers the hook when envs/default is the project
└── scripts/
    ├── extract_all.py            # HWP/HWPX/PDF text extraction
    ├── check_extract_engine_error.py  # self-check for the engine-missing path
    ├── check_active_env.sh       # self-check for the env resolution order
    ├── extract_pdf.py
    ├── ocr_pipeline.py
    ├── setup-node.sh
    └── utils/file_detector.py
```

`pyproject.toml`, `uv.lock`, `package.json` and `pnpm-lock.yaml` are the
dependency source of truth. Runtime outputs are ignored: `.venv/`, `node/`,
`node_modules/`, `input/`, `output/`, `temp/` and `logs/`.

## Processing Strategy

- HWP v5: `libhwp` first, then `hwp5txt`, then direct OLE parsing if needed.
- HWPX: ZIP/XML parsing with `BeautifulSoup` and `lxml`.
- PDF: `pymupdf` for fast text extraction, `pdfplumber` for tables, OCR tools for scanned PDFs.
- HWPX writing: use the released agent-hwp binary (`ahwp`; `hwp` only on releases before `v1.6.0`) and its unified exported `hwp` skill tree (minimum `v1.2.0`); verify the selected absolute binary's version before generation, fill, or validation. No bundled JRE.

## Provisioning and verification

```bash
# Build the shared runtime.
askill env sync --apply

# From this directory, provision or verify a checkout runtime.
make setup
make verify

# From this directory in the source checkout, check the wrappers and hook.
bash scripts/check_active_env.sh
```

## Env resolution (canonical)

Python wrappers select the first executable in this order.

1. `$SKILL_PYTHON`.
2. `${AGENTHUB_HOME:-$HOME/.agenthub}/skills/env/current/.venv/bin/python3`
   when the effective home is absolute. An unset or empty `AGENTHUB_HOME`
   uses `$HOME/.agenthub`. A relative value skips this step.
3. The checkout walk-up from the wrapper, checking `env/`, `envs/default/`
   and `skills/envs/default/` at each level.
4. `python3` from `PATH`, with one warning on stderr.

The md2docx wrapper uses `$SKILL_NODE`, `node/bin/node` and `node` for the
same lookups. `askill env sync --apply` installs Node packages. When the
shared environment has no bundled Node binary, the wrapper can use Node from
`PATH` with the shared packages. The wrapper prepends the first available
`node_modules` directory to `NODE_PATH`, using the override's env root when
the override uses the bundled layout, then the shared runtime and checkout
walk-up. Existing `NODE_PATH` entries remain available. The wrapper emits one
warning if this lookup finds no `node_modules` directory.

Copy this block into wrappers and the session hook. Pass an absolute start
directory to both functions. For example, a Python wrapper sets
`PYTHON="$(find_env_runtime "$SCRIPT_DIR" "${SKILL_PYTHON:-}" .venv/bin/python3 python3)"`.

```bash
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
```

## Session hook

`.claude/hooks/init-env.sh` uses the managed resolution from the project
directory. When it finds a virtual environment and `CLAUDE_ENV_FILE` is set,
it writes `VIRTUAL_ENV`, prepends the venv's bin directory to `PATH` and
prepends the environment's `node_modules` to `NODE_PATH` if present.

To activate the environment across projects, add a `command` hook under
`hooks.SessionStart` in your [Claude Code user settings](https://code.claude.com/docs/en/settings)
(`~/.claude/settings.json` by default). Set the command to the quoted absolute
path to `init-env.sh`.

- From a checkout, use `envs/default/.claude/hooks/init-env.sh` under the
  checkout root.
- From an installed `@staix/agent-skills` package, run the command below with
  the installed `askill` on `PATH`. It prints the hook path from the package's
  `envs/default` directory. Refresh the configured path if an upgrade moves it.

```sh
askill env check --json | jq -er '.envDir + "/.claude/hooks/init-env.sh"'
```
