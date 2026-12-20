# Contributing

## First checkout

Use Git, Node.js 24+ and the Bun version pinned in [`package.json`](package.json) (`packageManager`).
The browser checks also need Linux x86-64 and Docker. You can run the focused Worker tests without Docker.
Use the public checkout as it is: no Cloudflare account, `.dev.vars`, private theme or live deployment.

```sh
git clone https://github.com/go-silex/unkill-forge.git
cd unkill-forge
bun --no-env-file --config=/dev/null scripts/check-install-config.ts
bun run check:lockfile-cooldown
bun install --frozen-lockfile
bunx lefthook install
```

Run commands from the repository root. Keep `origin/main` available: several checks compare your branch with its merge base.
For a tour of the product, see the [local demo](examples/demo/README.md).

## First change: highlight one filter

Manage and the public gallery both use `.forge-tag-filter`. Try adding a blue edge to the **Manage** field only.

1. Find the field in [catalogue controls](src/manage/ui/catalogue-controls.tsx) and the other use in the [public gallery](src/read/index.tsx). Check the [supported CSS hooks](docs/self-hosting.md#css-classes) before picking a selector.
2. Append this rule to [Atlas](examples/themes/atlas/theme.css):

   ```css
   .forge-catalogue-controls .forge-tag-filter {
     border-inline-start: 6px solid var(--forge-link);
   }
   ```

3. Run the focused [Worker test](test/theme-hooks.test.ts). It checks the rendered hooks and stylesheet order with and without a theme, not the appearance of your CSS.

   ```sh
   node node_modules/.bin/vitest run test/theme-hooks.test.ts
   ```

4. Run `bun run test:visual --themes` to load the actual [reference themes](examples/themes/README.md#preview-without-deploying) in Chromium. Open `catalogue-filter.png` and `gallery-filter.png` in both `test-results/themes/atlas/desktop/` and `test-results/themes/atlas/mobile/`: the Manage tag field should have a thick blue left edge, but the public tag selector should not. The separate `catalogue.png` captures show the normal view, with Filters folded on mobile. Inspect the images even if the tests pass: they check focus, visibility, overflow, contrast and wrapping, not your choice of border.

Remove just the rule you added when you finish the exercise. No default screenshot needs updating.
For a real change, run the test closest to the behaviour while you edit. Add a case under `test/` when changing a policy or request flow.

## Where to make a change

[Request flows](docs/architecture.md#request-flows) start at [`src/index.ts`](src/index.ts), which dispatches by origin.

- **Manage:** [`admin-pages.tsx`](src/manage/ui/admin-pages.tsx) registers the catalogue and admin routes. Edit the relevant page, such as [`admin-artefacts.tsx`](src/manage/ui/admin-artefacts.tsx), not the shared [browser access and form handling](src/manage/ui/admin-browser.tsx).
- **Reading room and MCP:** the [room endpoint](src/manage/ui/room-comments.ts) and [MCP tools](src/manage/mcp/comments.ts) translate requests. Both use [core comment queries](src/core/comments.ts) and [writes](src/core/comment-writes.ts). Browser scripts live in [`src/reading-room/browser/`](src/reading-room/browser/).
- **Revisions:** [`artefacts.ts`](src/core/artefacts.ts) decides when to retry a publish or report a conflict. [`revision-commit.ts`](src/core/revision-commit.ts) writes the revision in one D1 batch.
- **Read and short links:** [`src/read/`](src/read/) serves the gallery and published files. [`src/short/`](src/short/) handles optional short URLs.
- **Styling:** [`brand.ts`](src/brand.ts) serves assets; [`brand-style.ts`](src/brand-style.ts) assembles the default CSS. Themes style Forge controls, not the published HTML inside the frame.

## Before opening a pull request

Work on a branch. If you use a fork, add it as a separate remote so `origin/main` still points upstream.

- Link the issue or describe the problem, who sees it, how to reproduce it and what should happen instead. Explain the change and any limits.
- For UI copy, update English and French together in [`src/i18n.ts`](src/i18n.ts) or the relevant dictionary, such as [`src/i18n-read.ts`](src/i18n-read.ts). Check both languages.
- Use Conventional Commit subjects (e.g. `fix: preserve revision metadata`). For user-facing changes, add a line under **Unreleased** in the [changelog](CHANGELOG.md) describing what users can do.
- Report the commands you ran, their results and any checks you skipped. For visual changes, include before and after images on desktop and mobile using synthetic data. Explain intentional [reference changes](#browser-references).

## Full checks

The focused loop above does not replace [CI](.github/workflows/ci.yml). After the install and lockfile checks in [First checkout](#first-checkout), run:

```sh
bun run lint
bun run check:file-length
bun run check:migrations
bun run check:reading-room
bun run check:worker-scope
bun run knip
bun run typecheck
bun run test:scripts
bun run test:coverage
bun run test:visual
bun run test:visual --examples
```

Pre-push runs the quality and test checks through coverage. CI also runs the [browser comparisons and example journeys](#browser-references). Worker tests use `workerd` with isolated D1, R2 and KV bindings. Use Biome for formatting and linting.

### Browser scripts and tooling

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

### Pre-push and source limits

Pre-push requires a clean worktree and checks only pushes from `HEAD` (an annotated tag counts when it
tags `HEAD`), so every check sees the same
commit. Pre-push gates are script jobs in `.lefthook/pre-push/` so Lefthook
does not skip them when `HEAD` has no diff against `origin/main`.
Coverage floors in `config/coverage-floors.json` apply to first-party
JS/TS, including modules outside `src/`; test, tooling and build outputs are
excluded in `config/coverage-scope.json`. The checker requires a report record
for every in-scope file. Production and tooling source is capped at 300 lines;
entries in `config/file-length-exemptions.json` grandfather existing files
only. Split an overlong file instead of adding an entry or raising its cap.

### Worker scope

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

### Install and lockfile policy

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
a fixed clock and synthetic publications. No deployment,
Cloudflare login or `.dev.vars` is needed. The image fixes Chromium, fonts and rendering libraries.
Keep its version and manifest digest in `scripts/test-visual.ts` aligned with `@playwright/test`.

The journeys use English/light at 1366 × 900 and French/dark at 390 × 844. They compare
the empty and populated catalogue, details, reading room, public gallery and index-off landing
against `test/visual/references/`. Keyboard focus, filtering, access, Read, the actual document,
overflow and [theme overrides](docs/self-hosting.md#css-classes) are checked separately.
The catalogue journeys also exercise automatic filtering and native submission without JavaScript.
The [layout examples](examples/themes/README.md#layout-examples) pair a restricted Manage member
with an anonymous gallery visitor. Their full-page captures are evidence, not new reference images.
Keep the focused Worker and browser protocol tests; these journeys do not replace them.

`bun run test:visual --examples` exercises the populated, gallery and first-publication demos,
the reference themes, all four anonymous showcase appearances, the [static export](examples/showcase/README.md#static-demo)
and comment anchors across revisions of the [example decks](examples/decks/README.md).
It does not update the comparison images. To refresh the [README](README.md#inside-forge) on both widths,
convert `test-results/story/<desktop|mobile>/{room,detail,catalogue}.png` and
`test-results/showcase/editions/<desktop|mobile>/grid.png` (gallery) to lossless WebP in
`docs/screenshots/`. Use `-mobile` before the extension for the phone captures.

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
