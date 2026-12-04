# Forge architecture

Forge is one Cloudflare Worker per team. `src/index.ts` validates configuration and dispatches by exact HTTPS origin before handling a request. The deploy template starts without public routes; [self-hosting](self-hosting.md) explains how to attach the read and manage origins and the optional `SHORT_ORIGIN` with Custom Domains.

| Boundary                     | Responsibility                                                                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read origin, `src/read/`     | Delivers published files and the landing page, serves `/a/<slug>/` and `/s/<slug>/<key>/`, and redeems private read handoffs. It never hosts management.                              |
| Manage origin, `src/manage/` | Sign-in, UI, OAuth, MCP, streamed uploads and read handoffs. It does not serve artefacts as web content; authorized MCP `read_file` can return file text.                             |
| Short origin, `src/short/`   | Optional public code redirects, branded error pages and assets. No artefact delivery or management.                                                                                   |
| Core, `src/core/`            | Holds role and lifecycle policy, D1 queries, publish compare-and-set, guarded R2 I/O and scheduled maintenance. Adapters translate HTTP/MCP messages; they do not own the data model. |

| Binding        | What it stores                                                                                                                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1, `DB`       | Identity, membership, groups and invitation scope, sessions, hashed credentials, artefact heads, revisions and files, upload receipts, links, aliases, auditing and purge state. It is the live authorization source. Versioned schema lives in `migrations/`. |
| R2, `BLOBS`    | Private bytes at `blobs/<sha256>`, shared across revisions and artefacts, plus transient `upload-verification/` copies with their own bucket lifecycle rule. There are no publicly readable object URLs.                                                       |
| KV, `OAUTH_KV` | OAuth client, grant and token state managed by the OAuth provider. KV is eventually consistent; live membership and OAuth replay/revocation checks are in D1.                                                                                                  |

## Request flows

1. **Read:** resolve an artefact or alias and enforce the requested canonical or share access mode in D1. A private canonical read needs the live per-artefact access of the active member; a denied active member sees the same response as for a missing artefact. Without a private read session, a top-level navigation hands off to the manage origin to sign in. The manage origin posts a single-use, browser-bound code back to the read origin. The read cookie is host-only and tied to the live manage session. An allowed read resolves the file at the head and streams it from R2 (single byte range when supported). Public conditional responses still recheck access; private and share content is not cached.
2. **Publish:** OAuth or an API token authenticates to the manage host. Creating an artefact requires internal affiliation; editing one needs Editor access and changing its audience needs Manager access. Inline bytes are hashed and stored in R2 first; alternatively a capability PUT streams and verifies a binary before `publish` can use its upload ID. One D1 batch checks live access, slug and head, writes the revision and manifest, consumes uploads, applies any audience change, advances the head, audits and prunes up to two outdated revisions. A retry never partially publishes a head. A retained revision can be restored by copying references, not bytes.
3. **Delete:** soft deletion immediately hides canonical and share reads and reserves the slug. An administrator can restore during the 30-day window if purge has not started. Renames and aliases bind to stable artefact IDs so old URLs do not resolve to an unrelated artefact that later reuses a slug.
4. **Short links:** `core/short-links.ts` manages codes and targets; `core/short-redirect.ts` resolves active targets; `core/visits.ts` classifies visits and aggregates statistics. On a `GET` redirect, the short adapter uses `waitUntil` to record the visit in the background without delaying the response. The visit and counter increments share one D1 batch; a recording failure does not change the redirect.
5. **Share-link visits:** once a qualifying `GET` under `/s/` is answered with the file (`200` or `206`), the read host records the visit in the background with `waitUntil`. A single D1 batch inserts the visit and advances the link's totals and first and last visit times. A failed write does not change the response. See [what counts](security.md#browser-origins-and-bearer-links).
6. **Group admission:** the login callback claims an unused, unexpired invitation and applies new-member admission and manual memberships in one D1 batch. It rechecks the creator's current authority, the invitee's status and affiliation, and the sign-in flow's removal watermark. An active member who joins matching groups keeps their role and affiliation.

## Manage UI

Server-rendered Hono pages share audience-aware navigation. Active members browse only readable artefacts under `/artefacts` and can connect a client at `/connect`. Internal members can discover groups, manage personal tokens at `/tokens` and use `/links` when a short host is configured. Admins manage groups and member admission, robots, inactive owners, aliases, and deleted artefacts or purge progress. Group managers can inspect and remove members and issue invitations for their own groups. Sign-in, invite entry, pending access and OAuth consent use the same manage origin.

On an artefact's detail page, Editors manage content, Managers manage its audience, share links and lifecycle, and only its owner or an admin can transfer it. Share statistics are restricted to Managers, and never display the bearer key. A short link backed by a share link is likewise visible only to the artefact's Managers.

An artefact form submits the displayed stable ID with the slug. Most mutations redirect to a destination-bound, one-use D1 flash; only the continuation ID goes in the URL. A valid document navigation consumes it and can display a previously sealed secret. See [UI security](security.md#manage-ui-forms-and-one-use-notices) for the two-minute lifetime, access checks and referrer policy.

## Maintenance

The daily 03:00 UTC trigger calls core with a cutoff no later than the current time. Every task gets its turn despite earlier failures; the event fails at the end if any task failed. Logs contain task names and counts, not binding errors or credentials. Work advances in pages across runs; cleanup is not the authority for credential validity.

- **Login flows, uploads, invite contexts and invites:** Remove up to 128 rows per table at or before recorded expiry. Upload cleanup never deletes R2 objects; a claimed PUT gets a separate one-hour streaming window.
- **Sessions, handoffs, OAuth consents and UI flashes:** Remove up to 128 rows per table at least one day after expiry, without extending authorization. Children drain before parent sessions and invites to avoid unbounded cascades.
- **Identity and OAuth grant revocations:** Remove up to 128 markers per table at least eight days old. This covers the seven-day OAuth grant cap plus authorization-code lifetime and clock margin. Browser session revocation is recorded directly on the session.
- **History:** Visit at most 64 artefacts and prune up to two outdated live revisions in D1 per run. Live read/restore cutoff and at-publish pruning remain in force. Keep soft-deleted manifests until restore or purge so purge can stage their hashes.
- **Deleted artefacts:** Register up to eight artefacts soft-deleted strictly more than 30 days ago. Advance up to three purge steps, oldest attempt first, including registered admin purges that already removed their artefact rows.

Issuing a consent form removes up to 16 of the oldest expired consent rows before checking capacity for the new form in the same transaction.

The schedule reserves 14 D1 calls for sweeps and 10 per purge step, capped at 45 calls, including failed attempts (each D1 batch is one call). A lone job can progress three pages per run, but queued jobs share that rate. Each step removes at most 256 rows per dependent table and processes at most 64 candidate blob hashes. Thirty days marks eligibility, not a deadline for physical deletion.

Share-link visits are kept while the link row exists, including after revocation. Purge drains visits in bounded steps before deleting their share links.

With `COVER_BROWSER` bound, each successful revision commit starts a cover attempt in the background for that exact head, without delaying the publication response. A separate five-minute trigger recovers missed attempts, discovers up to 64 existing artefacts by stable ID and inspects up to five due heads. It captures at most one HTML entry per run. Both paths respect valid supplied covers and share the same lease and retry backoff. The cover is tied to the live artefact ID and revision; a stale attempt cannot attach to a later head. Chromium runs in a fresh, network-restricted session. D1 stores at most one generated JPEG (≤1 MiB) per artefact, outside its manifest. Hard purge removes that row with the artefact; no derivative objects are left in R2.

## Why purge has a fence

A registered job owns the slug across requests. Core stages hashes as it removes at most 256 manifest rows per step and likewise bounds each share, redirect and revision cleanup page. After hard deletion of the artefact, it processes at most 64 candidate hashes per step. A D1 transaction claims only hashes with no file or unexpired stored upload reference. While a claim is held, D1 prevents new references; a global epoch rejects a publish or upload verification that overlapped the purge even if the claim was released before commit. R2 deletion is attempted only for hashes the step still owns. Leases and durable candidates allow resuming a failed or interrupted job without losing the remaining work. Registration and completion are audited separately; scheduled steps have no human actor.

Pruning and upload expiry can leave orphaned bytes. There is no general blob garbage collector, and `upload-verification/` is outside the purge protocol. See [security and known limits](security.md#storage-and-purge) for failure modes and rollout constraints. For schemas, access rules and edge cases, read [the spec](spec.md).
