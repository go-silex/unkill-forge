# Self-hosting Forge

## 1. Choose hostnames

Use a Cloudflare account with an active DNS zone on which you can attach Worker Custom Domains. For example, use `forge.example.com` to serve artefacts and `manage.forge.example.com` for sign-in, administration and MCP. Pick unused names: conflicting DNS records may block Custom Domains. Do not put artefacts and management on one origin. Keep both hostnames on one site, under the same registrable domain as in this example: the reading room frames the read host inside Manage and needs its session cookie, so Forge refuses read and manage origins on different sites.

Deploy with `bun run deploy`: it checks the site's registrable domain (including private public-suffix rules) and embeds the validated pair in the Worker. Do not change `READ_ORIGIN` or `MANAGE_ORIGIN` from the dashboard alone: redeploy with the new pair. Using different ports on the same hostname does not isolate the cookies.

Install Bun 1.4+, Node.js 24+ (Wrangler runs on Node.js), Git and OpenSSL. In **R2 Object Storage**, complete the R2 subscription checkout if prompted; the free usage allowance still applies. Workers Free is enough for light use; consider Paid for large publishes or maintenance workloads. Keep the Worker, D1, KV and R2 in the same account and keep the R2 bucket private (no `r2.dev`, bucket website or public custom domain).

## 2. Provision and configure

**Deploy button:** [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/unkillablecompanies/unkill-forge) is an alternative to manual provisioning. It uses [Workers Builds](https://developers.cloudflare.com/workers/platform/deploy-buttons/) to create a repository and provision the template's D1, R2 and KV bindings. Keep `bun run deploy` as the build's deploy command so it applies migrations before deploying the unrouted Worker.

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

Set `name` to your Worker name. Set the binding IDs/names and `FORGE_NAME`, `READ_ORIGIN`, `MANAGE_ORIGIN` and `ADMIN_EMAILS` in the private copy. Origins must be distinct canonical HTTPS origins, with no trailing slash. `ADMIN_EMAILS` is a comma-separated list of verified identity-provider email addresses; use one address you control for legacy bootstrap, or set it to `""` for the named OIDC admin route below. Leave `routes` empty until step 4. Keep `main` and `migrations_dir` relative to the checkout, not the private file. The deploy script targets the root section, or the environment named by `CLOUDFLARE_ENV` in its own process environment, and passes that target to every Wrangler command with `--env`; a `CLOUDFLARE_ENV` set only in a `.env` file is ignored. Before any remote change, it checks that section's `vars` with the Worker's rules and refuses the Wrangler keys the Worker scope check refuses; it names each problem without printing its value. Secrets are not needed for this check. It then temporarily copies the file to the checkout, applies pending D1 migrations by binding name, and deploys only after Wrangler confirms none remain.

To enable short links, set `SHORT_ORIGIN` to a distinct canonical HTTPS origin such as `https://short.forge.example.com` (no trailing slash). Omit it or set it to an empty string to leave short links disabled.

The reading room follows decks that mark their current slide with `aria-current` or the class `active`. If your decks use another class, list it in `SLIDE_CURRENT_CLASSES` (comma-separated, up to 10 class names).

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
    "internal": { "domains": ["example.com"] },
    "autoJoin": true,
    "accessRequests": false
  },
  {
    "id": "team",
    "type": "oidc",
    "label": "Team SSO",
    "clientId": "your-oidc-client-id",
    "issuer": "https://id.example.com",
    "requireClaims": { "active_member": true },
    "internal": { "claim": "team_member" }
  }
]
```

Google web clients use `client_secret_post`; the OIDC default is `client_secret_basic`. Match your provider's registered method. These optional rules apply to OIDC providers:

| Option           | Effect                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requireClaims`  | Require exact values in **both** the ID token and UserInfo. A mismatch refuses sign-in, even with an invitation.                                                                                                                                                                                                                   |
| `bootstrapAdmin` | Defaults to `false`. For a closed OIDC provider, admit its exactly nominated new identity as an internal admin, independently of the legacy email bootstrap. See below.                                                                                                                                                            |
| `hostedDomains`  | For Google, accept only the listed values of the authenticated Workspace `hd` claim. This is a sign-in restriction, not an affiliation rule: other domains and personal Google accounts cannot sign in even with an invitation. Omit it if you want to allow those accounts to sign in.                                            |
| `internal`       | `{"domains": ["example.com"]}` declares members internal when Google's `hd` or, for other OIDC providers, the verified email domain matches. A non-match declares no affiliation, not External. `{"claim": "team_member"}` uses a UserInfo boolean: `true` means Internal, `false` External, and a missing claim declares neither. |
| `autoJoin`       | Defaults to `false`. After bootstrap and invitations, `true` admits people the `internal` rule places, with the declared affiliation. With no `internal` rule, `true` admits every eligible identity as an internal member who can publish.                                                                                        |
| `accessRequests` | Defaults to `true`. If no admission rule applies, `false` refuses sign-in without opening a new request. An existing pending request stays available to administrators, but the person cannot sign in while still pending.                                                                                                         |

In the Google example, people in `example.com` are automatically admitted as internal members; other people need an invitation. Adding `hostedDomains` would instead refuse sign-in outside the listed Workspace domains. In the Team SSO example, automatic admission is off, but the provider declaration still applies to an invited or already admitted member. If `directorySync` is enabled, active members retain their stored affiliation on sign-in and revalidation; new or pending members still use the provider declaration. An external declaration still refuses an admin and revokes their credentials.

**Upgrading from `groupsClaim`:** Remove this option from `AUTH_PROVIDERS`; Forge no longer accepts it. Migration 0027 preserves existing provider-owned groups, memberships and grants, but sign-in no longer reconciles memberships. Review the saved audience before serving traffic; remove affected artefact grants if you cannot confirm the audience. See [directory sync](#directory-sync) before linking an existing group.

For a single Google button backed by exact address and Workspace domain pairs, see [Google Workspace administrators](#google-workspace-administrators).

### Directory sync

For a trusted OIDC source, set `"directorySync": true` on its entry in the `AUTH_PROVIDERS` JSON string. It defaults to `false`; it is unavailable on GitHub, `bootstrapAdmin` and `workspaceAdmins` providers. Keep the provider ID stable and at most 64 characters: it identifies the source and subject namespace. The source sends updates to `/api/directory/<provider-id>/` on the manage origin, independently of sign-in. See [security](security.md#directory-sync) for its authority and failure boundaries.

Provision a separate high-entropy Worker secret for each source using the interactive secret prompt. For provider `team`, the name is `DIRECTORY_TEAM_TOKEN`; uppercase the ID and replace non-alphanumerics with underscores. Set `FORGE_WORKER` to the configured Worker name. Generate a random bearer value, save it securely and paste it at the prompt, not in command arguments or configuration:

```sh
bunx wrangler secret put DIRECTORY_TEAM_TOKEN --name "$FORGE_WORKER"
```

The current token and optional `DIRECTORY_TEAM_TOKEN_PREVIOUS` must each be at least 32 ASCII characters and use bearer-token characters: letters, digits, `.`, `_`, `~`, `+`, `/`, `-`, followed optionally by `=` padding. Never share either value across sources. To rotate, put the old value in `_PREVIOUS`, set a new current value, update the source, then remove `_PREVIOUS` after all callers use the new token. Both values authorize the source while configured; protect and revoke the old value accordingly.

Optionally restrict who may open external access ([ADR-0003](adr/0003-restricted-external-sharing.md)) with `EXTERNAL_SHARING`, a JSON-encoded string. It is off when omitted. `{"restricted":true,"group":"<group ID>"}` lets only the active internal members of that internal group make an artefact public, grant an external group, create a share link or point a short link at one; editing exposed content and keeping or reducing existing access need nothing more. Without `group`, or with a missing or archived group, nobody can open external access. Owners and admins get no bypass. It is a standalone setting: [delegated mode](authority-contract/README.md#configuration) refuses it.

Admins see the current state on the **Groups** page: restriction off, no usable group, or how many people hold the capability. They add and remove those people in the designated group itself, like in any other group; a synced group stays managed by its provider. Each change is in the audit log and applies from the person's next action, in an open browser session or MCP connection too. It closes no external access that is already open and changes no link or ownership. If artefacts also grant this group access, its members gain or lose that access too, and deleting the group ends it, as for any group; a group used only for this capability avoids that. The setting itself changes only through deployment.

Two consequences to plan for: a new revision reaches everyone who can already read the artefact, share-link holders included, and a Manager can copy and forward an active share link without the capability.

Optionally set `REQUIRE_INTERNAL_ACCESS` to `"true"` to keep every document open to your internal members. Forge then refuses to publish or change a document with internal access `none`, in Manage and through MCP. Documents can still be public or have share links. Turning it on opens nothing: documents that are already restricted stay so until someone changes them, and admins find them under **Administration**, **Restricted documents**. It is off when omitted, and a standalone setting: [delegated mode](authority-contract/README.md#configuration) refuses it.

Optionally set `GROUP_KINDS` to a JSON-encoded string such as `[{"id":"team","label":{"en":"Team","fr":"Équipe"}}]`. It configures up to 20 unique kind IDs and their English and French labels. IDs are lowercase letters, digits and internal hyphens, at most 32 characters. `ALLOW_MANUAL_GROUPS` is `"true"` by default; set it to `"false"` to disable manual group creation.

Directory-managed groups are keyed by source, external type and external ID. Linking an existing manual group clears its members and managers and revokes unused group invitations; unlinking clears its members. Existing artefact grants remain, so reconcile the intended audience before and after either operation. Archiving removes memberships; reactivation does not restore them. A directory replacement must supply the complete desired membership set, and rejects invalid, inactive, archived or affiliation-mismatched entries without applying a partial set.

### Named OIDC administrators

For explicitly nominated admins, set `ADMIN_EMAILS` to `""` and add a separate closed OIDC entry for each person. The following entries share one issuer and client registration but have distinct provider IDs and synthetic claim values; encode the array as the `AUTH_PROVIDERS` JSON string:

```json
[
  {
    "id": "admin-alex",
    "type": "oidc",
    "label": "Admin Alex",
    "issuer": "https://id.example.com",
    "clientId": "forge-client",
    "bootstrapAdmin": true,
    "requireClaims": { "sub": "subject-alex", "email": "alex@example.com", "email_verified": true },
    "autoJoin": false,
    "accessRequests": false
  },
  {
    "id": "admin-blair",
    "type": "oidc",
    "label": "Admin Blair",
    "issuer": "https://id.example.com",
    "clientId": "forge-client",
    "bootstrapAdmin": true,
    "requireClaims": { "sub": "subject-blair", "email": "blair@example.com", "email_verified": true },
    "autoJoin": false,
    "accessRequests": false
  }
]
```

Register both callback URLs for the shared client, and configure both `AUTH_ADMIN_ALEX_CLIENT_SECRET` and `AUTH_ADMIN_BLAIR_CLIENT_SECRET` as Worker secrets using the interactive procedure below. Each binding needs the client secret for that registration; never put its value in the configuration or command arguments.

If the shared client supports back-channel logout, register one of the enabled entries' logout URLs (`/login/<id>/backchannel-logout` on Manage). Forge applies a verified logout to the enabled named entries for that issuer and client, including open sign-in flows that the logout revokes.

For each nomination, obtain the stable `sub` for this exact issuer and client registration from trusted provider records, and verify that it belongs to the intended person. Email alone is not an identity: Forge checks every required claim exactly in both the signed ID token and its bound UserInfo response, including the valid email and literal boolean `email_verified: true`. Configure the provider to return those claims in both. The same issuer/client/subject cannot be nominated twice.

Provider IDs are part of Forge's identity key and determine callback URLs and secret binding names. Keep them stable; changing one creates a different identity, not a rename or a link. Plan any existing account move using the [provider cutover procedure](#move-a-member-to-another-sign-in-provider), rather than expecting this option to promote it. The route admits only a genuinely new `(provider, subject)`: existing or pending members retain their stored status and role, while removed, retired, or revocation-fenced identities are not re-admitted. A provider declaration of External cannot create an admin. This named route bypasses invitations and can admit its nominated identities even when another admin exists; it records a distinct `member.bootstrap.oidc` audit event per admission. Removing or demoting the last active admin remains forbidden.

Leaving `bootstrapAdmin` off preserves the legacy `ADMIN_EMAILS` bootstrap and its once-per-instance behavior. The named route is opt-in and requires both `autoJoin: false` and `accessRequests: false` on each nominated provider, as well as an empty instance `ADMIN_EMAILS`; it cannot be combined with legacy bootstrap.

Use only providers and claims you trust to define publishing rights. All internal members can publish HTML on the shared read origin, where scripts act with the reader's access. See [browser origins and bearer links](security.md#browser-origins-and-bearer-links) and the [sign-in spec](spec.md#10-sign-in-and-accounts).

Manually admitting or promoting a member with an OIDC identity to Admin ends their sessions and revokes their API tokens and OAuth grants. They must sign in again to use the role. If an `internal` rule incorrectly declares an admin external, Forge refuses that sign-in or revalidation and revokes the admin's existing credentials without changing their role. Correct the rule, sign in again, and issue new API tokens or reconnect OAuth clients as needed.

### Google Workspace administrators

Use this mode for a closed instance with one Google sign-in and an explicit list of administrators. Set `ADMIN_EMAILS` to `""` and encode the following sample array as the `AUTH_PROVIDERS` JSON string:

```json
[
  {
    "id": "google",
    "type": "oidc",
    "label": "Google",
    "issuer": "https://accounts.google.com",
    "clientId": "your-google-web-client-id",
    "tokenAuthMethod": "client_secret_post",
    "autoJoin": false,
    "accessRequests": false,
    "workspaceAdmins": [
      { "email": "alex@example.com", "hd": "example.com" },
      { "email": "blair@example.org", "hd": "example.org" }
    ]
  }
]
```

Register exactly `https://<manage-host>/login/google/callback` for this entry and provision `AUTH_GOOGLE_CLIENT_SECRET` as a Worker secret. Keep the provider ID stable. Do not mix this mode with other providers, `bootstrapAdmin`, affiliation rules or group sync. Enter each person's exact primary address and Workspace domain, not an alias or a domain pattern. Forge checks signed Google claims and binds UserInfo to that subject; you do not need to collect subjects. If the claims differ from the nomination, verify the discrepancy before changing the list.

Forge pins each successfully admitted address and domain to one Google subject and Forge member. Changing the list does not transfer a pin, promote an existing member, or immediately revoke issued credentials. For offboarding, remove the nomination and revoke the member's credentials using the normal [member removal](spec.md#10-sign-in-and-accounts) procedure, which still protects the last active admin. When switching an existing installation, close traffic and reconcile existing members and credentials before opening: the admission setting is not a retrofit of existing grants.

Complete new Workspace admissions before any identity cutover on the instance. Cutover forgets previously verified email claims, so Forge refuses to create any new Workspace pin once a cutover has been recorded. Existing pins remain usable only for members whose pinned identity is still current and whose access has not been removed.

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

For legacy bootstrap, set `ADMIN_EMAILS` **before** the intended admin signs in. The address must come from the provider as verified; GitHub uses only the primary verified address. A provider declaration of External disqualifies bootstrap. On Manage, sign in and confirm the admin role and access to Members. A new eligible identity can bootstrap once per instance. An active internal OIDC member preprovisioned for that exact subject can also bootstrap at its first successful sign-in, provided it has no identity cutover, no active admin exists and legacy bootstrap has never occurred. A pending or previously signed-in member is not promoted by changing `ADMIN_EMAILS`. Before anyone has bootstrapped, use another verified address and a new eligible identity; then approve or promote the original account from Members. After legacy bootstrap, an existing admin must grant admin roles unless the separately configured named OIDC route applies.

Once provider sign-in requirements pass, the named OIDC admin route bypasses invitations. For other routes, bootstrap takes precedence, then an eligible one-use invitation, then provider auto-join, then a pending request or refusal. For new or pending members, a provider-declared affiliation overrides an invitation's affiliation. An admin's invitation drops groups of the other affiliation and cannot make someone declared external an admin; a group manager's invitation is not consumed when the declared affiliation differs. An ineligible invitation does not stop the next admission rule from applying. Invite URLs expire after seven days. Forge refuses to remove or demote the last active admin; promote another admin first. Removed members must get new sessions, OAuth grants and API tokens after reinstatement.

By default the read origin shows a sign-in action without a public catalogue. Set `PUBLIC_INDEX=true` to show the public gallery. `ALLOW_INDEXING=true` separately allows search indexing of public canonical URLs. Neither setting enables public access to private artefacts.

Both galleries use a supported raster preview from the current revision. You can supply a root-level `og.jpg`, `og.jpeg`, `og.png`, `og.webp` or `index.og.png` no larger than 1 MiB. A valid supplied preview always wins. To publish and verify the first private artefact, see [Connect and publish with MCP](mcp.md).

WhatsApp and X previews of public HTML pages and active share links use the same cover, even when the public gallery is off. Set `<title>` and `<meta name="description">` near the top of the HTML. Until a cover is available, the card is text only. For a predictable image on the first share, supply a cover when publishing. Messaging services may keep their own copies [even after revocation](security.md#browser-origins-and-bearer-links).

To generate missing covers for HTML artefacts after publication, add a [Browser Run binding](https://developers.cloudflare.com/browser-run/reference/wrangler/#bindings). Keep the separate cover trigger for retries and backfill:

```jsonc
"browser": { "binding": "COVER_BROWSER" },
"triggers": { "crons": ["0 3 * * *", "*/5 * * * *"] }
```

Publication does not wait for capture. The scheduled pass also discovers existing artefacts without a cover and takes at most one capture per run. Removing `COVER_BROWSER` disables both paths without removing existing previews. The HTML revision must have at most 128 files; the capture can read up to 4 MiB per file and 16 MiB for each layout it tries. A deck uses one layout, a page two or three, so a capture reads at most 48 MiB. External resources and audio or video playback are disabled; use a local poster or supply a cover for those decks, larger artefacts or a particular frame.

### Catalogue filters

Select the star next to a document to save it, or select it again to remove it. Choose **Favourites** to search just your saved documents. The selection is private to your account on this instance and follows you across devices. A document disappears from your favourites when you lose access and reappears if you regain it.

Manage filters the catalogue as you select an option or pause typing. Without JavaScript, or if the script cannot run, choose **Apply**. By default you can search, choose an audience and type one exact tag. On a phone, open **Filters** for the secondary controls. The heading keeps your selections visible when folded. **Clear filters** keeps your sort order and view; it does not delete favourites.

To offer menus for your own tag families, set `CATALOGUE_FACETS` in the private configuration's `vars` as a JSON **string**:

```json
{
  "CATALOGUE_FACETS": "[{\"prefix\":\"client-\",\"label\":{\"en\":\"Client\",\"fr\":\"Client\"}},{\"prefix\":\"type-\",\"label\":{\"en\":\"Type\",\"fr\":\"Type\"}}]"
}
```

A document tagged `client-acme` and `type-report` appears under **Client → acme** and **Type → report**. The menus follow the configured order. Choose one value per family. A group menu appears for groups in your Manage directory with direct grants on readable documents. Choosing **review-team** narrows the results to documents granted to that group, even if you can already read them another way. All filters must match.

- Define up to ten prefixes. Each starts with a lowercase ASCII letter or digit and contains 1–31 lowercase ASCII letters, digits or hyphens. One prefix cannot start with another. Provide both labels (1–40 characters each). Only tags with a non-empty suffix supply a choice.
- Choices and counts come from the member's readable catalogue, regardless of the current search. Above 1,000 readable artefacts the menus remain available without counts.
- Add `"folders":true` to one family to open the catalogue on its values as folders, for example one per client. That family leaves the filter menus and its label becomes the heading of the folders: use a plural such as `Clients`. `bun run deploy` refuses a second folder family. The home page then shows a card per folder, with the number of documents and the cover of the latest one, above the recent documents. On the catalogue pages, the sidebar lists the same folders. **Unfiled** holds the documents without a tag of that family. Everything comes from the documents the person can read: a folder classifies, never grants access, and never contains another folder.
- Name folders under **Administration → Folders**. A folder without a name shows the value of its tag. Renaming changes neither the tag nor the documents. Your internal members see every named folder, even empty; an external person only sees a folder when they can read one of its documents. You can also record the client's external group, or its reference in your application; this shares nothing by itself. **Share with the client** in the folder then lets a Manager open chosen documents to that group.
- Omit the setting or use `"[]"` to return to the single field. Tags, grants, existing `?tag=` links and the public gallery are unchanged. [MCP filters](mcp.md) work with or without these menus.

## 5. Cloudflare edge

Apart from the comment posting limit, Forge does not limit request rates itself. Apply these settings in the zone that serves your Forge hostnames. The expressions below use `forge.example.com` (read), `manage.forge.example.com` (manage) and `short.forge.example.com`: substitute your hostnames, and remove the short hostname if you did not set `SHORT_ORIGIN`. Paste each expression with **Edit expression** in the rule editor. Custom rules and rate limiting rules act on your hostnames before the Worker runs, but not on `*.workers.dev` or preview URLs: keep those off.

**Zone baseline.** In **SSL/TLS**, set the encryption mode to **Full (strict)**, turn on **Always Use HTTPS** and set **Minimum TLS Version** to **TLS 1.3**. Leave **0-RTT Connection Resumption** off (the default, under **Speed** → **Settings** → **Protocol Optimization**): early data can be replayed. These settings apply to every hostname in the zone. Without Always Use HTTPS, Forge answers 404 to `http://` requests because they match no configured origin.

**Scanner probes.** Add a custom rule (**Security rules** → **Custom rules**) with the action **Block**:

```txt
(http.host in {"forge.example.com" "manage.forge.example.com" "short.forge.example.com"}
  and (starts_with(http.request.uri.path, "/.env")
    or starts_with(http.request.uri.path, "/.git")
    or starts_with(http.request.uri.path, "/.aws")))
or (http.host in {"forge.example.com" "manage.forge.example.com"}
  and not starts_with(http.request.uri.path, "/a/")
  and not starts_with(http.request.uri.path, "/s/")
  and not starts_with(http.request.uri.path, "/links/")
  and (http.request.uri.path.extension eq "php"
    or starts_with(http.request.uri.path, "/wp-")))
```

The rule needs no regular expression (`matches` requires Business). Artefact files can have any name, and Manage shows each short link at `/links/<code>`, so the second part never matches `/a/`, `/s/` or `/links/`. Short codes can end in `.php` or begin with `wp-` but never begin with `.`, so only the first part applies to the short host. `/.well-known/` stays open: MCP clients discover OAuth there. `curl -s -o /dev/null -w '%{http_code}\n' https://forge.example.com/.env` then prints `403`.

**Rate limiting.** Add rate limiting rules (**Security rules** → **Rate limiting rules**) in this order, as many as your plan allows: one on Free, two on Pro, five on Business. Each counts requests per IP address and uses the action **Block**. Cloudflare keeps the counters per data centre, so these rules slow floods and guessing from one client; they do not cap total traffic. One person never reaches these counts, but many people behind one shared address can, as can a mail scanner opening a link sent to many recipients: raise a count if legitimate requests get 429.

1. **Sign-in, handoff and OAuth** (all plans): 30 requests per 10 seconds, blocked for 10 seconds, the only period and duration on Free.

   ```txt
   (starts_with(http.request.uri.path, "/login/")
     and not ends_with(http.request.uri.path, "/backchannel-logout"))
   or http.request.uri.path in {"/auth/handoff" "/_forge/session" "/token" "/register"}
   ```

   Free rules can test only the path, so this one also counts these paths on the zone's other hostnames, short codes `token` and `register` included; one person following a link never reaches this rate. On Pro and above, wrap it in `http.host in {"forge.example.com" "manage.forge.example.com"} and (…)`. Back-channel logouts are left out: an identity provider can send many at once from one address, and a refused one can leave a session signed in. An MCP client calls `/token` once for its code and about once an hour to refresh. A hosted MCP service refreshes for many people from shared addresses: raise the count if `/token` answers 429.

2. **Short host** (Pro and above, which can test the hostname): 30 requests per 10 seconds, blocked for 10 seconds.

   ```txt
   http.host eq "short.forge.example.com"
   ```

   On Business and above, set the counting expression to `http.host eq "short.forge.example.com" and http.response.code in {404 410}`. Only unknown and expired codes then count, so you can block for 10 minutes without slowing popular links.

3. **Share links** (Business and above, which allow a counting expression): 100 requests per minute, blocked for 10 minutes.

   ```txt
   http.host eq "forge.example.com" and starts_with(http.request.uri.path, "/s/")
   ```

   Set the counting expression to the same expression followed by `and http.response.code eq 404`. Readers load every file of a shared artefact through `/s/`, so do not count successful requests. Forge answers 404 to an unknown slug, a wrong key and a missing file alike: raise the count if a shared artefact references many missing files.

**Manage host clients.** MCP clients (`/mcp`, `/token`, `/register`, `/.well-known/oauth-*`) and your identity provider's back-channel logout (`/login/<id>/backchannel-logout`) are not browsers: they cannot pass a challenge.

- Browser Integrity Check is on by default and challenges requests without a User-Agent or with an unusual one. Add a Configuration Rule matching `http.host eq "manage.forge.example.com"` that turns it off (Rulesets API: `{"bic": false}` in the zone's `http_config_settings` entrypoint). Do not add rules that challenge empty or unusual User-Agents on the manage host, and do not challenge it any other way (Managed Challenge rules, I'm Under Attack mode).
- Bot Fight Mode covers the whole zone and cannot be skipped: keep it off in a zone that serves the manage host. On Pro and above, a custom rule with the action **Skip** can exempt the manage hostname from Super Bot Fight Mode.

**Check with every rule on.** Read an artefact, a share link and a short link. Connect an MCP client as in [Connect and publish with MCP](mcp.md) and call a tool. In **Security** → **Analytics** → **Events**, no block, challenge or rate limiting action may appear on the manage host's `/mcp`, `/token`, `/register` or `/.well-known/` paths; Skip events from a Super Bot Fight Mode exemption are expected. A refresh uses the same `/token` endpoint as the first exchange.

### Maintenance barrier

To hold traffic while an upgrade applies migrations, create this custom rule once with the action **Block**, and keep it disabled until you need it:

```txt
http.host in {"forge.example.com" "manage.forge.example.com" "short.forge.example.com"}
```

To test the upgraded instance before reopening it, append `and not ip.src in {203.0.113.10 2001:db8::10}` with your own public IPv4 and IPv6 addresses.

1. Enable the rule and, from an address outside that exception, check that every host answers `403`, for example with `curl -s -o /dev/null -w '%{http_code}\n' https://manage.forge.example.com/`.
2. Wait at least one more minute, longer if a large publish was under way. A rule change does not reach every Cloudflare data centre at the same instant, and requests already inside the Worker run to completion, with background work up to 30 seconds after their response.
3. Run the [upgrade](#upgrades-maintenance-and-backups), check the instance, then disable the rule.

The barrier does not stop [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/#remove-a-cron-trigger), which run without a request. If maintenance or cover generation must not run during the upgrade, delete the triggers on the Worker first; `bun run deploy` registers those of your private config again. The barrier does not reach `*.workers.dev` or preview URLs, which are outside the zone, nor requests that other Workers in the zone send to these hostnames, which skip custom rules. While it is on, readers, MCP clients and your identity provider's back-channel logouts get the block page: keep the window short.

### Resume writes after a restore or rollback

Use this checkpoint for a D1 restore or a rollback to an older Worker.

1. **Close normal write admission before restoring or switching versions.** Enable and verify the [maintenance barrier](#maintenance-barrier). Disable `workers_dev` and preview URLs, stop robot clients and admission by other Workers and direct database or bucket writers, and remove cron triggers. Keep recovery cron configuration empty. Admission controls and credential revocation do not cancel work already admitted: a streamed upload, scheduled task or background write can still modify data during recovery.
2. **Revoke all robot API tokens on the D1 database that will reopen.** While normal writes are closed, set up the D1 arguments once in your Bash shell and verify the account, config, environment and database ID with `info`. Use this same name, config and optional environment for all checkpoint commands, including the zero counts. On restore, this is the restored D1, not the stopped read-only reference, which has its own verified arguments below.

   ```sh
   FORGE_DB=<database>                  # verified D1 database name
   FORGE_CONFIG=<config>                # private config path
   FORGE_ENV=                           # set only if you deploy an environment
   FORGE_D1_ARGS=(--config "$FORGE_CONFIG")
   if [ -n "$FORGE_ENV" ]; then FORGE_D1_ARGS+=(--env "$FORGE_ENV"); fi
   bunx wrangler d1 info "$FORGE_DB" "${FORGE_D1_ARGS[@]}"
   ```

   Check the database ID in the output. Whenever the database, config, environment or binding changes (including after any further restore), run this block again with the new values and recheck the ID before the next command. Run both statements with `bunx wrangler d1 execute "$FORGE_DB" --remote "${FORGE_D1_ARGS[@]}" --command "…"`.

   ```sql
   UPDATE api_tokens SET revoked_at = unixepoch('subsec') * 1000
   WHERE revoked_at IS NULL AND member_id IN (SELECT id FROM members WHERE kind = 'bot');
   SELECT COUNT(*) AS remaining FROM api_tokens
   WHERE revoked_at IS NULL AND member_id IN (SELECT id FROM members WHERE kind = 'bot');
   ```

   Require both statements to succeed and `remaining: 0`. Keep normal writes closed on an error, a missing result or a nonzero count. This covers all robot roles and statuses, including tokens still active in a reference database.
3. **Clear and verify unfinished robot upload authorizations on the same D1 database.** These authorizations are stored separately from tokens. Run the [cleanup and count](clear-robot-upload-authorizations.sql) from the Forge checkout while normal writes are still closed.

   ```sh
   bunx wrangler d1 execute "$FORGE_DB" --remote "${FORGE_D1_ARGS[@]}" \
     --command "$(cat docs/clear-robot-upload-authorizations.sql)" --json
   ```

   Require both statements to succeed and the count to return `remaining: 0`. Keep writes closed on an error, a missing result or a nonzero count. This discards all unconsumed robot upload authorizations, regardless of role, status, generation or expiry, including robots backed up as Members or already demoted. It keeps human uploads, consumed receipts, blobs, revisions and access assignments.
4. **Reopen only after verification and the path-specific checks below.** Keep robot clients and background writers stopped. Do not issue robot tokens or issue or use robot upload authorizations during operator-only reconciliation. Close any operator-only exception and repeat steps 2 and 3 on the final database before reopening; repeat them also after any further restore or binding change. After reopening, issue new tokens only for robots that still need access, with their confirmed roles. Robots request fresh upload authorizations for interrupted publications.

## Branding and locale

Set `LOCALE` to `en` (default) or `fr` as the fallback for Forge-authored UI. Forge first uses the visitor's explicit preference on that host, then the best supported language in the browser's `Accept-Language` header. Visitors can switch between English and French on the read landing, access cards and in Manage. The read and manage hosts each save their own preference for one year; the short host has no language switch. This does not translate published artefacts, operator branding, provider labels or member names.

`FORGE_NAME` supplies the instance name in document titles, MCP and OAuth resource metadata. `BRAND` is a JSON-encoded string; keep `"{}"` for the neutral defaults, or set a six-digit hex accent, used in both modes, the brand block label (trimmed plain text, 1–40 characters; defaults to `FORGE_NAME`), and the non-index read landing's plain text (up to 500 characters). A label does not require a theme binding. The optional boolean `schemeChoice` (default `false`) declares that a bound theme supports the visitor's choice of colour scheme; see [Theme](#theme).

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

For ready-to-use CSS examples, see the [Atlas, Press and Relay reference themes](../examples/themes/README.md), including installation, rollback and licence information.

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

`run_worker_first: true` is required so Forge stays in control of routing and headers. Leave `not_found_handling` unset or set it to `none` (no fallback). `bun run deploy -- --config "$FORGE_CONFIG"` refuses any other asset routing or not-found setting in the configuration used for the deploy, before running remote commands.

The deploy command resolves the selected configuration's relative `assets.directory` from the external config file's directory, whether the setting is inherited or declared in the selected environment. `main` and `migrations_dir` remain checkout-relative.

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

A theme is a logo, a favicon, fonts and the properties below: this list is the whole contract. Set them in ordinary `:root` rules in `theme.css`. Forge loads your file after the bundled defaults, including the accent from `BRAND`. A property you leave out keeps its default.

Forge decides the layout, which is the same on every instance. **Class names and the HTML around them may change in any release, without notice.** A stylesheet that targets them still loads, but its rules can stop matching or cause harm after an upgrade: move each one to a property.

| Property                 | Purpose                                                                      | Light default                                                                                             | Dark default                 |
| ------------------------ | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `--forge-font-sans`      | Interface font stack                                                         | `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif` | Same                         |
| `--forge-font-mono`      | Code font stack                                                              | `ui-monospace, monospace`                                                                                 | Same                         |
| `--forge-page`           | Page background colour                                                       | `#fff`                                                                                                    | `#0a0a0a`                    |
| `--forge-page-image`     | Gradient or picture over the page colour; it stays still as the page scrolls | `none`                                                                                                    | Same                         |
| `--forge-surface`        | Background of cards, fields, buttons and sheets                              | `#fff`                                                                                                    | `#171717`                    |
| `--forge-sidebar`        | Background of the Manage sidebar, and of the top bar and menu on a phone     | 2.5% of the text colour over the page colour                                                              | Same rule                    |
| `--forge-ink`            | Main text                                                                    | `#0a0a0a`                                                                                                 | `#fafafa`                    |
| `--forge-muted`          | Secondary text                                                               | `#666`                                                                                                    | `#a3a3a3`                    |
| `--forge-hairline`       | Borders and dividers                                                         | `#e5e5e5`                                                                                                 | `#2e2e2e`                    |
| `--forge-accent`         | Main buttons and selected controls                                           | `BRAND.accent`, or `#171717`                                                                              | `BRAND.accent`, or `#e5e5e5` |
| `--forge-on-accent`      | Text on the accent                                                           | `#fff`, or `#171717` when the accent is light                                                             | Same rule                    |
| `--forge-link`           | Links                                                                        | `#171717`                                                                                                 | `#fafafa`                    |
| `--forge-danger`         | Destructive actions and errors                                               | `#c4161c`                                                                                                 | `#ff8a8c`                    |
| `--forge-focus`          | Keyboard focus ring                                                          | `#737373`                                                                                                 | `#a3a3a3`                    |
| `--forge-nav-current`    | Background of the current sidebar entry                                      | 8% of the accent over the surface                                                                         | Same rule                    |
| `--forge-on-nav-current` | Text and icon of the current sidebar entry                                   | `--forge-link`                                                                                            | Same rule                    |
| `--forge-folder`         | Folder colour, on the folder cards                                           | `#e2e2e2`                                                                                                 | `#3a3a3a`                    |
| `--forge-font-title`     | Page title font stack                                                        | `--forge-font-sans`                                                                                       | Same                         |
| `--forge-title-weight`   | Page title weight                                                            | `600`                                                                                                     | Same                         |
| `--forge-title-case`     | Page title case, a `text-transform` value such as `uppercase`                | `none`                                                                                                    | Same                         |
| `--forge-title-ink`      | Page title colour                                                            | `--forge-ink`                                                                                             | Same rule                    |
| `--forge-title-mark`     | Highlight behind each line of the page title                                 | `transparent`                                                                                             | Same                         |
| `--forge-radius`         | Corner radius of controls                                                    | `.5rem`                                                                                                   | Same                         |
| `--forge-card-radius`    | Corner radius of cards and panels                                            | `calc(1.25 * var(--forge-radius))`                                                                        | Same                         |
| `--forge-control-height` | Minimum height of regular controls                                           | `2.25rem`, or `44px` on a touch screen                                                                    | Same                         |
| `--forge-space`          | Base spacing unit                                                            | `.5rem`                                                                                                   | Same                         |
| `--forge-text-small`     | Dense text size                                                              | `.8125rem`                                                                                                | Same                         |
| `--forge-text-base`      | Body text size                                                               | `.875rem`                                                                                                 | Same                         |
| `--forge-text-heading`   | Section heading size                                                         | `1rem`                                                                                                    | Same                         |
| `--forge-text-title`     | Page title size                                                              | `1.5rem`                                                                                                  | Same                         |

The default look is neutral: black, white and greys, without a brand colour. The title properties apply to the public gallery too. The text on the accent follows the accent you set; `--forge-on-accent` is only for another colour.

Keep these pairs readable in both modes, at 4.5:1 or more for text: main and secondary text on the page, the page image, the surface and the sidebar; links and destructive actions on the page and the surface; `--forge-on-accent` on `--forge-accent`; `--forge-on-nav-current` on `--forge-nav-current`; the title on its highlight, or on the page and the surface without one. Keep the focus ring at 3:1 or more on all four backgrounds.

For a picture in `--forge-page-image`, use the full path of the theme file, such as `url("/_theme/pattern.svg")`. A relative path in a property does not start from `theme.css`.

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

Let Forge set `color-scheme` on the root, then add `"schemeChoice": true` to the `BRAND` JSON object to enable the menu control.

## Move a member to another sign-in provider

Use this procedure on the **same instance** to change how an active human member signs in. It preserves their member ID, publication ownership, revisions, URLs and manual access assignments. It does not merge two existing Forge members. The old identity stops working at cutover; the member must sign in afresh and replace any MCP authorizations or API tokens they still need.

1. An authorized instance operator with D1 write access verifies the source `(provider, subject)` and the exact destination OIDC `sub` for Forge's client registration. Confirm that both accounts belong to the same person through trusted provider records. Do not copy a directory object ID unless it is the emitted `sub`, infer a subject from email or domain, ask the member to share credentials or tokens, or proceed if either assignment is uncertain. Keep a private approval record with the evidence, approver, expected member and both provider/subject pairs.
2. Assign a **new provider ID** to the destination and check its required claims, affiliation and directory group memberships against intended access. Never reuse a provider ID for another issuer, client registration with a different subject namespace, or provider type. Do not expose the new sign-in route until the link is recorded. Keep automatic admission off during cutover and set `accessRequests: false` to avoid creating an unlinked pending member. Do not send an invitation to the destination account. If it already has a Forge member row, stop: the cutover refuses it, even if it is pending or removed.
3. Back up the instance. Apply migration `0025` through the normal upgrade and use the [maintenance barrier](#maintenance-barrier) while changing providers. Verify the Cloudflare account and database ID before any write, as in the restore procedure below. Read the current member and source identity rows, check that they match the approval, and run the following as **one statement**, once per approved member. Supply SQL string literals (double any embedded apostrophe) in a private file outside the checkout; pass the statement with `--command "$(cat "$SQL_FILE")"` to `bunx wrangler d1 execute <database> --remote --config <config>`. Use the confirmed database and config. Do not edit the `members` or `identities` tables directly.

   ```sql
   INSERT INTO identity_cutovers
     (member_id, source_provider, source_subject, target_provider, target_subject, approval_ref)
   VALUES
     ('<member ID>', '<source provider ID>', '<source sub>',
      '<target provider ID>', '<target sub>', '<private approval reference>');
   ```

   A conflict leaves the member, bindings and credentials unchanged. On error, stop and check the approval and database rows rather than retrying with guessed values. On success, check the exact new pair in `identities` and the `identity.link` audit event for the member, and record completion in the private approval record outside D1. Keep the `identity_cutovers` record: it reserves the retired pair so it cannot sign in or join again, even if the old provider is still configured.

4. Deploy the destination provider configuration without changing the instance origins, D1, R2 or OAuth KV. If the outgoing provider is the last usable sign-in route for existing admins, link at least one confirmed active admin before removing it. If the instance has **never bootstrapped**, a non-admin can move first. Reserve a different designated administrator's destination identity: it must never have signed in or been linked to any Forge member. Before their first sign-in, either set their verified address in `ADMIN_EMAILS` for legacy bootstrap or configure the [named OIDC admin route](#named-oidc-administrators) with its admission lock. Verify that they can open **Members** before reopening. Neither route promotes the moved member: the named route only admits a new identity, and legacy bootstrap excludes members with a cutover. Reconcile other members of the outgoing provider before removing it: cut over those who should retain access and [remove](#4-open-the-instance-and-bootstrap) those whose membership should end.
5. Under the barrier, verify that the destination sign-in opens the original member's documents and history at their existing URLs. Check manual group access and refusal of old sessions and credentials. Outgoing-provider memberships are dropped, not copied by slug or rebuilt at sign-in. Remove the outgoing provider from `AUTH_PROVIDERS` when no remaining member needs it, then reopen. If you restore a pre-cutover database, replay the verified cutovers before comparing members by provider and subject, as described below.

## Upgrades, maintenance and backups

- **Upgrade:** read the [changelog](../CHANGELOG.md), back up, check that your private config includes the new vars or secrets, run `bun install --frozen-lockfile`, then `bun run deploy -- --config "$FORGE_CONFIG"`. Do not reapply numbered migrations manually; Wrangler records them. Do not run purge during a mixed-version rollout or roll back to an unfenced Worker. Disable the cron trigger before a rollout from an unfenced version and re-enable it only after the rollout is complete. To hold traffic while migrations run, use the [maintenance barrier](#maintenance-barrier).
- **Delegated mode on contract version 1 or 2:** do not upgrade this installation. Keep its current release and follow [Upgrading from contract version 1 or 2](authority-contract/README.md#upgrading-from-contract-version-1-or-2).

- **Audiences (`0017`):** the migration keeps stored roles unchanged, makes existing members and invitations internal, and gives each existing artefact its creator as owner and internal Editor access. Artefacts the previous Worker creates during rollout get the same defaults. No binding changes are needed. Do not begin relying on restricted audiences or admit external members until all traffic reaches the new Worker.
- **Rights after upgrade:** former viewers, including robots, can now publish and create API tokens. Previously disabled human viewer tokens are revoked by the migration and must be replaced if needed. Former publishers can still edit colleagues' artefacts at the default Editor access, but only Managers can change audience or share links, rename or delete.
- **Manual groups (`0018`):** the migration adds manual groups and invitation scope without changing existing memberships or unscoped invitations. The Worker on `0017` keeps accepting ordinary invitations during rollout. No bindings or configuration change. Wait until all traffic reaches the new Worker before issuing or redeeming group invitations.
- **Cover replacement (`0033`):** apply the additive migration before activating the new Worker: without the new column, no cover can be generated. It marks each generated cover for replacement in the background, at most one per scheduled pass. Keep the migration applied if you roll the Worker back. The previous Worker works with the new schema. No new bindings or configuration.
- **Archiving (`0034`):** apply the additive migration before activating the new Worker: without the new column, the catalogue, document pages and MCP tools fail. It archives no document. The previous Worker works with the new schema but lists archived documents again, with unchanged access, whenever it serves a request. Keep the migration applied if you roll the Worker back. No new bindings or configuration.
- **Inherited access (`0035`):** apply the additive migration before activating the new Worker: without the new column, document pages and `get_artefact` fail, and signed-in people of a delegated installation cannot open or list documents. Every document keeps its readers. Standalone mode ignores the column. The previous Worker works with the new schema but ignores the choice: a document that opted out is open to its context again whenever that Worker serves a request. Keep the migration applied if you roll the Worker back. No new bindings or configuration.
- **Owned documents (`0036`):** apply the additive migration before activating the new Worker: without its two indexes, **My documents** fails. The previous Worker works with the new schema. No new bindings or configuration.
- **Folder names (`0037`):** apply the additive migration before activating the new Worker: without the new table, the catalogue and the Share and Details panels of an installation with folders fail. The previous Worker works with the new schema. No new bindings or configuration.
- **Group grants (`0019`):** apply the additive migration before activating the new Worker. The previous Worker works with the schema but ignores the grants. Group-only Readers, Editors and Managers lose those rights whenever the older Worker serves a request. Wait for rollout to complete before relying on grants. No new bindings or configuration.
- **Speaker notes (`0020`):** apply the additive migration before activating the new Worker. The previous Worker can still publish files, but revisions it creates have no notes, even when the previous head has notes. Wait until all traffic reaches the new Worker before writing notes. No new bindings or configuration.
- **Provider rules:** no additional schema migration or bindings. Remove `autoJoinRole` from `AUTH_PROVIDERS` before deploying: validation fails and names `autoJoin` as the replacement. To keep admission manual or by invitation, omit `autoJoin`. Do not translate legacy `viewer` auto-join to `autoJoin: true` without a trusted `internal` rule that declares the intended affiliations: without one, every eligible identity becomes an internal publisher. Review the provider policy before enabling automatic admission and wait until all traffic reaches the new Worker.
- **Directory sync (`0027` and `0028`):** use the maintenance barrier and apply both migrations in order before activating the new Worker. Migration `0028` records the source on audit events for directory-triggered membership and manager removals, invitation revocations and bound-group archive membership removals. Remove `groupsClaim` from the configuration, review preserved provider-owned memberships and grants, and configure each source and token before resuming sync. Wait until all traffic reaches the new Worker before relying on directory changes. Do not roll back to an older Worker once archived or directory-created groups exist, or while access depends on directory-controlled membership or affiliation. Follow the [security rollback limits](security.md#audiences-and-rollback); reconciling grants alone does not prevent the older Worker from restoring internal access at the next sign-in.
- **Delegated attribution references (`0029`):** apply the migration before activating the new Worker. It rebuilds `members` to accept attribution references for delegated identities, keeping every row, ID, foreign key, index and trigger unchanged; no other table changes. The previous Worker's member writes work unchanged on the new schema. Only delegated mode creates references, so standalone installations gain no rows. Leave the migration in place on rollback.
- **Group grant references (`0030`):** apply the migration before activating the new Worker. It rebuilds `artefact_grants` so a grant can name either a local group, as before, or an application group reference for delegated mode. Every grant keeps its group, role, grantor and time; local group and artefact deletion still remove their grants, and catalogue queries keep their indexes. The previous Worker's grant writes, including its upsert on (`artefact_id`, `group_id`) and its error for an unknown or ineligible group, work unchanged on the new schema. Only delegated mode creates references, so standalone installations gain no rows. Leave the migration in place on rollback: a Worker before `0030` would drop references when an audience edit removes every local group.
- **Page previews (`0031`):** apply the additive migration before activating the new Worker. It adds a table of short-lived, one-use cover addresses for delegated Manage pages; existing data, standalone and public covers are unchanged. While the previous Worker still serves traffic, delegated pages it renders show no covers and it answers the new addresses with 404. No new bindings or configuration.
- **Document contexts (`0032`):** apply the additive migration before activating the new Worker: without the new columns, publishing an uploaded file fails. Keep the migration applied if you roll the Worker back. It gives no existing document a context and changes no access. The previous Worker works with the new schema. No new bindings or configuration.
- **Audience rollback:** do not roll back below `0019` while relying on group grants. Keep the migrations applied. Before returning traffic to a Worker that enforces grants, reconcile the retained grants and current group memberships against the intended access. Before rolling back below `0018`, revoke outstanding group invitations in Manage: the older Worker ignores group targets and does not recognize group managers. Before any rollback below `0017`, revoke outstanding external invitations: the older Worker could admit their recipients as internal. Do not roll back below `0017` while relying on affiliation or restricted audiences; an older Worker lets every active member read every private artefact and restores old publisher management rights.
- **Older releases:** OAuth grants lacking a membership generation require clients to reauthorize; anyone previously removed must sign in again after reinstatement, and previously removed bots need new tokens. During the `0004_invites.sql` rollout window, an old Worker may answer 409 to a successful removal; reload the member list before retrying. Before applying the share-link upgrade (`0007_share_links.sql`), set `FORGE_SEAL_KEY` and retain its backup. Add the R2 lifecycle rule when upgrading to uploads.
- **Admin UI and cron:** `0009_ui_flashes.sql` adds one-use notices and catalogue indexes; `0010_maintenance.sql` adds expiry indexes and maintenance progress. The deploy script applies both before activating the Worker. Flashes expire after two minutes; changing `FORGE_COOKIE_KEY` also makes pending sealed flashes unreadable.
- **Generated covers:** deploy migration `0012_generated_covers.sql` before enabling `COVER_BROWSER`. Check Workers Logs for `Forge cover` on failed attempts. To pause all rendering, remove the `COVER_BROWSER` binding and redeploy; removing just the cover trigger pauses retries and backfill. Already generated covers still work. Before rolling back to an engine without cover support, remove the cover trigger and wait for the change to propagate: those Workers run daily maintenance on any trigger.
- **Artefact tags:** `0013_artefact_tags.sql` adds a table and index. Apply the migration before activating the Worker; the previous Worker preserves tag rows on publish and simply does not display or edit them. No new bindings or configuration.
- **Short links:** apply additive migration `0014_short_links.sql` before deploying the new Worker (`bun run deploy` applies it first). The previous Worker does not query the new tables. With `SHORT_ORIGIN` unset, routes, tools and pages are unchanged.
- **Share-link visits:** apply `0015_share_link_visits.sql` before activating the Worker (`bun run deploy` applies it first). The migration only adds columns and a table, so the previous Worker keeps working during rollout. No new bindings or configuration. Once visits are recorded, keep purge off whenever an older Worker can run: disable the cron trigger and do not start or resume a purge during the rollout or after a rollback. An older Worker deletes share links directly, and the cascade would then remove all of a link's visits in one step.
- **OAuth grant revocations:** apply additive migration `0016_oauth_grant_revocations.sql` before activating the Worker (`bun run deploy` applies it first). The previous Worker does not use the new table and keeps working during rollout; revocations it answers, during rollout or after a rollback, are not recorded in D1. No new bindings or configuration.
- **OAuth grants renewed on use:** no migration or configuration. Revocation records are kept 91 days instead of eight, because a grant now lasts 90 days after its last refresh. Before a rollback, pause the daily maintenance trigger and keep it paused until you return to this version: an older Worker deletes records older than eight days, while grants issued or renewed by this version can still have weeks left, so a revoked grant could work again.
- **Comments (`0021`):** apply the additive migration before activating the Worker (`bun run deploy` applies it first). The previous Worker does not query the new table and keeps working during rollout. No new bindings or configuration. Do not start or resume a purge until rollout is complete: an older Worker deletes an artefact before its comments, and the foreign-key cascade then removes every comment in one step. Comment history and posting-rate audit rows remain after a completed bounded purge.
- **Catalogue titles (`0023`):** the migration keeps the previous catalogue index and maintains the new title data even for writes from v2.20.0. Search behavior can differ until all traffic reaches the new Worker. Reopen the first Manage catalogue page after upgrading or rolling back; continuation URLs are version-specific. Leave the migration applied on rollback. No new bindings, secrets or configuration.
- **Personal favourites (`0024`):** apply `0024_favourites.sql` before activating the Worker (`bun run deploy` applies it first). No configuration or bindings change. The previous Worker ignores favourites; leave the table in place on rollback. Once favourites exist, pause scheduled and manual purges while an older Worker can run: its hard delete would cascade through all favourites for an artefact in one step.
- **Identity cutovers (`0025`):** apply the additive migration before activating the new Worker. It does not change existing identities or credentials. Wait until rollout is complete before running a cutover. Leave the migration and its retirement records in place on rollback.
- **Google Workspace administrators (`0026`):** apply the additive migration and finish the Worker rollout before enabling `workspaceAdmins`. The previous Worker does not use the new table and cannot enforce the pins. Leave the migration and pins in place on rollback; keep traffic closed while the instance relies on this admission mode and an older Worker can answer.
- **Admin robots:** wait for the rollout to finish before changing robot roles. For a rollback to an older Worker, start the [write-resumption checkpoint](#resume-writes-after-a-restore-or-rollback) before switching versions. If the target lacks robot role management, let only designated human operators into Manage and demote all Admin robots while the current Worker can still change their roles. Close that exception before switching. Verify the target version and database binding, then complete the shared checkpoint on that database before reopening.
- **Maintenance:** `0 3 * * *` means daily at 03:00 UTC. Check Workers Logs for `Forge maintenance` or recent Cron Events; a failed run reports task names only, and later runs retry unfinished work. Expiry removes metadata, not R2 blobs. Soft-deleted artefacts become eligible for purge after 30 days; completion depends on the backlog and artefact size. Scheduled maintenance also resumes registered admin purges. Do not rely on soft-deleted items as backups. See [architecture](architecture.md#maintenance) for the per-run rate.
- **Backup:** record a [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) bookmark and periodically export the database (e.g. `bunx wrangler d1 export forge --remote --output "$HOME/forge-backup.sql"`; use your database name). Keep an encrypted copy of the private configuration and secrets, and independently copy the private R2 `blobs/` prefix to backup storage through the [R2 S3 API](https://developers.cloudflare.com/r2/api/s3/api/). Protect exports like production data. KV holds OAuth state; plan to start with empty KV and reauthorize clients for a restore rather than recovering inconsistent grants. Do not assume a D1 snapshot restores R2 or KV.
- **Restore drill:** on an isolated Worker, follow the return-to-service procedure below, restore D1 and the matching R2 objects, bind a fresh KV namespace, set the original seal key, register the drill callbacks and use different hostnames, both on one site. Verify member sign-in and representative private, public and shared files before relying on the backup. To get a consistent recovery point when possible, pause publishing and purge while taking the database and blob copies.
- **Return to service:** a restored database holds the access state of its recovery point, so later revocations, removals, role, visibility, grant and group membership changes are missing from it. Start the [write-resumption checkpoint](#resume-writes-after-a-restore-or-rollback) before restoring. In a drill, restrict only the isolated drill instance and use only the stopped reference copy, never the production instance. Keep production hostnames off the restored instance until the cutover step below.

  **Before any sign-in**, leave the restored Worker unrouted, with `workers_dev` and preview URLs disabled, through steps 1 and 2. After those steps, put the drill hostnames behind Cloudflare Access before attaching them. Allow only designated recovery operators on the entire Manage hostname, including sign-in and callbacks, with no bypass. Keep the read and optional short hostnames unrouted or operator-only. Keep these restrictions through reconciliation and the production-hostname checks below.

  An identity provider can still authenticate someone you have removed from Forge. Forge uses the member's status and role in restored D1 until you reconcile them.

  **Restored D1 (the database that will reopen):** use the `FORGE_DB`, `FORGE_CONFIG`, `FORGE_ENV` and `FORGE_D1_ARGS` setup and `info` check from the [write-resumption checkpoint](#resume-writes-after-a-restore-or-rollback). Run restored-side reads, all mutations (including revocations and receipt cleanup), and their zero counts with `bunx wrangler d1 execute "$FORGE_DB" --remote "${FORGE_D1_ARGS[@]}" --command "…"`. Recheck the target after any change as specified in the checkpoint.

  **Stopped reference D1 (read only, when available):** use the stopped original or, in a drill, its isolated reference copy. Set its database name, config path and optional environment separately:

  ```sh
  REF_DB='<reference-database>'
  REF_CONFIG='<reference-config>'
  REF_ENV=                           # set only if the reference uses a named environment
  REF_D1_ARGS=(--config "$REF_CONFIG")
  if [ -n "$REF_ENV" ]; then REF_D1_ARGS+=(--env "$REF_ENV"); fi
  bunx wrangler d1 info "$REF_DB" "${REF_D1_ARGS[@]}"
  ```

  Verify the reference account and expected database ID, and require that ID to differ from the verified restored ID. If the reference name, config, environment or binding changes, repeat the check before reading again. If a target cannot be verified or the IDs match, stop and keep access closed. For each comparison below, run the restored-side `SELECT` with the restored arguments above and the reference-side `SELECT` with `bunx wrangler d1 execute "$REF_DB" --remote "${REF_D1_ARGS[@]}" --command "…"`. Never send mutations or use a reference-side count as proof of cleanup on restored D1.

  For statements with recovery values, substitute SQL literals for the `<…>` placeholders (double any apostrophe inside a quoted string), and save each statement to a private SQL file outside the checkout. Pass the file contents as a single argument with `--command "$(cat "$SQL_FILE")"`, where `SQL_FILE` is the path to the statement.
  1. On the restored database, end every session and delete every unused invite: `UPDATE sessions SET revoked_at = unixepoch('subsec') * 1000 WHERE revoked_at IS NULL` and `DELETE FROM invites WHERE used_at IS NULL`. Also clear restored consent, handoff, one-use notice and sign-in state:

     ```sql
     DELETE FROM oauth_consents;
     DELETE FROM handoffs;
     DELETE FROM ui_flashes;
     DELETE FROM login_flows;
     DELETE FROM invite_contexts;
     ```

     Deleting `login_flows` also clears `login_flow_metadata`. Members sign in again and reauthorize their OAuth clients, as the fresh KV already requires; reissue the invites still needed.

     **Reconcile Google Workspace pins before restoring sign-in.** If `workspaceAdmins` was ever enabled, apply migration `0026` before inspecting `workspace_admin_pins`. Compare all pins against the stopped original database or a verified, complete private record of admissions through the end of traffic. Match exact emails, domains, providers, subjects and member IDs, including pins for removed and transferred members. If a pin or its member is missing, use a later recovery point containing both; do not let the next sign-in recreate them. If you cannot prove the pin history is complete or reconcile current access below, keep the restored Worker unrouted. An empty table or a still-listed nomination does not prove a person never signed in.

     **Verify cutover outcomes on every restore before deciding whether to replay:**
     - **Prepare the schema and confirm the record.** Apply migration `0025` to the restored database before querying `identity_cutovers`. Check private approval records for every cutover that could have executed after the recovery point. If the replaced database is readable, stop writes there first and verify against its cutover records. Otherwise confirm the sequence and final bindings using the private records and independently verified evidence of each ambiguous outcome. A missing completion record is not proof of failure: D1 can commit before the operator records completion. Keep the Worker unrouted if the outcome of any approved cutover remains unknown. Skip replay only when the evidence confirms that there are no missing completed cutovers; otherwise compare completed records by stable member ID and exact provider/subject pairs and replay the missing links. Never infer identity or completion from email.
     - **Replay the historical sequence.** For each affected member, start at their exact restored binding and follow the verified missing links using the [guarded INSERT](#move-a-member-to-another-sign-in-provider), even if the member was later removed. If the restored source is pending or removed, first verify that the same member and source were approved and active at the recorded cutover. Under the unrouted restriction, set only that restored member's `status` to `active` and `removed_at` to `NULL` using the exact member ID and verified source binding, preserving role and affiliation. This temporary status satisfies the historical replay guard; it does not determine the member's present access. If the expected member is missing from the snapshot, use a later recovery point containing that member. Do not substitute or recreate the member. Stop on ambiguous links or conflicts.
     - **Reconcile current access.** Verify the final binding and every retired pair against the confirmed records. Continue with step 2 to apply current roles, affiliations and statuses, including any later removal. Use the confirmed current provider configuration. Keep the Worker unrouted until both the replay and the current-access reconciliation are complete.

  2. **Reconcile existing members, roles, affiliations and statuses in restored D1 before any human signs in.** Leave `autoJoin` off so new sign-ins need approval unless invited or refused by the provider's `accessRequests` setting. Keep it off at cutover unless your provider rules admit only confirmed members. Check that provider declarations agree with the confirmed affiliations: sign-in reapplies those rules. Make sure a recovery operator's provider does not declare them external. Compare members and their identities:

     ```sql
     SELECT m.id, m.kind, m.status, m.role, m.affiliation, i.provider, i.subject
     FROM members m LEFT JOIN identities i ON i.member_id = m.id;
     ```

     - **Replaced database readable:** compare with the stopped database (use the isolated reference copy for a drill). Match people by provider and subject and robots by ID. Determine current roles, affiliations and statuses; after the robot fence below, reconcile them by restored member ID and mark members absent from the reference as `removed`.
     - **Replaced database lost or only an export survives:** after the robot fence below, remove every member and robot whose membership or affiliation nobody confirms, and demote unconfirmed administrators to Member if their membership and affiliation are confirmed. Keep the restored instance closed until access is confirmed. An internal member still has publishing rights, regardless of which non-admin role the older database stored.

     Before removing or demoting any active admin or setting one to `pending`, establish at least one confirmed active human admin who is a designated recovery operator. Verify the operator's provider and subject before activating or promoting an existing row. If there is an active admin but no confirmed operator with a restored row who can take over, stop and keep access closed.

     **Complete steps 2 and 3 of the [write-resumption checkpoint](#resume-writes-after-a-restore-or-rollback) on the restored database before attaching any route.** Never revoke robot tokens or run the receipt cleanup on the stopped reference database.

     **Fence the restored Admin robots before demoting them or attaching any route.** Run the following only on the restored database, never on the stopped reference. First record the complete result of `SELECT id, generation FROM members WHERE kind = 'bot' AND role = 'admin'` in the private recovery record. For each listed ID, substitute its SQL-quoted value and run each of these statements on the restored database:

     ```sql
     UPDATE members SET generation = (SELECT MAX(generation) + 1 FROM members)
     WHERE id = '<robot ID>' AND kind = 'bot'
     RETURNING id, generation;
     UPDATE sessions SET revoked_at = unixepoch('subsec') * 1000
     WHERE member_id = '<robot ID>' AND revoked_at IS NULL;
     UPDATE api_tokens SET revoked_at = unixepoch('subsec') * 1000
     WHERE member_id = '<robot ID>' AND revoked_at IS NULL;
     SELECT m.id, m.generation,
       (SELECT COUNT(*) FROM sessions s WHERE s.member_id = m.id AND s.revoked_at IS NULL) AS active_sessions,
       (SELECT COUNT(*) FROM api_tokens t WHERE t.member_id = m.id AND t.revoked_at IS NULL) AS active_tokens
     FROM members m WHERE m.id = '<robot ID>' AND m.kind = 'bot';
     ```

     For every recorded ID, require exactly one returned robot, a generation strictly greater than its recorded generation, and zero active sessions and tokens. Re-list Admin robot IDs before the role updates and ensure none were missed. Any failed statement, missing row, mismatch or incomplete record means stop and keep all routes closed; repeat the fence from the recorded IDs and verify before continuing. This revokes even tokens active on both databases. The statements are separate, so an interruption is not completion. To rehearse, use only synthetic rows in an isolated, unrouted database.

     For each existing member use their restored ID and intended status and affiliation. Use `admin` for a confirmed internal human admin, `publisher` for other internal members (including every restored robot), and `viewer` for external members. Verify the returned row before continuing; the last active human admin cannot lose that status through this statement. After completing credential reconciliation and revocation, use **Bots and API tokens** to regrant Admin only to robots whose current authorization is confirmed. Do not issue robot credentials until reopening.

     ```sql
     UPDATE members
     SET status = '<status>', role = '<role>', affiliation = '<affiliation>',
         removed_at = CASE WHEN '<status>' = 'removed' AND status <> 'removed'
           THEN unixepoch('subsec') * 1000 ELSE removed_at END
     WHERE id = '<member ID>'
       AND NOT (kind = 'human' AND status = 'active' AND role = 'admin'
         AND ('<status>' <> 'active' OR '<role>' <> 'admin')
         AND NOT EXISTS (SELECT 1 FROM members AS other
           WHERE other.id <> '<member ID>'
             AND other.kind = 'human' AND other.status = 'active' AND other.role = 'admin'))
     RETURNING id, status, role, affiliation;
     ```

     Once steps 1 and 2 are complete and you have verified the restriction, a confirmed recovery admin can sign in on the drill hostnames to finish reconciliation.

     Someone who joined after the recovery point has no row until they sign in once. If that person is a designated recovery operator, they can sign in once under the restriction after the existing rows are reconciled. A restored admin then approves or promotes them in Manage. If there is no active admin after that sign-in, verify the operator's provider and subject, find the new row with `SELECT member_id FROM identities WHERE provider = '<provider>' AND subject = '<subject>'`, and run `UPDATE members SET status = 'active', role = 'admin', affiliation = 'internal' WHERE id = '<member ID>'` only for that confirmed operator.

  3. If the database you replace is still readable and no longer receives writes, its state is final: reconcile against it by ID, not by audit timestamps, which do not follow commit order exactly. Revoke in the restored database every share link and API token that is not active in the replaced one: compare `SELECT id FROM share_links WHERE revoked_at IS NULL` in both databases, likewise for `api_tokens`, then run `UPDATE share_links SET revoked_at = unixepoch('subsec') * 1000 WHERE id IN (…)` with the IDs active only in the restored one, likewise for `api_tokens`. This comparison never restores or exempts robot credentials revoked in step 2, even if their IDs are active on the reference. Compare artefacts' `id`, `slug`, `visibility`, `owner_id`, `internal_access` and `deleted_at`. Reconcile access and ownership before opening the instance; visibility and audience changes do not revoke or create share links. Delete, or delete and purge, artefacts deleted or missing from the reference. Compare `SELECT code, target_url, share_link_id FROM short_links` and retarget or delete those that differ. Do not recreate share links to match; issue new ones only where they are still needed. The replaced database's `audit_log` explains each difference.

     Compare `groups` by stable ID, `group_members` and `group_managers` by group and member ID, and `artefact_grants` by artefact ID, group ID and access. Remove groups, memberships, management rights and grants that no longer exist or no longer apply, and restore confirmed current assignments. If a group must be recreated, verify its affiliation and membership before attaching grants; do not match by slug alone. For a drill, use the same isolated reference copy as in step 2. Call `set_visibility` or `set_audience` from an operator client authenticated to both Cloudflare Access and Forge. Do not exempt MCP from the restriction.

  4. Otherwise, when the replaced database is lost or only an export survives (an export misses later changes), keep access closed until someone confirms the current state. Revoke every share link and API token (`UPDATE share_links SET revoked_at = unixepoch('subsec') * 1000 WHERE revoked_at IS NULL`, likewise for `api_tokens`), and restrict every artefact to its owner and admins (`UPDATE artefacts SET visibility = 'private', internal_access = 'none'` and `DELETE FROM artefact_grants`). Remove every unconfirmed group membership and group management assignment before restoring any grants. Delete every short link nobody confirms. Verify each owner, and widen access or issue links and tokens only where confirmed.

  5. For a production cutover, apply the operator restriction to the production hostnames before switching them to the restored Worker. Follow [Provision and configure](#2-provision-and-configure), [Register sign-in and set secrets](#3-register-sign-in-and-set-secrets) and [Open the instance and bootstrap](#4-open-the-instance-and-bootstrap) to restore the production origins, callbacks and routes; do not bootstrap again. While the production hostnames are still restricted, verify sign-in and the intended file access on them, including allowed and denied group-only access. Only then reopen as specified by the [write-resumption checkpoint](#resume-writes-after-a-restore-or-rollback) and restore the cron configuration. In a drill, leave the production hostnames unchanged.

  A new seal key or an empty KV namespace does not revoke share links or API tokens: Forge checks both against D1.
