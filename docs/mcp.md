# Connect and publish with MCP

Use the manage host's `https://manage.forge.example.com/mcp` (replace the example origin). Forge uses stateless MCP Streamable HTTP with JSON responses. Start with `whoami` to check the member, role and affiliation. No local plugin is required.

## Choose a credential

- **OAuth for people:** the client discovers authorization from `/mcp`. Sign in and approve the client identity and redirect on the manage host. Forge requires PKCE S256 and supports Client ID Metadata Documents (CIMD); leave Dynamic Client Registration (`ALLOW_DCR`) off unless a required client demonstrably needs it. Access lasts up to one hour per token. Each refresh renews the grant for 90 days, so it ends only after 90 days without use or on revocation; then reauthorize. See [OAuth limits](security.md#identity-and-oauth).
- **API token for automation:** an admin creates a separate internal robot in **Bots and API tokens** and issues a token. Copy it once into the client's secret store. Send `Authorization: Bearer fgt_…` on every MCP request. Revoke lost tokens from the manage UI. Robots start as Members. For trusted automation that needs full Forge privileges, a human Admin can set an active robot's role to Admin and then issue a new token. Changing the role revokes all previously issued credentials. Never reuse a person's token for automation.
- **Personal API token:** internal members can create and revoke their own tokens under **API tokens**. Forge displays each token only once. Changing the member's affiliation to External revokes their tokens; making them internal again does not restore those tokens.

MCP checks live Forge membership and group access in D1 on each request; it does not fetch identity-provider claims. Sign-in and browser revalidation can apply declared affiliation, but leave active members' stored affiliation unchanged on a directory-enabled provider. An admin declared External is still denied. OIDC does not sync group memberships. Directory updates in D1 apply to MCP without waiting for browser sign-in. An OAuth-only client can keep refreshing without a browser sign-in for as long as it is used, so remove a member who leaves or use directory sync. See [provider revalidation](security.md#identity-and-oauth) and [offboarding](security.md#offboarding-a-member) for immediate revocation.

The manage host's **Connect an agent** page (`/connect`) shows the URL and client options for your instance.

| Client                                  | Connection                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude (web and Desktop)                | Follow [Claude's remote connector instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp). Individuals start in **Customize → Connectors**; on Team or Enterprise an organization admin first adds the connector under **Organization settings → Connectors → Add → Custom → Web**. Choose **Use Claude's published identity** (CIMD) and approve OAuth. Desktop uses the same remote connector, not a local `stdio` entry. |
| Claude Code                             | Run `claude mcp add --transport http forge https://manage.forge.example.com/mcp`, then use `/mcp` to authenticate.                                                                                                                                                                                                                                                                                                                                                                     |
| Codex                                   | Run `codex mcp add forge --url https://manage.forge.example.com/mcp`. See the OAuth note below.                                                                                                                                                                                                                                                                                                                                                                                        |
| OMP                                     | Use a Streamable HTTP entry with the Forge-hosted local CIMD and a loopback callback (example below).                                                                                                                                                                                                                                                                                                                                                                                  |
| Hermes, CI or another autonomous client | Configure Streamable HTTP to the same `/mcp` URL with the bot's bearer token, read from a secret store or environment at runtime.                                                                                                                                                                                                                                                                                                                                                      |

**Codex OAuth:** `codex mcp add` may start login itself; complete it in your browser. Run `codex mcp login forge` only if login did not complete.

Forge refuses an MCP request that carries an `Origin` header, which browsers add: a client that runs inside a web page cannot connect. Native clients and hosted agents generally do not send it. Follow client-side approval and organization policies as well as Forge's role checks.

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

This page describes the tools of a standalone installation. In delegated mode, publication, sharing and group
tools work by context: see [creating a document](delegated-operations.md#creating-a-document) and the
[authority contract](authority-contract/README.md). In that mode, `get_artefact` returns `inheritsAccess` to
every reader: `true` when internal people have on this artefact the rank they hold in its context, `false`
when it [opted out](authority-contract/README.md#inherited-access-of-one-document) and that rank gives them
nothing. Its owner, global administrators, granted groups, public visibility and share links work the same in
both cases. `set_audience` returns it too. A Manager changes it with `set_audience`, and `publish` accepts
`audience.inheritsAccess` for a new artefact only; pass the same choice to `create_uploads`.
The field names no group, and a standalone installation never returns it.

`?` marks optional inputs. `tools/list` has the live schemas. Active members can read public artefacts and artefacts within their access; only internal members can create artefacts. On an existing artefact, Editor access is required for file, revision, speaker-note and tag writes, and Manager access for audience, visibility, share links, rename and deletion. Only an admin can add aliases or supply a share key. External members can call `whoami`, `list_artefacts`, `get_artefact`, `read_file`, `list_revisions` and the comment tools.

On `initialize`, the server also returns `instructions`: the publishing rules and workflow condensed for agents (explicit approval for every access change and for the audience of an update, `expectedRevision` on every `publish` and `edit_file` call, local source validation, recheck before writing, verification after writing). Server instructions are optional client guidance: OMP and Claude Code pass them to the agent, with the rules first. Some clients omit or truncate them. If your client does so, configure the workflow separately or raise the client limit enough to receive it in full.

`expectedRevision` guards files, not visibility, audience or links. Get approval for everyone who can read the artefact, including members of its granted groups and active share-link holders. For a proposed audience change, approve the new grants too. Use a Manager's `get_artefact` result to recheck the head, visibility, internal access, group grants and active link IDs just before writing. Coordinate with the people who manage access and membership so the audience stays unchanged during the update. A client working without supervision should stop rather than publish sensitive content to an artefact whose audience it cannot verify.

| Tool                    | Inputs                                                                                                          | Use                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `whoami`                | None                                                                                                            | Check member, role, affiliation and origins.                                                                                                                                                                                                                                                                                                                                   |
| `list_artefacts`        | `query?`, `tag?`, `tags?`, `group?`, `cursor?`                                                                  | Find readable artefacts by slug, title or tag and filter by exact tags and granted group. Returns tags, owner and your access.                                                                                                                                                                                                                                                 |
| `list_groups`           | `query?`, `kind?`, `status?`, `source?`, `externalType?`, `externalId?`, `cursor?`                              | Internal members only. List up to 50 groups in slug order, with metadata and external bindings; see [group grants](#group-grants).                                                                                                                                                                                                                                             |
| `get_artefact`          | `slug`, `cursor?`                                                                                               | Get the head, visibility, owner, your access, tags, entry URL and file metadata. Managers also see internal access, group grants and keyless share-link metadata. Internal members also see `hasNotes`.                                                                                                                                                                        |
| `read_file`             | `slug`, `path`, `revision?`, `offset?`, `limit?`                                                                | Read a text slice (default 40,000 code points, max 100,000); binary or oversized files return metadata.                                                                                                                                                                                                                                                                        |
| `publish`               | `slug`, `files[]`, `mode`, `delete?`, `expectedRevision?`, `title?`, `message?`, `tags?`, `audience?`, `notes?` | Create a revision. `merge` keeps omitted files; `replace` makes the submitted list complete. Files take `{path, content, encoding?}` (`utf8` or `base64`) or `{path, uploadId}`. An approved audience can be set on creation; only a Manager can change an existing audience in the revision commit. `notes` sets the revision's [speaker notes](#speaker-notes-and-comments). |
| `edit_file`             | `slug`, `path`, `oldText`, `newText`, `expectedRevision`, `replaceAll?`                                         | Replace literal text and create a revision. Requires exactly one match unless replacing all matches.                                                                                                                                                                                                                                                                           |
| `create_uploads`        | `slug`, `files[]` of `{path, size, sha256, contentType?}`                                                       | Allocate upload IDs and single-use PUT URLs; see below.                                                                                                                                                                                                                                                                                                                        |
| `set_visibility`        | `slug`, `visibility` (`private` or `public`)                                                                    | Change canonical access without making a revision.                                                                                                                                                                                                                                                                                                                             |
| `set_artefact_title`    | `slug`, `id`, `title`, `expectedUpdatedAt`                                                                      | Change the title of a live artefact, without creating a revision. `id` and `expectedUpdatedAt` are the `id` and `updatedAt` of `get_artefact`; refused if the artefact changed since.                                                                                                                                                                                          |
| `set_audience`          | `slug`, `internalAccess?`, `groups?`                                                                            | Change internal access or replace group grants without changing visibility or links. Returns `{internalAccess, groups}`.                                                                                                                                                                                                                                                       |
| `set_artefact_tags`     | `slug`, `tags`                                                                                                  | Replace tags on a live artefact, without creating a revision. Returns `{tags}`.                                                                                                                                                                                                                                                                                                |
| `create_share_link`     | `slug`, `label?`, `key?`                                                                                        | Create and return a bearer URL; custom keys are admin-only.                                                                                                                                                                                                                                                                                                                    |
| `list_share_links`      | `slug`                                                                                                          | List active links' IDs, labels, timestamps and all-time visit totals (no URL or key).                                                                                                                                                                                                                                                                                          |
| `get_share_link`        | `id`                                                                                                            | Reveal an active link's full URL.                                                                                                                                                                                                                                                                                                                                              |
| `get_share_link_stats`  | `slug`, `id`, `days?`                                                                                           | Managers can get an active share link's metadata and visit breakdowns (no URL or key).                                                                                                                                                                                                                                                                                         |
| `revoke_share_link`     | `id`                                                                                                            | Disable the bearer URL even when the artefact is public.                                                                                                                                                                                                                                                                                                                       |
| `list_revisions`        | `slug`, `cursor?`                                                                                               | List retained history, newest first.                                                                                                                                                                                                                                                                                                                                           |
| `restore_revision`      | `slug`, `revision`                                                                                              | Create a new revision with the retained revision's files and speaker notes.                                                                                                                                                                                                                                                                                                    |
| `get_notes`             | `slug`                                                                                                          | Internal members: read the head's speaker notes as `{revision, notes}`, with `notes: null` when it has none.                                                                                                                                                                                                                                                                   |
| `edit_notes`            | `slug`, `notes`, `expectedRevision`, `message?`                                                                 | Replace the speaker notes (`null` removes them) in a new revision with the same files.                                                                                                                                                                                                                                                                                         |
| `rename_artefact`       | `slug`, `newSlug`                                                                                               | Move to an available slug and redirect old canonical and share roots.                                                                                                                                                                                                                                                                                                          |
| `set_artefact_archived` | `slug`, `archived`                                                                                              | Archive the artefact, or bring it back. It leaves the catalogue, search and the public gallery; access does not change.                                                                                                                                                                                                                                                        |
| `delete_artefact`       | `slug`                                                                                                          | Soft-delete immediately. Admin restoration is available before 30 days elapse and only before purge starts.                                                                                                                                                                                                                                                                    |
| `set_redirects`         | `add[]` of `{fromPrefix, toPrefix}`, `remove[]` of source prefixes                                              | Admin-only; manage slash-terminated aliases to live artefacts in the same namespace. Share paths contain only `/s/<slug>/`, never keys.                                                                                                                                                                                                                                        |
| `list_comments`         | `slug`, `status?`, `slide?`, `scope?`, `cursor?`                                                                | List the comment threads you can see, oldest first, 50 per page.                                                                                                                                                                                                                                                                                                               |
| `add_comment`           | `slug`, `body`, `target?`, `scope?`                                                                             | Start a thread on the artefact, a slide or a quoted passage.                                                                                                                                                                                                                                                                                                                   |
| `reply_comment`         | `slug`, `id`, `body`                                                                                            | Reply in the thread of comment `id`.                                                                                                                                                                                                                                                                                                                                           |
| `edit_comment`          | `slug`, `id`, `body`                                                                                            | Change the text of your own comment.                                                                                                                                                                                                                                                                                                                                           |
| `set_comment_status`    | `slug`, `id`, `status`                                                                                          | Resolve or reopen a thread (`resolved` or `open`).                                                                                                                                                                                                                                                                                                                             |
| `delete_comment`        | `slug`, `id`                                                                                                    | Delete your comment; Managers can delete any comment.                                                                                                                                                                                                                                                                                                                          |

Pass back `nextCursor` to fetch another page. Restart file listing if the head changes. Use the revision from `read_file` or `get_artefact` as `expectedRevision` for conditional writes (`0` for a new slug). If an artefact is outside your access, Forge returns `not_found` as if it were missing; `publish` and `create_uploads` instead report an occupied slug as `conflict` with no revision. A readable artefact without sufficient access returns `forbidden`. Other stable errors include `invalid_input`, `too_large` and `rate_limited`.

An artefact can have up to ten distinct tags. Use 1–32 lowercase ASCII letters, digits or internal hyphens per tag (for example, `project-2026`). Duplicate tags are ignored; the returned array is sorted. `publish` applies `tags` atomically with the new revision: omit the field to preserve tags, or pass `[]` to clear them. `set_artefact_tags` is an audited Editor write independent of the file revision, and also accepts `[]` to clear. Tags follow the artefact through rename and restore. Tags on public artefacts can appear in the public gallery.

To find Acme reports granted to the review team, call `list_artefacts` with:

```json
{ "tags": ["client-acme", "type-report"], "group": "review-team" }
```

The artefact must be readable by you, carry **every** requested tag and have a direct grant to that group. Use a group slug from your Manage directory. Unknown groups and groups outside your directory match nothing. `tag` still works alone or alongside `tags` (ten distinct tags total). No instance menu configuration is required. Keep the same query, tag set and group when following a cursor.

`list_artefacts` uses the same search as Manage: whitespace-trimmed, case-insensitive Unicode matching that preserves accents. Follow `nextCursor` even when a sparse search page has no results; the absence of `nextCursor` marks the end.

### Refused external sharing

When a standalone instance restricts external sharing, a call that would open new external access without the External sharing capability returns `forbidden` with `"reason": "external_sharing"` and changes no artefact, access or link. If the capability is withdrawn while a `publish` is running, file bytes already sent can stay in storage without being part of any revision ([known limit](security.md#storage-and-purge)). A `forbidden` without this reason is about other access rules. `unavailable` with `"retryable": true` is not a refusal: the access could not be confirmed. Both carry an `explanation` in English (`en`) and French (`fr`) to show the user.

Without the capability, Editors can still publish to the existing audience, and Managers can change internal access, reduce or revoke external access and retrieve an active link with `get_share_link`. A new revision reaches existing readers, and a Manager may forward an active link.

### Group grants

`list_groups` searches `query` (up to 100 characters) as a trimmed substring of the slug or name, ignoring case for ASCII letters only. It filters by exact `kind`, `status`, `source`, `externalType` and `externalId`. Status defaults to `active`; use `archived` or `all` to include archived groups. Keep all filters unchanged when following `nextCursor`. Each result includes `slug`, `name`, `affiliation`, `kind`, `status`, `synced` and `binding`: either `null` or `{source, externalType, externalId}`. `synced` is true only when a binding exists. Group administration and invitations are available only in Manage; provider-owned membership is read-only there.

`set_audience` and `publish.audience` accept the same optional fields: `internalAccess` (`none`, `reader`, `editor` or `manager`) and `groups`. Each grant uses either `{group, access}` with the Forge slug or `{externalGroup: {source, externalType, externalId}, access}` with a binding from `list_groups`; access is `reader`, `editor` or `manager`. Omit a field to leave it unchanged. `groups` replaces all grants; pass `[]` to clear them. New or changed grants require active groups. An existing archived grant can remain at its current access. An unknown or duplicate resolved group, more than 50 grants, or an external-affiliation group granted more than `reader` returns `invalid_input`.

The `list_groups` filter and audience input accept external IDs up to 256 Unicode code points, matching the Directory Sync limit. Use a binding from `list_groups` as returned, or use `group` with the Forge slug.

Manager-visible `get_artefact.audience.groups` and the groups returned by `set_audience` describe resolved grants with `group`, `name`, `affiliation`, `kind`, `status`, `binding` and `access`. The binding is `null` for an unbound group; it is metadata, not a second grant.

In Codex, make the first publish in an interactive session so you can approve the tool call. For unattended `codex exec` runs, configure an explicit per-server [`default_tools_approval_mode`](https://learn.chatgpt.com/docs/config-file/config-reference) under `[mcp_servers.forge]`.

From an empty catalogue, internal members can choose **Connect an agent** and copy the prompt under **Publish your first page**. Check the instance, content and default audience before approving. The example creates `hello` only if the slug is free. Open the returned URL or follow **Find hello in Artefacts** and choose **Read**.

For the same first publish, call `publish` with:

```json
{
  "slug": "hello",
  "files": [{ "path": "index.html", "content": "<!doctype html><h1>Hello Forge</h1>" }],
  "mode": "replace",
  "expectedRevision": 0
}
```

Open the returned URL in your browser. The creator owns it and it starts with private visibility, Editor access for internal members, no group grants and no share links. To create it with only owner and admin access, pass `"audience": {"internalAccess": "none"}`. To give a specific group access in the first publish, pass an approved audience such as `"audience": {"internalAccess": "none", "groups": [{"group": "client-team", "access": "reader"}]}` with the actual group slug. Share links are a separate access path; changing an audience does not create or revoke them.

After publishing, verify the head and entry URL with `get_artefact`. Use a Manager's result to check that visibility, internal access and group grants match the intended result. A new artefact should have no share links; an update should retain the approved active link IDs. Treat a mismatch as a verification failure.

## Speaker notes and comments

Members open an artefact in its reading room at `https://manage.forge.example.com/view/<slug>` to present it or discuss it. MCP reads and writes the same notes and comments under the same rules.

**Speaker notes** belong to a revision, never to its files: one global Markdown block and one block per slide. Key slides by their ForgeDeck or `data-forge-slide` key, or by 1-based position when the deck has no complete set of unique keys. See [slide decks that keep their comments](../examples/decks/README.md) for both patterns. Internal members who can read the artefact get `{revision, notes}` for the head with `get_notes`; `notes` is `{global, slides}` or `null`. Only those callers see `hasNotes` in `get_artefact`. Editors and Managers write notes. External members, anonymous callers and share-link holders cannot read them; neither the read host nor MCP file tools serve them.

- `publish` with `notes` sets the new revision's notes and `notes: null` removes them. Without `notes`, `publish` and `edit_file` keep the head's notes.
- `edit_notes` changes only the notes: it creates a revision with the same files and entry URL. Pass the head's `expectedRevision`; a stale value returns `conflict` with `currentRevision`. To remove the notes, pass `null`.
- `restore_revision` brings back the restored revision's notes with its files.
- Each block holds up to 20,000 characters, and a revision accepts up to 500 slide blocks and 256 KiB of stored notes (UTF-8 global text plus the slide JSON). All keys must be distinct and of the same kind; string keys have 1–100 characters. Blank blocks are dropped, and a revision with no nonblank blocks has no notes.
- Position keys follow positions: when a `publish` inserts or moves slides in a deck without stable keys, send its notes in the same call.

```json
{
  "slug": "quarterly-review",
  "notes": {
    "global": "Keep to twenty minutes.",
    "slides": [
      { "key": "intro", "body": "Welcome everyone." },
      { "key": "numbers", "body": "Pause for questions." }
    ]
  },
  "expectedRevision": 4
}
```

**Comments** are plain text of up to 5,000 characters. Every member who can read the artefact comments and replies; replies stay one level deep. Internal members, robots included, post `internal` threads by default, which only internal readers see; pass `scope: "shared"` for a thread every reader sees. External members post and see `shared` threads only. Authors edit their own comments; the thread's author, Editors and Managers resolve or reopen it; authors and Managers delete. Responses name authors and never include email addresses. Share-link holders and anonymous visitors see no comments.

- `add_comment` takes `target` as `{type: "artefact"}` (the default), `{type: "slide", key?, index?}` or `{type: "quote", exact, prefix?, suffix?, slide?, element?}`, where `slide` is `{key?, index?}` and `element` is a CSS path. Slide and quote targets accept `path` for another document of the artefact. Forge stores a quote as given; the reading room locates it when it displays the comment, and lists it as orphaned once its text and context no longer single out one passage, or once a revision leaves no proof of which identical copy was quoted ([limits](../examples/decks/README.md#repeated-text)). To quote repeated text, pass a `prefix` or `suffix` that singles it out: after a change, `slide` and `element` do not. In a deck without stable keys, a slide target, and a quote on text repeated with the same context, follow their position when slides are inserted or moved ([examples](../examples/decks/README.md#what-keys-preserve)).
- `list_comments` returns up to 50 threads, oldest first, and filters on `status`, `slide` (a key or an index) and `scope`. Keep the filters when following `nextCursor`. Targets come back as layers (`path`, `slide`, `element`, `quote`), with the posting revision in `revision`.
- Reply to a root or a live reply to add to that thread. Set status on the root. Deleting a comment erases its text; a deleted root appears only as a placeholder for its live replies.
- An artefact holds up to 2,000 live comments (`too_large`). Each member can post up to 30 comments across artefacts in any 10 minutes (`rate_limited`), including comments they delete. A comment outside your scope or on another artefact returns `not_found`.

## Share-link visits

Managers see `visits` and `nonBotVisits` (all-time totals) and `firstVisitAt` and `lastVisitAt` (null before the first visit) in `list_share_links` and `get_artefact`. `lastUsedAt` tracks any served file, at most once per minute, not just counted visits.

`get_share_link_stats` adds a `stats` object with the same fields and UTC window as [`get_short_link_stats`](#short-links): `days` is 1–365 (default 30), ending today. It returns `not_found` for an unknown or revoked link, a link on another artefact or a deleted artefact.

## Short links

These tools and the short-link rule in `initialize` instructions are available only when `SHORT_ORIGIN` is configured. Short links are public: anyone with the code can follow it, including to a share URL. Get explicit user approval before creating, retargeting or deleting a short link. Only internal members can use these tools. A short link backed by a share link is visible and editable only to Managers of the linked artefact, and only they can set it as a target.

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
- **Errors:** `forbidden` for an external member or a target the caller does not manage; `conflict` for a code in use; `not_found` for an unknown or inaccessible code or a missing or inactive share target; `invalid_input` for an invalid target, cursor or [malformed or reserved code](spec.md#5-data-model). Codes are case-sensitive.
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

   Forge skips the PUT only if the hash and size are referenced by a retained revision of a live artefact you can read. A hash from elsewhere needs a verified PUT, even if its bytes are already stored.

3. Within one hour of storage (or an `alreadyStored` receipt), use the **same member and slug** to call `publish` with `mode: "merge"` and `files: [{path: "clip.mp4", uploadId}]`. Pass the current `expectedRevision`. After a robot role change, request fresh uploads with the new token. A failed publish does not consume the ID; a successful one does. The published file supports single byte range requests on the read host.
