# Forge

**Your AI publishes. Your team reviews. One URL stays.**

Turn AI-generated HTML into reports, slide decks and sites your team can review and share. Forge is open source, self-hosted on Cloudflare Workers and built for MCP.

**[Explore the demo](https://go-silex.github.io/unkill-forge/)** · [Deploy your own](#quick-start) · [Connect your agent](docs/mcp.md)

## Inside Forge

A teammate opens _After dusk: a shore walk_ and leaves a note beside the slides: “Keep the last stop in the walk. It gives the group time to compare notes.” The slides are public. The comment is for **Internal members** only.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/room-mobile.webp">
  <img alt="After dusk open in the reading room with a teammate’s internal comment on the presentation" src="docs/screenshots/room.webp">
</picture>

**One address for every revision.** Ask your [MCP agent](docs/mcp.md) to publish `index.html` and its images under the slug `after-dusk`. Check the files and audience before approving. New documents start private. When you approve an update, the agent publishes to the same `/a/after-dusk/` address. Readers see the new version without needing another link.

In the [local demo](examples/demo/README.md), choose the title in Manage and expand **Revisions**. Find the first revision below the current one, then choose **Read and comment** to see the finished slides and the review.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/detail-mobile.webp">
  <img alt="After dusk document details with the current audience and the two revisions" src="docs/screenshots/detail.webp">
</picture>

## Optional public gallery

**Éditions** shows only public work. In the [read-only demo](https://go-silex.github.io/unkill-forge/), try the `report` tag to find _Tide log: seven mornings_, or open the slides and the rock pool guide. The station’s internal checklist and the review thread stay out of the gallery.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/gallery-mobile.webp">
  <img alt="Éditions gallery with After dusk, Tide log and A field guide to rock pools" src="docs/screenshots/gallery.webp">
</picture>

The gallery is **off by default**. Set `PUBLIC_INDEX=true` to list public documents without changing their audience. To share a private document without listing it, use a revocable share link. It gives the recipient access to the document, not the comments.

## Your workspace

**Atelier** is the workspace you see in Manage. The same three public documents appear alongside _Station handover_, the internal checklist. Press <kbd>Ctrl</kbd> + <kbd>K</kbd> (<kbd>⌘</kbd> + <kbd>K</kbd> on Mac) to search. Results update as you change filters or pause typing. Star a document to keep it in your private **Favourites**.

<picture>
  <source media="(max-width: 640px)" srcset="docs/screenshots/catalogue-mobile.webp">
  <img alt="Manage lists three public documents and the internal Station handover, with access labels and a star for each document" src="docs/screenshots/catalogue.webp">
</picture>

[Compare four gallery styles](examples/showcase/README.md) · [Try three reference themes](examples/themes/README.md) · [Choose a layout](docs/self-hosting.md#layout-settings) · [Customize the look](docs/self-hosting.md#css-classes)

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
- [Runtime size](docs/spec.md#2-goals-and-non-goals) — track growth with `git ls-files 'src/*.ts' 'src/*.tsx' | xargs wc -l`. CI enforces [per-file limits](CONTRIBUTING.md#pre-push-and-source-limits), not a total line count.

MIT, see [LICENSE](LICENSE).
