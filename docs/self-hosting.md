# Self-hosting Forge

## 1. Choose hostnames

Use a Cloudflare account with an active DNS zone on which you can attach Worker Custom Domains. For example, use `forge.example.com` to serve artefacts and `manage.forge.example.com` for sign-in, administration and MCP. Pick unused names: conflicting DNS records may block Custom Domains. Do not put artefacts and management on one origin.

Install Bun 1.4+, Node.js 24+ (Wrangler runs on Node.js), Git and OpenSSL. In **R2 Object Storage**, complete the R2 subscription checkout if prompted; the free usage allowance still applies. Workers Free is enough for light use; consider Paid for large publishes or maintenance workloads. Keep the Worker, D1, KV and R2 in the same account and keep the R2 bucket private (no `r2.dev`, bucket website or public custom domain).

## 2. Provision and configure

**Deploy button:** [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/go-silex/unkill-forge) is an alternative to manual provisioning. It uses [Workers Builds](https://developers.cloudflare.com/workers/platform/deploy-buttons/) to create a repository and provision the template's D1, R2 and KV bindings. Keep `bun run deploy` as the build's deploy command so it applies migrations before deploying the unrouted Worker. The fresh-instance walkthrough was verified using manual provisioning, not the button.

Clone the generated repository, run `bun install --frozen-lockfile` and `bunx wrangler login`, and select the same Cloudflare account. Keep the generated bindings; do not provision duplicates. Disable the button-created automatic deployment before switching to the private CLI config. You still need to configure production vars, register an identity provider, set Worker secrets, install the R2 lifecycle rule, and attach the Custom Domains as described below.

**Manual provisioning:** clone the repository, `cd` into it, then run:

```sh
bun install --frozen-lockfile
bunx wrangler login
bunx wrangler d1 create forge
bunx wrangler r2 bucket create forge-blobs
bunx wrangler kv namespace create forge-oauth
```

If Wrangler offers to update the repository template, decline. Copy the IDs and bucket name from Wrangler's output, but keep the template binding names `DB`, `BLOBS` and `OAUTH_KV`. If you have multiple Cloudflare accounts, select the same account for each command and deployment; you can set `CLOUDFLARE_ACCOUNT_ID` in your local shell to select it. Do not commit that ID.

**Both paths:** work from the checkout (`bun install --frozen-lockfile` there if not already installed). Copy the populated `wrangler.jsonc` to a private path outside the repository, for example:

```sh
FORGE_CONFIG="$HOME/.config/forge/wrangler.jsonc"
mkdir -p "$(dirname "$FORGE_CONFIG")"
(umask 077; cp wrangler.jsonc "$FORGE_CONFIG")
```

Set `name` to your Worker name. Set the binding IDs/names and `FORGE_NAME`, `READ_ORIGIN`, `MANAGE_ORIGIN` and `ADMIN_EMAILS` in the private copy. Origins must be distinct canonical HTTPS origins, with no trailing slash. `ADMIN_EMAILS` is a comma-separated list of verified identity-provider email addresses; use one address you control for bootstrap. Leave `routes` empty until step 4. Keep `main` and `migrations_dir` relative to the checkout, not the private file. The deploy script targets the root section, or the environment named by `CLOUDFLARE_ENV` in its own process environment, and passes that target to every Wrangler command with `--env`; a `CLOUDFLARE_ENV` set only in a `.env` file is ignored. Before any remote change, it checks that section's `vars` with the Worker's rules and refuses the Wrangler keys the Worker scope check refuses; it names each problem without printing its value. Secrets are not needed for this check. It then temporarily copies the file to the checkout, applies pending D1 migrations by binding name, and deploys only after Wrangler confirms none remain.

To enable short links, set `SHORT_ORIGIN` to a distinct canonical HTTPS origin such as `https://short.forge.example.com` (no trailing slash). Omit it or set it to an empty string to leave short links disabled.

In the checkout, add the required lifecycle rule using the bound bucket name (substitute it for `forge-blobs`):

```sh
bunx wrangler r2 bucket lifecycle add forge-blobs upload-verification upload-verification/ --expire-days 1 -y
```

This is a **bucket** setting, not a Worker setting. Set it on fresh and upgraded deployments. Restrict it to `upload-verification/`: never add expiry to `blobs/`. Forge usually deletes verification copies itself; interrupted uploads can leave copies until lifecycle expiry. R2 deletion is asynchronous.

## 3. Register sign-in and set secrets

Register at least one confidential OAuth client. For a [GitHub OAuth App](https://github.com/settings/developers), set the homepage to `https://manage.forge.example.com` and the callback to `https://manage.forge.example.com/login/github/callback`. For [Google Cloud Credentials](https://console.cloud.google.com/apis/credentials), create an OAuth client of type **Web application** and register `https://manage.forge.example.com/login/google/callback` as an authorized redirect URI. In another OIDC provider (for example, [Keycloak](https://www.keycloak.org/docs/latest/server_admin/#assembly-managing-clients_server_administration_guide)), enable the standard authorization-code flow for a confidential web client and register `https://manage.forge.example.com/login/<id>/callback`. The callback must be a GET with query parameters, not `form_post`. For OIDC providers supporting back-channel logout, register `https://manage.forge.example.com/login/<id>/backchannel-logout` as well. Enable `sid` in logout tokens if supported.

`AUTH_PROVIDERS` in Wrangler vars is a JSON-encoded **string** containing an array. The GitHub template needs only your client ID substituted. For Google or another OIDC provider, encode entries like these into that string (include only providers you registered):

```json
[
  {
    "id": "google",
    "type": "oidc",
    "label": "Google",
    "clientId": "your-google-client-id",
    "issuer": "https://accounts.google.com",
    "tokenAuthMethod": "client_secret_post",
    "hostedDomains": ["example.com"]
  },
  {
    "id": "team",
    "type": "oidc",
    "label": "Team SSO",
    "clientId": "your-oidc-client-id",
    "issuer": "https://id.example.com",
    "requireClaims": { "active_member": true },
    "autoJoinRole": "viewer"
  }
]
```

Google web clients use `client_secret_post`; the OIDC default is `client_secret_basic`. Match your provider's registered method. `hostedDomains` verifies Google's authenticated `hd` claim, not an email suffix; omit it for personal Google accounts. `requireClaims` checks exact claim values in **both** the ID token and UserInfo, so configure the provider to include them in both. Leave `autoJoinRole` unset to require admission or an invite. See [the sign-in spec](spec.md#10-sign-in-and-accounts) for all provider fields.

If the button did not already create the Worker, deploy it with no routes first:

```sh
bun run deploy -- --config "$FORGE_CONFIG"
```

Run `openssl rand -base64 32` twice to generate two independent keys. Save each value in your password manager under its own name **before** uploading it. Run the following and paste the saved value into each interactive prompt. Do not place secrets in command arguments, the config, or logs; use your Worker `name`, not the database name.

```sh
FORGE_WORKER=unkill-forge  # Replace with the configured Worker name
bunx wrangler secret put FORGE_COOKIE_KEY --name "$FORGE_WORKER"
bunx wrangler secret put FORGE_SEAL_KEY --name "$FORGE_WORKER"
bunx wrangler secret put AUTH_GITHUB_CLIENT_SECRET --name "$FORGE_WORKER"
```

If you pipe a secret through stdin instead of using the prompt, pass only the saved value with no trailing newline: `tr -d '\n' < saved-file | bunx wrangler secret put FORGE_SEAL_KEY --name "$FORGE_WORKER"`. Use a protected file and never put the secret in shell arguments or history.

The last command prompts for the OAuth client secret; GitHub asks you to confirm sudo mode (passkey or 2FA) before generating it. Repeat for every provider: use `AUTH_<ID>_CLIENT_SECRET`, uppercasing the ID and replacing non-alphanumerics with `_`, e.g. `AUTH_GOOGLE_CLIENT_SECRET`. Changing the cookie key invalidates signed read cookies. A restore needs the exact original seal key to reveal existing share keys; changing it does not revoke their URLs.

## 4. Open the instance and bootstrap

Set `routes` in the private config to the read and manage hostnames (no scheme or path), matching the vars exactly:

```json
"routes": [
  { "pattern": "forge.example.com", "custom_domain": true },
  { "pattern": "manage.forge.example.com", "custom_domain": true }
]
```

If you set `SHORT_ORIGIN`, add `{ "pattern": "short.forge.example.com", "custom_domain": true }` as a third entry in `routes` for the same Worker. The short host returns 404 at `/`; to send visitors elsewhere, add a Cloudflare redirect rule matching only the short hostname and exact path `/` before requests reach the Worker.

Run `bun run deploy -- --config "$FORGE_CONFIG"` again. In Workers & Pages → your Worker → Settings → Domains & Routes, verify all configured Custom Domains are attached. Certificates may still be provisioning just after this deploy; if HTTPS fails, wait until the certificates are active and retry. Keep `workers_dev` and preview URLs off.

Add a Cloudflare Configuration Rule matching the **read hostname** and turn off Email Obfuscation, Rocket Loader and Automatic HTTPS Rewrites; they may rewrite HTML or cause Cloudflare to drop its strong ETags. Do not add zone-level cache rules that bypass Forge's access checks.

For the [Rulesets API equivalent](https://developers.cloudflare.com/rules/configuration-rules/create-api/), add a rule to the zone's `http_config_settings` entrypoint. Set the expression to `http.host eq "forge.example.com"` (substitute your read hostname), the action to `set_config`, and `action_parameters` to `{"email_obfuscation": false, "rocket_loader": false, "automatic_https_rewrites": false}`.

Set `ADMIN_EMAILS` **before** the intended admin ever signs in. The address needs to come from the provider as verified; GitHub uses only the primary verified address. On the manage origin, sign in with that new identity and confirm your admin role and the Members page. If that identity was already recorded as pending before bootstrap, changing `ADMIN_EMAILS` will not promote it on retry. Before anyone has bootstrapped, add another verified address and sign in with a not-yet-seen eligible provider identity; then approve or promote the original account from Members. After bootstrap, an existing admin must grant admin roles. A valid one-use invite beats OIDC auto-join; otherwise new members wait for approval. Invite URLs expire after seven days. Forge refuses to remove or demote the last active admin; promote another admin first. Removed members must get new sessions, OAuth grants and API tokens after reinstatement.

By default the read origin shows a sign-in action without a public catalogue. Set `PUBLIC_INDEX=true` to show the public gallery. `ALLOW_INDEXING=true` separately allows search indexing of public canonical URLs. Neither setting enables public access to private artefacts.

Both galleries use a supported raster preview from the current revision. You can supply a root-level `og.jpg`, `og.jpeg`, `og.png`, `og.webp` or `index.og.png` no larger than 1 MiB. A valid supplied preview always wins. To publish and verify the first private artefact, see [Connect and publish with MCP](mcp.md).

Manage shows access counts for catalogues of up to 1,000 live artefacts. The counts are catalogue-wide, not limited to search matches. Larger catalogues still offer the same filters, without counts.

To generate missing covers for HTML artefacts after publication, add a [Browser Run binding](https://developers.cloudflare.com/browser-run/reference/wrangler/#bindings). Keep the separate cover trigger for retries and backfill:

```jsonc
"browser": { "binding": "COVER_BROWSER" },
"triggers": { "crons": ["0 3 * * *", "*/5 * * * *"] }
```

Publication does not wait for capture. The scheduled pass also discovers existing artefacts without a cover and takes at most one capture per run. Removing `COVER_BROWSER` disables both paths without removing existing previews. The HTML revision must have at most 128 files; the capture can read up to 4 MiB per file and 16 MiB across all requests. External resources and audio or video playback are disabled; use a local poster or supply a cover for those decks, larger artefacts or a particular frame.

## Branding and locale

Set `LOCALE` to `en` (default) or `fr` as the fallback for Forge-authored UI. Forge first uses the visitor's explicit preference on that host, then the best supported language in the browser's `Accept-Language` header. Visitors can switch between English and French on the read landing, access cards and in Manage. The read and manage hosts each save their own preference for one year; the short host has no language switch. This does not translate published artefacts, operator branding, provider labels or member names.

`FORGE_NAME` supplies the instance name in document titles, MCP and OAuth resource metadata. `BRAND` is a JSON-encoded string; keep `"{}"` for the bundled defaults, or override the six-digit hex accent, the brand block label (trimmed plain text, 1–40 characters; defaults to `FORGE_NAME`), and the non-index read landing's plain text (up to 500 characters). A label does not require a theme binding. The optional boolean `schemeChoice` (default `false`) declares that a bound theme supports the visitor's choice of colour scheme; see [Theme](#theme).

Set the optional `TIMEZONE` to an IANA time zone name (default `UTC`, for example `Europe/Paris`). Manage shows relative dates where possible; this setting applies to the absolute timestamp on hover and to older dates shown directly. Relative labels use elapsed time and do not depend on the time zone.

```json
{
  "FORGE_NAME": "Forge",
  "LOCALE": "fr",
  "TIMEZONE": "Europe/Paris",
  "BRAND": "{\"label\":\"Studio\",\"accent\":\"#a7481c\",\"landingText\":\"Our published work\"}"
}
```

## Theme

Without a theme, Forge-authored pages use Forge's bundled light and dark styles, logo and favicon. To override them without forking, ship a private theme directory with your Worker deploy. Merge the following into your external `wrangler.jsonc` (keep the other keys and vars):

```jsonc
{
  "assets": {
    "directory": "./theme",
    "binding": "THEME",
    "run_worker_first": true
  },
  "vars": {
    "BRAND": "{\"logo\":\"wordmark.svg\",\"favicon\":\"icon.png\"}"
  }
}
```

`run_worker_first: true` is required so Forge stays in control of routing and headers. Leave Wrangler's asset not-found handling at its default (no fallback). `bun run deploy -- --config "$FORGE_CONFIG"` resolves a relative `assets.directory` from the external config file's directory; `main` and `migrations_dir` remain checkout-relative.

Place `theme.css`, `wordmark.svg` and `icon.png` in `theme/` for this example. `BRAND.logo` and `BRAND.favicon` are optional root filenames matching `^[a-z0-9-]+\.(svg|png)$`. Configuring either without the `THEME` binding makes Forge unavailable. Omit a key to keep its bundled SVG; Forge does not look up a custom mark before linking to it.

Browsers can request `/favicon.ico` and `/apple-touch-icon.png` without signing in on every configured host. Both URLs serve your `BRAND.favicon` if it names an available PNG in `THEME`; otherwise they serve Forge's bundled PNG. An SVG favicon still works on Forge-authored pages, but use a PNG to brand the browser fallback for published pages that don't declare their own icon. Forge does not rewrite those pages.

Forge-authored pages load `/_theme/theme.css` after `/style.css` whenever `THEME` is bound. Theme assets are public on every configured host. Use relative URLs in `theme.css` (for example, `url("fonts/ui.woff2")`); do not reference external origins. The `/_theme/` prefix is separate from canonical `/a/` and share `/s/` routes, whose slugs cannot contain `_`.

Manage access and error cards that replace plain-text responses keep the original restrictive Content Security Policy (`default-src 'none'` with no `font-src` exception). The theme stylesheet still loads, but its `@font-face` downloads are blocked on those cards; include a system font fallback in your font stack.

The allowlist applies to paths as received by Forge. A client or proxy may normalize `.` or `..` before sending the request; Forge does not decode path components or allow traversal within the theme binding.

| Theme file under `/_theme/` | Response type                 |
| --------------------------- | ----------------------------- |
| `theme.css`                 | `text/css`                    |
| Root `*.svg`                | `image/svg+xml` (sandbox CSP) |
| Root `*.png`                | `image/png`                   |
| `fonts/*.woff2`             | `font/woff2`                  |

Image and font basenames start with an ASCII letter, digit, `_` or `-`; remaining characters may also include `.`. Only `GET` and `HEAD` are allowed. Other paths (including encoded path components), missing assets and other methods return 404 with `nosniff`. Assets use `Cache-Control: no-cache` so browsers revalidate across deployments.

### CSS custom properties

Override these properties with ordinary rules. The bundled root token selectors have zero specificity, so a theme's plain `:root` declarations win.

| Property                                                                                | Purpose                                                             |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `--forge-font-sans`, `--forge-font-mono`                                                | UI and code font stacks                                             |
| `--forge-page`, `--forge-surface`                                                       | Page background and raised surfaces                                 |
| `--forge-ink`, `--forge-muted`, `--forge-hairline`                                      | Main text, secondary text and borders                               |
| `--forge-accent`, `--forge-on-accent`                                                   | Accent (defaults to `BRAND.accent`) and text on accent              |
| `--forge-link`, `--forge-danger`, `--forge-focus`                                       | Link, destructive action and focus ring colours                     |
| `--forge-radius`, `--forge-control-height`, `--forge-space`                             | Corner radius, minimum regular control height and base spacing unit |
| `--forge-text-small`, `--forge-text-base`, `--forge-text-heading`, `--forge-text-title` | Dense text, body text, section heading and page title sizes         |

For example, `theme.css` can register a font and set the UI stack:

```css
@font-face {
  font-family: Instance UI;
  src: url("fonts/ui.woff2") format("woff2");
  font-display: swap;
}
:root {
  --forge-font-sans: "Instance UI", system-ui, sans-serif;
  --forge-radius: 0.25rem;
}
```

### Light and dark palettes

The bundled theme offers System, Light and Dark in the Manage account menu. Forge sets `color-scheme` on the root and renders `data-forge-scheme="light"` or `data-forge-scheme="dark"` on `<html>` for a forced choice on the Manage host. The attribute is absent for System. Forge-authored pages on the read and short hosts always follow the device.

An existing custom theme keeps following the device setting until you opt in. To support forced schemes, write token values with `light-dark()`, for example `:root { --forge-page: light-dark(#fafafa, #14161d); }`. Alternatively, keep your light tokens on `:root` and apply the same dark tokens in both of these cases:

```css
@media (prefers-color-scheme: dark) {
  :root:not([data-forge-scheme="light"]) {
    --forge-page: #14161d;
  }
}
:root[data-forge-scheme="dark"] {
  --forge-page: #14161d;
}
```

Use the same conditions for other styles that depend on the device colour scheme. Let Forge set `color-scheme` on the root, then add `"schemeChoice": true` to the `BRAND` JSON object to enable the menu control.

### CSS classes

These classes and the custom properties above are the supported theme contract. Built-in selectors have low specificity so themes can use plain rules. The rest of the HTML and the built-in layout are not extension APIs; dress the pages without changing their content, order or behaviour.

| Class                                                                                             | Purpose                                                                                                    |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `.forge-shell`, `.forge-tray`, `.forge-content`                                                   | Signed-in manage grid, navigation/brand tray, and main content                                             |
| `.forge-tray__sections`, `.forge-bar`                                                             | Desktop section navigation and account controls; top bar on narrow screens                                 |
| `.forge-drawer`, `.forge-menu`, `.forge-drawer__panel`                                            | Native narrow-screen disclosure, summary control and panel; use `[open]` on `.forge-drawer` for its state  |
| `.forge-brand`, `.forge-brand__logo`, `.forge-brand__icon`                                        | Instance mark/label group, height-sized logo, and Manage tray favicon icon (hidden by default)             |
| `.forge-nav`, `.forge-nav__link`                                                                  | Section navigation and links; use `[aria-current="page"]` for the active section                           |
| `.forge-nav__group`, `.forge-nav__group-label`                                                    | Role-gated section group (Content, Administration) and its visible label                                   |
| `.forge-nav__icon`, `.forge-nav__pending`                                                         | Decorative section icon and the Members dot shown to admins while access requests wait                     |
| `.forge-search`, `.forge-search__icon`, `.forge-search__input`, `.forge-search__key`              | Tray catalogue search form, decorative icon, field and shortcut hint (`[hidden]` without JavaScript)       |
| `.forge-account`, `.forge-account__trigger`                                                       | Account wrapper and popover button at the foot of the tray or drawer                                       |
| `.forge-account__identity`, `.forge-account__name`, `.forge-account__role`                        | Identity stack with name and role                                                                          |
| `.forge-account__chevron`                                                                         | Decorative chevrons on the account button                                                                  |
| `.forge-account-menu`, `.forge-account-menu__header`, `.forge-account-menu__email`                | Native account popover, identity header and optional email                                                 |
| `.forge-account-menu__item`, `.forge-account-menu__group`, `.forge-account-menu__separator`       | Action row, labelled choice group (selected via `[aria-pressed="true"]`), and divider                      |
| `.forge-language-switch`, `.forge-language-switch__button`                                        | Same-origin language preference form and button (uses `lang` for the alternate language)                   |
| `.forge-filters`, `.forge-filters__link`, `.forge-filters__count`                                 | Catalogue visibility filters, links (active via `[aria-current="page"]`) and catalogue-wide counts         |
| `.forge-badge`, `.forge-badge--current`                                                           | Text badge and current-version variant                                                                     |
| `.forge-badge--private`, `.forge-badge--shared`, `.forge-badge--public`                           | Private, shared and public access variants                                                                 |
| `.forge-badge--ok`, `.forge-badge--warn`, `.forge-badge--muted`                                   | Positive, caution and subdued badges; keep the visible label alongside the dot                             |
| `.forge-avatar`                                                                                   | Decorative initials next to a visible name                                                                 |
| `.forge-catalogue-meta`, `.forge-catalogue-link`                                                  | Grid and folded list metadata, and the artefact title/thumbnail link in list view                          |
| `.forge-catalogue-slug`                                                                           | Visible artefact identifier on grid cards                                                                  |
| `.forge-title`                                                                                    | Page heading                                                                                               |
| `.forge-page-head`, `.forge-lead`, `.forge-page-actions`                                          | Optional page header, short description and primary actions that wrap below the title on narrow screens    |
| `.forge-page-link`                                                                                | Pagination link below a list                                                                               |
| `[data-catalogue-feed]`, `[data-catalogue-results]`                                               | Manage catalogue view and append target; the results report `[aria-busy="true"]` while loading             |
| `.forge-panel`, `.forge-panel__header`, `.forge-panel__body`                                      | Single-panel layout, shared brand header, and body                                                         |
| `.forge-panel--sign-in`, `.forge-panel--invite`, `.forge-panel--consent`, `.forge-panel--handoff` | Manage sign-in, invitation, consent, and read-session relay panels                                         |
| `.forge-panel--landing`, `.forge-panel--pending`, `.forge-panel--error`                           | Read landing, approval pending and error panels (the last two are shared across both hosts)                |
| `.forge-panel__note`, `.forge-card-status`                                                        | Muted footnote below the access card and visible HTTP status inside the card                               |
| `.forge-card-actions`, `.forge-card-actions--pair`                                                | Full-width stacked actions; the paired form uses two columns where space permits                           |
| `.forge-facts`, `.forge-card-account`                                                             | Consent facts and signed-in account chip on the approval card                                              |
| `.forge-public-intro`, `.forge-public-footer`                                                     | Public home title and lead, and the footer with instance name and sign-in link                             |
| `.forge-panel--gallery`                                                                           | Public catalogue wrapper; brand header, main panel body and footer are sibling landmarks                   |
| `.forge-public-search`, `.forge-public-count`                                                     | Public search form and localized result count                                                              |
| `.forge-gallery`, `.forge-gallery--list`, `.forge-gallery__item`                                  | Artefact gallery, the public catalogue's one-column list variant, and each entry's bordered frame          |
| `.forge-gallery__preview`, `.forge-gallery__caption`, `.forge-gallery__detail`                    | Cover image, title and metadata block inside the card link, and optional details below the link            |
| `.forge-gallery__card`, `.forge-gallery__title`, `.forge-gallery__meta`                           | Whole-card link with focus ring, title underlined only on hover or keyboard focus, and muted metadata      |
| `.forge-views`                                                                                    | Grid and list switch on both catalogues; use `[aria-current="page"]` for the current view                  |
| `.forge-tags`, `.forge-tag`, `.forge-tag-filter`                                                  | Tag chip group, individual chip, and exact-tag filter control on the public and Manage catalogues          |
| `.forge-breadcrumb`                                                                               | Artefact detail breadcrumb                                                                                 |
| `.forge-detail`, `.forge-detail__main`, `.forge-detail__aside`                                    | Detail grid, files and versions column, and role-gated settings column                                     |
| `.forge-detail__meta`, `.forge-detail__actions`, `.forge-detail__preview`                         | Detail metadata, action groups, and catalogue cover                                                        |
| `.forge-badge--entry`                                                                             | Marks the entry page in the file table                                                                     |
| `.forge-versions`, `.forge-version`                                                               | Ordered timeline and individual version entries                                                            |
| `.forge-panel-card`, `.forge-share-links`                                                         | Detail settings card and active share link list                                                            |
| `.forge-access`, `.forge-access__options`                                                         | Access form and confirmation wrapper, and radio options                                                    |
| `.forge-table-scroll`, `.forge-table`                                                             | Horizontal scroll container and dense data table                                                           |
| `.forge-col--secondary`                                                                           | Marks both the heading and its data cells as secondary metadata; hidden by default at widths up to `45rem` |
| `.forge-col--folded`, `.forge-fold`                                                               | Paired original column (heading and cells) and folded copies inside the primary cell                       |
| `.forge-member-email`                                                                             | Member email's additional styling hook; the copy also uses `.forge-fold`                                   |
| `.forge-member-email-cell`                                                                        | Email cell in the Members tables, which may need to wrap long addresses                                    |
| `.forge-member-section`, `.forge-member-identity`, `.forge-member-legend`                         | Members section, avatar and name group, and role legend                                                    |
| `.forge-action`, `.forge-button`                                                                  | Form actions and styled action controls                                                                    |
| `.forge-row-actions`                                                                              | Wraps and end-aligns related row controls with a consistent gap                                            |
| `.forge-admin-split`, `.forge-admin-panel`, `.forge-admin-panel--first`                           | Responsive list/detail grid and side panel; `--first` places the form above the list on narrow screens     |
| `.forge-bot-controls`                                                                             | Separate robot settings section below the credential controls                                              |
| `.forge-admin-meta`, `.forge-credentials`, `.forge-redirect-route`                                | Secondary metadata, robot credential list and redirect prefix pair                                         |
| `.forge-sr-only`                                                                                  | Text available to assistive technology but not displayed visually                                          |
| `.forge-button--primary`, `.forge-button--danger`                                                 | Primary and destructive control variants                                                                   |
| `.forge-button--danger-solid`                                                                     | Filled button for the final destructive confirmation                                                       |
| `.forge-sheet`                                                                                    | Native form or confirmation popover (inline panel in older browsers)                                       |
| `.forge-sheet__title`, `.forge-sheet__body`                                                       | Heading naming the action and optional explanation                                                         |
| `.forge-sheet__fields`, `.forge-sheet__actions`                                                   | Editable fields in a sheet and form grouping the fields and buttons                                        |
| `.forge-copy`                                                                                     | Copyable value and its progressively enhanced copy button                                                  |
| `.forge-copy--block`                                                                              | Copy group for a preformatted command or configuration snippet                                             |
| `.forge-notice`, `.forge-secret`, `.forge-empty`                                                  | Notice or flash, one-use secret and copy action group, and empty-state text                                |
| `.forge-notice--info`, `.forge-notice--success`, `.forge-notice--warn`, `.forge-notice--error`    | Notice tones with a localized accessible prefix; existing flash notices do not use these modifiers         |
| `.forge-connect-endpoint`, `.forge-connect-client`, `.forge-steps`                                | Shared MCP endpoint block, native client accordions, and ordered instructions                              |
| `.forge-link-list`                                                                                | Sign-in provider links or public artefact list                                                             |

Form and confirmation sheets use the native `popover` attribute without JavaScript (Chrome 114+, Safari 17+, Firefox 125+). Older browsers show the heading, editable fields or explanation, and submit button inline, and hide the opener and cancel controls that cannot work there. Themes must not set `display` on `.forge-sheet` outside `:popover-open`, or closed sheets may become visible. `.forge-button--danger-solid` fills with `--forge-danger` and uses `--forge-surface` for its label, the reverse of the outlined danger button.

The Manage account menu also uses native popover and shows its contents inline without popover support. Themes must not set `display` on `.forge-account-menu` outside `:popover-open`, or the closed menu may become visible.

The tray search submits a plain GET to the `/artefacts` search. Its shortcut hint appears only once the page script has run and is hidden on devices without hover, so themes must not override `display` on `.forge-search__key[hidden]`.

The sign-in panel promotes the first configured identity provider and gives the other providers secondary buttons. Consent uses a paired form with Deny first and Allow second; the buttons stack on narrow screens.

On narrow screens, opening the native drawer pushes the page down. Keep row identifiers and actions visible when hiding secondary table metadata. Dense table buttons use the compact height when the primary pointer is fine, `@media (pointer: fine)`. Gate a theme's own density on the primary pointer the same way: some desktop browsers also report a touch screen the machine lacks, so adding `not (any-pointer: coarse)` keeps touch sizes on those desktops. Phones and tablets have a coarse primary pointer and keep full-size targets.

Personal tokens fold last use and revocation, Members folds email, provider, role, status and dates where present, and deleted artefacts fold slug, deletion time and state. At widths up to `45rem`, the built-in stylesheet displays `.forge-fold` and hides `.forge-col--folded` with `display: none`. On wider screens and without CSS, the columns are visible and the folded copies stay `hidden`. Preserve this swap when styling folds so each value is visible and exposed to assistive technology only once.

The Access form uses `:has()` and native popovers to swap Save for a confirmation opener when Private is selected and active links exist. Preserve access to that confirmation when customizing the controls; the server also refuses an unconfirmed or stale number of revocations.

## Upgrades, maintenance and backups

- **Upgrade:** read the [changelog](../CHANGELOG.md), back up, check that your private config includes the new vars or secrets, run `bun install --frozen-lockfile`, then `bun run deploy -- --config "$FORGE_CONFIG"`. Do not reapply numbered migrations manually; Wrangler records them. Do not run purge during a mixed-version rollout or roll back to an unfenced Worker. Disable the cron trigger before a rollout from an unfenced version and re-enable it only after the rollout is complete.
- **Older releases:** Gate 0 users reauthorize their MCP clients; anyone previously removed must sign in again after reinstatement, and previously removed bots need new tokens. During the `0004_invites.sql` rollout window, an old Worker may answer 409 to a successful removal; reload the member list before retrying. Before applying the share-link upgrade (`0007_share_links.sql`), set `FORGE_SEAL_KEY` and retain its backup. Add the R2 lifecycle rule when upgrading to uploads.
- **Admin UI and cron:** `0009_ui_flashes.sql` adds one-use notices and catalogue indexes; `0010_maintenance.sql` adds expiry indexes and maintenance progress. The deploy script applies both before activating the Worker. Flashes expire after two minutes; changing `FORGE_COOKIE_KEY` also makes pending sealed flashes unreadable.
- **Generated covers:** deploy migration `0012_generated_covers.sql` before enabling `COVER_BROWSER`. Check Workers Logs for `Forge cover` on failed attempts. To pause all rendering, remove the `COVER_BROWSER` binding and redeploy; removing just the cover trigger pauses retries and backfill. Already generated covers still work. Before rolling back to an engine without cover support, remove the cover trigger and wait for the change to propagate: those Workers run daily maintenance on any trigger.
- **Artefact tags:** `0013_artefact_tags.sql` adds a table and index. Apply the migration before activating the Worker; the previous Worker preserves tag rows on publish and simply does not display or edit them. No new bindings or configuration.
- **Short links:** apply additive migration `0014_short_links.sql` before deploying the new Worker (`bun run deploy` applies it first). The previous Worker does not query the new tables. With `SHORT_ORIGIN` unset, routes, tools and pages are unchanged.
- **Share-link visits:** apply `0015_share_link_visits.sql` before activating the Worker (`bun run deploy` applies it first). The migration only adds columns and a table, so the previous Worker keeps working during rollout. No new bindings or configuration. Once visits are recorded, keep purge off whenever an older Worker can run: disable the cron trigger and do not start or resume a purge during the rollout or after a rollback. An older Worker deletes share links directly, and the cascade would then remove all of a link's visits in one step.
- **Maintenance:** `0 3 * * *` means daily at 03:00 UTC. Check Workers Logs for `Forge maintenance` or recent Cron Events; a failed run reports task names only, and later runs retry unfinished work. Expiry removes metadata, not R2 blobs. Soft-deleted artefacts become eligible for purge after 30 days; completion depends on the backlog and artefact size. Scheduled maintenance also resumes registered admin purges. Do not rely on soft-deleted items as backups. See [architecture](architecture.md#maintenance) for the per-run rate.
- **Backup:** record a [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) bookmark and periodically export the database (e.g. `bunx wrangler d1 export forge --remote --output "$HOME/forge-backup.sql"`; use your database name). Keep an encrypted copy of the private configuration and secrets, and independently copy the private R2 `blobs/` prefix to backup storage through the [R2 S3 API](https://developers.cloudflare.com/r2/api/s3/api/). Protect exports like production data. KV holds OAuth state; plan to start with empty KV and reauthorize clients for a restore rather than recovering inconsistent grants. Do not assume a D1 snapshot restores R2 or KV.
  To get a consistent recovery point when possible, pause publishing and purge while taking the database and blob copies.
- **Restore drill:** on an isolated Worker, restore D1 and the matching R2 objects, bind a fresh KV namespace, set the original seal key, register the drill callbacks and use different hostnames. Follow the [return-to-service procedure](#return-to-service) before testing sign-in or serving restored files. For the readable-database path, use a separate, consistent reference copy that receives no writes. Without one, exercise the lost-database path. Do not pause writes to production or change its hostnames for a drill.

### Return to service

The identity provider authenticates the person; the restored D1 database supplies their Forge status and role until you reconcile it. A provider can still authenticate someone you have removed from Forge.

1. **Restrict access before routing traffic.** Keep cron disabled and production hostnames off the restored Worker. Either leave it without public routes while you work in D1, or put the drill hostnames behind Cloudflare Access before attaching them. Allow only the named recovery operators on the entire Manage hostname, including sign-in and callbacks, with no bypass. Keep the read and optional short hostnames unrouted or operator-only too. Leave `workers_dev` and preview URLs disabled. Before any Forge sign-in, verify the restriction covers every route to the restored Worker. Keep it in place through step 5.

2. **Reset temporary state in restored D1.** Before querying or changing either database, run `bunx wrangler d1 info <database> --config <config>` with the same account, config and environment as the SQL commands and check the database ID. For each statement, substitute the `<…>` placeholders with the intended SQL values (double any apostrophe inside a quoted string). Save the statement to a private SQL file outside the checkout. Set `DATABASE` to the verified database name, `FORGE_CONFIG` to its private Wrangler config, and `SQL_FILE` to the statement file. Pass its contents as a single argument:

   ```sh
   bunx wrangler d1 execute "$DATABASE" --remote --config "$FORGE_CONFIG" --command "$(cat "$SQL_FILE")"
   ```

   ```sql
   UPDATE sessions SET revoked_at = unixepoch('subsec') * 1000 WHERE revoked_at IS NULL;
   DELETE FROM oauth_consents;
   DELETE FROM handoffs;
   DELETE FROM ui_flashes;
   DELETE FROM login_flows;
   DELETE FROM invite_contexts;
   DELETE FROM invites WHERE used_at IS NULL;
   DELETE FROM uploads;
   ```

   Deleting `login_flows` also clears `login_flow_metadata`. Members will sign in again and reauthorize OAuth clients against the fresh KV namespace. Restart unfinished uploads and reissue only the invites still needed.

3. **Reconcile membership in D1 before the first human sign-in.** List members and their identity mappings:

   ```sql
   SELECT m.id, m.kind, m.name, m.email, m.status, m.role, m.created_at, m.removed_at,
          i.provider, i.subject, i.email AS identity_email, i.email_verified, i.last_login_at
   FROM members m LEFT JOIN identities i ON i.member_id = m.id;
   ```

   - **Replaced database readable:** for a real cutover, stop writes to the replaced database first so its state is final. In a drill, use the isolated reference copy instead. Compare rows, not audit timestamps, which do not follow commit order exactly. Match humans by provider and subject, never by email, and robots by member ID. Apply the reference status and role using the **restored** member ID; mark restored members absent from the reference as `removed`. For a member present only in the reference, copy the member row and, for humans, its identity row. Copy `removed` members too, so their identities stay removed. Do not copy credentials.
   - **Replaced database lost or only an export survives:** an export may miss later changes. Remove `autoJoinRole` from all recovery providers so new sign-ins wait for approval. Mark humans and robots whose membership is not confirmed as `removed`, and reduce confirmed members with an unconfirmed role to `viewer`. Alternatively, keep the restored instance closed while you obtain confirmation. Do not open it on the basis of the export alone.

   In either case, establish at least one confirmed active human admin who is a designated recovery operator **before** removing, demoting or setting any active admin to `pending`. Verify that operator's provider and subject. If the confirmed operator is missing, copy their current member and identity rows from the replaced database, or, if it is lost, add the rows only with an independently verified provider and subject. Do not rely on bootstrap or ask someone to sign in to create the rows. If you cannot establish a confirmed admin this way, stop and keep access closed.

   Update existing members one at a time by ID. Use `active`, `pending` or `removed` for status and `viewer`, `publisher` or `admin` for role; never make a robot an admin. For each change, check that the returned row matches the approved state. The SQL guard leaves the last active human admin unchanged if the requested change would take away their active admin status.

   ```sql
   UPDATE members
   SET status = '<status>', role = '<role>',
       removed_at = CASE WHEN '<status>' = 'removed' AND status <> 'removed'
         THEN unixepoch('subsec') * 1000 ELSE removed_at END
   WHERE id = '<member ID>'
     AND NOT (kind = 'human' AND status = 'active' AND role = 'admin'
       AND ('<status>' <> 'active' OR '<role>' <> 'admin')
       AND NOT EXISTS (SELECT 1 FROM members AS other
         WHERE other.id <> '<member ID>'
           AND other.kind = 'human' AND other.status = 'active' AND other.role = 'admin'))
   RETURNING id, status, role;
   ```

   For missing rows, use the confirmed values. Supply `NULL` for absent email or removal timestamps, and insert an identity only for a human, with the same member ID. For an operator added without a source row, use the recovery time in Unix milliseconds for `created_at` and `0` for `last_login_at` until the first sign-in. Set `email_verified` to `1` only for an email verified by the provider, otherwise `0`. Check the rows before continuing; stop on a conflicting ID or identity.

   ```sql
   INSERT INTO members (id, kind, name, email, role, status, created_at, removed_at)
   VALUES ('<member ID>', '<kind>', '<name>', <email or NULL>, '<role>', '<status>', <created_at>, <removed_at or NULL>);
   INSERT INTO identities (provider, subject, member_id, email, email_verified, last_login_at)
   VALUES ('<provider>', '<subject>', '<member ID>', <email or NULL>, <email_verified>, <last_login_at>);
   ```

4. **Reconcile links, tokens and artefacts while access is restricted.** Finish the SQL work before signing in. If the Worker was unrouted, attach the drill hostnames only under the restriction in step 1. Then a confirmed recovery admin can sign in to finish the Manage steps.
   - **Replaced database readable:** compare `SELECT id FROM share_links WHERE revoked_at IS NULL` in both databases, and do the same for `api_tokens`. Revoke IDs active only in the restored database with `UPDATE share_links SET revoked_at = unixepoch('subsec') * 1000 WHERE id IN ('<restored-only ID>')`, substituting `api_tokens` for tokens. Compare `SELECT id, slug, visibility, deleted_at FROM artefacts`; make artefacts private where needed with `UPDATE artefacts SET visibility = 'private' WHERE id = '<artefact ID>' AND visibility = 'public'`. This leaves share links as reconciled. In Manage, delete, or delete and purge, artefacts deleted or missing in the replaced database. Compare `SELECT code, target_url, share_link_id FROM short_links` and retarget or delete those that differ. Do not recreate share links to match; issue new ones only where still needed. Use the replaced database's `audit_log` to investigate differences.
   - **Replaced database lost:** revoke every share link and API token with `UPDATE share_links SET revoked_at = unixepoch('subsec') * 1000 WHERE revoked_at IS NULL`, substituting `api_tokens` for tokens. Make all artefacts private with `UPDATE artefacts SET visibility = 'private' WHERE visibility = 'public'`, and in Manage delete every short link nobody confirms. Make public again, and issue links and tokens for, only what is confirmed.

   A new seal key or an empty KV namespace does not revoke share links or API tokens: Forge checks both against D1.

5. **Verify before opening access.** Verify that a confirmed admin can sign in and that representative private, public and shared files have the intended access. For a drill, leave the restriction in place. For a return to service, switch production hostnames only after reconciliation and verification, then restore the normal access policy and re-enable cron.
