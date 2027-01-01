# Éditions · a public Forge showcase

A night walk in four slides, a week of tide readings and a guide to rock pools. The local preview runs the real Forge gallery with both origins signed out. The [static demo](#static-demo) uses its Éditions layout and the same three [sample publications](../demo/README.md#inventory-and-rights).

[![Éditions gallery with the three coastal publications](captures/editions-desktop.webp)](captures/editions-desktop.webp)

## Open a local preview

Use a fresh checkout with the [demo prerequisites](../demo/README.md). From the repository root:

```sh
bun install --frozen-lockfile
node node_modules/@playwright/test/cli.js install chromium
bun run showcase
```

Stay in the Chromium window that opens. Its `.example` addresses point to loopback; **Sign in** does not sign you in as the sample owner. Close the original tab before starting another preview. Only this disposable Worker has its public index enabled. Nothing here changes the product defaults, configures an existing Forge or deploys a site.

1. Start in **Grid**. The first card is **After dusk**. Switch to **List** and search for `seven mornings`. Only **Tide log** remains.
2. Clear the query, choose the `guide` tag and submit. Search for `dusk` with the tag still selected. Use the clear link on the no-results screen, then return to **Grid**.
3. Open **After dusk** and follow **Next: The light**. Return to the gallery to read the report and guide. The member-only handover, its tag and review thread never appear here.

## Compare the four appearances

| Preview  | Launch                           | Desktop · EN                           | Mobile · FR                           |
| -------- | -------------------------------- | -------------------------------------- | ------------------------------------- |
| Éditions | `bun run showcase`               | [Grid](captures/editions-desktop.webp) | [Grid](captures/editions-mobile.webp) |
| Atlas    | `bun run showcase --theme atlas` | [Grid](captures/atlas-desktop.webp)    | [Grid](captures/atlas-mobile.webp)    |
| Press    | `bun run showcase --theme press` | [Grid](captures/press-desktop.webp)    | [Grid](captures/press-mobile.webp)    |
| Relay    | `bun run showcase --theme relay` | [Grid](captures/relay-desktop.webp)    | [Grid](captures/relay-mobile.webp)    |

`bun run showcase --check` runs the anonymous walkthrough for all four looks on desktop and mobile, including public reading and the visibility checks. It writes full-page grid, list and empty-state PNGs under `test-results/showcase/<theme>/<desktop|mobile>/`. Add `--theme press` to check only Press. The checked-in WebP previews are compressed from these grid captures. [Reference theme setup and rollback](../themes/README.md).

## Static demo

[Open the live gallery](https://unkillablecompanies.github.io/unkill-forge/) without an account. The static version is in English. Use the local preview to switch languages and compare themes.

Run `bun run test:visual --examples` with the [browser prerequisites](../../CONTRIBUTING.md#browser-references). Open `test-results/pages/` through a local static server. The export supports search, tags, grid and list views. It has no sign-in, comments or workspace. For those features, use the [local demo](../demo/README.md).

To publish a reviewed revision, enable **GitHub Actions** as the repository’s Pages source. Under **Actions → CI → Run workflow**, select `main` and paste its full reviewed commit SHA into `pages_sha`. Only a matching dispatch can publish. CI tests both widths and uploads just `test-results/pages/`. Pushes, tags and pull requests never deploy the demo. Check the deployment URL and try the three documents anonymously.

**First publication or immediate takedown:** in **Settings → Pages**, open the menu next to the live URL and choose [Unpublish site](https://docs.github.com/en/pages/getting-started-with-github-pages/unpublishing-a-github-pages-site). Reverting the workflow alone leaves the site online and removes the dispatch button.

**Later content changes:** restore the last good content through a reviewed pull request, keeping the Pages workflow intact. Dispatch the resulting `main` SHA and check the public URL again. Neither procedure changes a running Forge instance.

## Export the content, not a deployment

Review the [content and license inventory](INVENTORY.md). From a clean checkout of the reviewed commit, create a ZIP of the named files only:

```sh
mkdir -p test-results
git archive --format=zip --output=test-results/showcase.zip HEAD \
  LICENSE examples/showcase/INVENTORY.md examples/demo/public/catalogue.json \
  examples/demo/public/after-dusk/index.html examples/demo/public/after-dusk/og.jpg \
  examples/demo/public/tide-log/index.html examples/demo/public/tide-log/og.jpg \
  examples/demo/public/field-kit/index.html examples/demo/public/field-kit/og.jpg \
  examples/themes/atlas/theme.css examples/themes/press/theme.css examples/themes/relay/theme.css
```

The archive contains the three public documents and their covers, metadata, optional CSS and license information. It excludes the demo runtime, settings, private fixtures, review data and previous revisions. Hosting or publishing these files is a separate decision.
