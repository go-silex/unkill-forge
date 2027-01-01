# Authority contract

This is the contract an application implements to run Forge in delegated mode. The application says who
a person is, which groups they have and what they may do in each context. Forge decides what happens to
each document. It never sends the application a document or an action, and never asks for a verdict about
one.

Forge speaks one version of this contract: **version 3**. Standalone installations do not use it.
[ADR-0004](../adr/0004-single-authority-contract.md) records why there is one version.

- [Configuration](#configuration)
- [Transport](#transport)
- [Identity and correlation](#identity-and-correlation)
- [Actor facts](#actor-facts), [groups](#groups) and [people](#people)
- [Refusals and failures](#refusals-and-failures)
- [What the facts give](#what-the-facts-give)
- [One operation](#one-operation)
- [What Forge stores and audits](#what-forge-stores-and-audits)
- [What the application establishes](#what-the-application-establishes)
- [Examples](#examples)
- [Upgrading from contract version 1 or 2](#upgrading-from-contract-version-1-or-2)

## Configuration

Delegated mode takes one configuration:

```jsonc
{
  "vars": {
    "ADMIN_EMAILS": "",
    "AUTH_PROVIDERS": "[{\"id\":\"app\",\"type\":\"oidc\",\"label\":\"App\",\"issuer\":\"https://id.example\",\"clientId\":\"forge\"}]",
    "AUTHORITY": "{\"mode\":\"contextual-inherited\",\"contractVersion\":\"3\",\"instance\":\"forge-example\",\"application\":\"https://app.example\",\"identitySource\":\"app\"}"
  },
  "mtls_certificates": [{ "binding": "AUTHORITY_CHANNEL", "certificate_id": "<certificate ID>" }]
}
```

| `AUTHORITY` key   | Value                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------- |
| `mode`            | `"contextual-inherited"`: delegated mode                                                                        |
| `contractVersion` | `"3"`                                                                                                           |
| `instance`        | The name of this installation: 1 to 63 lowercase letters, digits or inner hyphens. Never shared or reused       |
| `application`     | The HTTPS origin of the application, different from every Forge origin                                          |
| `identitySource`  | The `id` of the only entry of `AUTH_PROVIDERS`, which must be OIDC                                              |
| `service`         | Optional. Selects the [private channel](#private-channel-to-a-worker-of-the-same-account) instead of mutual TLS |

Forge takes business rights from the application only. It refuses each local source of them:

- a non-empty `ADMIN_EMAILS`;
- `EXTERNAL_SHARING`, even `{"restricted":false}`: it is a standalone setting;
- `REQUIRE_INTERNAL_ACCESS`, even `"false"`: it is a standalone setting;
- `ALLOW_MANUAL_GROUPS` set to true;
- on the sign-in provider: `bootstrapAdmin`, `workspaceAdmins`, `directorySync`, `autoJoin`, `internal` or an
  explicit `accessRequests: true`.

A missing, unknown or contradictory input, such as a key written twice or a missing channel, makes every
request answer 503, and the log lists the errors. Forge never falls back to standalone mode or to another
mode. `bun run deploy` refuses the same settings before any remote change. It also checks what the Worker
cannot see: the type and target of the channel, and a key written twice anywhere in a Wrangler file that
declares `AUTHORITY`. Deploy with this command.

The Worker starts without asking the application. The first protected operation shows that both sides
work: its [audit entry](#what-forge-stores-and-audits) has `confirmation` `confirmed`.

### Private channel to a Worker of the same account

A Workers mTLS binding cannot present its certificate to an origin proxied by Cloudflare. When the
application has a Worker in the same Cloudflare account, Forge can reach it through a
[Service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/),
with no public authority endpoint. Add `service` to `AUTHORITY`, set `application` to
`https://<service>.invalid`, and bind the channel as a service instead of a certificate. With
`"service":"example-authority"` and `"application":"https://example-authority.invalid"`, the binding is:

```json
{
  "services": [
    {
      "binding": "AUTHORITY_CHANNEL",
      "service": "example-authority",
      "entrypoint": "ForgeAuthority",
      "props": { "instance": "forge-example" }
    }
  ]
}
```

- `service` alone selects this channel. Without it, `AUTHORITY_CHANNEL` must be the mTLS binding.
- The `application` origin only names the application in each request. It is not a DNS record, and it does
  not replace the issuer of the identity source.
- `bun run deploy` requires this exact binding in the selected environment, which inherits none from the
  root: that service and entrypoint, `instance` as the only prop, equal to the one in `AUTHORITY`, and no
  `environment`, other account or active `remote`. It refuses a second binding of the same name.

Cloudflare gives the binding's props to the entrypoint as
[`ctx.props`](https://developers.cloudflare.com/workers/runtime-apis/context/#props). Whoever may deploy
the receiving Worker vouches for them. They do not prove the name of the calling script, so do not use
this channel between parties that do not trust the same account. The application:

1. exports a named entrypoint `ForgeAuthority`, and never routes or forwards a public request to it;
2. before any lookup, requires the origin above, props with `instance` alone, equal to an installation it
   knows, and the same `instance` in the request body. A body, URL or header never stands in for the props;
3. is deployed before Forge, since the binding needs an existing Worker and entrypoint.

## Transport

Forge sends `POST` requests with `Content-Type: application/json` to three paths on the `application`
origin:

| Path                           | Question                                   | When                                                                         |
| ------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------- |
| `/forge-authority/v3/actor`    | What is true of this actor?                | Once for each [protected operation](#one-operation)                          |
| `/forge-authority/v3/groups`   | Which groups are these?                    | At most once, after the actor, when groups must be named                     |
| `/forge-authority/v3/subjects` | Who are these people, and may they own it? | At most once, after the actor, for transfer, recovery and reading a document |

The channel is mutually authenticated: Forge presents its client certificate through the mTLS binding
and verifies the application's server certificate, or uses the
[private channel](#private-channel-to-a-worker-of-the-same-account).

Each call is one attempt with a deadline of 2 s, which covers the whole response body. Forge follows no
redirect, never retries, never caches an answer and has no fallback.

Answer `200` with a JSON body and `Cache-Control: no-store`. Answer from committed state only: a change
must be invisible before its commit, and visible to the first query after it. The request names no
document and no action, so the answer must not depend on them.

## Identity and correlation

Every request names the version, the installation, the operation and the actor:

```json
{
  "contract_version": "3",
  "instance": "forge-example",
  "operation_id": "op-5b2f9c1e7a4d4e0f",
  "actor": {
    "kind": "agent",
    "subject": "Lq3vX8pT2mN6rB1wY5zA0cD4eF7gH9jK2nP5sU8xW1a",
    "represents": { "kind": "human", "subject": "user-1001" }
  }
}
```

Forge binds the actor from the credential it authenticated, never from a request body, a name or an OAuth
client ID. An identity is unique by instance, kind and subject.

| Caller                   | `actor`                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| Browser session          | `human`, with the subject the identity source signed                                            |
| Consented MCP connection | `agent` for the consenting person: one for each consent, kept by refresh                        |
| Personal API token       | `agent` for the person who created it: a new token is a new agent                               |
| Application service      | `service`, with the `sub` of an [RFC 9068](https://www.rfc-editor.org/rfc/rfc9068) access token |

- Forge creates agent subjects, as one-way digests. The application keeps no registry of them. It answers
  with the current facts of the represented person.
- A service gets its access token (`typ: at+jwt`) from the identity source, for Forge's MCP resource
  (`https://<manage>/mcp`). Its subject survives key and secret rotation.
- Forge refuses, without any lookup, a session or grant from another sign-in provider, a token whose holder
  has no identity at the identity source, and any credential of a local robot.

`operation_id` is new for each operation. Every answer, success or error, must echo `contract_version`,
`instance`, `operation_id` and `actor` exactly as sent, with no field added to `actor`. When the request
has a `context`, the answer must echo it too. Forge discards anything else.

## Actor facts

The request to `/actor` is the block above. A successful answer adds `facts`:

```json
{
  "contract_version": "3",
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
    "administration": { "global": false, "scopes": [] },
    "groups": ["grp-team-a1"],
    "contexts": [
      {
        "ref": "ctx-unit-a",
        "kind": "unit",
        "create": true,
        "inherited_rank": "reader",
        "target_internal": true,
        "open_identified": true,
        "open_anonymous": false
      },
      {
        "ref": "ctx-unit-b",
        "kind": "unit",
        "create": false,
        "inherited_rank": "editor",
        "target_internal": false,
        "open_identified": false,
        "open_anonymous": false
      }
    ]
  }
}
```

| Fact                    | Meaning                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `status`                | `active` or `inactive`. An inactive actor gets nothing                                                                        |
| `affiliation`           | `internal` or `external`                                                                                                      |
| `administration.global` | Administrator of the installation                                                                                             |
| `administration.scopes` | Group references the actor administers in the application. A scope gives no document rank and no global administration        |
| `groups`                | Current memberships in active groups. Flatten hierarchies (team, division, organization) into it. Order does not matter       |
| `contexts`              | **Every** context the actor is attached to, at most 100, each `ref` once. A context absent from a complete answer is detached |

A **context** is a unit of work the application defines. Each document belongs to exactly one. All seven
fields of a context entry are required, and it takes no other:

| Field             | Value                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `ref`             | Stable, opaque reference: 1 to 128 printable ASCII characters, without spaces                   |
| `kind`            | `unit`, or `aggregate` for a context defined over several units                                 |
| `inherited_rank`  | `none`, `reader`, `editor` or `manager`: the actor's own internal [rank](#rank) in this context |
| `create`          | The actor may create documents here                                                             |
| `target_internal` | The actor may open a document to this context                                                   |
| `open_identified` | The actor may open its documents to new external groups                                         |
| `open_anonymous`  | The actor may open its documents to anyone                                                      |

See [powers](#powers). No power implies another. An actor listed with `none` and no power is still attached.

**Ceilings.** An external actor and a service have `global` false, no scopes and every power false. An
external actor inherits `none`; a service may inherit a rank. Facts above these ceilings refuse the
operation.

`facts` must not contain `external_sharing`: its presence makes the facts unusable.

## Groups

Forge asks about groups in the context of one document. The request adds `context`, and either `describe`
or `search`.

A **description** names each reference once, at most 100:

```json
{
  "contract_version": "3",
  "instance": "forge-example",
  "operation_id": "op-0e8d7a6c5b4f3a21",
  "actor": { "kind": "human", "subject": "user-1001" },
  "context": "ctx-unit-a",
  "describe": ["grp-team-a1", "grp-hidden-x"]
}
```

```json
{
  "contract_version": "3",
  "instance": "forge-example",
  "operation_id": "op-0e8d7a6c5b4f3a21",
  "actor": { "kind": "human", "subject": "user-1001" },
  "context": "ctx-unit-a",
  "groups": [
    {
      "ref": "grp-team-a1",
      "discoverable": true,
      "active": true,
      "eligible": true,
      "label": "Team A1",
      "kind": "team",
      "affiliation": "internal"
    },
    { "ref": "grp-hidden-x", "discoverable": false, "active": true }
  ]
}
```

- Answer exactly one descriptor for each reference, in any order.
- `discoverable` says whether the actor may see the group. A hidden group has `ref`, `discoverable` and
  `active`, and nothing else. An unknown or deleted reference is hidden and inactive.
- A visible group has all seven fields shown. `label` and `kind` are not empty.
- `eligible` says whether the group may become a **new** recipient of a document in this context. An
  inactive group is never eligible. It does not say that the actor is a member.

A **search** sends `"search": { "text": "design", "limit": 20 }`. `text` may be empty. For a later page,
your opaque cursor comes inside it: `"search": { "text": "design", "limit": 20, "cursor": "..." }`. Answer `groups` and `next_cursor`, a non-empty string or `null`:

```json
{
  "contract_version": "3",
  "instance": "forge-example",
  "operation_id": "op-3c9a1f6e2b8d4c70",
  "actor": { "kind": "human", "subject": "user-1001" },
  "context": "ctx-unit-a",
  "groups": [
    {
      "ref": "grp-ext-reader-a",
      "discoverable": true,
      "active": true,
      "eligible": true,
      "label": "Partner readers A",
      "kind": "team",
      "affiliation": "external"
    }
  ],
  "next_cursor": null
}
```

- At most `limit` distinct groups, all visible. A hidden group in a page makes the page unusable.
- Each page is a new operation with its own actor lookup. A cursor gives no right: filter every page for
  the current actor.

A group reference is at most 256 characters. It is stable, survives a rename and never changes
affiliation. Forge stores it on a grant, and never stores a label or a membership. A grant gives access
only to actors whose `groups` fact contains it.

## People

Forge asks about people to transfer or recover a document's ownership, and to name the owner and the
authors of versions when a document opens. The `actor` lookup describes
the caller alone, so it cannot answer for another person. Each person is a subject of kind `human` in one
context.

A **description** names 1 to 50 distinct pairs:

```json
{
  "contract_version": "3",
  "instance": "forge-example",
  "operation_id": "op-9a8b7c6d5e4f3021",
  "actor": { "kind": "human", "subject": "user-1005" },
  "describe": [
    { "kind": "human", "subject": "user-1009", "context": "ctx-unit-a" },
    { "kind": "human", "subject": "user-1010", "context": "ctx-unit-a" }
  ]
}
```

```json
{
  "contract_version": "3",
  "instance": "forge-example",
  "operation_id": "op-9a8b7c6d5e4f3021",
  "actor": { "kind": "human", "subject": "user-1005" },
  "subjects": [
    {
      "kind": "human",
      "subject": "user-1009",
      "context": "ctx-unit-a",
      "discoverable": true,
      "known": true,
      "eligible_owner": false,
      "label": "Person 1009"
    },
    {
      "kind": "human",
      "subject": "user-1010",
      "context": "ctx-unit-a",
      "discoverable": true,
      "known": true,
      "eligible_owner": true,
      "label": "Person 1010"
    }
  ]
}
```

- Answer exactly one descriptor for each pair. This answer has no top-level `context` and no `next_cursor`.
- `eligible_owner` is true exactly when the person is known, active, internal and attached to the context.
  The power to create does not matter. A service is not a person: it is unknown.
- When the actor has global administration, every descriptor is visible. An unknown subject then has
  `known: false`, `eligible_owner: false` and no `label`.
- Otherwise, show only known people of contexts the actor is attached to. A hidden descriptor is
  `{ "kind", "subject", "context", "discoverable": false }`.
- `label` is a display name, present exactly when `known` is true. Forge shows it as you send it and never
  stores it. Any other field makes the answer unusable.

A **search** sends `context` and `"search": { "text": "...", "limit": 20 }`, with `cursor` inside `search`
for a later page. The answer echoes `context` and lists at most `limit` distinct people who are visible, known and eligible in
that context, with `next_cursor`:

```json
{
  "contract_version": "3",
  "instance": "forge-example",
  "operation_id": "op-7d1b0c9e8f2a4b36",
  "actor": { "kind": "human", "subject": "user-1001" },
  "context": "ctx-unit-a",
  "subjects": [
    {
      "kind": "human",
      "subject": "user-1010",
      "context": "ctx-unit-a",
      "discoverable": true,
      "known": true,
      "eligible_owner": true,
      "label": "Person 1010"
    }
  ],
  "next_cursor": null
}
```

## Refusals and failures

Only one answer is a definitive refusal of an identity: `403` with `error.class` `identity_mismatch`,
echoing the request. Send it when you do not know the subject, or the represented person, for that
instance, or when the kind does not fit the subject (a person sent as a service). An inactive person is
not a mismatch: answer their facts with `status` `inactive`. The error carries no `facts`, `groups` or
`subjects`.

```json
{
  "contract_version": "3",
  "instance": "forge-example",
  "operation_id": "op-5b2f9c1e7a4d4e0f",
  "actor": { "kind": "human", "subject": "user-9999" },
  "error": { "class": "identity_mismatch" }
}
```

| Class              | When                                            | Forge                                      | Audit `confirmation`, `outcome` |
| ------------------ | ----------------------------------------------- | ------------------------------------------ | ------------------------------- |
| Unbound credential | Forge cannot bind an identity to the credential | Refuses, without any lookup                | `unbound`, `denied`             |
| Identity mismatch  | The answer above                                | Refuses                                    | `refused`, `denied`             |
| Inactive           | `status` is `inactive`                          | Refuses                                    | `confirmed`, `denied`           |
| Ceiling violation  | Facts above the [ceilings](#actor-facts)        | Refuses                                    | `confirmed`, `denied`           |
| Denied by facts    | Valid facts that do not allow the operation     | Refuses, with a [reason](#refusal-reasons) | `confirmed`, `denied`           |
| Unavailable        | Everything else, on the actor lookup            | Refuses for now; writes nothing            | `unavailable`, `unavailable`    |
| Unavailable        | Everything else, on a group or people query     | Refuses for now; writes nothing            | `confirmed`, `unavailable`      |

The first four answer "This identity has no access", without a reason, and revoke nothing. **Unavailable**
includes:

- a timeout, a transport, mutual authentication or binding failure, or an answer after the deadline;
- a redirect, or any status other than `200` apart from the mismatch above, and a `200` with `error`;
- a body that is not JSON, or with a key written twice in any object;
- an echo that differs from the request;
- invalid or partial facts, or a directory answer that breaks a rule above. A partial answer is never
  read as a detachment or a removed group.

It is a `503` with `Retry-After` on HTTP, and a retryable `unavailable` error on MCP. Forge never uses
older facts or local rights, and never retries a write. A new attempt is a new operation.

One query is not needed for a decision: the names shown when a document opens. If that answer is
unavailable, the document opens without names and the operation is `allowed`.

An identity mismatch can also answer a group or people query. Forge refuses the operation the same way;
its audit entry keeps `confirmed`, from the actor lookup.

### Refusal reasons

Manage explains these on its pages. MCP returns them as `reason`.

| `reason`                 | `error`         | Meaning                                                                                                                                        |
| ------------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `context_required`       | `invalid_input` | Choose a context. `contexts` lists the choices                                                                                                 |
| `context_not_single`     | `invalid_input` | A document has exactly one context                                                                                                             |
| `context_change_refused` | `invalid_input` | The context of a document never changes                                                                                                        |
| `inherited_access_fixed` | `invalid_input` | The request names an internal access level                                                                                                     |
| `context_not_allowed`    | `forbidden`     | This context cannot be used to create. It does not say why. `contexts` lists the choices; `preparedContext` names a choice made at preparation |
| `no_creation_context`    | `forbidden`     | No context allows this actor to create                                                                                                         |
| `power_missing`          | `forbidden`     | The document's context lacks a power this change needs                                                                                         |
| `ceiling_route`          | `forbidden`     | A service never opens new access                                                                                                               |
| `unbound_context`        | `forbidden`     | A document without a context takes no new access                                                                                               |
| `target_not_eligible`    | `invalid_input` | A group cannot be added. Unknown, hidden, archived and ineligible groups answer alike                                                          |
| `audience_changed`       | `conflict`      | The groups are not the ones confirmed. `audience` gives the current ones; nothing was written                                                  |

A missing read right answers as not found, and a missing rank as `forbidden`, without a reason. A person
who cannot receive an ownership gets one neutral refusal.

During a group directory outage, a service that names a group gets `ceiling_route`, not `unavailable`:
an outage answer would tell that a hidden group holds access. The audit still records `unavailable`,
and nothing is written.

## What the facts give

Forge decides each document with the facts of **its** context. Powers and ranks of other contexts never
add up.

### Rank

The highest source applies:

| Source                                                                              | Rank                                       |
| ----------------------------------------------------------------------------------- | ------------------------------------------ |
| Global administration, for an internal actor                                        | `manager`, and the administration pages    |
| Effective owner of the document                                                     | `manager`, and ownership transfer          |
| Internal actor attached to the document's context                                   | their `inherited_rank` in that context     |
| Member of a group that has a grant (`groups`), with the affiliation it was given to | the grant's access; `reader` for externals |
| Public visibility                                                                   | `reader`                                   |

`none` removes nothing that another source gives. A changed rank applies from the next operation and writes
nothing on any document. An external actor is at most a `reader`, in shared comment threads only.

**No document stores an internal level.** No tool or page offers one. Forge refuses any request that names
an internal access level, even `none`, with `inherited_access_fixed`, once it knows the caller's rank.
**Private** means not public: it does not take away the ranks the context gives.

### Inherited access of one document

A document has one yes/no choice, `inheritsAccess`: whether `inherited_rank` applies to it. It is on by
default. Off, the inherited rank gives nothing on that document, and every other source of the table above
stays: ownership, global administration, group grants and public visibility. Share links stay too. So the
owner and the global administrators still read a document that opted out. The choice opens nothing.

A Manager may change it. Turning it on opens the document to its context and needs `target_internal`;
turning it off needs no power, and the answer names what still opens the document. It is also a choice of
[creation](#creation). A request that does not name it leaves it as it is.

The expected ranks on a document. The first column is an internal person who holds `editor` in its context.
The members of its group have no other access; those of an external group are external, so they inherit
`none` anyway:

| Document                            | Internal, `editor` in the context | Member of its group | Owner or global administrator |
| ----------------------------------- | --------------------------------- | ------------------- | ----------------------------- |
| Choice omitted, no grant            | `editor`                          | —                   | `manager`                     |
| Off, no grant                       | not found                         | —                   | `manager`                     |
| Off, one internal group as `reader` | not found                         | `reader`            | `manager`                     |
| Off, one external group             | not found                         | `reader`            | `manager`                     |
| Off, public                         | `reader`                          | —                   | `manager`                     |

Whoever gets "not found" does not find the document in the catalogue, search or counts either.

**The exchange does not change.** The application still sends one `inherited_rank` for each context. It is
not told of the choice, which Forge stores with the document.

### Powers

A power opens a route for a document of its context:

| Power             | Needed to                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------- |
| `create`          | create a document in the context                                                            |
| `target_internal` | give a document inherited access: create or restore it with that access on, or turn it on   |
| `open_identified` | give access to a new external group, which must also be eligible                            |
| `open_anonymous`  | make a document public, create a share link, or create or move a short link to a share link |

- Changing an audience needs `manager` first. A power is no right on a document.
- Nothing stands in for a power: not ownership, a Manager grant, administration or the same power in
  another context. An agent has the powers of its person.
- A service never creates and opens no new route, not even to an internal group, whatever its rank.
- A new internal group needs no power, only eligibility. A new external group needs both. Replacing one
  group with another adds a new group.
- A grant already there never needs new eligibility. Changing its role needs the group visible and active.
- Edits, revisions, removals, revocations, saving the same audience and reading an existing link need no
  power. Access already given stays after the power is lost.
- A restore needs the power of every route it brings back: `target_internal` for inherited access that is
  on, `open_anonymous` for public visibility and links, `open_identified` for active external groups.

### Creation

A document gets its context when it is created, and keeps it for life: through edits, rename, transfer,
trash and restore.

- An explicit choice must have `create`. Without a choice, Forge takes the only `unit` with `create`. An
  `aggregate` is never chosen automatically, even alone.
- By default a new document is open to its context, at the ranks of its people, which needs
  `target_internal`. With inherited access off, `create` is enough and the document is never open to its
  context, even briefly. A revision never changes that choice.
- By default it is private, with no group. The request may also make it public, with `open_anonymous`, or
  name eligible groups, with `open_identified` for external ones. It never has a share link at first.
- An upload prepared for a new document takes the same choice. The publication checks the powers again, for
  the choice it receives itself.
- An agent creates for its person, who becomes the owner.

### Ownership

The recorded owner is **effective** only while an internal person attached to the document's context. An
agent follows its person. When the person is detached, the owner's rights stop at the next operation; the
audience stays. They come back with the attachment, unless ownership was transferred meanwhile.

The effective owner or a global administrator may transfer a document. The recipient must be eligible
in the document's context: Forge confirms them with a description, even when an administrator takes the
document over. A transfer never changes the audience and needs no power. Forge does not move a document
to another context to find an owner.

## One operation

A Manage page or form, or an MCP tool call, is one operation. It makes **one** actor lookup, which covers
every context. Then it makes **at most one** query, about groups or about people, with the same
`operation_id`. So an operation waits on the application for at most 4 s.

| Operation                                                                              | Query after the actor |
| -------------------------------------------------------------------------------------- | --------------------- |
| Read, catalogue page, publication, upload preparation, visibility, share or short link | none                  |
| Creation with groups; audience change that names groups or removes hidden ones         | group description     |
| Restore from trash with grants to external groups                                      | group description     |
| Group search                                                                           | group search          |
| Recipient list for a transfer                                                          | people search         |
| Transfer, or one page of ownership recovery                                            | people description    |

Forge keeps no cache: a change in the application applies to the next operation.

## What Forge stores and audits

Forge stores no facts, labels, memberships, eligibility or directory. It stores:

- on a document, its context reference, its [inherited access choice](#inherited-access-of-one-document) and
  its grants to group references, with their affiliation;
- for a person or service that writes or receives ownership, a reference made of the instance, kind and
  subject. The subject is its only name.

Each lookup adds one `audit_log` row with action `authority.lookup`. Its detail holds `operation_id`,
`subject` (`instance`, `subject` and, for an agent, `represents`; only `instance` when unbound), `kind`,
`contract_version`, `context` (the document's or the creation's, or `null`), `directory`
(`groups.describe`, `groups.search`, `subjects.describe`, `subjects.search` or `null`), `operation`,
`confirmation` and `outcome`. It never holds a credential, grant or token ID, group, scope, label or other
fact.

`confirmation` is what the application said about the identity: `unbound`, `refused`, `unavailable` or
`confirmed`. `outcome` is what the operation did: `allowed`, `denied`, `unavailable`, or `failed` when it
ended after the decision for another reason.

## What the application establishes

Before activation, the operator of the application has:

1. the three paths, answering within the deadline;
2. a distinct `instance` for each installation, checked against the authenticated channel;
3. the channel: client and server certificates with a rotation procedure, or the
   [private entrypoint](#private-channel-to-a-worker-of-the-same-account);
4. an identity source that signs people in and issues service tokens, with stable subjects that are never
   reassigned;
5. stable group and context references, never reassigned;
6. no administration for services, and a tested
   [administrator recovery](../delegated-operations.md#provider-prerequisites-and-recovery).

[Conformance evidence](../delegated-conformance.md#what-the-provider-must-prove) lists what each application
proves with its own tests.

## Examples

[`fixtures/`](fixtures/) holds synthetic exchanges with the decision Forge must reach.
[`manifest.json`](fixtures/manifest.json) names the version, the instance, the files and the number of
scenarios. Each scenario has:

| Keys                                    | Content                                                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `id`, `title`, `covers`                 | Metadata. Never sent                                                                                  |
| `engine.before`, `engine.operation`     | Forge's documents and the requested operation. Not wire messages                                      |
| `wire[]`: `path`, `request`, `response` | The exact bodies, in order. A `response` has `status`, `headers` and `body`, or a `transport` failure |
| `expected`                              | The outcome, reason, resulting state and audit entry                                                  |

An `artefact.read` example records the decision only. The page of a document that is read also asks
`/subjects` for the names of its owner and authors; no answer to that query changes the decision.

To replay them in an application:

1. Build a synthetic directory that holds the people, contexts and groups the answers describe.
2. For each exchange, send `request` to your `path`, with that scenario's directory state.
3. Compare your status and body with `response`.

Do not produce the answers that are faults, injected in front of Forge: `CTX-A04` to `CTX-A10`, `CTX-A12`
to `CTX-A15`, `CTX-R16`, `CTX-R19`, `CTX-S25` and `CTX-S26`. Your application must produce every other one,
negative answers included: `CTX-A11`, `CTX-A16` to `CTX-A18`, `CTX-R14`, `CTX-R15`, `CTX-R20`, `CTX-R22`,
`CTX-S11` and `CTX-S29`. `CTX-A20` is a standalone control without exchange.

[Conformance evidence](../delegated-conformance.md) says how Forge's tests play the same scenarios.

## Upgrading from contract version 1 or 2

Forge no longer speaks version 1 or 2. An installation does not change version in place:

1. Keep the installation on its current Forge release until the application answers version 3.
2. Make the application changes below.
3. Start a new, empty installation on the new release, with the [configuration](#configuration) above.

An installation in use is not converted: documents made under version 1 have no context, and the internal
levels stored under version 2 no longer count. A configuration of an earlier version (`"mode":"delegated"`
or `"mode":"contextual"`) is refused by `bun run deploy` and by the Worker, which answers 503 and never
starts in another mode.

**Both versions** move to the paths under `/forge-authority/v3/` with `contract_version` `"3"`, and set
`AUTHORITY` to `"mode":"contextual-inherited"` with `"contractVersion":"3"`. A key written twice in an
answer now makes it unusable.

**From version 1:**

- Remove `external_sharing` from the facts. Add [`contexts`](#actor-facts), with the powers and
  `inherited_rank` of each.
- Group requests now carry `context`, and answers echo it. Visible groups add [`eligible`](#groups).
- Replace the `recipients` path with [`subjects`](#people).
- Remove `EXTERNAL_SHARING` from the configuration.

**From version 2:**

- In each context, replace the boolean `receive_internal` with `inherited_rank`: the rank the person holds
  in that context.
- Internal access levels stored on documents no longer count, and requests that name one are refused.
- Creating a document now needs `target_internal` as well as `create`, unless inherited access is off.
- Restoring a document from trash now needs `target_internal`, unless its inherited access is off. It does
  not need `create`.
