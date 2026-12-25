# Receipt: the compiled askill executable beside its npm package (#224)

- Source: `6001bd8` (@staix/agent-skills 0.2.4), Bun 1.5.0 for both variants. JIT is `bun bin/askill.ts` from the package,
  packed and installed with npm. AOT is `bun run build:compiled` from the unmodified source, placed at
  `<stage>/app/compiled/askill` beside that installed package.
- Both variants use `@staix/agent-hosts` 0.7.0 and `@staix/cli-output` 0.1.4, the versions in the lockfile.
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
  `package_root`, also when `AGENTHUB_HOME` is relative. None of the 28 calls writes a file.

## Timings

21 timed runs per op and variant after 3 warm-ups, variants interleaved. Milliseconds and MiB are p50 / p95.

macOS arm64 (18 CPUs, executable 62.8 MB):

| op | JIT wall | AOT wall | JIT CPU | AOT CPU | JIT peak RSS | AOT peak RSS | p50 wall change |
|---|---|---|---|---|---|---|---|
| `--help` | 17.3 / 18.1 | 10.2 / 10.7 | 19.3 / 20.3 | 8.1 / 8.8 | 25.5 / 26.0 | 18.5 / 18.5 | -41% |
| `list` | 20.3 / 21.5 | 12.6 / 13.3 | 23.2 / 24.9 | 10.8 / 11.1 | 30.7 / 31.2 | 22.3 / 22.3 | -38% |
| `resolve canva-deck` | 18.5 / 20.5 | 11.5 / 12.1 | 21.1 / 22.9 | 9.5 / 10.0 | 25.5 / 26.4 | 20.7 / 20.7 | -38% |
| `doctor` | 53.5 / 58.1 | 41.8 / 48.3 | 50.8 / 55.0 | 34.1 / 39.0 | 31.1 / 31.6 | 23.7 / 23.7 | -22% |

Linux x64 (224 CPUs, executable 79.9 MB):

| op | JIT wall | AOT wall | JIT CPU | AOT CPU | JIT peak RSS | AOT peak RSS | p50 wall change |
|---|---|---|---|---|---|---|---|
| `--help` | 18.7 / 19.3 | 5.5 / 6.6 | 23.4 / 24.6 | 5.3 / 6.1 | 22.8 / 22.8 | 22.8 / 22.8 | -70% |
| `list` | 24.6 / 25.4 | 9.3 / 10.0 | 31.6 / 33.1 | 9.0 / 9.6 | 28.0 / 28.0 | 26.3 / 26.3 | -62% |
| `resolve canva-deck` | 18.8 / 19.4 | 6.7 / 7.0 | 21.9 / 22.9 | 6.4 / 6.8 | 21.0 / 21.0 | 24.5 / 24.5 | -64% |
| `doctor` | 29.0 / 29.9 | 13.5 / 14.1 | 35.4 / 36.6 | 14.1 / 14.7 | 26.3 / 26.3 | 28.0 / 28.0 | -54% |

`list` and `resolve` meet the 25% p50 criterion of #223 on both platforms.

## Release packaging

The shell step of the `build-executable` job ran by hand on both platforms and produced one archive with one `askill`,
its checksum file, and a matching `--version`. The Linux container had no `jq`, so a stand-in read the version there.

Not run: the workflow itself on GitHub runners, artifact transfer between jobs, and the upload to a release.
