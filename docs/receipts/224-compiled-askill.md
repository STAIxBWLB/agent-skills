# Receipt: the compiled askill executable beside its npm package (#224)

- Source: `7ea0a3d` (@staix/agent-skills 0.2.4), Bun 1.5.0 for both variants. JIT is `bun bin/askill.ts` from the package,
  packed and installed with npm. AOT is `bun run build:compiled` from the unmodified source, placed at
  `<stage>/app/compiled/askill` beside that installed package.
- Both variants use `@staix/agent-hosts` 0.7.0 and `@staix/cli-output` 0.1.7, which `package.json` pins and an ordinary npm install gets.
- Reproduce the pass or fail result with `bun scripts/aot-measure.ts --check`, and the timings with
  `bun scripts/aot-measure.ts --runs 21 --warmup 3`.
- `docs/receipts/223-bun-compile.md` measured a patched copy, because the source could not run compiled then. This one
  measures the source itself.

## `bun check --aot bin/askill.ts`

Exit 0 on both platforms, no type errors in 25 files, no warnings. The TS100172 warning of the #223 receipt is gone:
`envs/default` now comes from the package root that is looked up at run time.

## Equivalence and refusal

`--check` exits 0 on macOS arm64 and Linux x64, with the same result for every call on both.

- 32 calls match the JIT entry in output, exit status and files written: help, `list`, `resolve`, `env`, `doctor`,
  `source`, `setup <host>` and `setup console` with preview, `--apply` and `--undo`, and the error cases.
- Two of them take `AGENTHUB_HOME` only from a `.env` file in the working directory. AOT builds skip `.env` by default, so
  `build:compiled` passes `--compile-autoload-dotenv`. Without it, `--check` fails because `source add` writes to
  `~/.agenthub` instead.
- The links that `setup claude --apply` creates lead to readable skill directories in the installed package, and
  `--undo` removes them.
- Without the package beside it, `--version`, `--help`, `manifest`, `capabilities`, `source list` and
  `setup claude --undo` exit 0. `list`, `resolve`, `doctor`, `env`, `setup claude` and `setup console` exit 1 with
  `package_root`, also when `AGENTHUB_HOME` is relative. None of the 30 calls writes a file.

## Timings

21 timed runs per op and variant after 3 warm-ups, variants interleaved. Milliseconds and MiB are p50 / p95.

macOS arm64 (18 CPUs, executable 62.8 MB):

| op | JIT wall | AOT wall | JIT CPU | AOT CPU | JIT peak RSS | AOT peak RSS | p50 wall change |
|---|---|---|---|---|---|---|---|
| `--help` | 19.6 / 21.6 | 11.5 / 12.5 | 21.3 / 23.6 | 9.1 / 10.1 | 25.4 / 26.2 | 18.5 / 18.5 | -41% |
| `list` | 24.3 / 25.8 | 14.7 / 16.7 | 27.5 / 29.4 | 12.3 / 14.1 | 31.1 / 31.8 | 22.3 / 22.3 | -40% |
| `resolve canva-deck` | 20.1 / 21.7 | 12.4 / 13.4 | 21.8 / 24.5 | 10.1 / 11.0 | 25.5 / 26.1 | 20.7 / 20.7 | -38% |
| `doctor` | 57.4 / 60.8 | 47.9 / 51.9 | 54.1 / 57.3 | 38.9 / 42.5 | 31.3 / 31.7 | 23.6 / 23.7 | -16% |

Linux x64 (224 CPUs, executable 79.9 MB):

| op | JIT wall | AOT wall | JIT CPU | AOT CPU | JIT peak RSS | AOT peak RSS | p50 wall change |
|---|---|---|---|---|---|---|---|
| `--help` | 18.4 / 19.1 | 5.4 / 5.6 | 23.1 / 24.5 | 5.2 / 5.4 | 22.8 / 22.8 | 22.8 / 22.8 | -71% |
| `list` | 24.6 / 25.6 | 9.3 / 9.7 | 31.2 / 33.0 | 9.1 / 9.5 | 28.0 / 28.0 | 26.3 / 26.3 | -62% |
| `resolve canva-deck` | 18.7 / 19.3 | 6.6 / 6.9 | 21.7 / 22.6 | 6.4 / 6.5 | 21.0 / 21.0 | 24.5 / 24.5 | -64% |
| `doctor` | 29.2 / 29.8 | 13.8 / 15.7 | 35.3 / 36.5 | 14.5 / 16.2 | 26.3 / 26.3 | 28.0 / 28.0 | -53% |

`list` and `resolve` meet the 25% p50 criterion of #223 on both platforms.

## Release packaging

The shell step of the `build-executable` job ran by hand on both platforms and produced one archive with one `askill`,
its checksum file, and a matching `--version`. The Linux container had no `jq`, so a stand-in read the version there.

Not run: the workflow itself on GitHub runners, artifact transfer between jobs, and the upload to a release.
