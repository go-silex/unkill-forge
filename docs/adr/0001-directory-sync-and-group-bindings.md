# ADR-0001: Separate Directory Sync API and External Group Bindings from OIDC Sign-In

**Status:** Proposed (2026-12-16)

## Context

The OIDC-based design synchronizes external group memberships through a provider's `groupsClaim` during interactive browser sign-in or silent browser revalidation. It requires administrators to pre-create each synced group in Manage with a slug that matches the claim verbatim.

This coupling breaks down when Forge is paired with a business application that owns organizational units, teams, and client organizations:

1. **Slug overload.** Matching on `groups.slug` forces external applications to either tie authorization to mutable display names or encode opaque hashes as slugs, degrading Manage UI and MCP usability.
2. **Manual pre-creation and drift.** External groups cannot be provisioned, renamed, or archived automatically; unknown slugs are silently ignored.
3. **Flat claim ceiling and single namespace.** One `groupsClaim` array capped at 200 entries cannot represent distinct group categories (internal teams/units versus external client organizations) or administrators with access to more than 200 entities.
4. **Browser-bound freshness.** Memberships only refresh on interactive browser navigation. Partial access loss is invisible to MCP OAuth grants and personal API tokens until the next browser revalidation, and pre-login members never appear in groups before their first visit.
5. **Rigid source ownership.** `groups.provider` is fixed at creation, preventing a manual group created during onboarding or piloting from transitioning to a synced group without recreating grants.

## Decision

Split external integration into **two explicit seams** in `unkill-forge`:

1. **OIDC remains authentication (`AuthN`) only.** OIDC proves `(provider, subject)`, manages browser sessions, enforces `requireClaims`, handles `backchannel-logout`, and acts as an optional first-login safety net (`autoJoin` + `internal` affiliation rule) when a brand-new user arrives before directory propagation. Remove `groupsClaim` and claim-based group synchronization completely (clean cutover, no dual source of truth).
2. **Introduce a provider-scoped Directory Sync HTTP API (`/api/directory/:provider/*`)** on the manage host, paired with explicit **`group_bindings`** (`(source_id, external_type, external_id)` -> `group_id`) and flat group metadata (`kind`, `status`).

Core boundaries that do not change:

- **Strict affiliation isolation.** Every group remains strictly `internal` or `external` (immutable after creation). Mixed internal+external groups are prohibited so internal draft grants can never leak to external readers by accident.
- **Flat groups.** Forge stores no group hierarchy or inheritance. External applications project flat membership sets (for example, rolling up sub-units before pushing).
- **1:1 external mapping in the engine.** One external binding maps to one Forge group (`UNIQUE(group_id)` and `UNIQUE(source_id, external_type, external_id)`). Mapping rules live in the business application; Forge exposes manual `link` / `unlink` admin actions for migration.
- **D1 remains the live authorization store.** Every read, Manage, and MCP request continues to evaluate live D1 state.

## Considered Options

### Sync channel

- **Enriched OIDC claims only** (typed claims, higher cap, auto-creation at login): rejected. Still cannot pre-provision groups or members before first login, cannot propagate renames/archives, and cannot revoke partial group access for MCP/API token sessions without a browser round trip.
- **Forge pulling from external app APIs**: rejected. Forces the Forge engine to own outbound HTTP clients, per-app credentials, and polling schedules for heterogeneous upstream APIs.
- **SCIM 2.0 (RFC 7643/7644)**: rejected. Heavy filter/PATCH/schema surface designed for enterprise IdPs; awkward fit for Forge's `affiliation`, `kind`, `externalType`, and soft-archive invariants.
- **Selected: provider-scoped idempotent REST Directory Sync API (`PUT` mutations + paginated `GET` for diff/reconciliation).** Small, bounded surface, no server-side sync state machine, supports both real-time event pushes and periodic full diff/dry-run reconciliation without Worker payload limits.

### Directory API authentication

- **OIDC JWKS asymmetric client assertions**: rejected. Adds outbound JWKS fetch/cache dependency to directory writes and couples directory availability to OIDC key rotation.
- **Admin-issued D1 directory tokens**: rejected. Creates a bootstrapping chicken-and-egg before the first admin signs in and adds a separate secret-management UI.
- **Selected: per-provider Worker secret `DIRECTORY_<PROVIDER_ID>_TOKEN`** (plus optional `DIRECTORY_<PROVIDER_ID>_TOKEN_PREVIOUS` for zero-downtime rotation), compared in constant time via SHA-256. Aligns with `AUTH_<PROVIDER_ID>_CLIENT_SECRET` and works before first human sign-in.

### Group affiliation model

- **Mixed client+staff groups** (external members capped at `reader`, internal members granted `editor`): rejected. Blurs the visual and cognitive boundary between internal working groups and external audiences, creating a high-severity accidental disclosure risk.
- **Selected: strict `internal` vs `external` groups.** An application that wants both an external client group and a restricted internal team group for the same entity can project two distinct `external_type` bindings on the same `external_id`.

## Consequences

- **Breaking configuration change:** `groupsClaim` in `AUTH_PROVIDERS` is rejected by schema validation. Deployments that want synced groups enable `directorySync: true` on the provider and supply `DIRECTORY_<PROVIDER_ID>_TOKEN`.
- **Single source of truth for synced groups:** Once bound, a group's `name`, `status`, and `group_members` are owned exclusively by its directory source. Manage UI allows editing only its human `slug` or detaching (`unlink`).
- **Immediate revocation across all surfaces:** Removing a member or removing them from a group via the Directory API immediately updates D1, affecting browser sessions, MCP OAuth grants, and personal API tokens on the very next request.
- **One new HTTP surface:** `docs/spec.md` §2/§17 currently states "no HTTP API; MCP is the programmatic interface". The Directory Sync API is strictly a server-to-server identity/group provisioning seam, not a document or general management API; artefacts, revisions, shares, and short links remain Manage UI + MCP only.

---

## Normative Specification

### 1. Data Model (`migrations/0027_directory_sync.sql`)

#### 1.1 Schema changes

1. **`groups` table** gains:
   - `kind TEXT CHECK (kind IS NULL OR (length(kind) BETWEEN 1 AND 32 AND kind NOT GLOB '*[^a-z0-9-]*' AND kind NOT GLOB '-*' AND kind NOT GLOB '*-'))`
   - `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived'))`
   - `created_by TEXT REFERENCES members(id)` (**nullable**: `NULL` when created by a directory source).
   - `provider TEXT` is retained. It equals `group_bindings.source_id` for bound groups and is `NULL` for manual groups. Legacy claim-managed groups keep their original provider and memberships without inventing an external binding. Keeping `groups.provider` preserves source-scoped cleanup in `0025_identity_cutovers.sql` and compatibility with the previous Worker during rollout.

2. **D1-safe rebuild of `groups`** (required only because SQLite/D1 cannot `DROP NOT NULL` on `groups.created_by` in place, and D1 enforces `PRAGMA foreign_keys = ON` where `DROP TABLE` still fires `ON DELETE CASCADE`):
   - Enable `PRAGMA defer_foreign_keys = ON`.
   - Copy existing rows of `group_members`, `group_managers`, `invite_groups`, and `artefact_grants` into backup tables (`_m0027_*`) created and dropped within the migration transaction.
   - Create `groups_new` with the new columns and nullable `created_by`, copy `groups` into `groups_new` with `kind = NULL, status = 'active'`.
   - `DROP TABLE groups` and `ALTER TABLE groups_new RENAME TO groups`.
   - Re-insert every backed-up row into `group_members`, `group_managers`, `invite_groups`, and `artefact_grants`, then drop all `_m0027_*` tables.
   - Verify in automated `workerd` D1 migration tests that pre-existing groups, memberships, managers, group invitations, and artefact grants survive with zero row loss and zero `PRAGMA foreign_key_check` violations.

3. **`group_bindings` table** (strict 1:1):

```sql
CREATE TABLE group_bindings (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL CHECK (length(source_id) BETWEEN 1 AND 64),
  external_type TEXT NOT NULL CHECK (
    length(external_type) BETWEEN 1 AND 32
    AND external_type NOT GLOB '*[^a-z0-9_-]*'
  ),
  external_id TEXT NOT NULL CHECK (length(external_id) BETWEEN 1 AND 256),
  last_synced_at INTEGER NOT NULL,
  UNIQUE (source_id, external_type, external_id)
);
CREATE INDEX group_bindings_source ON group_bindings(source_id, external_type, external_id);
CREATE INDEX groups_kind_status ON groups(status, kind, slug);
```

4. **Database invariants (triggers):**
   - **Affiliation immutability:** `BEFORE UPDATE OF affiliation ON groups` raises `ABORT` if `NEW.affiliation <> OLD.affiliation`.
   - **Fail-closed archive cleanup:** `AFTER UPDATE OF status ON groups WHEN NEW.status = 'archived' AND OLD.status <> 'archived'` deletes all rows from `group_members` for `NEW.id` and records `group.member.remove` audit entries (system attribution, `member_id = NULL`).
   - **Binding/provider coherence:** triggers check that a binding matches its group's provider and prevent changing that provider while the binding exists. Core unlinks by deleting the binding, clearing the provider and deleting memberships in one transaction.
   - **No new access for archived groups:** Core rejects new or changed grants to archived groups and does not count archived groups toward effective access. Existing historical grants may be retained unchanged or removed.

5. **Pre-provisioned identities (`identities`):**
   - `identities.last_login_at` is `0` for directory-provisioned members who have not signed in yet (matching `0025_identity_cutovers.sql` convention).
   - `members.created_by` is already nullable (`0001_init.sql`); directory-created members use `created_by = NULL`, `kind = 'human'`, `role = 'publisher'` (internal member) or `'viewer'` (external member, read as non-admin member per §17.45).

---

### 2. Configuration

#### 2.1 Provider settings (`AUTH_PROVIDERS` in `src/provider-settings.ts`)

- **Removed:** `groupsClaim` (strict schema rejects it).
- **Added on `oidc` providers:** `directorySync: z.boolean().default(false)`.
  - Allowed only on non-`bootstrapAdmin`, non-`workspaceAdmins` OIDC providers.
  - When `directorySync: true`, startup validation requires Worker secret `DIRECTORY_<NORMALIZED_ID>_TOKEN` (minimum 32 UTF-8 bytes) and optionally reads `DIRECTORY_<NORMALIZED_ID>_TOKEN_PREVIOUS` (same minimum length if set), where `<NORMALIZED_ID>` uses the same normalization rule as `providerSecretName()` (`id.toUpperCase().replace(/[^A-Z0-9]/g, '_')`).

#### 2.2 Instance settings (`src/settings.ts`)

- **`GROUP_KINDS`** (optional JSON var, default `[]`):

```ts
z.array(
  z.strictObject({
    id: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/),
    label: z.strictObject({
      en: z.string().trim().min(1).max(40),
      fr: z.string().trim().min(1).max(40),
    }),
  }),
).max(20) // unique `id` values
```

- Groups whose `kind` matches a configured entry display the localized label; groups with an unconfigured `kind` fall back to displaying the raw `kind` identifier; groups with `kind = null` appear under the default uncategorized / manual label.
- **`ALLOW_MANUAL_GROUPS`** (optional boolean var `'true' | 'false'`, default `'true'`):
  - When `'false'`, Manage UI hides manual group creation and `POST /groups` rejects creating manual groups (`403`). Existing manual groups remain inspectable, manageable, deletable, or eligible for `link`.

---

### 3. Directory Sync HTTP API

Mounted **only on the manage origin** under `/api/directory/:provider/*`. Requests on the read or short origin return `404`.

#### 3.1 Authentication, transport, and scoping

- Every request requires `Authorization: Bearer <token>`.
- Token is compared in constant time (SHA-256 digest equality) against `DIRECTORY_<PROVIDER>_TOKEN` and, if configured, `DIRECTORY_<PROVIDER>_TOKEN_PREVIOUS`.
- Unknown provider or provider with `directorySync: false` -> `404` (never leaks configuration).
- Missing or invalid token -> `401` (`WWW-Authenticate: Bearer realm="forge-directory"`).
- Responses are always `application/json; charset=utf-8` with `Cache-Control: no-store`.
- `PUT` requests require `Content-Type: application/json` and are capped at **256 KiB** body size (`413` above limit).
- No cookies are read or set; browser CORS is disabled (server-to-server only).
- Strict source isolation: every read and write is unconditionally scoped to `:provider`. The API cannot access artefacts, artefact grants, share links, short links, manual groups (except via explicit admin `link`), bots, or entities belonging to any other provider.

#### 3.2 Error envelope

All non-2xx responses use:

```json
{ "error": { "code": "<machine_code>", "message": "<concise_reason>" } }
```

Standard error codes: `unauthorized` (`401`), `not_found` (`404`), `invalid_input` (`400`), `payload_too_large` (`413`), `unprocessable` (`422`), `conflict` (`409`).

#### 3.3 Endpoints

All `PUT` endpoints are **idempotent**.

| Method & Path                                                                          | Purpose                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/directory/:provider/members?cursor=&limit=&status=`                          | Paginated list of human members bound to `:provider` (default `limit=100`, max `200`, ordered by `subject` ASC). `status` filter: `active`, `removed`, or `all` (default `all`). Returns `{ members: [...], nextCursor: string \| null }`.                                  |
| `PUT /api/directory/:provider/members/:subject`                                        | Pre-provision or update a member of `:provider`.                                                                                                                                                                                                                            |
| `GET /api/directory/:provider/groups?cursor=&limit=&externalType=&status=`             | Paginated list of groups bound to `:provider` (default `limit=100`, max `200`, ordered by `(external_type, external_id)` ASC). Returns `{ groups: [...], nextCursor: string \| null }` including current member `subjects` count (or paginated via group members endpoint). |
| `GET /api/directory/:provider/groups/:externalType/:externalId/members?cursor=&limit=` | Paginated list of member `subjects` in the bound group (default `limit=200`, max `500`, ordered by `subject` ASC).                                                                                                                                                          |
| `PUT /api/directory/:provider/groups/:externalType/:externalId`                        | Create, update, archive, or reactivate a bound group.                                                                                                                                                                                                                       |
| `PUT /api/directory/:provider/groups/:externalType/:externalId/members`                | Atomically replace the complete member set of one active bound group.                                                                                                                                                                                                       |
| `PUT /api/directory/:provider/members/:subject/groups`                                 | Atomically replace the complete set of `:provider`-bound groups for one active member.                                                                                                                                                                                      |

#### 3.4 Endpoint contracts & invariants

##### `PUT /api/directory/:provider/members/:subject`

Request body:

```json
{
  "name": "Ada Lovelace",
  "email": "ada@example.com",
  "affiliation": "internal",
  "status": "active"
}
```

- `subject`: path param, 1–255 non-empty UTF-8 characters (URL-decoded once).
- `name`: required trimmed string, 1–100 chars.
- `email`: optional nullable email string (informational only; **never** used to match or link identities).
- `affiliation`: `'internal' | 'external'`.
- `status`: `'active' | 'removed'`.
- Behavior:
  - **Retired subject** (present in `identity_cutovers.source_provider/source_subject`) -> `409 conflict` (`identity_retired`).
  - **New subject with `status: 'active'`** -> creates `members` (`kind='human'`, `role='publisher'` if internal else `'viewer'`, `created_by=NULL`) + `identities` (`last_login_at=0`). Returns `201`.
  - **New subject with `status: 'removed'`** -> idempotent no-op returning `200` (does not create a phantom row).
  - **Existing member**:
    - Never promotes a member to `admin` and never demotes an `admin` role directly (except via `status: 'removed'` below).
    - If the target has role `admin` and `affiliation === 'external'` -> **refuse `409 conflict` (`admin_cannot_be_external`)**. Revoke active admins' credentials, consistent with `denyExternalAdmin`; removal has already revoked a removed admin's credentials.
    - If `status: 'removed'`:
      - If target is the **last active admin** -> **`409 conflict` (`last_admin_protected`)**; makes no state change.
      - Otherwise (including when target is an `admin` and at least one other active `admin` exists) -> runs atomic removal in D1: sets `status='removed'`, `removed_at=now`, `generation++`, revokes all sessions, OAuth grants, API tokens, removes all group memberships & group manager rows, and revokes unused invitations created by the member.
    - If `status: 'active'` on a previously `removed` or `pending` member -> reinstates/activates with the supplied `name` and `affiliation` and a non-admin role (credentials remain revoked; member signs in fresh). The directory cannot restore active admin rights.
    - If `affiliation` changes (`internal <-> external`) -> triggers existing `clean_member_groups` and `revoke_viewer_tokens` cleanup atomically.
- Response (`200` / `201`): `{ memberId, subject, name, affiliation, status, role: 'admin' | 'member', created: boolean }`.

##### `PUT /api/directory/:provider/groups/:externalType/:externalId`

Request body:

```json
{
  "name": "Engineering",
  "kind": "unit",
  "affiliation": "internal",
  "slugHint": "unit-engineering",
  "status": "active"
}
```

- `externalType`: `^[a-z0-9][a-z0-9_-]{0,31}$`.
- `externalId`: 1–256 non-empty chars (URL-decoded once).
- `name`: required trimmed string, 1–100 chars.
- `kind`: optional nullable `^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$`.
- `affiliation`: `'internal' | 'external'`.
- `slugHint`: optional valid slug candidate used **only on creation**; ignored on updates.
- `status`: `'active' | 'archived'` (default `'active'`).
- Behavior:
  - **New binding**:
    - If `status: 'archived'` -> idempotent no-op returning `200` (`archived: true, created: false`), no empty archived row created.
    - Derives human `slug` from `slugHint` (if provided and valid) else slugified `${kind ? kind + '-' : ''}${name}` (fallback `group`), truncated to 64 chars, deduplicated atomically with `-2`, `-3`, … suffixes on collision (bounded retry loop; falls back to random 6-char suffix if sequential suffixes saturate).
    - Inserts `groups` (`created_by = NULL`, `provider = :provider`) + `group_bindings` in one D1 transaction. Returns `201`.
  - **Existing binding**:
    - If `affiliation !== existing.affiliation` -> **`409 conflict` (`affiliation_immutable`)**.
    - Updates `groups.name`, `groups.kind`, `groups.status`, and `group_bindings.last_synced_at`. **Never changes `groups.slug`**.
    - Transition `active -> archived`: DB trigger atomically empties `group_members` and audits removals; `artefact_grants` remain untouched for audit history.
    - Transition `archived -> active`: reactivates the same `group_id` and `slug` idempotently.
- Response (`200` / `201`): `{ groupId, slug, name, kind, affiliation, status, binding: { source, externalType, externalId, lastSyncedAt }, created: boolean }`.

##### `PUT /api/directory/:provider/groups/:externalType/:externalId/members`

Request body:

```json
{ "subjects": ["user_1", "user_2"] }
```

- `subjects`: array of unique subject strings (deduplicated; capped at 5,000 per request; if a group exceeds 5,000 members, document batching or raise cap if needed — D1 batching executes in chunks of ≤100 parameters per statement).
- Behavior:
  - Missing binding -> `404 not_found`.
  - Bound group has `status = 'archived'` -> **`409 conflict` (`group_archived`)**.
  - Any `subject` not found in `identities(provider = :provider)` or whose member is not `status = 'active'` -> **`422 unprocessable`** listing unknown/inactive subjects (no partial write).
  - Any resolved member whose `affiliation !== group.affiliation` -> **`409 conflict` (`affiliation_mismatch`)** listing mismatched subjects (no partial write).
  - Otherwise computes diff (`added`, `removed`), applies inserts/deletes in `group_members` (`added_by = NULL`), updates `group_bindings.last_synced_at`, and writes one `group.sync` audit entry.
- Response (`200`): `{ groupId, slug, added: number, removed: number, total: number }`.

##### `PUT /api/directory/:provider/members/:subject/groups`

Request body:

```json
{
  "groups": [{ "externalType": "unit", "externalId": "u_42" }]
}
```

- Replaces all `:provider`-bound group memberships for one active member in a single atomic operation (manual groups and groups from other providers are untouched).
- Validates: member exists and is `active` (`404`/`422`), every referenced binding exists under `:provider` (`422`), every referenced group is `active` (`409 group_archived`), and matches `member.affiliation` (`409 affiliation_mismatch`).
- Response (`200`): `{ memberId, subject, added: number, removed: number, total: number }`.

---

### 4. OIDC Sign-In & Admission Interaction

- Remove `groupsClaim` parsing and group synchronization during sign-in and revalidation. Keep affiliation application when an OIDC provider declares `internal: { domains }` or `internal: { claim }`.
- **Pre-provisioned member sign-in:** when `(provider, subject)` already exists in `identities` (with `last_login_at = 0` from Directory API), OIDC sign-in updates `email`, `email_verified`, `last_login_at`, and creates a session directly without consuming an invite.
- **First-admin bootstrap guard (`ADMIN_EMAILS`):** if an operator runs Directory Sync before the first human administrator signs in, `ADMIN_EMAILS` may promote an existing pre-provisioned active internal member on their very first verified-email OIDC sign-in (`last_login_at = 0`, `affiliation = 'internal'`, `email_verified = 1`, `status = 'active'`) **only** while the instance has zero active admins and zero `member.bootstrap` events in `audit_log`. Once bootstrapped (or once `last_login_at > 0`), `ADMIN_EMAILS` never promotes again.
- **First-login race safety net:** if a brand-new `(provider, subject)` signs in before the Directory push lands and the provider sets `autoJoin: true`, OIDC admits them as `active` with the affiliation declared by `internal` (or `internal` if no rule is set). Subsequent Directory API calls take authority over `name`, `affiliation`, `status`, and groups.
- **Removed member protection:** a member set to `status = 'removed'` (by admin or Directory API) is **never** re-admitted by OIDC `autoJoin` or bootstrap; only an admin reinstatement or a Directory API `PUT /members/:subject` with `status: 'active'` restores access.
- **Affiliation precedence:** on providers with `directorySync: true`, OIDC revalidation still checks `requireClaims` and `backchannel-logout` still ends sessions/grants, while `internal: { claim }` continues to guard against `external` admins (`denyExternalAdmin`). Once Directory API is active, the external app keeps the OIDC `internal` claim consistent with the Directory API `affiliation`.

---

### 5. Manage UI Contract

- **Catalogue & Groups filtering by `kind`:**
  - `/groups`: displays `kind` badge (localized via `GROUP_KINDS`), `affiliation`, source badge (`Manual` or provider label), `status` (`Archived` tab/filter collapsed or toggled separately from active groups), and member count. Filterable by `kind`, `affiliation`, and `status`.
  - Artefact access editor (`/artefacts/:slug`) and catalogue group filter (`/artefacts`): group pickers group or tag options by `kind` and exclude `archived` groups from adding new grants.
  - On an artefact that retains a historical grant to an `archived` group: render it with an explicit "Archived · no active access" badge and a remove action; submitting an updated grant list without it drops the row, and submitting a new grant targeting an `archived` group is rejected (`400`).
- **Synced group detail (`/groups/:slug`):**
  - Displays binding metadata (`source`, `externalType`, `externalId`, `lastSyncedAt`), `kind`, `status`, and read-only member list.
  - No manual add/remove member controls, no group invitations, no `group_managers`, and **no direct `delete`** (refused in Core for any group with `provider IS NOT NULL`; a bound group must be archived by its directory source or unlinked first so `artefact_grants` cannot be accidentally cascade-deleted).
  - Admin controls on synced group:
    - **Edit slug** (validates slug uniqueness & format, preserves `id`, `group_bindings`, `artefact_grants`, audits `group.rekey`).
    - **Unlink** (requires explicit confirmation): detaches `group_bindings`, sets `groups.provider = NULL`, **empties `group_members` fail-closed**, preserves `artefact_grants` and `slug`, audits `group.unlink`.
- **Manual group detail (`/groups/:slug`):**
  - Unchanged member/manager/invite workflows.
  - When at least one OIDC provider has `directorySync: true`, admin sees a **Link to directory source** action (`source`, `externalType`, `externalId`):
    - Rejects if `(source, externalType, externalId)` is already bound (`409`).
    - Attaches `group_bindings`, sets `groups.provider = source`, revokes all unused group invitations targeting the group, removes all `group_managers` on the group, preserves `id`, `slug`, and `artefact_grants`, and audits `group.link`.
    - Existing manual `group_members` are cleared on `link` (or replaced on the next directory sync — **clearing immediately on `link` is fail-closed** so unverified manual members do not linger if the first sync is delayed; document clearly in confirmation prompt).
- **Manual group creation guard (`ALLOW_MANUAL_GROUPS=false`):**
  - Hides the "New group" form on `/groups` and refuses manual group creation requests with `403`.
- **Bilingual copy:** all new UI labels, badges, confirmations, and errors ship in both English and French (`src/i18n.ts` / dedicated i18n module to stay under the 300-line file cap).

---

### 6. MCP Surface Contract

- **`list_groups`** (internal members only):
  - Inputs: `query?` (max 100), `kind?` (slug pattern), `status?` (`'active' | 'archived' | 'all'`, default `'active'`), `source?`, `externalType?`, `externalId?`, `cursor?`.
  - Each returned group item:

    ```json
    {
      "slug": "unit-engineering",
      "name": "Engineering",
      "kind": "unit",
      "affiliation": "internal",
      "status": "active",
      "synced": true,
      "binding": {
        "source": "company-idp",
        "externalType": "unit",
        "externalId": "u_42"
      }
    }
    ```

    (`binding: null` and `synced: false` for manual groups.)
- **`publish` (`audience.groups`) & `set_audience` (`groups`)**:
  - Each group grant entry is a strict union:
    - `{ group: string, access: 'reader' | 'editor' | 'manager' }`, **or**
    - `{ externalGroup: { source: string, externalType: string, externalId: string }, access: 'reader' | 'editor' | 'manager' }`.
  - Resolution runs inside the same Core D1 transaction.
  - Duplicate resolution to the same `group_id` (even if specified once by `group` and once by `externalGroup`) is rejected as `invalid_input`.
  - Unknown slug or unknown binding -> `invalid_input`.
  - Target group with `status = 'archived'` -> `invalid_input` (`cannot grant access to an archived group`).
  - Target group with `affiliation = 'external'` and `access !== 'reader'` -> `invalid_input` (unchanged).
  - Returned grants include `group` (slug), `name`, `affiliation`, `kind`, `status`, `access`, and `binding` (when synced).
- **`get_artefact` (Managers)**: returned `groups` grants include `kind`, `status`, and `binding` so agents can inspect archived grants and external bindings without extra round trips.

---

### 7. Security Invariants & Rollout/Rollback Limits

1. **No privilege escalation via Directory API:** the API cannot create, promote, or nominate `admin` members, cannot set an admin's affiliation to `external`, and cannot remove the last active admin (`409`).
2. **Strict source isolation:** a bearer token for provider `A` can only observe or mutate members bound to `A` and groups bound to `A`.
3. **No email-based identity matching:** all member operations address immutable `(provider, subject)`.
4. **Fail-closed transitions:** `archived` group, `unlink`, `link`, and member `removed` immediately drop memberships in D1; member `removed` atomically revokes sessions, OAuth grants, API tokens, and advances `generation`.
5. **Constant-time secret verification:** directory tokens are hashed with SHA-256 and compared with `crypto.subtle.timingSafeEqual`.
6. **Rollout & rollback window:**
   - Apply `0027_directory_sync.sql` before deploying the new Worker. Existing groups keep `provider`, `slug`, `name`, `affiliation`, and all grants/memberships; the previous Worker can still use the schema during rollout. Remove `groupsClaim` from the new Worker configuration. Review preserved memberships before serving traffic: OIDC no longer reconciles them.
   - Do not roll back to a Worker older than `0027` once `archived` groups or directory-created groups (`created_by IS NULL`) exist: an older Worker ignores `groups.status` and would allow adding new grants to archived groups.

---

### 8. Acceptance Criteria (extending `docs/spec.md` §16)

- **C29 (Directory API members & revocation):** A provider with `directorySync: true` authenticates with `DIRECTORY_<ID>_TOKEN` (and seamlessly rotates via `_PREVIOUS`), pre-provisions internal and external members by `(provider, subject)` before first login, updates names/affiliations, and removes a member — immediately invalidating their browser session, MCP OAuth grant, personal API tokens, and group memberships on the next request. Attempting to create/promote an admin, turn an admin external, or remove the last active admin is refused (`409`).
- **C30 (Directory API groups, bindings & fail-closed archive):** Upserting a bound group creates a stable human slug (deduplicated on collision) and stores `(source_id, external_type, external_id)` with `kind`. Renaming in the source updates `name` without changing `slug`. Changing `affiliation` is refused (`409`). Replacing memberships via either group or member endpoint rejects unknown/inactive subjects (`422`) and affiliation mismatches (`409`) without partial writes. Archiving a group immediately empties its memberships, preserves `artefact_grants` for audit, blocks new grants (`400`/`invalid_input`), and reactivates cleanly on a subsequent active upsert.
- **C31 (OIDC clean cutover, bootstrap & first-login safety net):** Configuring `groupsClaim` fails startup validation. Pre-provisioned members sign in over OIDC without consuming invites; on a fresh instance with zero active admins and no prior `member.bootstrap`, `ADMIN_EMAILS` promotes a pre-provisioned active internal member on their first verified-email login (`last_login_at = 0`). A new user signing in via OIDC with `autoJoin: true` before the initial directory push is admitted with declared affiliation; a member marked `removed` by the Directory API is never re-admitted by OIDC.
- **C32 (Manage UI: `kind`, `link`/`unlink`, slug edit, `ALLOW_MANUAL_GROUPS`):** Manage filters groups and pickers by `GROUP_KINDS` in EN and FR, displays archived grants with a badge while blocking new grants to archived groups, locks synced group members/name/status read-only and refuses direct `delete` on bound groups, lets admins edit a synced group's slug, `link` a manual group to a binding (revoking manual invites/managers and clearing unverified members while keeping grants), `unlink` fail-closed, and disables manual creation when `ALLOW_MANUAL_GROUPS=false`.
- **C33 (MCP external group resolution):** `list_groups` filters by `kind`, `status`, and external binding metadata. `publish` and `set_audience` accept either `group` (slug) or `externalGroup` (`{ source, externalType, externalId }`), reject archived groups and duplicate targets, and return `kind`, `status`, and `binding` in audience responses.

---

## Delivery Slicing Plan (`unkill-forge`)

Each slice stays at or below Tier L, respects the 300-line source cap (`bun run check:file-length`), keeps migrations append-only (`bun run check:migrations`), and ships with focused `workerd` tests and coverage floors.

| Slice                                                                    | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Tier                         | Depends on | Key files & verification                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F1 — Schema, Core Group Bindings, ADR & Cutover**                      | Ship `docs/adr/0001-directory-sync-and-group-bindings.md` + `migrations/0027_directory_sync.sql` (D1-safe rebuild + `group_bindings` + triggers); remove `groupsClaim` & claim-based group sync; add `directorySync`, `GROUP_KINDS`, `ALLOW_MANUAL_GROUPS` in config/settings; allow one-time `ADMIN_EMAILS` bootstrap on pre-provisioned `last_login_at = 0` internal member; refuse direct `delete` on bound groups; core modules `src/core/directory-members.ts`, `src/core/directory-groups.ts`, `src/core/group-bindings.ts`; update `artefact-grants.ts` to block grants to `archived` groups. | **L** (migration + ACL/auth) | —          | Migration round-trip test proving 0 lost rows on `artefact_grants`/`group_members`/`group_managers`/`invite_groups`; unit/workerd tests for C31 core invariants + triggers; `check:migrations`, `check:file-length`, `typecheck`, `test:coverage`. |
| **F2 — Directory Sync HTTP API**                                         | Constant-time token auth (`DIRECTORY_<ID>_TOKEN` + `_PREVIOUS`); route module `src/manage/directory/` mounted on manage origin only; all 7 `GET`/`PUT` endpoints with Zod validation, body-size limits, pagination, error envelope, and audit logging.                                                                                                                                                                                                                                                                                                                                               | **L** (auth + ACL surface)   | F1         | Full HTTP workerd suite covering C29 & C30 (auth, rotation, cross-source isolation, pre-provisioning, immediate MCP/token/session revocation, last-admin `409`, affiliation immutability, archive/reactivate, pagination diff).                    |
| **F3 — Manage UI (`kind`, `link`/`unlink`, slug edit, archived badges)** | `GROUP_KINDS` filtering on `/groups`, `/artefacts`, and artefact access editor; read-only synced group detail with binding metadata, slug editor, and `unlink`; `link` workflow on manual groups; `ALLOW_MANUAL_GROUPS=false` enforcement; EN/FR copy in i18n.                                                                                                                                                                                                                                                                                                                                       | **M**                        | F1         | `test/synced-groups-ui.test.ts` rewrite + new Manage UI tests for C32 (both EN & FR, CSRF/origin checks, stale form ID binding); visual regression check (`test:visual`).                                                                          |
| **F4 — MCP External Group Resolution**                                   | Extend `list_groups` inputs/output (`kind`, `status`, `binding`, filters); extend `publish`, `set_audience`, and `get_artefact` for `externalGroup` union resolution and archived-group rejection; update `src/manage/mcp/instructions.ts` if needed.                                                                                                                                                                                                                                                                                                                                                | **M**                        | F1         | MCP workerd tests covering C33 (slug vs `externalGroup`, duplicate detection, archived rejection, external-group `editor` refusal, pagination).                                                                                                    |
| **F5 — Docs & Public Guides Cutover**                                    | Update `docs/spec.md` (replace `groupsClaim`, document Directory API & C29–C33), `docs/architecture.md`, `docs/security.md`, `docs/mcp.md`, `docs/self-hosting.md` (Directory Sync setup, secret rotation, `GROUP_KINDS`, `ALLOW_MANUAL_GROUPS`), and `CHANGELOG.md`; mark this ADR `accepted`.                                                                                                                                                                                                                                                                                                      | **S** (docs only)            | F2, F3, F4 | `lint`, `knip`, verify public-safety (zero private names/hosts) and doc cross-links.                                                                                                                                                               |
