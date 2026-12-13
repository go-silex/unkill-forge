# unkill-forge

Forge is a self-hosted service for publishing HTML artefacts at stable URLs, choosing who can read them, and working with them through remote MCP. It runs on Cloudflare Workers.

Forge supports private and public artefacts, revocable share links, revision history, streamed uploads, and scheduled maintenance. The English/French manage UI covers artefacts, members, bots, tokens, redirects, restoration and purge. See the [runtime size target](docs/spec.md#2-goals-and-non-goals); measure tracked TypeScript under `src/` with `git ls-files 'src/*.ts' 'src/*.tsx' | xargs wc -l`.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/go-silex/unkill-forge)

**Try Forge locally** — [browse the Éditions showcase](examples/showcase/README.md) as a visitor or [open the disposable demo](examples/demo/README.md) to explore the catalogue and review a presentation. No hosted account or deployment required.

## Quick start

1. Get a Cloudflare account with an active zone. Choose distinct read and manage hostnames on one site, such as `forge.example.com` and `manage.forge.example.com`. Install Bun 1.4+ and Node.js 24+ (Wrangler runs on Node.js).
2. Use the button to provision D1, R2 and KV, or create them manually using the [self-hosting guide](docs/self-hosting.md). Clone your checkout and run `bun install --frozen-lockfile`.
3. Copy `wrangler.jsonc` to a private file. Configure the bindings, origins and a verified bootstrap address in `ADMIN_EMAILS`. Install the `upload-verification/` R2 lifecycle rule and register your identity provider as described in the [self-hosting guide](docs/self-hosting.md).
4. For manual provisioning, leave `routes` empty and run `bun run deploy -- --config /path/to/private/wrangler.jsonc` to apply migrations and deploy the unrouted Worker. Set Worker secrets, add both Custom Domains to `routes`, and deploy with the same private config. Sign in at the manage origin and verify your admin role.
5. Open **Connect an agent** on the manage host or follow the [MCP guide](docs/mcp.md) to publish your first private page.

## Inside Forge

In Manage, select a title to check its audience and versions, or choose **Read** to open the document with comments. Press <kbd>Ctrl</kbd> + <kbd>K</kbd> (<kbd>⌘</kbd> + <kbd>K</kbd> on Mac) to search.

![Manage catalogue with cover thumbnails, access badges and separate Read actions](docs/screenshots/catalogue.webp)

[Artefact details](docs/screenshots/detail.webp) · [Reading room](docs/screenshots/room.webp) · [Mobile catalogue](docs/screenshots/catalogue-mobile.webp)

The public gallery is **off by default**. With `PUBLIC_INDEX=true`, visitors can browse public documents by title or tag. Private work stays out of the gallery.

![Opt-in gallery with a featured public document and a grid of covers](docs/screenshots/gallery.webp)

[Mobile gallery](docs/screenshots/gallery-mobile.webp) · [Customize the look](docs/self-hosting.md#css-classes)

## Reference

- [Self-hosting](docs/self-hosting.md) — providers, deployment, Cloudflare edge, branding and locale, upgrades and backups.
- [MCP](docs/mcp.md) — clients, tools and the binary upload recipe.
- [Architecture](docs/architecture.md) — the two origins, data model boundaries and maintenance.
- [Security and known limits](docs/security.md) — the trust model and operating constraints.
- [Product specification](docs/spec.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md)

MIT, see [LICENSE](LICENSE).
