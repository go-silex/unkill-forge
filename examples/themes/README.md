# Reference themes

These CSS-only examples use Forge's [supported theme hooks](../../docs/self-hosting.md#theme). They style Forge-authored pages, including the reading-room controls, not the published document inside the frame. All three follow the system light or dark scheme; they also support the optional Manage scheme selector.

| Theme | Purpose                                                                         | Stylesheet                         |
| ----- | ------------------------------------------------------------------------------- | ---------------------------------- |
| Atlas | High-legibility civic blue, with clear wayfinding rules.                        | [atlas/theme.css](atlas/theme.css) |
| Press | A print-like literary interface, with serif type, warm paper and oxblood rules. | [press/theme.css](press/theme.css) |
| Relay | A technical workspace, with monospace type and teal signals.                    | [relay/theme.css](relay/theme.css) |

## Preview without deploying

From the checkout root on Linux x86-64 with Docker, run:

```sh
bun install --frozen-lockfile
bun run test:visual --themes
```

The [isolated browser fixture](../../CONTRIBUTING.md#browser-references) loads the actual stylesheets, checks long titles, focus and text contrast, then verifies that the document stays unchanged and the native styles return after removing the theme. It writes full-size PNGs to `test-results/themes/<theme>/<desktop|mobile>/` without changing the default references. The sheets below use the four normal viewport captures: `catalogue.png`, `detail.png`, `room.png` and `gallery.png`, in that order. On mobile, the catalogue has Filters folded. Separate `catalogue-filter.png` and `gallery-filter.png` captures show the focused tag fields for the [contribution exercise](../../CONTRIBUTING.md#first-change-highlight-one-filter); they are not part of the sheets.

| Theme | Desktop · light · English              | Mobile · dark · French               |
| ----- | -------------------------------------- | ------------------------------------ |
| Atlas | [Desktop](previews/atlas-desktop.webp) | [Mobile](previews/atlas-mobile.webp) |
| Press | [Desktop](previews/press-desktop.webp) | [Mobile](previews/press-mobile.webp) |
| Relay | [Desktop](previews/relay-desktop.webp) | [Mobile](previews/relay-mobile.webp) |

## Layout examples

A stylesheet never selects a layout. To try these combinations, merge the keys from one example into the selected deployment's `vars` alongside the existing values. The public examples assume you have already opted into `PUBLIC_INDEX`. See [layout settings](../../docs/self-hosting.md#layout-settings) for the limits and defaults.

**Atlas directory.** Keep section links in view on desktop and give every document the same weight.

```json
{ "MANAGE_NAVIGATION": "sidebar", "PUBLIC_GALLERY_LAYOUT": "uniform" }
```

**Press publication.** Move navigation into Menu to widen the workspace, but keep the illustrated lead in the public grid.

```json
{ "MANAGE_NAVIGATION": "topbar", "PUBLIC_GALLERY_LAYOUT": "featured" }
```

| Example           | Restricted member · Manage                                                                                          | Anonymous visitor · public gallery                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Atlas directory   | [Desktop](previews/atlas-directory-desktop-manage.webp) · [Mobile](previews/atlas-directory-mobile-manage.webp)     | [Desktop](previews/atlas-directory-desktop-gallery.webp) · [Mobile](previews/atlas-directory-mobile-gallery.webp)     |
| Press publication | [Desktop](previews/press-publication-desktop-manage.webp) · [Mobile](previews/press-publication-mobile-manage.webp) | [Desktop](previews/press-publication-desktop-gallery.webp) · [Mobile](previews/press-publication-mobile-gallery.webp) |

Run `bun run test:visual` without `--themes` to reproduce these journeys and their `manage.png` and `gallery.png` captures under `test-results/visual/`. To return to Atelier and Éditions, remove both layout variables and redeploy. Removing a stylesheet alone does not reset them.

## Install

From a clean checkout, follow the [self-hosting guide](../../docs/self-hosting.md) to install dependencies and prepare the private external Wrangler configuration. From the checkout root, choose one of `atlas`, `press` or `relay` and copy its stylesheet next to that configuration:

```sh
FORGE_CONFIG="$HOME/.config/forge/wrangler.jsonc"
THEME=atlas # or press or relay
mkdir -p "$(dirname "$FORGE_CONFIG")/theme"
cp "examples/themes/$THEME/theme.css" "$(dirname "$FORGE_CONFIG")/theme/theme.css"
```

Merge this fragment into the **selected section** of the private configuration, preserving its other settings and vars:

```jsonc
"assets": {
  "directory": "./theme",
  "binding": "THEME",
  "run_worker_first": true
}
```

Leave `not_found_handling` unset or set it to `none`. The relative directory is resolved from the private configuration, not the checkout. The stylesheet is the only theme file required; omit `BRAND.logo` and `BRAND.favicon` to use the bundled marks. No `BRAND` override is required. To offer the Manage Light/Dark/System selector, merge `"schemeChoice": true` into the JSON-encoded `BRAND` var without removing any other fields. Deploy from the checkout:

```sh
bun run deploy -- --config "$FORGE_CONFIG"
```

To switch examples, copy the chosen stylesheet to the same destination and redeploy. Theme assets are public; do not put secrets in that directory.

## Return to native styling

Remove the effective `assets` binding for `THEME`. For the root deployment, remove it from the root configuration. For a named deployment (`CLOUDFLARE_ENV`), check both `env.<name>.assets` and root `assets`: deleting only the override restores the inherited root theme. If other deployments need that root binding, use a separate private configuration for this deployment with neither binding.

Remove `BRAND.logo` and `BRAND.favicon` if configured: these require `THEME`. Remove any optional `schemeChoice` setting added for the example; keep unrelated `BRAND` fields as desired. Redeploy the same target with the updated configuration. Without the binding, Forge uses its bundled styles and marks. This does not change published artefact files or revisions.

## Provenance and licences

Atlas, Press and Relay are original stylesheets in this repository, each licensed under the [repository MIT licence](../../LICENSE). Atlas uses the system UI sans-serif and monospace font stacks; Press uses Georgia, Times New Roman or the system serif fallback, and a system monospace stack; Relay uses the system monospace stack or Courier New. These are locally installed system fonts, not bundled or downloaded; their licences depend on the operating system or font provider. No theme includes or fetches fonts, logos or graphics. All three retain Forge's bundled logo and favicon, covered by the [repository MIT licence](../../LICENSE); published artefact covers remain the responsibility of their publishers.
