# Connect and publish with MCP

Use the manage host's `https://manage.forge.example.com/mcp` (replace the example origin). Forge uses stateless MCP Streamable HTTP with JSON responses. Start with `whoami` to check the member and role. No local plugin is required.

## Choose a credential

- **OAuth for people:** the client discovers authorization from `/mcp`. Sign in and approve the client identity and redirect on the manage host. Forge requires PKCE S256 and supports Client ID Metadata Documents (CIMD); leave Dynamic Client Registration (`ALLOW_DCR`) off unless a required client demonstrably needs it. Access lasts up to one hour per token and refreshes within a seven-day absolute grant. After the cap or revocation, reauthorize. See [OAuth limits](security.md#identity-and-oauth).
- **API token for automation:** an admin creates a separate publisher bot in **Bots and API tokens** and issues a token. Copy it once into the client's secret store. Send `Authorization: Bearer fgt_…` on every MCP request. Revoke lost tokens from the manage UI. Use a bot token rather than sharing a person's token or giving automation admin access.
- **Personal API token:** publishers and admins can create and revoke their own tokens under **API tokens**. Forge displays each token only once; a viewer downgrade disables its use and management. Prefer a dedicated bot for unattended work.

The manage host's **Connect an agent** page (`/connect`) shows the URL and client options for your instance.

| Client                                  | Connection                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude (web and Desktop)                | Follow [Claude's remote connector instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp). Individuals start in **Customize → Connectors**; on Team or Enterprise an organization admin first adds the connector under **Organization settings → Connectors → Add → Custom → Web**. Choose **Use Claude's published identity** (CIMD) and approve OAuth. Desktop uses the same remote connector, not a local `stdio` entry. |
| Claude Code                             | Run `claude mcp add --transport http forge https://manage.forge.example.com/mcp`, then use `/mcp` to authenticate.                                                                                                                                                                                                                                                                                                                                                                     |
| Codex                                   | Run `codex mcp add forge --url https://manage.forge.example.com/mcp`. See the OAuth note below.                                                                                                                                                                                                                                                                                                                                                                                        |
| OMP                                     | Use a Streamable HTTP entry with the Forge-hosted local CIMD and a loopback callback (example below).                                                                                                                                                                                                                                                                                                                                                                                  |
| Hermes, CI or another autonomous client | Configure Streamable HTTP to the same `/mcp` URL with the bot's bearer token, read from a secret store or environment at runtime.                                                                                                                                                                                                                                                                                                                                                      |

**Codex OAuth:** `codex mcp add` may start login itself; complete it in your browser. Run `codex mcp login forge` only if login did not complete.

For a browser client that sends `Origin`, add just that client's exact HTTPS origin to the comma-separated `MCP_ALLOWED_ORIGINS`; do not add the artefact (read) origin. Native clients generally do not need this setting. Follow client-side approval and organization policies as well as Forge's role checks.

OMP example:

```json
{
  "type": "http",
  "url": "https://manage.forge.example.com/mcp",
  "oauth": {
    "clientId": "https://manage.forge.example.com/oauth/clients/local.json",
    "redirectUri": "http://127.0.0.1:3000/callback"
  }
}
```

After saving the OMP entry, run `/mcp reload` and `/mcp reauth forge` (replace `forge` with your configured entry name). Forge labels that generic CIMD as an unverified local application and displays the loopback port; verify it is the port your client opened.

## Tools

`?` marks optional inputs. `tools/list` has the live schemas. Active viewers can use the read tools; writes and share management require publisher or admin. Publishers can change any artefact. Only an admin can add aliases or supply a share key.

On `initialize`, the server also returns `instructions`: the publishing rules and workflow condensed for agents (explicit approval for every access change and for the audience of an update, `expectedRevision` on every `publish` and `edit_file` call, local source validation, recheck before writing, verification after writing). Server instructions are optional client guidance: OMP and Claude Code pass them to the agent, with the rules first. Claude Code releases from before the 4,096-character default cut them at 2,048 characters and drop the last workflow steps; some clients, such as Hermes as of November 2026, do not surface them at all. If your client omits or truncates them, configure the workflow separately or raise the client limit enough to receive it in full.

`expectedRevision` guards an artefact's files, not its audience: Forge does not hold visibility or share links fixed while an update runs, so the admin who manages access keeps them unchanged. A client working without supervision should not publish sensitive content to an artefact whose access may change during the update, or should stop.

| Tool                   | Inputs                                                                          | Use                                                                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whoami`               | None                                                                            | Check member, role and origins.                                                                                                                                                                             |
| `list_artefacts`       | `query?`, `tag?`, `cursor?`                                                     | Find live artefacts by slug, title or tag and return their tags. `tag` filters by one exact tag.                                                                                                            |
| `get_artefact`         | `slug`, `cursor?`                                                               | Get the head revision, visibility, tags, entry URL, file metadata and keyless share-link metadata.                                                                                                          |
| `read_file`            | `slug`, `path`, `revision?`, `offset?`, `limit?`                                | Read a text slice (default 40,000 code points, max 100,000); binary or oversized files return metadata.                                                                                                     |
| `publish`              | `slug`, `files[]`, `mode`, `delete?`, `expectedRevision?`, `title?`, `message?` | Create a revision. `merge` keeps omitted files; `replace` makes the submitted list complete. Files take `{path, content, encoding?}` (`utf8` or `base64`) or `{path, uploadId}`. New artefacts are private. |
| `edit_file`            | `slug`, `path`, `oldText`, `newText`, `expectedRevision`, `replaceAll?`         | Replace literal text and create a revision. Requires exactly one match unless replacing all matches.                                                                                                        |
| `create_uploads`       | `slug`, `files[]` of `{path, size, sha256, contentType?}`                       | Allocate upload IDs and single-use PUT URLs; see below.                                                                                                                                                     |
| `set_visibility`       | `slug`, `visibility` (`private` or `public`)                                    | Change canonical access without making a revision.                                                                                                                                                          |
| `set_artefact_tags`    | `slug`, `tags`                                                                  | Replace tags on a live artefact, without creating a revision. Returns `{tags}`.                                                                                                                             |
| `create_share_link`    | `slug`, `label?`, `key?`                                                        | Create and return a bearer URL; custom keys are admin-only.                                                                                                                                                 |
| `list_share_links`     | `slug`                                                                          | List active links' IDs, labels, timestamps and all-time visit totals (no URL or key).                                                                                                                       |
| `get_share_link`       | `id`                                                                            | Reveal an active link's full URL.                                                                                                                                                                           |
| `get_share_link_stats` | `slug`, `id`, `days?`                                                           | Get an active share link's metadata and visit breakdowns (no URL or key); publisher or admin only.                                                                                                          |
| `revoke_share_link`    | `id`                                                                            | Disable the bearer URL even when the artefact is public.                                                                                                                                                    |
| `list_revisions`       | `slug`, `cursor?`                                                               | List retained history, newest first.                                                                                                                                                                        |
| `restore_revision`     | `slug`, `revision`                                                              | Create a new revision with the retained revision's files.                                                                                                                                                   |
| `rename_artefact`      | `slug`, `newSlug`                                                               | Move to an available slug and redirect old canonical and share roots.                                                                                                                                       |
| `delete_artefact`      | `slug`                                                                          | Soft-delete immediately. Admin restoration is available before 30 days elapse and only before purge starts.                                                                                                 |
| `set_redirects`        | `add[]` of `{fromPrefix, toPrefix}`, `remove[]` of source prefixes              | Admin-only; manage slash-terminated aliases to live artefacts in the same namespace. Share paths contain only `/s/<slug>/`, never keys.                                                                     |

Pass back `nextCursor` to fetch another page. Restart file listing if the head changes. Use the revision from `read_file` or `get_artefact` as `expectedRevision` for conditional writes (`0` for a new slug). On `conflict`, read the current revision before resolving the edit. Other stable errors include `not_found`, `forbidden`, `invalid_input` and `too_large`.

An artefact can have up to ten distinct tags. Use 1–32 lowercase ASCII letters, digits or internal hyphens per tag (for example, `project-2026`). Duplicate tags are ignored; the returned array is sorted. `publish` applies `tags` atomically with the new revision: omit the field to preserve tags, or pass `[]` to clear them. `set_artefact_tags` is an audited publisher/admin write independent of the file revision, and also accepts `[]` to clear. Tags follow the artefact through rename and restore. Tags on public artefacts can appear in the public gallery. When following a `list_artefacts` cursor, keep both `query` and `tag` unchanged.

In Codex, make the first publish in an interactive session so you can approve the tool call. For unattended `codex exec` runs, configure an explicit per-server [`default_tools_approval_mode`](https://learn.chatgpt.com/docs/config-file/config-reference) under `[mcp_servers.forge]`.

For a first publish, call `publish` with:

```json
{
  "slug": "hello",
  "files": [{ "path": "index.html", "content": "<!doctype html><h1>Hello Forge</h1>" }],
  "mode": "replace",
  "expectedRevision": 0
}
```

Open the returned URL in your browser. It is private until a publisher changes visibility; a valid share link is a separate access path.

## Share-link visits

`list_share_links` and `get_artefact` include `visits` and `nonBotVisits` (all-time totals) and `firstVisitAt` and `lastVisitAt` (null before the first visit). `lastUsedAt` still tracks any served file, at most once per minute, not just counted visits.

`get_share_link_stats` adds a `stats` object with the same fields and UTC window as [`get_short_link_stats`](#short-links): `days` is 1–365 (default 30), ending today. It returns `not_found` for an unknown or revoked link, a link on another artefact or a deleted artefact.

## Short links

These tools and the short-link rule in `initialize` instructions are available only when `SHORT_ORIGIN` is configured. Short links are public: anyone with the code can follow it, including to a share URL. Get explicit user approval before creating, retargeting or deleting a short link. Any active member can read; writes require publisher or admin (including publisher bots).

`update_short_link` and `delete_short_link` act on the link that holds `code` when the call runs.

| Tool                     | Inputs                       | Result                                                       |
| ------------------------ | ---------------------------- | ------------------------------------------------------------ |
| `create_short_link`      | `target`, `code?`            | The short link; omit `code` to generate one.                 |
| `update_short_link`      | `code`, `target`             | The short link with the same code, totals and visit history. |
| `delete_short_link`      | `code`                       | `{}`; deletes the link and its visits and frees the code.    |
| `list_short_links`       | `query?`, `cursor?`          | `{shortLinks, nextCursor?}`                                  |
| `get_short_link_stats`   | `code`, `days?`              | The short link plus `stats`.                                 |
| `list_short_link_visits` | `code?`, `since?`, `cursor?` | `{visits, nextCursor?}`                                      |

A short link returns `code`, the short `url`, `target`, all-time `visits` and `nonBotVisits`, `createdBy: {id, name, kind}`, `createdAt` and `updatedAt`. A `target` is `{type: "url", url}` or `{type: "share", shareLinkId, slug, active}`. The share object never includes the key or share URL; `active` is false if the share is revoked or purged or its artefact is deleted. After purge, `shareLinkId` and `slug` are null.

- **Targets:** pass an absolute HTTP(S) URL of at most 4,096 characters, with no credentials and not on the short origin. For this instance's read-origin `/s/` URLs, only an active share URL of a live artefact is allowed: `/s/<slug>/<key>` with an optional final slash, no extra path, query or fragment. A renamed slug can resolve to its current artefact. Forge stores only the share link ID, never the share URL or key.
- **Errors:** `forbidden` for a viewer write; `conflict` for a code already in use; `not_found` for an unknown code or a missing or inactive share target; `invalid_input` for an invalid target, cursor or [malformed or reserved code](spec.md#5-data-model). Codes are case-sensitive.
- **List:** up to 50 links per page in binary code order. `query` matches a substring of the code or external target, ignoring ASCII case, and is limited to 200 characters. Reuse `nextCursor` with the same query.
- **Stats:** `days` is 1–365 (default 30), ending today in UTC. `stats` includes `days`, `since` (`YYYY-MM-DD`), window totals `visits` and `nonBotVisits`, and breakdowns `byDay`, `byCountry` and `byReferrer`. Each row has both counters and a `day`, `country` or `host` field, respectively. Days are ascending; country and referrer each return up to 50 entries by descending visits, with `null` for an unknown country or absent referrer.
- **Export:** visits are `{code, at, country, referrerHost, bot, browser}`, ordered by ascending `at` then internal visit ID, up to 500 per page. Omit `code` to export all links; `since` is an inclusive lower bound in milliseconds. Reuse `nextCursor` with the same `code` and `since`.

## Upload binary or large files

1. Compute byte count and lowercase SHA-256 from the file you will upload:

   ```sh
   wc -c < clip.mp4
   sha256sum clip.mp4  # macOS: shasum -a 256 clip.mp4
   ```

   Call `create_uploads` with `slug: "hello"` and `files: [{path: "clip.mp4", size, sha256, contentType: "video/mp4"}]`, substituting the numeric byte count and the 64-digit digest. The per-file limit is `MAX_UPLOAD_BYTES`, at most 100,000,000 bytes.

2. Within 15 minutes, assign `upload_url` from `files[0].url` in the result and PUT the same local file (skip this step if `files[0].alreadyStored` is `true`). A named file lets cURL send the declared `Content-Length`; the PUT has one hour to finish once claimed.

   ```sh
   read -r -s upload_url  # Paste files[0].url and press Enter (Bash)
   curl --fail-with-body -T clip.mp4 -H 'Content-Type: application/octet-stream' "$upload_url"
   unset upload_url
   ```

   A successful PUT returns `204`. Do not attach your MCP token; the URL itself authorizes one attempt. If the attempt failed or was interrupted, request a new slot. Do not log or share upload URLs.

3. Within one hour of storage (or an `alreadyStored` receipt), use the **same member and slug** to call `publish` with `mode: "merge"` and `files: [{path: "clip.mp4", uploadId}]`. Pass the current `expectedRevision`. A failed publish does not consume the ID; a successful one does. The published file supports single byte range requests on the read host.
