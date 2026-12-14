# unkill-forge

Forge is a self-hosted workspace for HTML reports, slide decks and sites. Your MCP agent publishes a page, a teammate comments on it, and the next revision opens at the same URL.

**[Try the local demo](examples/demo/README.md)** · [Preview the public gallery](examples/showcase/README.md) · [Quick start](#quick-start) · [Guides](#reference)

## Inside Forge

**Publish a draft.** Ask your [MCP agent](docs/mcp.md) to publish the _Horizons 2027_ presentation (`index.html` and its images) under the slug `horizons-2027`. Check the files and audience before approving. The agent calls `publish` and returns a URL ending in `/a/horizons-2027/`. By default, internal members can edit the draft and the public cannot read it.

**Find it in Manage.** Search for `Horizons` with <kbd>Ctrl</kbd> + <kbd>K</kbd> (<kbd>⌘</kbd> + <kbd>K</kbd> on Mac). Select the star to save it to your private **Favourites**. The catalogue shows who can read each document. In this example the team has made _Horizons 2027_ public.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/catalogue-mobile.webp">
  <img alt="Manage catalogue with Horizons 2027 marked Public, an internal report below it and a Read action for each document" src="docs/screenshots/catalogue.webp">
</picture>

**Review the page.** Choose **Read** next to _Horizons 2027_. In the reading room, a teammate asks, “Shall we use this cover for the printed edition too?” They post the comment to **Internal members**. Visitors can read the public presentation without seeing that conversation.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/room-mobile.webp">
  <img alt="Horizons 2027 in the reading room, with the illustrated cover, one comment and a Details button" src="docs/screenshots/room.webp">
</picture>

**Find an earlier revision.** Once you approve the update for the current audience, the agent publishes version 2 under the same slug. In the reading room, choose **Details**, then expand **Revisions** to find version 1. Selecting the title in the catalogue opens the same [details screen](docs/screenshots/detail.webp).

To try this workflow without a Cloudflare account or deployment, open _After dusk: a shore walk_ in the [local demo](examples/demo/README.md). It includes two revisions and an internal review thread.

## Optional public gallery

The gallery is **off by default**. Set `PUBLIC_INDEX=true` to let visitors browse public documents by title or tag. This does not make private documents public. A revocable share link lets someone read a private document without listing it in the gallery or giving them access to comments.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/gallery-mobile.webp">
  <img alt="Éditions gallery featuring Horizons 2027 with its cover, strategy tag and Read document button" src="docs/screenshots/gallery.webp">
</picture>

[Explore the Éditions showcase](examples/showcase/README.md) · [Choose a layout](docs/self-hosting.md#layout-settings) · [Customize the look](docs/self-hosting.md#css-classes) · [Try three reference themes](examples/themes/README.md)

## Quick start

**To self-host on Cloudflare Workers**, you need an account with an active DNS zone, Git, Bun 1.4+, Node.js 24+ and OpenSSL. Choose two unused hostnames on the same site, such as `forge.example.com` for reading and `manage.forge.example.com` for sign-in, review and MCP.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/go-silex/unkill-forge)

1. Use the button to provision D1, R2 and KV, or provision them manually. Follow the [self-hosting guide](docs/self-hosting.md) for either path. Clone the corresponding repository and run `bun install --frozen-lockfile`.
2. Copy `wrangler.jsonc` to a private file outside the repository. Configure the bindings, origins and a verified bootstrap address in `ADMIN_EMAILS`. Install the R2 lifecycle rule for `upload-verification/`.
3. Register your identity provider. If the button did not create the Worker, run `bun run deploy -- --config /path/to/private/wrangler.jsonc` with empty routes to apply migrations and deploy the unrouted Worker.
4. Set the Worker secrets, add both Custom Domains to `routes` and deploy again. Sign in on Manage and verify your admin role.
5. Choose **Connect an agent** and follow the [MCP guide](docs/mcp.md) to publish your first private page.

## Reference

- [Self-hosting](docs/self-hosting.md) — providers, deployment, Cloudflare edge, branding and locale, upgrades and backups.
- [MCP](docs/mcp.md) — clients, tools and the binary upload recipe.
- [Architecture](docs/architecture.md) — the two origins, data model boundaries and maintenance.
- [Security and known limits](docs/security.md) — the trust model and operating constraints.
- [Product specification](docs/spec.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md)
- [Runtime size target](docs/spec.md#2-goals-and-non-goals) — measure tracked TypeScript with `git ls-files 'src/*.ts' 'src/*.tsx' | xargs wc -l`.

MIT, see [LICENSE](LICENSE).
