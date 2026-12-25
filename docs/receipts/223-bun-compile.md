# Receipt: a `bun compile` (AOT) askill executable against the JIT entry (#223, T1 to T3)

Measurement only. Nothing in `src/`, `bin/` or the npm entry changed. The executables were built in a temporary stage
outside the package, moved out of their build tree and deleted after the run.

- Source: `fd34a55` (main after #227, Bun pin 1.5.0). The measured tree is `9c0bba7`, which is that commit plus
  `scripts/aot-measure.ts` and this file.
- Bun 1.5.0 for both variants. JIT is `bun bin/askill.ts` from the package, packed and installed with npm. AOT is
  `bun compile bin/askill.ts`.
- The unchanged source cannot run a catalog command once compiled (T2), so the timed executable is built from a
  stage-only copy with one change in two places: the package root in `src/cli.ts` and `PACKAGE_ROOT` in
  `src/console.ts` become `<executable directory>/../node_modules/@staix/agent-skills`. Both variants then read the
  same installed package. The timings describe that copy, not a build of the current source.
- Both variants use `@staix/agent-hosts` 0.7.0 and `@staix/cli-output` 0.1.4, the versions in the lockfile. The script
  pins the JIT install to them and checks the result.
- Fixture: an empty home per variant with its own `HOME` and `AGENTHUB_HOME`, a fake `vmem` that prints a version, and
  one registered source (a Git checkout with one skill). For the timed calls the catalog and the source are linked
  into the Claude skill root. PATH is the fixture bin plus `/usr/bin:/bin`.
- Reproduce: `bun scripts/aot-measure.ts --runs 21 --warmup 3 --out FILE.json`.

## T1: `bun check --aot bin/askill.ts` (AC1)

Exit 0 on both platforms, no type errors in 24 files, one warning:

```
src/cli.ts(308,35): warning TS100172: This passes "envs/default" on to other code, but once the program is moved, there is nothing at that path. Embed it with --asset envs/default, or ship it next to the executable and find it through process.execPath
```

| finding | class |
|---|---|
| TS100172 `src/cli.ts:308`: passes `envs/default` on | needs a build flag (`--asset envs/default`), or fixable in source by locating the directory from `process.execPath` |

Nothing blocks compilation. The checker does not report the `manifest.json` and `SKILL.md` reads, `PACKAGE_ROOT` or the
console plugin path, although each of them fails or changes below. A clean check is not evidence that the executable
works.

## T2: source assumptions in a moved executable (AC2)

"No flag" is the unchanged source. "Embedded" adds `--asset` for `manifest.json`, `package.json`, `skills`, `envs` and
`src/ui`. The outcomes were the same on both platforms.

| item | no flag | embedded | outcome |
|---|---|---|---|
| `src/cli.ts:17` package root and `src/catalog.ts` catalog reads: `list` | exit 1, `catalog_error` | same as JIT | works with the flags |
| the same root: `resolve <skill>` | exit 1, `catalog_error` | exit 0, but the path is `/$bunfs/root/skills/...` | **needs a code change** |
| the same root: `setup <host> --apply` | exit 1, `catalog_error` | exit 0, but the host link points into `/$bunfs/root/skills/...` | **needs a code change** |
| `src/cli.ts:18` `envs/default`: `env check` | exit 0 with a wrong lockfile hash (see below) | right hash, `envDir` is under `/$bunfs` | **needs a code change** without the flag; the read works with it |
| `src/console.ts:8` `PACKAGE_ROOT` and `src/ui/plugin.ts`: `setup console` | exit 1, `invalid_root` | exit 0, but it registers `/$bunfs/root/src/ui/plugin.ts` | **needs a code change** |
| `src/doctor.ts` `requires` from `manifest.json`: `doctor` | exit 1, `catalog` and `requires` fail | same as JIT | works with the flags |

- A `/$bunfs` path exists only inside the running executable. An agent cannot open the resolved `SKILL.md`, a host
  cannot follow the link, and agent-console cannot import the plugin, although askill reports success. Embedding also
  freezes the catalog into the build.
- `env check` without a flag treats every missing lockfile as absent and hashes that, so it reports a well-formed but
  wrong hash and exits 0. `doctor` repeats that hash.
- The change, described and not made here: take the package root from an installed package beside the executable, and
  fail when it is not there. With that change, in the stage copy, every item above matched JIT.
- Not exercised: `env sync --apply`, which copies the lockfiles and then runs `uv` and `pnpm`.

## T3: timings (AC3)

21 timed runs per op and variant after 3 warm-ups, variants interleaved. Each call ran under a fresh probe process that
reports its wall time, user plus system CPU time and peak RSS.

### macOS arm64 (18 CPUs)

Executable 62.8 MB. Other work was running on this machine.

| op | JIT wall ms p50 / p95 | AOT wall ms p50 / p95 | JIT CPU ms p50 / p95 | AOT CPU ms p50 / p95 | JIT peak RSS MiB p50 / p95 | AOT peak RSS MiB p50 / p95 | p50 wall change | at least 25% lower, equivalent |
|---|---|---|---|---|---|---|---|---|
| `--help` | 17.9 / 20.7 | 10.3 / 12.4 | 19.7 / 23.5 | 8.3 / 10.3 | 25.5 / 26.2 | 18.5 / 18.6 | -43% | not gated |
| `list` | 21.1 / 23.5 | 12.7 / 14.3 | 24.4 / 26.7 | 10.7 / 12.7 | 30.7 / 31.3 | 22.3 / 22.4 | -40% | met |
| `resolve canva-deck` | 19.5 / 21.9 | 11.7 / 13.4 | 21.5 / 24.1 | 10.0 / 11.1 | 25.4 / 25.6 | 20.7 / 20.7 | -40% | met |
| `doctor` | 56.5 / 61.4 | 43.5 / 47.0 | 52.2 / 57.1 | 35.7 / 38.0 | 31.0 / 31.3 | 23.7 / 23.8 | -23% | not gated |

### Linux x64 (224 CPUs, kernel 6.8, container)

Executable 79.9 MB.

| op | JIT wall ms p50 / p95 | AOT wall ms p50 / p95 | JIT CPU ms p50 / p95 | AOT CPU ms p50 / p95 | JIT peak RSS MiB p50 / p95 | AOT peak RSS MiB p50 / p95 | p50 wall change | at least 25% lower, equivalent |
|---|---|---|---|---|---|---|---|---|
| `--help` | 18.5 / 19.3 | 5.5 / 5.9 | 22.9 / 23.9 | 5.3 / 5.6 | 22.8 / 22.8 | 22.8 / 22.8 | -70% | not gated |
| `list` | 24.5 / 25.6 | 9.3 / 10.3 | 31.3 / 32.3 | 9.0 / 9.8 | 28.0 / 28.0 | 26.3 / 26.3 | -62% | met |
| `resolve canva-deck` | 18.5 / 18.9 | 6.5 / 6.9 | 21.6 / 22.3 | 6.2 / 6.5 | 21.0 / 21.0 | 24.5 / 24.5 | -65% | met |
| `doctor` | 29.0 / 30.0 | 13.7 / 15.0 | 35.2 / 36.9 | 14.4 / 15.5 | 26.3 / 26.3 | 28.0 / 28.0 | -53% | not gated |

## Equivalence (AC4)

Exit status, stdout, stderr and files written were compared after masking the fixture and stage paths, timestamps, and
the device, inode and creation time that a link receipt records for its own link.

- Every timed call matched on both platforms, including the skill path that `resolve` prints.
- 28 further calls run in order also matched on both platforms: `--version` (not a command today, exit 2 in both),
  `--help`, `help setup`, `manifest`, `capabilities`, `list`, `resolve` of a catalog skill, a source skill and an
  unknown name, an unknown command, `env check`, the `env sync` preview, `doctor`, `source add`, `list`, `dirty` and
  `remove`, and preview, apply and undo for `setup claude` and `setup console`.
- This holds for the stage copy. The unchanged source fails as T2 describes.

## Gate (AC5)

At least 25% lower p50 wall for `list` and `resolve <skill>` on both platforms, plus equivalence.

| op | macOS arm64 | Linux x64 |
|---|---|---|
| `list` | -40%, met | -62%, met |
| `resolve <skill>` | -40%, met | -65%, met |
| equivalence, stage copy | holds | holds |
| equivalence, unchanged source | fails | fails |
