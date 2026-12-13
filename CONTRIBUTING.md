# Contributing

Use Bun 1.4+ and Node.js 24+. From the repository root:

```sh
bun install --frozen-lockfile
bun run lint
bun run check:file-length
bun run check:migrations
bun run check:reading-room
bun run check:worker-scope
bun run knip
bun run typecheck
bun run test:scripts
bun run test:coverage
```

Tests run the Worker in `workerd` with isolated D1, R2 and KV bindings, not with a remote account. Add behaviour tests under `test/` when changing a policy or request flow. Use Biome for formatting and linting; CI requires the commands above to pass. Use Conventional Commit subjects (e.g. `fix: preserve revision metadata`) and update the changelog for user-facing changes.

After editing `src/reading-room/browser/`, run `bun run build:reading-room` with the pinned Bun version
and commit the generated JSON with the source change. CI and pre-push check that the JSON is current.
The Worker serves those exact inline script bytes and their generated CSP hashes.
The protocol fixtures run against the generated guest and panel scripts in Bun and against the TypeScript
in the Vitest coverage run; the browser modules stay under the first-party coverage floors.

Repository scripts and their tests (`bun test ./scripts`) are TypeScript run by Bun; the
pre-push wrappers in `.lefthook/pre-push/` stay shell and `exec` a Bun gate; the tests wrapper
first unsets Git's repository-local variables so test fixtures cannot reach this repository.
Node.js stays where a tool requires it: Wrangler runs on Node.js, so the deploy script, the
Worker scope check and `scripts/capture-worker-outputs.ts` (preloaded into Wrangler) use it,
and Vitest runs the Worker tests in `workerd` through its Node.js pool. `bunfig.toml` keeps Bun
as inert as Node.js: no automatic `.env` loading and no automatic package install.

Install local checks with `bunx lefthook install`. Pre-push requires a clean
worktree and checks only pushes from `HEAD` (an annotated tag counts when it
tags `HEAD`), so every check sees the same
commit. Pre-push gates are script jobs in `.lefthook/pre-push/` so Lefthook
does not skip them when `HEAD` has no diff against `origin/main`.
Coverage floors in `config/coverage-floors.json` apply to first-party
JS/TS, including modules outside `src/`; test, tooling and build outputs are
excluded in `config/coverage-scope.json`. The checker requires a report record
for every in-scope file. Production and tooling source is capped at 300 lines;
entries in `config/file-length-exemptions.json` grandfather existing files
only. Split an overlong file instead of adding an entry or raising its cap.

The Worker scope check runs Wrangler's default-discovery dry run and inspects
its build metadata and attached modules. Keep exactly one root Wrangler config.
The check rejects output-name collisions and requires the upload entry bytes
to match esbuild's original output.

The scope gate checks the bundle produced by the allowed Wrangler configuration; keys that run commands or change module resolution are refused, and any change to the gate, its policy or that list relies on independent review.

The refused keys (at the root or in a named environment) are `alias`, `base_dir`,
`build`, `containers`, `data_blobs`, `find_additional_modules`, `no_bundle`,
`pages_build_output_dir`, `preserve_file_names`, `python_modules`, `rules`,
`site`, `text_blobs`, `unsafe`, and `wasm_modules`. They can run a build,
change module discovery or names, select a different packaging flow, or inject
files outside the JS/TS import graph.
Named environments must use the same Worker entry point as the root config.
`bun run deploy -- --config <path>` refuses the same keys in an operator's
external config before any remote command (`scripts/wrangler-policy.ts`).

These gates catch accidental drift. Deliberate evasion by a contributor with
write access—editing CI, gates, or policy, or crafting repo-controlled
execution—is covered by independent review, not by the gates.

The pre-install check refuses the root scripts Bun or npm can run during an
install: `preinstall`, `install`, `postinstall`, `prepublish`, `preprepare`,
`prepare`, `postprepare`, and `dependencies`. It also refuses `binding.gyp`
(which can trigger an implicit install script), a `package.json` that is not
strict JSON or repeats a key (Bun reads the first copy, `JSON.parse` the last),
the `package.json` fields `workspaces` and `patchedDependencies`, the
`.npmrc` options `node-options`, `script-shell`, and `onload-script`, and a
top-level `.npmrc` `registry` or `@scope:registry` setting, read as Bun reads
it (quoted keys, inline comments, UTF-16LE files).
`bunfig.toml` must set exactly `env = false` and `[install] auto = "disable"`:
without it Bun's installer reads settings from a checkout `.env`, and other
options load code (`preload`, `install.security.scanner`) or change the
registry (`install.registry`, `install.scopes`). The check
runs with `--config=/dev/null` so Bun does not load `bunfig.toml` before
checking it. CI and Lefthook invoke checks directly, not through package
script lifecycle wrappers.

Bundled first-party code must be in the length, coverage, and Knip scopes, even
outside `src/`. JSON imports and Wrangler attachments typed as data (for example,
text files) are exempt from source checks.

`bun run check:lockfile-cooldown` checks the working copy against the merge
base with `origin/main`. Pre-push checks the commits being pushed; set
`COOLDOWN_BASE` if the PR targets a different branch. CI checks each PR and
push before `bun install`. `bun.lock` must be a regular file and the binary
`bun.lockb` is not permitted. It must be strict JSON (trailing commas allowed)
without repeated keys, hold the root workspace only and no
`patchedDependencies`. Changed entries must
come from the default npm registry, match its tarball and integrity and be at
least three days old. A major change at the same install path or a relocated
release on a major line absent from the base requires seven days instead. A
merge base without `bun.lock` (before the move to Bun) has every entry checked
as new with seven days.

For a deliberate age exception, add
`"package@version": {"reason": "why", "expires": "YYYY-MM-DD"}` to
`config/lockfile-cooldown-allowlist.json`. It expires at the start of that
UTC date; remove it before then. Exceptions never bypass artifact checks.
Have someone other than the author review changes to the CI workflow,
cooldown scripts, or exception list before merging; CI cannot enforce this
independence on its own.

## Browser references

Run `bun run test:visual` after `bun install --frozen-lockfile` on Linux x86-64 with Docker.
The first run pulls the pinned Playwright image. The test container has no external network:
Chromium drives the actual Forge Worker in Vitest, with isolated storage, a local test identity,
a fixed clock and two sample covers from the [README](README.md#inside-forge). No deployment,
Cloudflare login or `.dev.vars` is needed. The image fixes Chromium, fonts and rendering libraries.
Keep its version and manifest digest in `scripts/test-visual.ts` aligned with `@playwright/test`.

The two journeys use English/light at 1366 × 900 and French/dark at 390 × 844. They compare
the empty and populated catalogue, details, reading room, public gallery and index-off landing
against `test/visual/references/`. Keyboard focus, filtering, access, Read, the actual document,
overflow and [theme overrides](docs/self-hosting.md#css-classes) are checked separately.
Keep the focused Worker and browser protocol tests; these journeys do not replace them.

On a mismatch, open the failed **CI** run's **forge-visual** artifact (retained for seven days)
or inspect `test-results/visual/` locally. Compare the expected, actual and diff PNGs. For a
behaviour failure, inspect the failure screenshot and the assertion in the job log.
Fix regressions without updating the references. For an intentional design change only:

1. Reproduce the failure, then run `bun run test:visual --update` locally.
2. Review each changed PNG at its native size against the agreed design on both viewports.
3. Run `bun run test:visual` again without the flag. Commit the reviewed references with the
   change and explain the visual differences in the PR. CI never updates the references.

## Schema changes

- Add a new numbered SQL file in `migrations/`; never change a migration that may already have been applied. CI and pre-push compare `migrations/` with the base branch and refuse a changed, removed or renamed migration, or a new one that does not take the next number.
- Keep migrations additive and compatible with the previous Worker. Deployments apply schema changes before the new Worker receives traffic. Document any degraded behaviour during that window in the upgrade guide, and exercise both versions' write assumptions when needed.
- Always name target columns in `INSERT` statements, including test setup. Do not rely on table column order or on the absence of newly added columns.
- Keep test data synthetic. Do not commit account or binding IDs, private configuration, secrets, operational data, or importers and migration tooling for other systems. Versioned D1 schema migrations for Forge itself belong here.

Read the [spec](docs/spec.md) and [architecture](docs/architecture.md) before changing lifecycle or authorization.
