# ADR-0002: Delegate Actor Facts to the Application, Keep Document Policy in Forge

**Status:** Accepted, and superseded in part by [ADR-0004](0004-single-authority-contract.md): the mode value, the wire contract (§2 to §4 and §9), the audit fields (§7) and internal access levels in delegated mode (§8). The split of responsibilities, identity binding (§1), the operation boundary (§5) and withdrawal (§6) still hold. The [authority contract](../authority-contract/README.md) is the current reference.

## Context

An installation can be embedded in an application that already owns people, organizations, teams, roles and their lifecycle. Directory Sync ([ADR-0001](0001-directory-sync-and-group-bindings.md)) copies that state into D1 by push, so an open session or an existing MCP credential relies on the last snapshot that reached Forge. A sign-in claim proves an identity at sign-in; it cannot show that a group membership is still current later in the same session. Such an installation needs the application's current answer at the moment of each protected operation, without Forge gaining a second source of administration or the application gaining a say over individual documents.

Today one rule owner decides access: [`accessRankSql`](../../src/core/artefact-access.ts) composes the member row, the member's D1 group memberships and the artefact's ownership, internal access, visibility and grants. The same expression drives the catalogue filter ([`catalogueEligibleSql`](../../src/core/catalogue-consistency.ts)), the revision commit guard ([`revision-commit.ts`](../../src/core/revision-commit.ts)) and, with the credential guard in [`mcp-authority.ts`](../../src/core/mcp-authority.ts), every MCP database operation. [`catalogueState`](../../src/core/catalogue-consistency.ts) hashes the same member and group inputs so a catalogue page restarts when the reader's authority changes.

## Decision

An installation runs in exactly one authority mode.

- **Standalone** (default, current behaviour): D1 is the source of actor facts. Members, roles, groups, memberships, Directory Sync, bootstrap and last-admin protection behave as specified today, and the access decision reads D1 in the same transaction as the read or write.
- **Delegated** (target): the application is the source of actor facts. For each protected operation, Forge asks the application once, synchronously, for the current facts of the acting identity, then evaluates its unchanged document policy against those facts. The application never returns a verdict about an artefact, and Forge never consults local membership in this mode.

Both modes feed one **actor projection**: the status, affiliation, administration and group references of the actor for one operation. The rank, catalogue filter, catalogue consistency digest and revision guard all read that projection. Standalone fills it from D1 inside the transaction; delegated binds it from the facts returned for the operation and matches group references with `json_each`. A remote check placed in front of the existing membership join would leave two authorities that can disagree, so delegated mode replaces the projection's source instead of adding a check.

OIDC continues to prove the sign-in identity. Local sessions, read handoffs, API tokens and OAuth grants keep their generation and revocation; they authenticate an identity and carry no business rights.

**Selecting the mode.** The `AUTHORITY` setting selects the mode. Omitted or `{"mode":"standalone"}`, the installation is standalone and needs no new input. `{"mode":"delegated"}` names one `instance`, one `application` (an HTTPS origin other than Forge's) and one `identitySource`: the installation's only sign-in provider, which must be OIDC. Forge refuses missing, ambiguous or contradictory input, including every local source of business rights that is set: `ADMIN_EMAILS`, and on the provider `bootstrapAdmin`, `workspaceAdmins`, `directorySync`, `autoJoin`, `internal` and an explicit `accessRequests: true`, plus an explicit `ALLOW_MANUAL_GROUPS=true`. `accessRequests` and `ALLOW_MANUAL_GROUPS` default to on only for standalone; omitted, they are off in delegated mode. The Worker starts only a complete delegated configuration, with the mutual TLS binding of the channel, and answers 503 to every request otherwise; `bun run deploy` checks the same settings and the binding first. There is no partial activation, no per-route switch and no fallback to standalone.

## Considered options

- **Keep Directory Sync as the delegated source:** a pushed snapshot, webhook mirror or event stream can lag a committed withdrawal and still authorizes an open session. Rejected for delegated mode; retained for standalone.
- **Add a remote check before the existing D1 membership join:** two independent authorities, with no rule for which one wins when they disagree.
- **Let the application decide per artefact:** the application would need Forge's ownership, grants, links and visibility, and the catalogue would need one call per row.
- **Carry rights in credentials or sign-in claims:** reusable and unprovable after issue; a claim cannot show that membership is still current.
- **Cache facts with a lifetime or grace period:** a committed withdrawal would not take effect at the next operation.
- **Have the application recognise each agent–human pair:** the application would need an agent registry and a second approval step for a binding Forge already proves at consent or token creation. Superseded: consent in Forge is the mandate.
- **Identify an agent by the human or by the OAuth client ID:** two assistants of one human, or two connections of one client, would share an identity and could not be revoked or audited apart.
- **Check every subresource of an opened document:** multiplies calls per page; a protected opening bound to one revision gives the same guarantee for the resources of that opening.

## Normative specification

Keywords _must_, _must not_ and _may_ state contract obligations. The contract is provider-neutral: any application that implements the three queries is a provider. All examples are synthetic.

### 1. Identity and correlation

Every query names:

| Field              | Meaning                                                                                                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `contract_version` | Contract version, `"1"` for this ADR. A version either side does not support is a failure to confirm (§4).                                                                                                                                                         |
| `instance`         | Stable identifier of the Forge installation, agreed at deployment. It must match the mutually authenticated client.                                                                                                                                                |
| `operation_id`     | Unique, unguessable identifier of one protected operation, generated by Forge. Every response echoes it and applies only to that operation.                                                                                                                        |
| `actor.subject`    | Stable, opaque subject reference of the acting identity within that instance, never an email, display name or client-supplied value. Humans and services use the application's references; Forge mints agent references (below).                                   |
| `actor.kind`       | `human` (a signed-in browser session); `agent` (an MCP connection or personal API token acting for one human, which must name `actor.represents`); or `service` (an identity the application authenticates, acting for nobody). Only `agent` carries `represents`. |
| `actor.represents` | For `agent`: the represented human `{ "kind": "human", "subject": "…" }`.                                                                                                                                                                                          |

An identity is unique by instance, kind and subject. Forge binds it from the credential it authenticated, never from a request body, a name, an OAuth client ID or a raw credential:

| Caller                           | Binding and lifetime                                                                                                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser session                  | `human`, with the subject the identity source signed. Only a browser session is a direct human; no MCP call is.                                                                                                             |
| Consented MCP connection         | `agent` for the consenting human. Consent in Forge binds one agent per OAuth grant, not per product or client ID. Refresh keeps it. A new consent is a new agent and leaves earlier, otherwise valid grants in place.       |
| Personal API token               | `agent` for the holder who created it in Forge. Replacing a token (create a new one, revoke the old one) ends the old agent and gives the new token a new one. There is no durable script identity.                         |
| Shared job or autonomous service | `service`, from an access token the application has the identity source issue (below). Its subject survives key and secret rotation. Never a shared personal token, a local robot, an agent for a team or an administrator. |

An agent reference is a one-way digest of the instance, the credential source and the grant or token ID, so it exposes no credential handle to the provider or the audit. The application keeps no agent registry, asks for no second consent and applies no separate agent policy: consent in Forge is the mandate, and the application answers with the represented human's current facts. A represented action names both identities and uses those facts; the agent gains nothing of its own. The holder can revoke one connection or token in Forge, which never grants business rights. Removing the human at the application denies all their agents at the next check.

Credential validity stays local and separate from business rights: session, grant and token revocation and the member generation are checked as today, and no right is copied from a session or member record. Before any lookup, Forge refuses a session or grant from another sign-in provider, a token whose holder has no identity at the identity source, and any credential of a local robot.

The application recognises the human and service subjects of its instance, not agent references. When it does not recognise the subject or the represented human for that instance, or sees a kind inconsistent with the subject (for example a human's subject sent as a service), the answer is an **identity mismatch**: a definitive refusal for that operation, not a temporary one, and never a local revocation of the credential. An inactive represented human gets denied facts (§4), not a mismatch; a failed confirmation is unavailable and never binds an identity.

**Services** come from the application, which alone creates, authorises and withdraws them. A service calls Forge with an [RFC 9068](https://www.rfc-editor.org/rfc/rfc9068) JWT access token (`typ: at+jwt`) issued by the delegated identity source for Forge's MCP resource (`https://<manage>/mcp`). Forge checks its signature against the source's keys, its issuer, audience and lifetime, and takes `sub` as the service reference; the provider then confirms the subject is a service. No token claim can make it an agent or name a represented human. In delegated mode a service is never an administrator: a response that gives a service global or scoped administration is invalid and Forge refuses the operation definitively. Forge assigns no local robot role and offers no local Bots administration in this mode.

### 2. Query 1: actor facts

**Transport.** The three queries are `POST` requests with `Content-Type: application/json` to fixed paths on the configured `application` origin:

| Query          | Path                             |
| -------------- | -------------------------------- |
| 1: actor facts | `/forge-authority/v1/actor`      |
| 2: groups      | `/forge-authority/v1/groups`     |
| 3: recipients  | `/forge-authority/v1/recipients` |

The channel is mutually authenticated: Forge presents its client certificate through a Workers mTLS certificate binding and verifies the application's server certificate under standard TLS. Each call is one attempt with a deadline of 2 s that covers the whole response body: a timer cancels an unfinished exchange, and a response whose body completes more than 2 s after the call started is unavailable even if that timer has not run yet. A Worker's clock advances only at I/O events, so the elapsed time Forge observes is the time the body arrived; CPU time spent after that is not counted. This bound is checked with a controlled clock in tests, not measured in production. Forge follows no redirect (a `3xx` is unavailable), never caches a response, never replays a write and has no fallback. The transport carries no document, artefact or action and, apart from the optional channel below, is the same for every application. The provider answers from committed state only.

The contract also has an optional second channel: a Service binding to a named private entrypoint of a Worker in the same Cloudflare account, selected explicitly. It authenticates the installation by the binding's platform-provided props, trusting whoever may deploy the receiving Worker, instead of by certificates. The deadline, single attempt and absence of redirect, cache and fallback are the same. See [Private channel](../authority-contract/README.md#private-channel-to-a-worker-of-the-same-account).

**Query 1.** Forge sends one actor-facts query per protected operation:

```json
{
  "contract_version": "1",
  "instance": "forge-example",
  "operation_id": "op-5b2f9c1e7a4d4e0f",
  "actor": {
    "kind": "agent",
    "subject": "Lq3vX8pT2mN6rB1wY5zA0cD4eF7gH9jK2nP5sU8xW1a",
    "represents": { "kind": "human", "subject": "user-1001" }
  }
}
```

A successful response, `200` with `Cache-Control: no-store`:

```json
{
  "contract_version": "1",
  "instance": "forge-example",
  "operation_id": "op-5b2f9c1e7a4d4e0f",
  "actor": {
    "kind": "agent",
    "subject": "Lq3vX8pT2mN6rB1wY5zA0cD4eF7gH9jK2nP5sU8xW1a",
    "represents": { "kind": "human", "subject": "user-1001" }
  },
  "facts": {
    "status": "active",
    "affiliation": "internal",
    "administration": { "global": false, "scopes": ["grp-7c41"] },
    "groups": ["grp-7c41", "grp-19ae", "grp-03d2"],
    "external_sharing": false
  }
}
```

| Fact                    | Values and use in Forge                                                                                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`                | `active` or `inactive`. Inactive behaves like a removed member: no protected access, and any ownership is inactive.                                                                                                                                                 |
| `affiliation`           | `internal` or `external`, with the existing meaning (external is Reader at most).                                                                                                                                                                                   |
| `administration.global` | Instance administration, with the existing admin capabilities. Always `false` for a service.                                                                                                                                                                        |
| `administration.scopes` | Group references the actor administers in the application. A scope never implies global administration or a document rank. Group-manager membership edits move to the application, so no Forge capability is scoped in delegated mode. Always empty for a service.  |
| `groups`                | Current memberships of the actor in active groups, with any application hierarchy (team, division, organization) flattened into memberships. Only these feed the rank. Order and duplicates carry no meaning.                                                       |
| `external_sharing`      | Whether the actor may open new external access when the deployment restricts it. Its effect is the sharing matrix recorded for [go-silex/unkill-forge#301](https://github.com/go-silex/unkill-forge/issues/301); delegated mode resolves no separate sharing group. |

Facts describe the actor, not the operation: the request carries no artefact, action or document, and the provider must not vary its answer by them. For an agent they are the represented human's current facts; the application applies no second policy to the agent.

### 3. Query 2: groups visible to the actor

Only when an operation needs to name groups (an audience picker, rendering an audience, resolving a group selector), and only after Query 1 confirmed the actor, Forge sends one separate `POST` to the group path (§2) with the same channel, deadline, identity fields and `operation_id`. It either describes or searches, never both and never twice in one operation. A description names each distinct reference once, at most 100 of them: every existing grant of the artefact (at most 50) and every requested one (at most 50):

```json
{
  "contract_version": "1",
  "instance": "forge-example",
  "operation_id": "op-0e8d7a6c5b4f3a21",
  "actor": { "kind": "human", "subject": "user-1001" },
  "describe": ["grp-7c41", "grp-55b0"]
}
```

The response echoes the identity fields and holds exactly one descriptor for each requested reference, in any order. Whether the actor may discover a group (`discoverable`) is separate from whether the group is active (`active`): a hidden group can be active. A hidden descriptor carries only `ref`, `discoverable` and `active`, never a label, kind or affiliation. A reference the provider does not know, including a deleted group, is hidden and inactive:

```json
{
  "contract_version": "1",
  "instance": "forge-example",
  "operation_id": "op-0e8d7a6c5b4f3a21",
  "actor": { "kind": "human", "subject": "user-1001" },
  "groups": [
    {
      "ref": "grp-7c41",
      "discoverable": true,
      "active": true,
      "label": "Design team",
      "kind": "team",
      "affiliation": "internal"
    },
    { "ref": "grp-55b0", "discoverable": false, "active": true }
  ]
}
```

A search sends `"search": { "text": "design", "limit": 20 }` instead of `describe`, plus the provider's opaque `"cursor"` for a later page. It returns at most `limit` distinct discoverable descriptors, active or not, and the next cursor or `null`. It never returns a hidden group. Each page is a new operation with its own Query 1; the cursor carries no authority, and the provider filters every page for the current actor:

```json
{
  "contract_version": "1",
  "instance": "forge-example",
  "operation_id": "op-3c9a1f6e2b8d4c70",
  "actor": { "kind": "human", "subject": "user-1001" },
  "groups": [
    {
      "ref": "grp-7c41",
      "discoverable": true,
      "active": true,
      "label": "Design team",
      "kind": "team",
      "affiliation": "internal"
    }
  ],
  "next_cursor": "c2VhcmNoLXBhZ2UtMg"
}
```

- A missing, duplicate or extra descriptor, a hidden descriptor with a label, kind or affiliation, a visible one without them, or a hidden group in a search makes the whole answer unavailable (§4). A partial answer therefore cannot make a grant disappear from what Forge shows or decides.
- A reference is stable and opaque; a group's affiliation never changes under the same reference. Forge stores references for grants, never labels, and keeps no copy of labels, memberships or the directory: descriptors live only in the response for that operation.
- Grants to groups the actor cannot discover stay in place. Forge shows them only as a collective summary of active and inactive hidden grants, without references, labels, kinds, roles or affiliations. Separately, the document's [access level](../spec.md#access-levels) tells every internal person who can read it that an internal or an external group has access, never which one, its role or how many there are ([go-silex/unkill-forge#427](https://github.com/go-silex/unkill-forge/issues/427)); an external person learns nothing of an internal group. An audience change can add or change grants only for discoverable active groups and removes hidden grants only through an explicit collective confirmation of exactly the hidden grants presented to that actor ([go-silex/unkill-forge#319](https://github.com/go-silex/unkill-forge/issues/319)); it never removes one individually or one that was not confirmed.
- The group query never grants access. Access comes only from the `groups` fact of Query 1 matched against grants, and only current memberships of active groups appear there.
- An operation that names groups makes two sequential calls, so its provider time can reach twice the deadline (4 s). When the group information it requires cannot be confirmed, the operation is refused temporarily, like an unavailable Query 1, and writes nothing.

### 3.1 Query 3: recipients of an ownership transfer

Forge cannot tell whether another person is active and internal: Query 1 describes only the acting identity. Only to transfer or recover a document's ownership, and only after Query 1 confirmed the actor and Forge's own policy allowed them to transfer that document (its active internal owner or a global administrator, never another Manager or a group's administrator), Forge sends one `POST` to the recipient path (§2) with the same channel, deadline, identity fields and `operation_id`. It either searches or confirms, never both. One operation makes at most one second call: a group query or a recipient query.

A search sends `"search": { "text": "rivera", "limit": 20 }`, plus the provider's opaque `"cursor"` for a later page. It returns at most `limit` distinct people, each **active, internal, human and discoverable by the actor**, and the next cursor or `null`:

```json
{
  "contract_version": "1",
  "instance": "forge-example",
  "operation_id": "op-7d1b0c9e8f2a4b36",
  "actor": { "kind": "human", "subject": "user-1001" },
  "recipients": [{ "subject": "user-1002", "label": "Sam Rivera" }],
  "next_cursor": null
}
```

The transfer is a new operation with its own Query 1. It names the chosen person again with `"confirm": "user-1002"`, whatever an earlier search or a saved form showed. The answer names that person and says whether they are still such a recipient, with no reason:

```json
{
  "contract_version": "1",
  "instance": "forge-example",
  "operation_id": "op-2e6f4a8b0c1d4e57",
  "actor": { "kind": "human", "subject": "user-1001" },
  "recipient": { "subject": "user-1002", "eligible": false }
}
```

- An inactive, external, undiscoverable or unknown subject and a service are all `eligible: false`: the provider must not tell them apart. Forge refuses the transfer neutrally and changes nothing.
- An answer about another subject, a duplicate or an entry with other fields, or more than `limit` entries is unavailable (§4). So is any failure of this query: the transfer is refused temporarily and writes nothing.
- The query grants nothing. Being found gives no access and no right to transfer, and external sharing plays no part. The request names no document.
- Forge keeps no directory. It stores the subject of a confirmed recipient only, as the document's owner, in the batch of the transfer; that batch also checks the document, its expected owner and the actor's right again.
- **Recovery to oneself** is an explicit action of a global administrator in their own browser session, never automatic. It needs no recipient query: the fresh Query 1 of that same operation already confirms exactly this person as active, internal, human and global administrator of the instance. Rank alone, or facts from an earlier page, are not enough. Any other recipient needs the confirmation above.

### 4. Failure classes

| Class              | Detected when                                                                                                                                                                                                                                                        | Forge outcome                                                                                                         | Audit outcome |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------- |
| Facts deny         | Valid facts, and Forge's policy refuses (for example `status: "inactive"` or no applicable right)                                                                                                                                                                    | The existing refusal for that surface; an artefact without access answers as not found                                | `denied`      |
| Unbound credential | Before any lookup: a session or grant from another sign-in provider, a token holder without an identity at the identity source, or a local robot                                                                                                                     | Definitive refusal; no lookup is made and the credential is not revoked                                               | `denied`      |
| Identity mismatch  | Any query answers `403` with an `identity_mismatch` error that echoes the request (example below), or Query 1 gives a service administration                                                                                                                         | Definitive refusal, never reported as temporary unavailability                                                        | `denied`      |
| Unavailable        | Timeout, including while the body arrives; transport or mutual-authentication failure; a redirect, a `503` (example below) or any other status; a body that is not JSON; an unsupported `contract_version`; invalid or partial facts, descriptors or recipients (§3) | Temporary refusal (`503` with `Retry-After` on HTTP, a retryable error on MCP); nothing is written, revoked or reused | `unavailable` |
| Late or mismatched | A response after the deadline, or whose `operation_id`, `instance` or `actor` (including the represented human) differs from the request                                                                                                                             | Discarded and handled as unavailable; never applied to this or any other operation                                    | `unavailable` |

Every provider response to any query, success or error, echoes `contract_version`, `instance`, `operation_id` and `actor` from the request. A refusal counts as an identity mismatch only when it echoes them; any other `403`, such as a proxy refusing the client certificate, is unavailable. Synthetic error bodies for the Query 1 request of §2:

```json
{
  "contract_version": "1",
  "instance": "forge-example",
  "operation_id": "op-5b2f9c1e7a4d4e0f",
  "actor": {
    "kind": "agent",
    "subject": "Lq3vX8pT2mN6rB1wY5zA0cD4eF7gH9jK2nP5sU8xW1a",
    "represents": { "kind": "human", "subject": "user-1001" }
  },
  "error": { "class": "identity_mismatch" }
}
```

```json
{
  "contract_version": "1",
  "instance": "forge-example",
  "operation_id": "op-5b2f9c1e7a4d4e0f",
  "actor": {
    "kind": "agent",
    "subject": "Lq3vX8pT2mN6rB1wY5zA0cD4eF7gH9jK2nP5sU8xW1a",
    "represents": { "kind": "human", "subject": "user-1001" }
  },
  "error": { "class": "unavailable" }
}
```

The first is sent with `403`, the second with `503`. Forge treats a `503` or any unmatched answer as unavailable whatever its body, so only the identity-mismatch body is load-bearing.

An unavailable provider never leads to stale or cached facts, a standalone fallback, local elevation, a business mutation or an automatic retry of a write. The client decides whether to try again, and that attempt is a new operation with a new check.

### 5. Operation boundary

One protected operation gets one actor lookup:

| Surface            | One operation                                                                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manage             | One top-level HTTP request (page or form action), including one catalogue page: the lookup covers every row of that page, never one lookup per row.                                |
| MCP                | One tool call, or another request whose answer depends on authority. The connection, the OAuth grant or the API token is not an operation.                                         |
| Upload             | Preparing an upload (upload creation) and the final publication are two operations, each with its own lookup. The streamed PUT uses the capability prepared under the first check. |
| Protected opening  | A document navigation to a private artefact (top-level or framed, including the reading room frames) and the resources of that opening at one revision.                            |
| Anonymous delivery | Public reads and share-link reads need no actor and get no lookup.                                                                                                                 |

**Catalogue.** The facts of the page's single lookup feed the filter and the consistency digest. A cursor from a page served under different facts restarts the listing, as today's digest does when membership changes between pages.

**Publication.** The commit batch evaluates the revision guard against the facts of the publishing operation. If authority was withdrawn after preparation, the publication check refuses and the batch writes nothing; the unconsumed upload expires under the existing rules.

**Protected opening at a revision.** A document navigation to private artefact D is checked once and, when allowed, fixes the head revision R at decision time. Forge binds an opening reference to the read session, D, R and the operation. The reference is not a permission: it cannot start a navigation, does not match another document or revision, and ends with the read session or at an opening lifetime fixed when the opening was allowed, which is never extended. That lifetime is at most **5 minutes (300 seconds)**, decided on 2026-12-22 for go-silex/unkill-forge#310: a page has that long to load what it shows, and a longer limit would only prolong the exception to a withdrawal. Requests are told apart as follows:

| Request                                                                                        | Decision                                                        |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Resource request carrying a live reference, for a file of D at R, from any page of the session | Served at R without a new lookup, even after a withdrawal       |
| Reload, back-forward reload, new tab or any other navigation, including to another page of D   | New operation and new lookup; a new opening at the current head |
| Request for D at another revision, or for another document                                     | New operation and new lookup                                    |
| Request without a valid opening reference                                                      | New operation and new lookup                                    |

**The exception belongs to the read session, not to a page.** Published documents share one origin, so a server cannot prove which page or tab sends a request, and any of them can learn the address of another. The accepted limit, set by the operator on 2026-12-22 for go-silex/unkill-forge#310: withdrawing access to a document already opened takes effect within **5 minutes** at most, including from another tab of the same session, and never widens to another document or another version. Until the opening ends, any page of that session, a hostile one included, can therefore read every file of D at R, even one the opened page never loaded. Every navigation is still decided again, and the opening stops at once when the read session ends or D is deleted; restoring D does not resume it.

**Retention.** Revision removal must not take away the resources of an opening that may still finish. Delegated mode therefore has one definition of an **expired revision**: beyond the configured retention count _and_ superseded for longer than the maximum opening lifetime. Every path that prunes the history of a live artefact (the pruning in the publication batch and the scheduled maintenance sweep) and every read inside a protected opening at R uses that definition. Paths that only show or reuse revisions (MCP revision reads, listing, restore and upload reuse) keep the count cutoff, because they delete nothing and can only narrow what is visible. This keeps no per-opening state and never admits a new opening at a superseded revision. Deleting the artefact still hides it immediately, including from an open opening: deletion is a document change, not a withdrawal of the actor's authority. Purging a soft-deleted artefact is not retention and stays unchanged: it removes every revision, the head included, after deletion has already ended its openings.

Today every request resolves the current head, so a reader can receive [assets from two revisions](../spec.md#8-publishing-semantics) during a publish. A protected opening resolves its resources at R, so a publication during the read neither mixes revisions nor extends the opening to the new head. This does not change public or share URLs, which have no actor and continue to follow the current head. How the reference is carried (for example a revision-pinned path set by the navigation response) belongs to the implementation, within these rules; [Protected openings](../delegated-operations.md#protected-openings) describes it. No time-based grace period applies to a new operation.

**Evidence.** [`revision-expiry.ts`](../../src/core/revision-expiry.ts) holds the lifetime and the one expiry definition. A revision is superseded when its successor is committed, timed by the database, so an old revision replaced a moment ago is not expired. With a retention of one, [`delegated-openings.test.ts`](../../test/delegated-openings.test.ts) publishes R+1 while R is open and runs the sweep: R stays usable, remains at exactly 300 seconds after its replacement and is reclaimed just after, by the sweep and by the publication batch alike.

### 6. Changes, withdrawal and recovery

- **Withdrawal** that the application has committed takes effect at the next check, including in an open session or with an existing MCP credential. A rolled-back change never becomes visible and leaves access unchanged.
- **In flight:** an operation already allowed may finish with the facts of its own check, including its commit. Its response is not reused for a retry or the next operation.
- **Independent rights:** losing a group removes only the access that came from that group. An owner remains Manager while active and internal; internal access and other grants still apply. Internal access is the rank inherited in the document's context, unless the document [opted out of it](0004-single-authority-contract.md#decision). When the owner becomes inactive or external, ownership is inactive and is not transferred: a global administrator transfers the document or takes it over explicitly (§3.1). Forge does not show another person's ownership as inactive, because it cannot know.
- **Administration and recovery** belong to the application. Forge has no last-admin veto, no local administrator and no bootstrap fallback in delegated mode. Losing the last global administrator is recovered at the provider.
- **Provider mutations** never wait for Forge: the application commits business changes while Forge is unavailable, and Forge sees them at its next check.
- **Lost acknowledgement:** a response that did not arrive leaves the outcome unknown for either side, never confirmed. Forge has no identifier that ties a resulting revision to one request, so no readback establishes which request committed: reading state shows only whether the intended state exists now, whoever produced it. A retried write is a new operation with a new check; neither its success nor an `expectedRevision` conflict proves whether the lost write committed. Forge never infers facts from a missing answer.

### 7. Audit

Forge records one entry per actor lookup: `operation_id`, the subject reference (`instance`, `subject` and, for an agent, the represented subject), `kind`, the operation name, the outcome (`allowed`, `denied` or `unavailable`), `contract_version` and the timestamp. Entries never contain groups, labels, administration scopes or other facts. They never contain a credential, a grant or token ID, or an OAuth client ID: the agent reference stands for the connection or token.

```json
{
  "operation_id": "op-5b2f9c1e7a4d4e0f",
  "subject": {
    "instance": "forge-example",
    "subject": "Lq3vX8pT2mN6rB1wY5zA0cD4eF7gH9jK2nP5sU8xW1a",
    "represents": "user-1001"
  },
  "kind": "agent",
  "operation": "mcp.publish",
  "outcome": "denied",
  "contract_version": "1",
  "at": "2026-01-15T10:20:30.000Z"
}
```

### 8. Existing paths

Standalone keeps every path below unchanged. The table states what delegated mode does with each one.

| Path                                                                                                                                                     | Delegated mode                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document policy in [`accessRankSql`](../../src/core/artefact-access.ts): admin, active internal owner, internal access, public, grants                   | **Retained.** Only its actor source changes.                                                                                                                   |
| Share-link and public delivery rules (spec §6, §7)                                                                                                       | **Retained.** No actor and no lookup.                                                                                                                          |
| Catalogue filter [`catalogueEligibleSql`](../../src/core/catalogue-consistency.ts) and the page restart in [`catalogue.ts`](../../src/core/catalogue.ts) | **Retained.** Evaluated against the page's facts.                                                                                                              |
| Revision commit guard and single batch in [`revision-commit.ts`](../../src/core/revision-commit.ts)                                                      | **Retained.** Evaluated against the operation's facts; its history pruning, like the scheduled sweep, deletes only expired revisions (§5); purge is unchanged. |
| Credential checks in [`mcp-authority.ts`](../../src/core/mcp-authority.ts), sessions, read handoff, API tokens, OAuth grants: generation and revocation  | **Retained.** They authenticate the identity, from which Forge binds the actor (§1).                                                                           |
| OIDC sign-in and back-channel logout                                                                                                                     | **Retained** as proof of identity; no authorization from claims.                                                                                               |
| Actor source of the projection: the `members` row and the `group_members` join                                                                           | **Replaced** by the operation's facts, with group references matched through `json_each`.                                                                      |
| Inputs of [`catalogueState`](../../src/core/catalogue-consistency.ts): member row and D1 group IDs                                                       | **Replaced** by the projected facts of the page.                                                                                                               |
| Status, affiliation and role checks (`requireMember`, `activeInternalSql`, the member clause of the MCP guard)                                           | **Replaced** by the facts' status, affiliation and administration.                                                                                             |
| Group labels and pickers read from D1 `groups`                                                                                                           | **Replaced** by Query 2.                                                                                                                                       |
| Directory Sync API and D1 memberships as an authorization source ([ADR-0001](0001-directory-sync-and-group-bindings.md))                                 | **Removed** from delegated mode; remains the standalone design.                                                                                                |
| Local administration: admin role assignment, `ADMIN_EMAILS` bootstrap, `bootstrapAdmin`, `workspaceAdmins`, last-admin protection                        | **Removed** from delegated mode; recovery is at the provider.                                                                                                  |
| Local status and membership changes: invitations, auto-join, pending requests, group-manager membership edits, robot roles                               | **Removed** from delegated mode; status and memberships are facts, services come from the application.                                                         |
| Ownership transfer: eligible members and inactive owners read from D1                                                                                    | **Replaced** by Query 3 and the actor's facts. The list of inactive owners is **removed**: Forge cannot know another person's status.                          |
| Trash: list, restore and purge                                                                                                                           | **Retained** for a current global administrator, on the operation's facts.                                                                                     |
| One's own OAuth connections and API tokens                                                                                                               | **Retained.** Ending one needs only the holder's live session, never a lookup; creating a token needs internal facts.                                          |
| Local robots, their tokens and Bots administration                                                                                                       | **Removed** from delegated mode; a robot credential is refused before any lookup (§1).                                                                         |

Illustratively, the grant join keeps its shape and changes only its membership source:

```sql
-- standalone: memberships read from D1 in the same transaction
JOIN group_members gm ON gm.group_id = ag.group_id AND gm.member_id = :member
-- delegated: memberships taken from this operation's facts
JOIN json_each(:facts, '$.groups') fg ON fg.value = :grant_target_reference
```

Mapping existing owners and grants to delegated references is a separate per-product task. This ADR defines no migration and no migration tooling.

### 9. Deployment prerequisites and runtime guarantees

Deployment prerequisites, established before delegated mode is enabled and outside any request:

- Mutual authentication material on both sides, and its rotation: Forge's client certificate in a Workers mTLS certificate binding, and the application's server certificate for its HTTPS origin. With the private channel, the Service binding and the entrypoint's checks take their place.
- The three paths of the current [authority contract](../authority-contract/README.md#transport), served on the `application` origin, without redirect.
- A unique `instance` identifier per installation, known to the provider, and the stable subject references of humans and services. Agent references are minted by Forge and need no registration.
- An identity source that signs in humans and issues service access tokens for Forge's MCP resource (§1).
- A `contract_version` supported by both sides and reachable endpoints for the three queries within the deadline.
- Stable group references whose affiliation never changes.
- An administrator recovery procedure at the provider, including the loss of the last global administrator.

Runtime guarantees, which hold for every operation once the mode is enabled:

- Provider: answers from committed state; facts independent of the requested operation; echoed identity fields; no administration for services; hierarchy flattened into `groups`; business changes committed without Forge.
- Forge: one lookup per protected operation and per catalogue page, and at most one group or recipient query after it; one attempt per call within 2 s; one rule owner for every decision; no cache, fallback or grace period; definitive refusal for identity mismatch and temporary refusal for unavailability; an allowed operation finishes with its own facts; audit entries without group data.

### 10. Conformance

The scenarios of [go-silex/unkill-forge#299](https://github.com/go-silex/unkill-forge/issues/299) and the controls below check this contract. [Delegated conformance evidence](../delegated-conformance.md) maps each one to its tests and limits.

| #   | Scenario                    | Provider obligation                                                                                                                                             | Forge guarantee                                                                                                                                                                                                                                                 |
| --- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Committed withdrawal        | After the commit, `groups` omits the team, division or organization membership                                                                                  | The next operation that relied only on it is denied, with an open session or an existing MCP credential; ownership, internal access and other grants still apply                                                                                                |
| 2   | Rollback                    | Rolled-back state never appears in a response                                                                                                                   | Access unchanged                                                                                                                                                                                                                                                |
| 3   | In flight                   | None beyond committed reads                                                                                                                                     | The allowed operation finishes with its own facts; a retry or the next operation gets a new lookup and is denied                                                                                                                                                |
| 4   | Preparation vs publication  | Withdrawal visible to the publication lookup                                                                                                                    | Publication is refused by its own check; the batch writes nothing                                                                                                                                                                                               |
| 5   | Protected reading           | None beyond committed reads                                                                                                                                     | Resources of the opening at R finish; a reload, new opening, other revision or document gets a new lookup; neither a publication nor the scheduled sweep during the read, even with retention 1, changes the opening's revision, its files or its authorization |
| 6   | Independent document rights | Facts report status and affiliation separately from groups                                                                                                      | An active internal owner remains Manager without the group; a separate internal grant applies; an inactive or external owner's ownership is inactive and not transferred                                                                                        |
| 7   | Provider unavailable        | May fail; must not answer from stale state                                                                                                                      | Temporary refusal; no stale fallback, mutation, elevation or automatic write retry; the next attempt makes a new lookup                                                                                                                                         |
| 8   | Forge unavailable           | Commits its business change without Forge, and proves it with its own test                                                                                      | The next lookup after recovery reflects the change; a Forge fixture cannot prove the provider's live result                                                                                                                                                     |
| 9   | Identity mismatch           | Answers `identity_mismatch` for an unknown human or service subject, an unknown represented human or an inconsistent kind; never gives a service administration | Definitive refusal, not unavailability; a service never has administration                                                                                                                                                                                      |
| 10  | Late answer                 | Echoes the request's `operation_id`                                                                                                                             | A late or mismatched response authorizes nothing; a lost acknowledgement is not success                                                                                                                                                                         |
| C1  | Standalone control          | None: no provider                                                                                                                                               | Behaviour, D1 reads in the same transaction, Directory Sync and last-admin protection unchanged                                                                                                                                                                 |
| C2  | Last global administrator   | Allows the change and owns recovery                                                                                                                             | No veto and no local bootstrap; admin actions denied until the provider restores an administrator                                                                                                                                                               |
| C3  | Scoped administration       | Reports scopes separately from `global`                                                                                                                         | A scoped administrator holds no global capability and no document rank from the scope                                                                                                                                                                           |
| C4  | Catalogue page              | One answer per lookup                                                                                                                                           | One lookup per page, never per row                                                                                                                                                                                                                              |
| C5  | Audit                       | None                                                                                                                                                            | Every lookup records the §7 fields, without groups or labels                                                                                                                                                                                                    |
| 11  | Agent binding               | Returns the represented human's facts; keeps no agent registry                                                                                                  | Two connections of one human are two agents; refresh keeps the agent; a new consent or a replacement token is a new agent; revoking one leaves the others; removing the human denies them all at the next check                                                 |
| 12  | Group description           | One descriptor per requested reference; hidden ones carry only reference and activity, unknown ones are hidden and inactive; a search lists no hidden group     | A missing, duplicate or extra descriptor or a hidden group in a search is unavailable; a hidden active group stays distinct from an inactive one; no label is stored and the group query grants nothing                                                         |
| 13  | Transfer recipient          | Lists and confirms only active internal humans the actor may discover; one neutral answer for anyone else                                                       | Only the active internal owner or a global administrator asks; the chosen person is confirmed again by the transfer; an ineligible person, an unavailable or mismatched answer or a concurrent owner change leaves the document and its owner unchanged         |
| C6  | Startup gate                | None                                                                                                                                                            | A complete delegated configuration starts through the ordinary Worker; an incomplete, ambiguous or contradictory one serves nothing and never falls back to standalone, which needs no new input                                                                |
