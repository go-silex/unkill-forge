# ADR-0001: Separate Directory Sync API and External Group Bindings from OIDC Sign-In

**Status:** Accepted

## Context

The former `groupsClaim` design updated memberships only at browser sign-in or revalidation. It matched claim values to pre-created group slugs and did not provision members before first login, rename or archive groups, or update access for someone using only MCP. An external identifier is a stable key, not a human-readable slug.

## Decision

Use OIDC to prove the sign-in identity `(provider, subject)`, enforce claims, and maintain browser sessions. Use a provider-scoped Directory Sync API to push member records, groups and memberships into D1 independently of sign-in. D1 remains the live source for authorization on the read host, Manage and MCP.

A directory source is an OIDC provider with `directorySync: true`. An external binding maps exactly one tuple `(source_id, external_type, external_id)` to one Forge group. Grants use the stable group ID. Groups are flat and have one immutable affiliation (`internal` or `external`); the source projects any hierarchy into flat membership sets. It can represent internal and external groups for the same entity by using distinct external types.

## Considered options

- **Extend OIDC group claims:** even typed claims and a larger limit still tie reconciliation to browser navigation.
- **Pull from external APIs:** would give Forge outbound credentials, per-source clients and polling schedules.
- **Implement SCIM:** would add filter, PATCH and schema machinery beyond the required member, group and membership operations.
- **Use OIDC assertions or admin-issued directory tokens:** assertions add a dependency on the provider's signing keys; tokens issued in Manage require an admin before provisioning can begin. A per-source Worker secret works before first sign-in.
- **Mix affiliations within a group:** would make a grant's internal or external audience ambiguous. Keep separate groups instead.

## Normative specification

### 1. Data model

[`0027`](../../migrations/0027_directory_sync.sql) adds `groups.kind` (nullable, 1–32 lowercase letters, digits or interior hyphens), `groups.status` (`active` by default, or `archived`) and makes `groups.created_by` nullable for directory-created groups. It retains `groups.provider`: null for manual groups, the source ID for groups with a binding. Legacy provider-owned groups keep their provider and memberships without receiving a binding; the Directory API does not include them.

`group_bindings` uses `group_id` as its primary key and a cascading foreign key to `groups`. It stores `source_id` (1–64 characters), `external_type` (1–32 lowercase letters, digits, underscores or hyphens), `external_id` (1–256 characters) and `last_synced_at` (milliseconds). The source, type and ID tuple is unique. The migration indexes the tuple and group status, kind and slug. Triggers keep binding and provider in agreement, prohibit group affiliation changes, and clear and audit memberships when a group is archived. Archived grants remain stored, confer no effective access and cannot be added or changed while the group is archived; unchanged archived grants can remain, or be removed.

D1 cascades on dropping the parent table even with deferred foreign keys. Migration `0027` therefore saves and restores `group_members`, `group_managers`, `invite_groups` and `artefact_grants` around the `groups` rebuild. It rebuilds the member cleanup and identity cutover triggers that reference `groups`. [`0028`](../../migrations/0028_directory_archive_audit.sql) records the source on directory-driven membership, manager and invite cleanup audit entries; it also attributes archive membership removals to the directory source for bound groups.

### 2. Configuration

Enable `directorySync` on a regular OIDC provider (default `false`, not allowed with `bootstrapAdmin` or `workspaceAdmins`). Remove `groupsClaim`; the strict provider schema rejects it. For each enabled provider set `DIRECTORY_<ID>_TOKEN`, with optional `DIRECTORY_<ID>_TOKEN_PREVIOUS` during rotation. The secret ID uppercases the provider ID and replaces non-alphanumeric characters with underscores. Each configured token must use bearer-token syntax and contain at least 32 ASCII characters. A token cannot be shared across directory sources, including across current and previous slots.

`GROUP_KINDS` defines localized labels for up to 20 distinct kinds; it does not restrict which kinds the source may send. The UI uses a raw kind ID if no label is configured and a default label for a null kind. `ALLOW_MANUAL_GROUPS=false` hides manual creation and rejects `POST /groups` with `403`; it does not disable directory provisioning or management of existing groups. See [operator setup](../self-hosting.md#directory-sync).

### 3. Directory Sync HTTP API

The API is mounted on the manage origin under `/api/directory/:provider`. The read and short origins do not expose it. It accepts a source-specific `Authorization: Bearer <token>`; it does not use browser sessions, set cookies, or support cross-origin browser clients. Forge compares SHA-256 digests in constant time against the configured current token and, during rotation, the previous token. Requests never access documents, grants, bots or other sources' identities or bindings. Removing or changing the affiliation of an owned member can still revoke that member's credentials and incompatible memberships or management rights elsewhere in Forge.

Responses from the directory router are JSON with `Cache-Control: no-store`; errors have the form `{ "error": { "code": "…", "message": "…" } }`. `401 unauthorized` includes `WWW-Authenticate: Bearer realm="forge-directory"`. Unknown or disabled sources, unmatched routes and missing target resources get `404 not_found`. A `PUT` requires `Content-Type: application/json` (`415 unsupported_media_type` otherwise), valid UTF-8 JSON with no unknown fields, and at most 256 KiB (`413 payload_too_large` otherwise). Invalid body, path or query inputs get `400 invalid_input`; the tables below describe conflicts (`409`) and unresolved references (`422`). Unexpected directory failures get `503 unavailable`.

**Keys.** Send the actual case-sensitive provider ID in the path. Percent-encode each variable path segment separately; Forge decodes each segment once. A subject has 1–255 Unicode code points and an external ID has 1–256; both must be well-formed and contain no NUL. The external type starts with a lowercase ASCII letter or digit followed by up to 31 lowercase ASCII letters, digits, underscores or hyphens. `validDirectoryPathKey` adds a restriction to `validDirectoryKey`: `.` and `..` cannot be external IDs in the Directory API, including in membership replacement bodies. They are also reserved subjects in the Directory API and for OIDC on directory-enabled providers. A URL may normalize a dot segment before routing, even if it is percent-encoded; change these identifiers at the source. Existing stored dot IDs remain usable as references in MCP, but cannot be synced through this API. Manage's **Link to directory source** also rejects CR and LF in a new external ID; use the API to create bindings for source IDs containing those characters.

#### Read endpoints

Paths below are relative to `/api/directory/:provider`. All three reads accept optional `cursor` and `limit`. Omit unspecified query parameters rather than sending empty values. Unknown or repeated parameters and invalid cursors get `400`. Pass the opaque `nextCursor` with the same source, endpoint and filters; `null` ends the list. Pages read live data, not a snapshot.

| GET path                                    | Filters and ordering                                                                                                 | Response                                                                                                                                                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/members`                                  | `status`: `all` (default), `active`, `removed`; by subject; limit 100 (max 200)                                      | `{ members, nextCursor }`; each member has `memberId`, `subject`, `name`, `email`, `affiliation`, `status`, `role`. `all` also includes pending humans.                                                   |
| `/groups`                                   | `status`: `all` (default), `active`, `archived`; optional exact `externalType`; by type then ID; limit 100 (max 200) | `{ groups, nextCursor }`; each group has `groupId`, `slug`, `name`, `kind`, `affiliation`, `status`, `binding`, `memberCount`. The count includes only active same-source humans of matching affiliation. |
| `/groups/:externalType/:externalId/members` | By subject; limit 200 (max 500)                                                                                      | `{ subjects, nextCursor }` for active same-source humans of matching affiliation; an archived group returns an empty list.                                                                                |

A directory group `binding` is `{ source, externalType, externalId, lastSyncedAt }`.

#### Write endpoints

The four `PUT` operations set the requested state, not deltas. Repeating a write does not create duplicate members, groups or memberships; it can update timestamps or append audit entries. Upserts return `201` on creation and `200` otherwise; replacements return `200` on success.

**`PUT /members/:subject`** accepts `name` (trimmed, 1–100 Unicode code points, no NUL), `affiliation` (`internal` or `external`), and `status` (`active` or `removed`). `email` is an optional nullable address used as metadata, never to match accounts; omitting it clears the member email. Optional `role: "member"` does not demote an active admin. `role: "admin"` returns `409 admin_not_allowed`.

- A new active subject gets a human member with no creator, a non-admin role (internal publisher or external viewer) and an identity with `last_login_at = 0`. A never-seen removed subject creates nothing and returns `{ memberId: null, subject, status: "removed", created: false }`. A retired subject returns `409 identity_retired`.
- A request to make an admin external returns `409 admin_cannot_be_external` and revokes an active admin's credentials without changing the role or affiliation. A request to remove the last active admin returns `409 last_admin_protected` without removing the admin. These checks are in D1, not a client preflight.
- Removal advances the member's generation, revokes sessions, OAuth access and API tokens, clears memberships and management rights, and invalidates unused invitations they created. Activating a pending or removed member gives a non-admin role; it does not restore credentials. An affiliation change cleans up incompatible memberships and management rights, and a change to external revokes personal API tokens.
- A regular response is `{ memberId, subject, name, affiliation, status, role, created }`, with `role` reported as `member` or `admin`.

**`PUT /groups/:externalType/:externalId`** accepts `name` (same limit as member names), `affiliation`, optional nullable `kind` (defaults to null), optional `status` (defaults to `active`), and optional `slugHint`. Only creation uses a valid slug hint; otherwise Forge derives a slug from kind and name (fallback `group`). Slugs are limited to 64 characters. To resolve collisions Forge tries numbered suffixes through `-100`, then a random six-character suffix. Upserts never alter the slug of an existing group. An affiliation change is rejected as `409 affiliation_immutable`.

- Creating an active group inserts the group and binding atomically. Archiving an unknown binding creates nothing and returns `{ archived: true, created: false }`.
- Archiving an existing group clears its memberships without deleting grants. Reactivation keeps the group ID and slug but does not restore memberships; send a replacement set to restore intended access.
- A regular response is `{ groupId, slug, name, kind, affiliation, status, binding, created }`.

**`PUT /groups/:externalType/:externalId/members`** replaces the entire membership set of an active group with `{"subjects":["subject-42"]}`. It returns `{ groupId, slug, added, removed, total }`. Missing target group: `404 not_found`; archived group: `409 group_archived`; unknown, inactive or different-source subject: `422 unprocessable`; affiliation mismatch: `409 affiliation_mismatch`.

**`PUT /members/:subject/groups`** replaces the entire set of this source's bound groups for an active member with `{"groups":[{"externalType":"team","externalId":"team-42"}]}`. Manual memberships and memberships outside the source's bindings are untouched. It returns `{ memberId, subject, added, removed, total }`. Missing member: `404 not_found`; inactive member or unknown binding: `422 unprocessable`; archived group or affiliation mismatch: `409 group_archived` or `409 affiliation_mismatch`.

Both replacement endpoints accept up to 5,000 entries before deduplication, and an empty array clears the addressed set. Validate and replace atomically: a refused set leaves membership unchanged. The limit applies to the whole set; sending successive chunks to the same endpoint replaces, rather than appends to, the previous chunk. Successful replacements record a `group.sync` event and update the sync timestamp for the addressed group or the groups in the requested member set.

### 4. OIDC sign-in and admission

OIDC does not synchronize groups. A pre-provisioned active member signs in with the same provider and subject and does not need an invitation. Successful sign-in updates the identity's verified email metadata and `last_login_at`. On a directory-enabled provider, OIDC does not overwrite the affiliation of an active member, but a verified external declaration for an admin still denies sign-in or revalidation and revokes credentials. Required claims and configured back-channel logout continue to apply.

`autoJoin` remains an optional fallback for a new subject that arrives before the first sync. It uses the OIDC affiliation declaration (or internal if no `internal` rule is configured) and the normal claims and admission checks. It does not reactivate a removed member. Only explicit directory activation or admin reinstatement can do that.

The legacy `ADMIN_EMAILS` rule can bootstrap an already active internal member on their first verified OIDC sign-in (`last_login_at = 0`) when their verified address is listed, the provider has not declared them external, the member has no recorded identity cutover, and D1 has neither an active admin nor a `member.bootstrap` event. Sign-in records the promotion and audit event atomically; later logins cannot reuse the rule.

### 5. Manage UI

**Groups** filters by kind, affiliation and status, and shows the directory source and binding on the detail page. Catalogue and access pickers organize eligible groups by kind. Existing archived grants remain visible with an archived badge but cannot be added or changed to grant access. A provider-owned group is read-only except for admin **Edit slug** and **Unlink from source**; it cannot be deleted directly, including legacy provider-owned groups without a binding.

An admin can **Link to directory source** from a manual group's detail. A duplicate binding is refused (`409`). Linking clears existing members and managers and revokes unused group invitations in the same change; unlinking clears memberships and detaches the binding and provider. Both preserve the group ID, slug and existing grants. Review the intended directory membership and grants before re-populating the group. Editing the slug preserves the binding and grants. Binding changes and slug edits are audited.

### 6. MCP

Internal members can call `list_groups` with `query`, `kind`, `status`, `source`, `externalType`, `externalId` and `cursor`; the default status is `active`. The response lists `slug`, `name`, `kind`, `affiliation`, `status`, `synced` and `binding`. The MCP binding contains the source, external type and external ID, or is null for a group without a binding. Legacy provider-owned groups can be `synced: true` without a binding.

`publish` (`audience.groups`) and `set_audience` (`groups`) accept either `{ group, access }` by slug or `{ externalGroup: { source, externalType, externalId }, access }` by binding. Forge resolves the selectors against current D1 state before writing and rejects unknown targets, duplicate targets (including mixed selectors for the same group), new or changed archived grants, and access above Reader for an external group. `set_audience` and a Manager's `get_artefact` report group grants with kind, status and binding metadata. `publish` reports the entry URL and revision; use `get_artefact` to inspect the resulting audience. See the [MCP guide](../mcp.md).

### 7. Rollout and rollback limits

Apply `0027` and `0028` before activating the directory-aware Worker. Remove `groupsClaim` from the new Worker configuration. Existing groups, grants and memberships survive migration but no longer reconcile at login. Wait for rollout to complete and review inherited memberships before relying on them or enabling directory writes. Do not send traffic back to an older Worker once directory-created groups or archived groups exist, or while depending on directory ownership of membership or affiliation: the old Worker does not enforce the new contract. Restore only with a plan to reconcile group grants, memberships and member state before reopening access. See [security and known limits](../security.md).

Acceptance criteria [C29–C33](../spec.md#16-acceptance-criteria) cover provisioning and revocation, group transitions, OIDC admission, Manage and MCP.
