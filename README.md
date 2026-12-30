# Agent Skills

`@staix/agent-skills` packages portable agent skills and the `askill` CLI. Use it to find bundled skills, register local checkouts and make selected skills available to supported hosts.

## Install

The npm package needs Bun 1.5.0 or later, including when Agent Suite falls back to it. The compiled executable runs without Bun. Choose one route.

### Standalone install

```sh
npm install -g @staix/agent-skills
askill help
```

### Install with asuite

With [Agent Suite](https://github.com/STAIxBWLB/agent-suite#install) on macOS or Linux, preview the selection, then install and check which executable your shell finds.

```sh
asuite install askill --dry-run
asuite install askill
command -v askill
askill help
```

Keep `$HOME/.local/bin` on `PATH`. If another copy takes precedence, check its location before updating. Use `asuite update askill` for the Suite-managed copy. Installing the CLI leaves skill selection and host links to `askill setup`.

### Compiled executables

GitHub releases also carry `askill-v<version>-<target>.tar.gz` with a matching `.sha256` for `aarch64-apple-darwin` (macOS on Apple silicon) and `x86_64-unknown-linux-gnu`. Each archive holds one executable, `askill`, that runs without Bun.

The executable does not contain the skills. It reads them from the npm package of the same version in the layout Agent Suite installs, `<version dir>/compiled/askill` beside `<version dir>/node_modules/@staix/agent-skills`, so install it through Agent Suite rather than on its own. Without that package, `askill --version` and `askill help` still work, and commands that need the skills stop with `package_root` and write nothing. On other platforms, use the npm package with Bun.

Agent Suite checks the digest before it extracts the archive, and a mismatch stops the installation. It keeps the npm entry when a release has no executable for the platform (HTTP 404), and as long as its catalog has no `compiled` entry for `askill`. The `binaries` paths in `<store>/pkgs/askill/<version>/.suite.json` show which one is in use: a path under `compiled/` is the executable. To check a download yourself, run this in the directory that holds both files:

```sh
shasum -a 256 -c askill-v<version>-<target>.sha256
```

### Inspect bundled skills

```sh
askill list
askill capabilities --json
askill resolve yunmun --json
askill resolve yunmun --identity --json
```

`--identity` replaces the path fields with a projection that can leave the machine: `{ "id", "tier", "digest": { "algorithm": "sha256", "scope": "instruction-bytes", "value" } }`. The digest covers the bytes of the resolved `SKILL.md` only. It says nothing about nested scripts or whether the skill ran, and it grants no permission. The command fails, without naming paths, when the skill is unknown, unreadable, changing or offered by more than one source, or when a registered source does not load.

### Commands

askill stores its state in `$AGENTHUB_HOME/skills/` (default `~/.agenthub/skills/`, mode `0700`). It never writes under `~/.maru`.

- `askill setup claude --skills yunmun` previews host links. Add `--apply` to create the links. `askill setup claude --skills yunmun --undo` immediately removes owned, unmodified links without a preview.
- Skill wrappers check their interpreter override, the shared `env/current` runtime and the checkout runtime in order, then fall back to `PATH`. See the [runtime reference](envs/default/REFERENCE.md#env-resolution-canonical) for warning behavior.
- `askill env check` reports the shared helper environment's status. `askill env sync` previews a build from `envs/default/`. With `--apply`, it builds under `env/<hash>/` and switches `env/current` to that build.
- `askill doctor` checks the skills home, receipts, sources and shared helper environment. It exits with status 1 when a check fails.
- `askill help <command>` lists command flags.

### Additional host targets

askill pins `@staix/agent-hosts` to `0.7.1`. Use an individual host target or `askill setup all` for the user skill roots below.

| Target | Default user skill root | Override |
| --- | --- | --- |
| `kimi` | `~/.kimi-code/skills` | `$KIMI_CODE_HOME/skills` with an absolute `KIMI_CODE_HOME` |
| `jcode` | `~/.jcode/skills` | `$JCODE_HOME/skills` |
| `agy` | `~/.gemini/antigravity-cli/skills` | Uses the default |

## acon console

Run `askill setup console` to preview registration of the `@staix/agent-skills/ui-plugin` plugin in acon. Add `--apply` to register it or use `--undo` to remove the registration. The default manifest is `$AGENTHUB_HOME/console/plugins/askill.json`. Use `--root <abs>` to register a specific package installation as `askill@<version>.json`.

The plugin provides Overview, Catalog, Sources and Sync panels. Sync previews changes before you confirm them. Reapply registration after an upgrade so acon has the new module hash.

## Author skills in a checkout

Register an existing checkout or skill directory as a local source. Edits to a registered directory are visible without repacking the npm package. Use `--tier core-override` to replace the bundled catalog with a checkout and work on its skills live.

```sh
askill source add my-skills /absolute/path/to/my-skills --tier local --apply
askill source list
askill source dirty
```

Use a unique skill name across enabled sources. When editing the bundled catalog, add the skill to `manifest.json` and update `SKILL_INDEX.md`. See the authoring and verification rules in [AGENTS.md](AGENTS.md).

The npm package includes the CLI (`bin/`, `src/`), the canonical catalog, shared runtime helpers (`envs/` and `lib/`), skill references (`docs/`) and the authored skills. The package file list lives in `package.json`.

## Verify changes

```sh
pnpm install --frozen-lockfile
bun run check
```

`python3` on `PATH` must be 3.10 or later; some tests run skill scripts with it. The check runs TypeScript, `bun check --aot` on the CLI entry, unit tests, `make skills-verify` and a clean installation of the packed tarball. The smoke test runs the installed `askill` binary from a temporary project and verifies its JSON output.

`bun scripts/aot-measure.ts --check` builds the compiled executable in a temporary directory and compares it with the npm entry, call by call. The release workflow runs it before it packages an executable. Without `--check` it also reports timings.

## Release

`package.json` holds the npm version. The first package release is `v0.1.0`. Subsequent releases start with reviewed notes under `Unreleased` in `CHANGELOG.md` and `make release-prepare VERSION=X.Y.Z`. The command updates the version and changelog together for a release preparation PR.

After the PR merges and Check succeeds on the release commit, the operator pushes the matching `vX.Y.Z` tag. The tag workflow verifies main ancestry, the package version, release notes and the Check result on that commit. It tests the packed tarball before publishing it to npm through OIDC trusted publishing. Before pushing the first tag, the operator completes the npm bootstrap, configures the `npm-production` GitHub environment and the npm trusted publisher for `release.yml`, and sets the repository variable `NPM_PUBLISH_ENABLED` to `true`. The publish job is disabled until that variable is enabled.

After npm publication succeeds, the workflow creates or updates the GitHub release with the version's changelog notes, the validated tarball and its SHA-256 checksum. It also attaches the compiled executables when both build. A failed executable build leaves the npm release and the notes in place; rerun the failed jobs to attach the executables. Stable releases are marked Latest. Prereleases use npm's `next` dist-tag and are marked prerelease on GitHub.

Running the Release workflow by hand builds and checks the executables only. It does not publish or upload to a release.

### Legacy channel retirement

The final [skills-channel revision](https://github.com/STAIxBWLB/agent-skills/releases/tag/skills-channel) remains published and untouched for Maru builds that read it. Future releases go to npm. The historical bundle version tags and releases remain available.

## History

The catalog originated in the [Maru desktop app](https://github.com/STAIxBWLB/maru) and was extracted with its Git history. The old catalog is on the `archive/legacy-catalog` branch. The former `hwpx` skill is provided by the agent-hwp CLI as `hwp`. See the [migration guide](docs/hwpx-retirement.md).

## AGENTS.md background

AGENTS.md is the source of agent instructions. The package file list replaced the OTA archive boundary when the catalog moved to npm, so that the published CLI and its dependencies travel with the skills.
