# Proposal: Contextual Delegated Authority, Contract v2

**Status:** Proposed. **Not adopted.** Proposal identifier `contextual-authority-v2/draft.2`.

This document and its [fixtures](fixtures/) are a design proposal for [go-silex/unkill-forge#340](https://github.com/go-silex/unkill-forge/issues/340). They do not change [ADR-0002](../../adr/0002-delegated-authorization-contract.md) (contract v1), [ADR-0003](../../adr/0003-restricted-external-sharing.md) or [the specification](../../spec.md), and they authorize no implementation. A draft, a review verdict or a merge of this text is not adoption. Adoption is a separate, explicit joint decision that pins the exact revisions listed in [§12](#12-pinning-and-adoption). Until then no engine or provider may implement, advertise or accept contract version `2`.

All names, references and values in this document and in the fixtures are synthetic.

## 1. Problem

Contract v1 gives an actor one affiliation, one instance-wide internal audience and one binary `external_sharing` fact. It cannot express a person who works in several contexts with different rights: for example someone who creates privately in context A, may open access to identified recipients only in A, and receives the internal audience of context B without being able to create there. Mapping such a person onto v1 either lends powers from one context to another or withholds rights they hold.

This proposal adds a **document context**: a stable opaque reference stored on each artefact, separate from its owner and audience. Actor facts are reported per context, and every document decision reads only the facts of that document's context.

## 2. Scope and non-goals

In scope: a versioned wire proposal (actor facts, group and subject directory queries), the Forge-side decision rules that consume it, failure classes, a compatibility matrix, synthetic request/response fixtures with expected decisions, and the exact items to ratify.

Out of scope: any implementation, schema, migration, import, startup change or UI; changes to standalone mode; changes to contract v1; any specific product, employment category or business model. The flows owned by [#311](https://github.com/go-silex/unkill-forge/issues/311), [#302](https://github.com/go-silex/unkill-forge/issues/302), [#332](https://github.com/go-silex/unkill-forge/issues/332) and [#337](https://github.com/go-silex/unkill-forge/issues/337) are unchanged by this text; §8 only proposes the eligibility source that #311 asks to settle.

## 3. Terms

These terms are defined for this proposal only.

| Term                    | Meaning                                                                                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Context                 | A provider-defined unit of work identified by a stable opaque reference. A context is either a **unit** or an **aggregate** (a context the provider defines over several units).         |
| Document context        | The context stored on an artefact at creation. Immutable for the artefact's life. Not an owner, not an audience, not a group.                                                            |
| Attachment              | The actor appears in the `contexts` list of a complete, valid actor-facts answer. Absence from a complete answer is **detachment**.                                                      |
| Creation power          | `create`: the actor may create a new artefact bound to this context. Attachment does not imply it; losing it alone does not detach.                                                      |
| Internal collection     | The dynamic set of internal actors who **receive** a context's internal audience (`receive_internal`). It has no group reference and is never a grant.                                   |
| Collection targeting    | `target_internal`: the actor may raise a document's internal access in this context. It does not make the actor a member of the collection.                                              |
| Identified opening      | `open_identified`: the actor may add a grant to an external group (a team of identified external readers).                                                                               |
| Anonymous opening       | `open_anonymous`: the actor may make a document public, create a share link, or create or retarget a short link to a share link.                                                         |
| Eligibility             | Provider answer about a **target**, in one context: whether a group may become a new recipient, or whether a human may become an owner. Never a membership and never a document verdict. |
| Effective ownership     | The recorded owner holds owner powers only while active, internal, human, and attached to the document context.                                                                          |
| Explicit administration | `administration.global: true`. Scoped administration (`scopes`) never implies it, never gives a document rank and never gives a context power.                                           |

## 4. Settled semantics

These obligations are the substance of the proposal. They do not depend on the field names, paths or version strings of §5, which are proposed separately.

- **S1 — Roles stay split.** Forge keeps identity proof, credential checks, consent and every document decision. The provider keeps current business facts and target eligibility. The provider never receives an artefact, an action or a document identifier and never returns a verdict about a document. Forge keeps no copy of facts, labels or eligibility and has no cache, grace period, fallback or second local policy.
- **S2 — One fresh lookup per operation.** Each protected operation or page makes exactly one actor lookup, which returns **every** context the actor is attached to, with the powers of each. At most one directory exchange (one group description, one group search, one subject description or one subject search) may follow it in the same operation. No operation makes a third call.
- **S3 — No union.** Every document decision reads only the facts of the document context. Powers held in another context, a scoped role, ownership and global administration never substitute for each other or for a missing context power.
- **S4 — Context is stable and separate.** An artefact receives exactly one context at creation, atomically with the artefact, and keeps it through edits, revisions, rename, ownership transfer, trash and restore. No later write changes it. The context is neither its owner nor its audience.
- **S5 — Creation choice.** A context is usable for creation only if its `create` power is present in the current operation. Without an explicit choice, exactly one creatable unit is chosen automatically. Several creatable units require an explicit choice. An aggregate is never chosen automatically, even when it is the only option. A choice is bound at preparation and checked again at publication; if it is no longer creatable, the publication is refused and never retargeted.
- **S6 — Receipt, emission and target eligibility are independent.** Receiving the internal collection (`receive_internal`) gives read rights through internal access only. Opening routes (`target_internal`, `open_identified`, `open_anonymous`) requires document authority first and never gives receipt. Target eligibility is a property of the target in the document context, answered by the provider, and never makes the actor a member. A service opens no route at all, whatever rank it reaches.
- **S7 — Openings are checked per route on every write.** Forge compares the document before and after each write. Each route that did not exist before must meet its own conditions in §6.3, in the document context: the power that §6.3 names for that route, if any, plus current eligibility for a new group recipient. A combined write lacking any required power or eligibility, or any new route attempted by a service, is refused as a whole.
- **S8 — Grants are retained.** An existing grant never needs new eligibility. An explicit group covers its current and future active members; leaving or rejoining the internal collection does not touch it, and losing an opening power never revokes an open route.
- **S9 — Ownership follows attachment, not creation.** At the next operation after detachment from the document context, owner powers are suspended; content, audience, links and other grants stay. Reattachment restores them only while the person is still the recorded owner. Losing only the creation power changes nothing. Provider failure is never interpreted as detachment.
- **S10 — Transfer and recovery read the target's eligibility, not the actor's facts.** Only an effective owner or an explicit global administrator can transfer. The recipient's eligibility comes from a subject description for the document context, bound at commit, even when the recipient is the actor. Transfer and recovery never widen an audience and never need an opening power.
- **S11 — Versions never mix.** An installation runs exactly one contract version. A deployment requiring v2 accepts no v1 answer, sends no v1 query, never translates the binary v1 `external_sharing` fact into v2 powers and never falls back to local rights.
- **S12 — A fresh installation needs nothing imported.** A new v2 installation starts with no imported identities, documents, grants or links; its first artefact is created through the ordinary creation rule.

## 5. Proposed wire contract

Everything in this section is proposed and subject to ratification ([§12](#12-pinning-and-adoption)). Transport, mutual TLS, the 2 s deadline per call covering the whole body, no redirect, no retry, `Cache-Control: no-store`, the identity block (`actor.kind`, `actor.subject`, `actor.represents`) and its bindings are unchanged from [ADR-0002 §1–§2](../../adr/0002-delegated-authorization-contract.md#1-identity-and-correlation).

| Query                      | Path                           | When                                                                   |
| -------------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| Actor facts                | `/forge-authority/v2/actor`    | Once per protected operation or page                                   |
| Groups (describe/search)   | `/forge-authority/v2/groups`   | At most once, after a confirmed actor, when the operation names groups |
| Subjects (describe/search) | `/forge-authority/v2/subjects` | At most once, after a confirmed actor, for transfer and recovery only  |

Every request and response carries `contract_version: "2"`, `instance`, `operation_id` and `actor`. Every directory request and response also carries the context it concerns. A response correlates only when all of them echo the request exactly.

### 5.1 Actor facts

Request: identical in shape to v1, with `contract_version: "2"`. Successful response `200`:

```json
{
  "contract_version": "2",
  "instance": "forge-example-v2",
  "operation_id": "op-ctx-7f3a20b1c9d4e5f6",
  "actor": { "kind": "human", "subject": "user-2001" },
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
        "receive_internal": true,
        "target_internal": true,
        "open_identified": true,
        "open_anonymous": false
      },
      {
        "ref": "ctx-unit-b",
        "kind": "unit",
        "create": false,
        "receive_internal": true,
        "target_internal": false,
        "open_identified": false,
        "open_anonymous": false
      }
    ]
  }
}
```

- `status`, `affiliation`, `administration` and `groups` keep their v1 meaning. `external_sharing` does not exist in v2; its presence makes the facts invalid.
- `contexts` lists every context the actor is attached to, at most 100, each `ref` once. All five powers are required booleans. `kind` is `unit` or `aggregate`. An empty list is valid: the actor is attached nowhere.
- A context reference is 1–128 printable ASCII characters without spaces, opaque, scoped to the instance, and never reused for another context.
- **Ceilings.** An `external` actor holds no administration and no power except attachment (`create`, `receive_internal`, `target_internal`, `open_identified` and `open_anonymous` all `false`). A `service` holds no administration and no `create`, `target_internal`, `open_identified` or `open_anonymous`; it may hold `receive_internal`. An agent receives its represented human's facts. A response above a ceiling is a definitive refusal (§7). Separately from these fact ceilings, a service with valid facts never opens a new route (§6.3), even with a rank that would allow it.
- A provider that cannot list every context within the bound must fail (`503`); it never truncates.

### 5.2 Groups

As v1 §3, plus a required `context` in the request and echoed in the response, and an `eligible` boolean in every visible descriptor:

```json
{
  "contract_version": "2",
  "instance": "forge-example-v2",
  "operation_id": "op-ctx-1b2c3d4e5f60718a",
  "actor": { "kind": "human", "subject": "user-2001" },
  "context": "ctx-unit-a",
  "describe": ["grp-ext-reader-a", "grp-hidden-x"]
}
```

```json
{
  "contract_version": "2",
  "instance": "forge-example-v2",
  "operation_id": "op-ctx-1b2c3d4e5f60718a",
  "actor": { "kind": "human", "subject": "user-2001" },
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
    },
    { "ref": "grp-hidden-x", "discoverable": false, "active": true }
  ]
}
```

- `eligible` means the group may become a **new** recipient of a document in this context. It is `false` for an inactive group and for a group outside the context. It never means the actor is a member.
- Permitted group forms are only provider-defined opaque references: a stable internal group bounded to the context (possibly with a single member), a dynamic external team, or several external groups granted at once; all are named in one description within its 100-reference bound, with no materialized member list and no subject query for these grants.
- A hidden descriptor carries only `ref`, `discoverable` and `active`. An unknown or deleted reference is hidden and inactive.
- A description names each requested reference once, at most 100 (existing grants and requested additions together). Exactly one descriptor per reference; missing, duplicate, extra or malformed descriptors make the whole answer unavailable.
- A search sends `"search": { "text": "...", "limit": 20 }` (limit 1–20) and an optional opaque `cursor`. It returns at most `limit` distinct discoverable descriptors, eligible or not, and `next_cursor` or `null`. A hidden group in a search makes the page unavailable. Each page is a new operation with its own actor lookup; the cursor carries no authority and is valid only with the same context.

### 5.3 Subjects

New in v2. Used only for ownership transfer and recovery ([§8](#8-transfer-and-recovery)); never for audiences and never for access.

Subjects are typed and human-only: every item and descriptor carries `"kind": "human"`, so the key is the v1 identity key (instance, kind, subject) plus the context. Forge never describes a service or an agent reference. Description of up to 50 distinct (human subject, context) pairs:

```json
{
  "contract_version": "2",
  "instance": "forge-example-v2",
  "operation_id": "op-ctx-9a8b7c6d5e4f3021",
  "actor": { "kind": "human", "subject": "user-2005" },
  "describe": [
    { "kind": "human", "subject": "user-2009", "context": "ctx-unit-a" },
    { "kind": "human", "subject": "user-2010", "context": "ctx-unit-a" }
  ]
}
```

```json
{
  "contract_version": "2",
  "instance": "forge-example-v2",
  "operation_id": "op-ctx-9a8b7c6d5e4f3021",
  "actor": { "kind": "human", "subject": "user-2005" },
  "subjects": [
    {
      "kind": "human",
      "subject": "user-2009",
      "context": "ctx-unit-a",
      "discoverable": true,
      "known": true,
      "eligible_owner": false,
      "label": "Owner Nine"
    },
    {
      "kind": "human",
      "subject": "user-2010",
      "context": "ctx-unit-a",
      "discoverable": true,
      "known": true,
      "eligible_owner": true,
      "label": "Recipient Ten"
    }
  ]
}
```

- `eligible_owner` is `true` exactly when the subject is a known, active, internal human attached to that context. It ignores the creation power. A reference that is not a human of the instance (for example a service's) is an unknown human: never eligible.
- **Visibility.** The provider describes a pair visibly when the actor has explicit global administration or is attached to that context; otherwise the descriptor is hidden: `{ "kind", "subject", "context", "discoverable": false }`. A hidden descriptor for an actor with global administration is invalid. An unknown subject is hidden from a non-administrator and visible with `known: false`, `eligible_owner: false` and no `label` to an administrator.
- `label` is a display name, present exactly when `known` is `true`. It never contains an email address or contact detail.
- A search sends `"context"`, `"search": { "text": "...", "limit": 20 }` and an optional `cursor`, and returns at most `limit` distinct descriptors that are visible, known and eligible for that context, plus `next_cursor`. Forge sends a subject search only for an actor who is an effective owner in that context or a global administrator.
- Missing, duplicate, extra or inconsistent descriptors, or a descriptor whose `kind` is not `human`, make the whole answer unavailable.
- **Error bodies** of any directory query echo `contract_version`, `instance`, `operation_id`, `actor` and, when the request has one, its top-level `context`. A subject description has none; its pairs are not echoed in an error, and correlation rests on the operation identifier, which applies to one request only.

## 6. Forge decision rules

The provider supplies facts; Forge alone evaluates these rules, in the same transaction as the read or write. `e` denotes the actor's entry for the document context `c`; when absent, every power is `false` and the actor is detached from `c`.

### 6.1 Creation

| Situation (current operation)                                                      | Outcome                                                    |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Explicit choice of a context whose `create` is `true`                              | That context                                               |
| Explicit choice of any other reference (foreign, unknown, detached, not creatable) | Denied `context_not_allowed`; nothing reveals which        |
| No choice, exactly one creatable unit                                              | That unit, reported to the caller                          |
| No choice, two or more creatable units                                             | Invalid input `context_required`                           |
| No choice, no creatable unit but a creatable aggregate                             | Invalid input `context_required`                           |
| No creatable context at all                                                        | Denied `no_creation_context`                               |
| Publication after preparation when the bound context is no longer creatable        | Denied `context_not_allowed`; nothing written, no retarget |
| A write to an existing artefact naming a context different from its own            | Invalid input `context_change_refused`                     |
| A creation or write naming several contexts                                        | Invalid input `context_not_single`                         |

Initial audience without an explicit audience: private, no group, no link; internal access `editor` when `e.receive_internal` and `e.target_internal` are both `true`, otherwise `none`. An explicit initial audience replaces only the fields it names and is evaluated by §6.3 against an empty "before" state (private, internal access `none`, nothing granted). An agent creates for its represented human, who becomes the owner. A service cannot create.

### 6.2 Rank

The rank is the highest applicable source, as in the [access model](../../spec.md#6-access-model), with only the actor source changed:

| Source                                                                       | Rank                                    |
| ---------------------------------------------------------------------------- | --------------------------------------- |
| Explicit global administration (active internal human)                       | `manager`, plus admin actions           |
| Effective owner: recorded owner, active internal human, attached to `c`      | `manager`, plus transfer                |
| Internal actor with `e.receive_internal`                                     | the document's internal access          |
| Member of a granted group (`groups` fact), matching affiliation, any context | the grant's access (external: `reader`) |
| Public visibility                                                            | `reader`                                |

External actors never exceed `reader`, read and comment only in shared threads, and never see internal threads or notes, as today. Anonymous routes never grant comment rights. One lookup feeds every row of a catalogue page, the consistency digest and the write guards.

**Filters versus targets.** A catalogue or search may carry a **filter list** of context references. It only narrows rows that the rank already allows (`context IN list`); it is never an authority source, never sent to the provider and never a default for a write. A reference the actor is not attached to, or that is unknown, simply matches its rows or nothing. A **write target** is always exactly one context: the creation choice (§6.1) or the artefact's stored context. A list supplied where a target is expected is refused as `context_not_single`.

### 6.3 Openings

Ordinary authority comes first (`manager` for audience changes, admin for trash restore). A requested group carries only its reference and access: its affiliation, like its eligibility, comes from the provider's description in `c`, never from the request. Then, for each route present after the write and absent before:

| New route                                                                          | Needs, in context `c`                                                                                                                                                                          |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Internal access raised (`none`→`reader`, `reader`→`editor`, …)                     | `e.target_internal`                                                                                                                                                                            |
| Grant to a group not granted before, described as internal                         | Descriptor in `c`: discoverable, active, `eligible`                                                                                                                                            |
| Grant to a group not granted before, described as external (`reader` only)         | `e.open_identified` and descriptor in `c`: discoverable, active, `eligible`                                                                                                                    |
| Public visibility, new share link, short link created for or moved to a share link | `e.open_anonymous`                                                                                                                                                                             |
| Restore from trash                                                                 | Each route it brings back: internal access → `target_internal`; active external groups, hidden ones included → `open_identified`; public, share links and their short links → `open_anonymous` |

- Reductions, removals, revocations, edits, publications without audience change, revision restores, saving the same audience and retrieving an existing link open nothing.
- A role change on an existing grant needs the group discoverable and active, not new eligibility. Hidden grants and the presented-audience confirmation follow ADR-0002 §3 unchanged: a group change on an existing artefact is checked against the audience presented to the actor (visible grants and the count of hidden ones), and a stale presentation is refused (`audience_changed`) before any eligibility check. In the fixtures, `engine.operation.input.presented` stands for that confirmation.
- **Service ceiling.** An actor of kind `service` opens no new route of the table above, including a grant to an internal group that is visible, active and eligible, and including a raise of internal access, whatever rank it holds (for example `manager` through internal access `manager` received with `receive_internal`). The attempt is refused as `ceiling_route` with valid facts, distinct from `ceiling_violation`, which rejects the facts themselves. A human needs no additional power for a new internal group. Writes that open nothing keep their ordinary rules.
- Evaluation order: rank (`rank_insufficient`); service ceiling on any new route (`ceiling_route`), before any directory exchange; powers whose need is known without the provider, that is internal access and anonymous routes (`power_missing`); then the group description; then the presentation check; then `open_identified` for each new group described as external (`power_missing`); then eligibility (`target_not_eligible`). Forge makes no directory exchange when an earlier step refuses. A hidden or ineligible target gets the same neutral `target_not_eligible`, which never reveals its affiliation. A trash restore with external grants describes them before checking `open_identified`, because only active groups count.
- An artefact without a stored context (possible only on data that predates v2, which this proposal never creates) opens no route (`unbound_context`), grants no owner power and no internal access; administration, grants and public visibility still apply.

## 7. Failure classes

| Class                                  | Detected when                                                                                                                                                                                | Forge outcome                      | Audit         |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------- |
| Facts deny                             | Valid facts; the rules of §6 refuse (inactive, detached, power missing, ineligible target, not creatable)                                                                                    | Existing refusal for the surface   | `denied`      |
| Invalid input                          | Valid facts; the request lacks a required choice or tries to change the stored context                                                                                                       | Validation error; nothing written  | `denied`      |
| Unbound credential                     | As v1                                                                                                                                                                                        | Definitive refusal, no lookup      | `denied`      |
| Identity mismatch or ceiling violation | Correlated `403 identity_mismatch`; or facts above the ceilings of §5.1                                                                                                                      | Definitive refusal                 | `denied`      |
| Unavailable                            | As v1, plus: `contract_version` other than `"2"`; `external_sharing` present; invalid, duplicate or over-bound `contexts`; incomplete or inconsistent directory answer; missing context echo | Temporary refusal; nothing written | `unavailable` |
| Late or mismatched                     | As v1, including a context echo that differs from the request                                                                                                                                | Discarded; unavailable             | `unavailable` |

A valid complete answer without context `c` is detachment, a settled fact. An invalid, partial or late answer is unavailability and proves nothing about attachment. Audit entries add the document or creation context reference (`context`, `null` when none applies) and the directory query kind (`directory`: `groups.describe`, `groups.search`, `subjects.describe`, `subjects.search` or `null`), and still never contain facts, groups, labels or eligibility.

## 8. Transfer and recovery

This is the eligibility source #311 asks to settle. It adds no call beyond S2: the subject query is the single optional directory exchange of its operation.

| Operation                        | Actor requirement                                | Directory exchange                                                                       |
| -------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Recipient picker (one page)      | Effective owner of the document, or global admin | Subject search in `c`                                                                    |
| Transfer or recovery commit      | Effective owner, or global admin                 | Subject description of exactly the recipient in `c`, even when it is the actor           |
| Recovery listing (one page ≤ 50) | Global admin                                     | Subject description of the distinct (recorded owner, document context) pairs of the page |

- The flow is bounded and not circular: the subjects to describe come from Forge's stored owners or the submitted recipient, never from a previous directory answer, and the actor facts never answer for another subject.
- A commit binds the instance, the recipient subject, the document context, the observed owner and the artefact; the transaction refuses a changed owner or a concurrent transfer and writes nothing. An ineligible or hidden recipient gets the neutral `target_not_eligible`; an unavailable description is a temporary refusal.
- A recovery listing shows a row as needing recovery only when its owner's visible descriptor says `eligible_owner: false`. An unavailable answer shows no owner state at all and declares no ownership lost.
- A former owner who becomes attached again after a transfer is not the recorded owner and displaces nobody.
- A context the provider no longer lists for anyone leaves its documents readable through grants and administration, with no eligible owner; see open question Q3.

## 9. Operation budget

| Operation                                           | Actor lookup | Directory exchange            |
| --------------------------------------------------- | :----------: | ----------------------------- |
| Read, protected opening, catalogue page             |      1       | none                          |
| Upload preparation; publication without audience    |      1       | none                          |
| Creation or audience change naming groups           |      1       | group description in `c`      |
| Audience picker page                                |      1       | group search in `c`           |
| Share link, public visibility, short link           |      1       | none                          |
| Restore from trash with group grants                |      1       | group description in `c`      |
| Recipient picker, transfer commit, recovery listing |      1       | subject search or description |

No operation combines a group query and a subject query. Provider time per operation is therefore at most twice the deadline.

## 10. Compatibility

| Installation                           | Provider serves v1 only                  | Provider serves v2 only     | Provider serves both      |
| -------------------------------------- | ---------------------------------------- | --------------------------- | ------------------------- |
| Standalone                             | Not contacted; unchanged                 | Not contacted; unchanged    | Not contacted; unchanged  |
| Delegated, contract v1 (ADR-0002)      | v1 as specified                          | Every operation unavailable | v1 only                   |
| Delegated, contract v2 (this proposal) | Every operation unavailable; no fallback | v2                          | v2 only; never a v1 query |

- A response whose `contract_version` differs from the request is unavailable in both directions. Neither side downgrades.
- A v2 deployment refuses at startup a missing or ambiguous contract version, the v1 restricted-sharing setting, a designated sharing group and any local source of business rights listed by ADR-0002. Startup checks belong to [#350](https://github.com/go-silex/unkill-forge/issues/350).
- Standalone keeps its defaults, Directory Sync, local roles and the ADR-0003 setting.
- Moving an existing installation between versions is not defined here and needs a separate, product-specific decision. A v2 installation is expected to start fresh (S12); §6.3 defines the refusal policy for any artefact without a context.

## 11. Fixtures

[`fixtures/`](fixtures/) holds the machine-readable examples. [`manifest.json`](fixtures/manifest.json) lists the files, the proposal identifier, the fixture format and the scenario count. Each scenario file is a JSON array of scenarios with three clearly separated parts:

| Part               | Keys                                             | What it is                                                                                                                                                |
| ------------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Envelope           | `id`, `title`, `covers`, `notes`                 | Fixture metadata. Never sent on the wire, never stored by Forge. `id` is stable across revisions.                                                         |
| Engine data        | `engine.before`, `engine.operation`, `expected`  | Synthetic Forge state, the requested operation and the expected decision and resulting state. Not wire messages; the shape is illustrative, not a schema. |
| Exchanged messages | `wire[]`: `query`, `path`, `request`, `response` | The exact bodies a conforming Forge sends and a conforming provider returns, in order.                                                                    |

- `engine.operation.actor` is the identity Forge bound from the credential; the same object appears verbatim as `actor` in every request.
- `response` holds `status`, `headers` and `body`, or `transport` for a failure without a body (`timeout`, `tls_failure`), and an optional `arrives_after_ms` measured from the start of the call.
- `expected.outcome` is `allowed`, `denied`, `invalid_input` or `unavailable`, with a `reason` from §6–§7. `expected.after` is the artefact state after the operation, or `"unchanged"`. `expected.audit` lists the audit entries of the lookup.
- Operation inputs name groups by `{ group, access }` only, recipients and observed owners by typed `{ kind, subject }`, filters by `filter_contexts`, and the confirmed audience by `presented`.
- Depending on the operation, `expected` also holds `rank`, `context` (chosen at creation), `rows` (catalogue or recovery page), `choices`, `unavailable_choices` and `next_cursor` (picker pages).
- Reason codes are fixture vocabulary for Forge outcomes, not wire values: `not_found`, `rank_insufficient`, `inactive`, `context_not_allowed`, `no_creation_context`, `context_required`, `context_change_refused`, `context_not_single`, `audience_changed`, `external_reader_only`, `power_missing`, `target_not_eligible`, `owner_changed`, `unbound_context`, `identity_mismatch`, `ceiling_violation`, `ceiling_route`, and for unavailability `timeout`, `transport_failure`, `late`, `uncorrelated`, `version_mismatch`, `provider_unavailable`, `invalid_facts`, `incomplete_directory`.
- A provider consumer replays each `request` against its synthetic directory and compares the `response`; a Forge consumer plays the `response` and compares `expected`. Scenarios with no `wire` entry (standalone controls) concern Forge only.
- Responses fall into three kinds. A provider is expected to produce only the first two; the third is never asked of a real provider:

  | Kind                                 | Who produces it                                      | Scenario IDs                                                                                                                                                                                               |
  | ------------------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Conforming answer                    | The provider, from its synthetic directory           | Every scenario not listed below                                                                                                                                                                            |
  | Legitimate negative answer           | The provider, conforming                             | `CTX-A11` (detachment), `CTX-A16` (identity mismatch), `CTX-A17` (503), `CTX-A18` (inactive), `CTX-R14`, `CTX-R15`, `CTX-R20`, `CTX-R22` (not eligible or hidden), `CTX-S11`, `CTX-S29` (ineligible group) |
  | Fault injected on the receiving side | The test bench in front of Forge; never the provider | `CTX-A04`–`CTX-A10`, `CTX-A12`–`CTX-A15`, `CTX-R16`, `CTX-R19`, `CTX-S25`, `CTX-S26`                                                                                                                       |

  A Forge consumer plays all three; a provider consumer replays only the first two and treats the third as receiver-side evidence. A negative descriptor inside an allowed operation (`CTX-R18`, `CTX-S14`, `CTX-S15`, `CTX-S24`) is part of a conforming answer.
- Every `operation_id` is unique across the fixture set, and every exchange of one scenario shares it.

## 12. Pinning and adoption

Adoption, if it happens, is recorded outside these files in one decision that names:

1. the contract version string (proposed: `"2"`);
2. the specification revision: this file's Git blob SHA and the commit that contains it;
3. the fixture revision: the Git tree SHA of `fixtures/` in that same commit (`git rev-parse <commit>:docs/proposals/contextual-authority-v2/fixtures`);
4. the agreed failure semantics: §7 and the unavailability cases in the fixtures, as of that revision;
5. the answers to the open questions of §13 and any rejected item of this list.

The files never embed their own hashes, and their `status` stays `proposed`: the adoption record references them, so no file has to change after it is hashed. Any later change to the files is a new revision that needs its own adoption. Both implementers consume the same pinned tree.

Items to ratify, each separately accept or amend: the version string and paths (§5); the `contexts` shape, bounds and ceilings (§5.1); group eligibility (§5.2); the subject query and its visibility rule (§5.3, §8); the creation rule and default audience (§6.1); the requirement of `target_internal` for raising internal access, including for administrators (§6.3); the trash-restore rule; the unbound refusal policy; the failure mapping (§7); the fixture envelope (§11).

## 13. Open questions

- **Q1 — Services.** This proposal forbids services from creating and from opening any new route, internal groups and internal access included, even when an independent grant makes the service a Manager. A product that needs automated publication would need an owner model for services; not proposed.
- **Q2 — Administrators and the internal collection.** §6.3 requires `target_internal` from administrators too, so that no global role substitutes for a context power. The alternative keeps ADR-0003's rule that internal access is never restricted.
- **Q3 — Context retirement.** When no one is attached to a context any more, its documents have no eligible owner. Recovery could allow transfer to an eligible owner of another context, which would break S4's link between owner and context; not proposed.
- **Q4 — Recovery listing filter.** A page shows the owner state of its own rows; filtering the whole catalogue to detached owners would need a provider answer per row or a copy of state, both excluded by S1–S2.

## 14. Considered options

- **Keep one affiliation and add per-context flags to `groups`:** would make group membership carry powers and let any membership lend them to another context.
- **Send the document context in the actor lookup and return facts for it only:** would require one lookup per context on a catalogue page and let the provider tailor answers per document. Rejected: one lookup returns all contexts.
- **Derive another person's eligibility from the caller's facts or a group listing:** cannot establish current status or attachment of someone else. Rejected for the subject query.
- **A third call for transfer:** exceeds the operation budget. Rejected: the subject query replaces the group query in those operations.
- **Infer the context from the owner, audience, URL or last choice:** silently moves documents between contexts. Rejected.
- **Translate `external_sharing` into both opening powers:** grants a power nobody reported. Rejected.
