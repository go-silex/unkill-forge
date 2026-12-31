# Try Forge locally

From a fresh checkout on a desktop with Bun 1.4+, Node.js 24+, OpenSSL 3, Chromium's system libraries and a free loopback port 8443:

```sh
bun install --frozen-lockfile
node node_modules/@playwright/test/cli.js install chromium
bun run demo --gallery
```

This opens a disposable Chromium window on the real Forge catalogue. Use **only that window**: the two `.example` names point to loopback there. The browser uses a temporary certificate and a test identity. No Cloudflare account, identity provider setup, private config, Docker or deployment is needed. Use synthetic data only. Do not expose the listeners or put real credentials in the demo.

1. In the catalogue, compare **Station handover** (internal) with the three public items.
2. Before opening the reading room, visit `https://read.forge.example/?public=1` in the same tab for the anonymous gallery. Only the three public items appear. Try the **report** tag, read the report and go back.
3. Return to `https://manage.forge.example/artefacts`, open **Details** on **After dusk: a shore walk** and compare the two revisions. Choose **Comment** to see the internal review thread beside the slides. This also starts a member session on Read.

**Reset:** close the original tab and let the command exit. Run it again. Each start creates fresh local D1, R2 and KV storage, applies migrations and seeds through the Worker. Neither the data, the simulated sign-in nor the gallery setting carries over. Only one demo can run at a time.

| Command                  | Starting point                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `bun run demo`           | Four catalogue items; the public index is off.                                                                           |
| `bun run demo --gallery` | Same catalogue with the optional Read gallery enabled locally.                                                           |
| `bun run demo --empty`   | A new publisher with no artefacts. Follow **Connect an agent** to inspect the first prompt; do not connect a real agent. |

Add `--check` to any command for a headless walk through the corresponding state. The empty check explicitly authorizes one local sample publication. Run `bun run demo --gallery --check` twice to check that the catalogue resets to four items and the gallery to three. Playwright writes diagnostics under `test-results/`; these are not part of the demo data.

## Inventory and rights

These are fictional field-station publications, not observations or guidance from a real institution. The original HTML, synthetic data, cover illustrations, catalogue labels, draft and review text are distributed under the repository's [MIT license](../../LICENSE). No external scripts, fonts, images or data are fetched by the examples.

| Example and source                                                                            | Audience  | Content                                             |
| --------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------- |
| [After dusk: a shore walk](public/after-dusk/index.html) · [cover](public/after-dusk/og.jpg)  | Public    | Slides · second revision of an outline              |
| [Tide log: seven mornings](public/tide-log/index.html) · [cover](public/tide-log/og.jpg)      | Public    | Report · invented observations                      |
| [A field guide to rock pools](public/field-kit/index.html) · [cover](public/field-kit/og.jpg) | Public    | Illustrated guide                                   |
| [Station handover](internal/index.html)                                                       | Internal  | Crew checklist · no public preview                  |
| [Draft and review fixture](../../test/visual/scenario.ts)                                     | Demo only | First version and an internal comment on the slides |

[Public metadata](public/catalogue.json) lists the three public titles, slugs and tags. Each JPEG contains original geometric artwork and rasterized Fira Sans Regular/Bold 4.203 from [System76 pop-fonts](https://github.com/system76/pop-fonts), by Carrois Corporate GbR and Edenspiekermann AG. Digitized data © 2012–2016 The Mozilla Foundation and Telefonica S.A., [SIL Open Font License 1.1](https://openfontlicense.org/open-font-license-official-text/). No font files are bundled. The HTML uses system fonts.
