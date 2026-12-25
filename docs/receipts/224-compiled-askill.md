# Receipt: the compiled askill executable beside its npm package (#224)

- Source: `3cefef5` (@staix/agent-skills 0.2.4), Bun 1.5.0 for both variants. JIT is `bun bin/askill.ts` from the package,
  packed and installed with npm. AOT is `bun compile bin/askill.ts` from the unmodified source, placed at
  `<stage>/app/compiled/askill` beside that installed package.
- Reproduce the pass or fail result with `bun scripts/aot-measure.ts --check`, and the timings with
  `bun scripts/aot-measure.ts --runs 21 --warmup 3`.
- `docs/receipts/223-bun-compile.md` measured a patched copy, because the source could not run compiled then. This one
  measures the source itself.

## `bun check --aot bin/askill.ts`

Exit 0 on both platforms, no type errors in 25 files, no warnings. The TS100172 warning of the #223 receipt is gone:
`envs/default` now comes from the package root that is looked up at run time.

## Equivalence and refusal

`--check` exits 0 on macOS arm64 and Linux x64, with the same result for every call on both.

- 30 calls match the JIT entry in output, exit status and files written: help, `list`, `resolve`, `env`, `doctor`,
  `source`, `setup <host>` and `setup console` with preview, `--apply` and `--undo`, and the error cases.
- The links that `setup claude --apply` creates lead to readable skill directories in the installed package, and
  `--undo` removes them.
- Without the package beside it, `--version`, `--help`, `manifest`, `capabilities`, `source list` and
  `setup claude --undo` exit 0. `list`, `resolve`, `doctor`, `env`, `setup claude` and `setup console` exit 1 with
  `package_root`. None of the 17 calls writes a file.

## Timings

21 timed runs per op and variant after 3 warm-ups, variants interleaved. Milliseconds and MiB are p50 / p95.

macOS arm64 (18 CPUs, executable 62.8 MB):

| op | JIT wall | AOT wall | JIT CPU | AOT CPU | JIT peak RSS | AOT peak RSS | p50 wall change |
|---|---|---|---|---|---|---|---|
| `--help` | 18.1 / 19.5 | 10.6 / 11.7 | 20.2 / 21.3 | 8.5 / 9.7 | 25.6 / 26.0 | 18.5 / 18.5 | -42% |
| `list` | 23.5 / 24.8 | 14.1 / 15.8 | 26.9 / 28.4 | 12.1 / 13.3 | 31.2 / 31.9 | 22.3 / 22.3 | -40% |
| `resolve canva-deck` | 19.7 / 20.6 | 11.9 / 13.2 | 21.7 / 22.7 | 10.0 / 10.9 | 25.8 / 26.2 | 20.7 / 20.8 | -40% |
| `doctor` | 56.0 / 61.8 | 46.9 / 59.5 | 52.9 / 58.4 | 38.4 / 47.9 | 31.0 / 31.5 | 23.7 / 23.7 | -16% |

Linux x64 (224 CPUs, executable 79.9 MB):

| op | JIT wall | AOT wall | JIT CPU | AOT CPU | JIT peak RSS | AOT peak RSS | p50 wall change |
|---|---|---|---|---|---|---|---|
| `--help` | 18.3 / 18.8 | 5.4 / 5.6 | 22.7 / 23.8 | 5.2 / 5.4 | 21.0 / 22.8 | 22.8 / 22.8 | -70% |
| `list` | 24.5 / 25.3 | 9.2 / 9.6 | 31.6 / 32.2 | 8.9 / 9.2 | 28.0 / 28.0 | 26.3 / 26.3 | -62% |
| `resolve canva-deck` | 18.6 / 19.1 | 6.4 / 6.7 | 21.9 / 22.5 | 6.1 / 6.4 | 21.0 / 21.0 | 24.5 / 24.5 | -66% |
| `doctor` | 29.2 / 29.8 | 13.5 / 13.9 | 35.4 / 36.8 | 14.2 / 14.6 | 26.3 / 26.3 | 28.0 / 28.0 | -54% |

`list` and `resolve` meet the 25% p50 criterion of #223 on both platforms.

## Release packaging

The shell step of the `build-executable` job ran by hand on both platforms and produced one archive with one `askill`,
its checksum file, and a matching `--version`. The Linux container had no `jq`, so a stand-in read the version there.

Not run: the workflow itself on GitHub runners, artifact transfer between jobs, and the upload to a release.
