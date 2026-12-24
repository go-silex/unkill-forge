# Delegated conformance evidence

This page maps the scenarios of [ADR-0002 §10](adr/0002-delegated-authorization-contract.md#10-conformance)
to the tests that observe them, and says what they do not show. They cover contract version 1 on
synthetic data. They qualify no installation and no provider. What a release supports is in
[Starting delegated mode](delegated-operations.md#starting-delegated-mode).

Run them with:

```sh
bunx vitest run test/delegated-startup.test.ts test/authority-settings.test.ts \
  test/delegated-conformance.test.ts test/delegated-conformance-identity.test.ts test/delegated-openings.test.ts \
  test/delegated-catalogue-interruption.test.ts test/delegated-catalogue-continuation.test.ts
bun test ./scripts/deploy.test.ts
bun run test:visual
```

## The fixture

[`conformance-fixture.ts`](../test/conformance-fixture.ts) extends the
[delegated operation harness](../test/delegated-operation-harness.ts) with a synthetic application that
owns people, services and a team, division and organization. Its changes are transactions: only committed
state is ever answered. One person then acts through three clients:

- **browser:** a session signed in through the synthetic identity source, on Manage pages and forms;
- **connection:** an MCP connection the person consented to;
- **token:** a personal API token created in Manage, on the same MCP transport.

Forge has no management HTTP API, so "API" means that third client. Sign-in, consent and every request of
these clients enter through the Worker's own entry point, which admits the delegated configuration from its
environment as in a deployment: no switch or setting exists for tests. The database and storage are those
of the local Workers runtime. Concurrent cases are ordered by signals, and deadlines by
a controlled clock. After every test of the two conformance suites, each lookup must have exactly one audit entry with the fields of
§7 and no group, label, administration fact or credential.

## Scenarios

"Channels" names the clients that observe the scenario. Refusals of a write are also checked against the
stored rows and objects, which must not change.

| #   | Scenario                   | Observed on Forge                                                                                                                                                                                                          | Channels                                       | Tests                                                                                                                       |
| --- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | Committed withdrawal       | A lost team, division or organization membership ends the next operation; a second grant still works                                                                                                                       | All three                                      | [`delegated-conformance`][c]                                                                                                |
| 2   | Rollback                   | Access is unchanged during and after the transaction                                                                                                                                                                       | All three                                      | [`delegated-conformance`][c]                                                                                                |
| 3   | In flight                  | A write held at its commit finishes after the withdrawal; its retry and the next read are refused under new operation IDs                                                                                                  | All three                                      | [`delegated-conformance`][c]                                                                                                |
| 4   | Preparation vs publication | The publication is refused, and changes no row, stored object or upload                                                                                                                                                    | Connection, token: Manage does not publish     | [`delegated-conformance`][c], [`delegated-publication`][p]                                                                  |
| 5   | Protected reading          | An opening finishes at its revision for less than 300 seconds, through a withdrawal and a publication; a reload, another document, revision or session decides again; a deletion ends it, even if the document is restored | Read origin and reading room, also in Chromium | [`delegated-openings`][o], [`delegated-openings.spec`][ov]                                                                  |
| 6   | Independent rights         | An owner without groups stays Manager; internal access still applies; an inactive or external owner is refused and keeps the ownership                                                                                     | All three                                      | [`delegated-conformance`][c], [`delegated-transfer`][t]                                                                     |
| 7   | Provider unavailable       | Five failures give a temporary refusal after one attempt, with no write, fallback or local right; recovery decides afresh                                                                                                  | All three                                      | [`delegated-conformance`][c], [`provider-client`][pc]                                                                       |
| 8   | Forge unavailable          | The first operation after recovery sees what was committed meanwhile                                                                                                                                                       | All three                                      | [`delegated-conformance`][c]; the provider's own proof is [below](#what-the-provider-must-prove)                            |
| 9   | Identity mismatch          | An unknown person, a person sent as a service and a service administrator are refused for good, without revoking the credential                                                                                            | All three; service token                       | [`delegated-conformance-identity`][i]                                                                                       |
| 10  | Late answer                | A replayed, crossed or late answer authorizes nothing; after a lost acknowledgement, a retry gets the same conflict whoever wrote the revision                                                                             | All three; publication by token                | [`delegated-conformance`][c], [`provider-client`][pc]                                                                       |
| 11  | Agent binding              | One agent per consent and token, kept by refresh; revoking one leaves the others; withdrawing the person stops them all; a service stays one subject across keys; a robot is refused                                       | Connection, token, service token               | [`delegated-conformance-identity`][i], [`delegated-identity`][id]                                                           |
| 12  | Group description          | See the linked tests                                                                                                                                                                                                       | Manage, MCP                                    | [`provider-client`][pc], [`delegated-audience`][a]                                                                          |
| 13  | Transfer recipient         | See the linked tests                                                                                                                                                                                                       | Manage                                         | [`delegated-transfer`][t]                                                                                                   |
| C1  | Standalone                 | No lookup and no lookup entry; the last administrator stays protected                                                                                                                                                      | Manage, core                                   | [`operation-context`][oc], [`last-admin`][la]                                                                               |
| C2  | Last global administrator  | The loss takes effect without a veto; only the application restores it                                                                                                                                                     | Browser, token                                 | [`delegated-conformance-identity`][i]                                                                                       |
| C3  | Scoped administration      | No global page, and no rank on the group's documents                                                                                                                                                                       | All three                                      | [`delegated-conformance-identity`][i]                                                                                       |
| C4  | Catalogue page             | One actor query for a page of several rows                                                                                                                                                                                 | All three                                      | [`delegated-conformance-identity`][i], [`operation-context`][oc]                                                            |
| C5  | Audit                      | The agreed fields only, one entry per lookup                                                                                                                                                                               | Both conformance suites                        | `expectAgreedAudit` in the fixture                                                                                          |
| C6  | Startup                    | A complete delegated configuration starts on an empty installation and serves all clients; an incomplete, ambiguous or contradictory one answers 503 everywhere and never becomes standalone                               | All three, service token, deploy check         | [`delegated-startup`][s], [`authority-settings`](../test/authority-settings.test.ts), [`deploy`](../scripts/deploy.test.ts) |

[a]: ../test/delegated-audience.test.ts
[c]: ../test/delegated-conformance.test.ts
[i]: ../test/delegated-conformance-identity.test.ts
[id]: ../test/delegated-identity.test.ts
[la]: ../test/last-admin.test.ts
[o]: ../test/delegated-openings.test.ts
[oc]: ../test/operation-context.test.ts
[ov]: ../test/visual/delegated-openings.spec.ts
[p]: ../test/delegated-publication.test.ts
[pc]: ../test/provider-client.test.ts
[s]: ../test/delegated-startup.test.ts
[t]: ../test/delegated-transfer.test.ts

## Interrupted catalogue operations

[`delegated-catalogue-interruption`](../test/delegated-catalogue-interruption.test.ts) overtakes a
filtered catalogue page and a tag change, on all three channels. An operation has three separate results:

| Event                                                         | Document             | Credential                                                      | Lookup entry                                  | Client                                          |
| ------------------------------------------------------------- | -------------------- | --------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------- |
| Credential revoked during the actor or group lookup           | Unchanged, not shown | Refused; the person's other credentials work                    | `confirmed`, `denied`                         | Refused                                         |
| Credential revoked after that lookup, right before the commit | Unchanged            | Refused by the check inside the write                           | `confirmed`, `denied`                         | Refused                                         |
| Credential revoked after the commit, before the entry         | Changed              | Accepted for this operation, refused after it                   | `confirmed`, `allowed`                        | Success                                         |
| Request ends right before its commit                          | Unchanged            | Accepted after the lookup; the check inside the write never ran | None                                          | No answer                                       |
| Request ends after its commit, before the entry               | Changed              | Accepted                                                        | None                                          | No answer                                       |
| Entry of a completed operation cannot be stored               | Changed              | Accepted                                                        | None; the loss is logged by operation ID      | Success                                         |
| Entry of a refused operation cannot be stored                 | Unchanged            | Accepted; the person's rights were withdrawn                    | None; a generic error is logged without an ID | Internal error (503 in Manage), not the refusal |

In each case there is one lookup and no replay or local fallback. A retry is a new operation with its own ID,
lookup and entry.

So a lookup entry proves how its operation ended, but a missing one proves nothing: neither interruption leaves
one, whether the write was made or not. The lookup entry is stored after the operation, not in its transaction.
A committed tag change also stores its own audit entry, `artefact.tags`, with the write. That entry and the document show that
a change was made; neither carries the operation ID, so they do not say which request made it.

## Long group references in a continuation

[`delegated-catalogue-continuation`](../test/delegated-catalogue-continuation.test.ts) pages 52 matching documents
between others that each miss one filter: the group, the query or a single tag. A grant holds a reference of at most 256 UTF-16 units; the tests use that
length, with ten tags of 32 characters for MCP and one for Manage.

The MCP cursor carries the reference and the query, and is refused above 4,096 characters. Measured lengths:

| Characters of the reference and the query | No query | Query of 200 units |
| ----------------------------------------- | -------- | ------------------ |
| ASCII letters                             | 951      | 1,218              |
| Escaped in JSON, such as `"`              | 1,292    | 1,826              |
| Three bytes in UTF-8, such as `群`        | 1,634    | 2,434              |
| Control characters (six bytes each)       | 2,658    | 4,258: refused     |

In the last cell, MCP issues a cursor that it cannot take back: the next call refuses it with `invalid_input`,
and nothing is cut or shown. MCP has no later page for that exact selection. Without the query, which is a
wider selection, its pages continue. Manage continues the same reference and query, tested with one tag: its
cursor does not carry the filters, and measures 231 characters for a reference of 1 or 256 units, with or
without a query.

Both cursors are refused when cut or used with another reference, tag selection or query. They confer nothing:
under changed facts the listing restarts, and an MCP cursor rewritten with the digest of the current facts lists only what
those facts allow. A stale cursor is recorded as `failed` for MCP and `allowed` for Manage, whose page offers to
restart. In a group search, the cursor belongs to the application, and Forge passes it whole.

## What the provider must prove

The fixture obeys the contract by construction, so it cannot show that a real application does. Each
provider shows with its own tests, before activation:

- it answers from committed state only: a change is invisible before its commit and after a rollback,
  and visible to the first query after the commit, whatever its caches and replicas;
- it commits a withdrawal while Forge is stopped or unreachable, without waiting for it or queueing on
  it, and its first answer after that reflects the change;
- it flattens its own hierarchy into `groups`, echoes every identity field and gives no administration to
  a service;
- it answers `identity_mismatch` for unknown subjects and inconsistent kinds, and allows the loss and the
  recovery of its last global administrator.

## Limits

- The channel is a synthetic binding. Mutual TLS, network timing and the real two-second deadline are
  not exercised here.
- After a lost acknowledgement, a retry does not show which request committed. That a read does not either
  follows from §6 and is not a scenario here.
- A lookup entry that is lost, by an [interruption](#interrupted-catalogue-operations) or a storage failure,
  is not recovered. The outcome of a write does not depend on it.
- Interruptions are simulated: the request stops for good at a chosen database call. No Worker is actually
  terminated, and what the platform does to a request whose client disconnects is not measured.
- Address limits of browsers and of the network in front of Forge are not measured for long references.
- The startup tests begin with an empty installation. No test converts a standalone one.
- Contract version 2 and its contexts have [their own evidence](contextual-conformance.md).
