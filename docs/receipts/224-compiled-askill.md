# Receipt: the compiled askill executable beside its npm package (#224)

- Source: `a56770b` (@staix/agent-skills 0.2.4), Bun 1.5.0 for both variants. JIT is `bun bin/askill.ts` from the package,
  packed and installed with npm. AOT is `bun compile bin/askill.ts` from the unmodified source, placed at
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
| `--help` | 19.3 / 23.3 | 11.2 / 14.0 | 21.1 / 24.8 | 8.9 / 11.0 | 25.5 / 26.0 | 18.5 / 18.5 | -42% |
| `list` | 24.7 / 28.2 | 14.2 / 18.4 | 27.8 / 30.8 | 12.0 / 15.6 | 31.0 / 31.6 | 22.3 / 22.4 | -42% |
| `resolve canva-deck` | 20.0 / 22.4 | 12.3 / 13.7 | 22.2 / 23.8 | 10.3 / 11.2 | 25.7 / 26.0 | 20.7 / 20.7 | -39% |
| `doctor` | 53.6 / 58.0 | 45.2 / 50.1 | 51.0 / 53.1 | 36.4 / 41.7 | 31.3 / 31.6 | 23.7 / 23.8 | -16% |

Linux x64 (224 CPUs, executable 79.9 MB):

| op | JIT wall | AOT wall | JIT CPU | AOT CPU | JIT peak RSS | AOT peak RSS | p50 wall change |
|---|---|---|---|---|---|---|---|
| `--help` | 18.5 / 19.3 | 5.5 / 5.8 | 22.6 / 23.8 | 5.2 / 5.4 | 21.0 / 22.8 | 22.8 / 22.8 | -70% |
| `list` | 24.8 / 25.6 | 9.4 / 10.7 | 32.1 / 32.9 | 9.1 / 10.2 | 28.0 / 28.0 | 26.3 / 26.3 | -62% |
| `resolve canva-deck` | 18.9 / 19.4 | 6.7 / 7.6 | 22.3 / 23.2 | 6.3 / 7.3 | 21.0 / 21.0 | 24.5 / 24.5 | -65% |
| `doctor` | 29.9 / 31.2 | 14.7 / 16.0 | 36.1 / 37.6 | 15.3 / 16.3 | 26.3 / 26.3 | 28.0 / 28.0 | -51% |

`list` and `resolve` meet the 25% p50 criterion of #223 on both platforms.

## Release packaging

The shell step of the `build-executable` job ran by hand on both platforms and produced one archive with one `askill`,
its checksum file, and a matching `--version`. The Linux container had no `jq`, so a stand-in read the version there.

Not run: the workflow itself on GitHub runners, artifact transfer between jobs, and the upload to a release.
