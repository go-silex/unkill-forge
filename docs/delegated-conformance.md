# Delegated conformance evidence

This page says what the tests observe of the [authority contract](authority-contract/README.md), version 3,
and what they do not. It maps the [contract examples](authority-contract/README.md#examples) and the
scenarios of [ADR-0002 §10](adr/0002-delegated-authorization-contract.md#10-conformance) to their tests.
All data is synthetic. This page qualifies no installation, provider or release. What an operator
prepares is in [Starting delegated mode](delegated-operations.md#starting-delegated-mode).

Run the tests with:

```sh
bunx vitest run test/delegated- test/authority-settings.test.ts \
  test/provider-client.test.ts test/operation-context.test.ts test/last-admin.test.ts \
  test/private-authority.test.ts
bun test ./scripts/deploy.test.ts
bun run test:visual
```

The browser journeys of `test:visual` need Docker.

## The fixture

[`conformance-fixture.ts`](../test/conformance-fixture.ts) extends the
[delegated operation harness](../test/delegated-operation-harness.ts) with a synthetic application that
owns people, services and groups. Its changes are transactions: only committed state is ever answered.
One person then acts through three clients:

- **browser:** a session signed in through the synthetic identity source, on Manage pages and forms;
- **connection:** an MCP connection the person consented to;
- **token:** a personal API token created in Manage, on the same MCP transport.

Forge has no management HTTP API, so "API" means that third client. Sign-in, consent and every request of
these clients enter through the Worker's own entry point, which admits the delegated configuration from its
environment as in a deployment: no switch or setting exists for tests. The database and storage are those
of the local Workers runtime. Concurrent cases are ordered by signals, and deadlines by a controlled
clock. After every test of the two conformance suites, each lookup has exactly one audit entry with the
[agreed fields](authority-contract/README.md#what-forge-stores-and-audits) and no group, label,
administration fact or credential.

## Contract examples

[`delegated-examples`][x] plays the published examples, each as its actor's real client. The
application gives the recorded answers and nothing else. Each run checks:

- the exact requests Forge sends, for the actor worked out from the credential alone, under one operation ID;
- the answer, with the exact rows, choices and cursor of a list;
- one audit entry, with the same actor and operation ID;
- the stored documents and the tables written: none after a refusal or a read.

A **surface** proof performs the operation where a person or an agent would. A **decision** proof runs it
in the core, for the exact person and facts, without a page or a tool. Two kinds of example are not plain
surface proofs:

- 17 examples name a Manage form that does not exist: Manage prepares a new document and an agent publishes
  it, and Manage restores no revision. Their surface is **not tested**; the run records `not_offered`. The
  person's agent plays the operation, and the person's decision runs in the core.
- `CTX-A20` is a standalone control without exchange.

[`delegated-interop`][ic] runs nine further scenarios, `IR-01` to `IR-09`, on an empty database. To run
them against another application, implement `InheritedApplication` of
[`delegated-interop.ts`](../test/delegated-interop.ts).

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
| 6   | Independent rights         | An owner without groups stays Manager; the inherited rank still applies; an inactive or external owner is refused and keeps the ownership                                                                                  | All three                                      | [`delegated-conformance`][c], [`delegated-rules`][ru]                                                                       |
| 7   | Provider unavailable       | Failures give a temporary refusal after one attempt, with no write, fallback or local right; recovery decides afresh                                                                                                       | All three                                      | [`delegated-conformance`][c], [`provider-client`][pc]                                                                       |
| 8   | Forge unavailable          | The first operation after recovery sees what was committed meanwhile                                                                                                                                                       | All three                                      | [`delegated-conformance`][c]; the provider's own proof is [below](#what-the-provider-must-prove)                            |
| 9   | Identity mismatch          | An unknown person, a person sent as a service and a service with administration are refused for good, without revoking the credential                                                                                      | All three; service token                       | [`delegated-conformance-identity`][i]                                                                                       |
| 10  | Late answer                | A replayed, crossed or late answer authorizes nothing; after a lost acknowledgement, a retry gets the same conflict whoever wrote the revision                                                                             | All three; publication by token                | [`delegated-conformance`][c], [`provider-client`][pc]                                                                       |
| 11  | Agent binding              | One agent per consent and token, kept by refresh; revoking one leaves the others; withdrawing the person stops them all; a service stays one subject across keys; a robot is refused                                       | Connection, token, service token               | [`delegated-conformance-identity`][i], [`delegated-identity`][id]                                                           |
| 12  | Group description          | Forge stores references only, and a description it cannot use shows and writes nothing                                                                                                                                     | Manage, MCP                                    | [`provider-client`][pc], [`delegated-audience`][a]                                                                          |
| 13  | Transfer recipient         | The recipient is confirmed in the document's context; an unconfirmed one changes nothing                                                                                                                                   | Manage                                         | [`delegated-rules`][ru], [`delegated-transfer`][t]                                                                          |
| C1  | Standalone                 | No lookup and no lookup entry; the last administrator stays protected                                                                                                                                                      | Manage, core                                   | [`operation-context`][oc], [`last-admin`][la]                                                                               |
| C2  | Last global administrator  | The loss takes effect without a veto; only the application restores it                                                                                                                                                     | Browser, token                                 | [`delegated-conformance-identity`][i]                                                                                       |
| C3  | Scoped administration      | No global page, and no rank on the group's documents                                                                                                                                                                       | All three                                      | [`delegated-conformance-identity`][i]                                                                                       |
| C4  | Catalogue page             | One actor query for a page of several rows                                                                                                                                                                                 | All three                                      | [`delegated-conformance-identity`][i], [`operation-context`][oc]                                                            |
| C5  | Audit                      | The agreed fields only, one entry per lookup                                                                                                                                                                               | Both conformance suites                        | `expectAgreedAudit` in the fixture                                                                                          |
| C6  | Startup                    | A complete delegated configuration starts on an empty installation and serves all clients; an incomplete, ambiguous or contradictory one answers 503 everywhere and never becomes standalone                               | All three, service token, deploy check         | [`delegated-startup`][s], [`authority-settings`](../test/authority-settings.test.ts), [`deploy`](../scripts/deploy.test.ts) |

Other rules of the contract:

| Rule                                                                              | Tests                                                        |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Names belong to the application: shown as supplied, never stored or audited       | [`delegated-transfer`][t]                                    |
| A service that names a group during a directory outage gets `ceiling_route`       | [`delegated-release`][re]                                    |
| One person on browser, connection and API token at once, on an empty installation | [`delegated-journeys`][j]                                    |
| Selection of the version and its answers                                          | [`delegated-selection`](../test/delegated-selection.test.ts) |
| The private channel                                                               | [`private-authority`](../test/private-authority.test.ts)     |

[a]: ../test/delegated-audience.test.ts
[c]: ../test/delegated-conformance.test.ts
[i]: ../test/delegated-conformance-identity.test.ts
[ic]: ../test/delegated-interop.test.ts
[id]: ../test/delegated-identity.test.ts
[j]: ../test/delegated-journeys.test.ts
[la]: ../test/last-admin.test.ts
[o]: ../test/delegated-openings.test.ts
[oc]: ../test/operation-context.test.ts
[ov]: ../test/visual/delegated-openings.spec.ts
[p]: ../test/delegated-publication.test.ts
[pc]: ../test/provider-client.test.ts
[re]: ../test/delegated-release.test.ts
[ru]: ../test/delegated-rules.test.ts
[s]: ../test/delegated-startup.test.ts
[t]: ../test/delegated-transfer.test.ts
[x]: ../test/delegated-examples.test.ts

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

## Long selections in a continuation

[`delegated-catalogue-continuation`](../test/delegated-catalogue-continuation.test.ts) pages 52 matching documents
between others that each miss one filter: the query, a single tag or the right to read. MCP uses ten tags of
32 characters and Manage uses one. A group in the selection returns nothing, so no cursor carries one.

The MCP cursor carries the query and is refused above 4,096 characters. Measured lengths:

| Characters of the query             | No query | Query of 200 units |
| ----------------------------------- | -------- | ------------------ |
| ASCII letters                       | 608      | 875                |
| Escaped in JSON, such as `"`        | 608      | 1,142              |
| Three bytes in UTF-8, such as `群`  | 608      | 1,408              |
| Control characters (six bytes each) | 608      | 2,208              |

The Manage cursor does not carry the filters.

Both cursors are refused when cut or used with another tag selection or query. They confer nothing:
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
- it flattens its own hierarchy into `groups`, echoes every identity field and gives no administration or
  power to a service;
- it answers `identity_mismatch` for unknown subjects and inconsistent kinds, and allows the loss and the
  recovery of its last global administrator;
- it reproduces the [published examples](authority-contract/README.md#examples) that are not faults.

## Limits

- The channel is a synthetic binding. Mutual TLS, network timing, a real identity provider and the real
  two-second deadline are not exercised here.
- HTTP is not Chromium. Chromium runs the journeys of `test:visual`, not the examples.
- After a lost acknowledgement, a retry does not show which request committed. That a read does not either
  follows from ADR-0002 §6 and is not a scenario here.
- A lookup entry that is lost, by an [interruption](#interrupted-catalogue-operations) or a storage failure,
  is not recovered. The outcome of a write does not depend on it.
- Interruptions are simulated: the request stops for good at a chosen database call. No Worker is actually
  terminated, and what the platform does to a request whose client disconnects is not measured.
- Address limits of browsers and of the network in front of Forge are not measured for long references.
- The startup tests begin with an empty installation. No test converts an installation in use.
