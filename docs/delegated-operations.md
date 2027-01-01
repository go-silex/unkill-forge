# Protected operations in delegated mode

This inventory maps every Forge request surface to its caller, its lookup boundary and the code
that decides. [ADR-0002 §5](adr/0002-delegated-authorization-contract.md#5-operation-boundary)
defines the boundary. Standalone behaviour is unchanged on every row.

## Starting delegated mode

Forge starts in delegated mode when its configuration is complete; it needs no other switch. Standalone
stays the default. The [authority contract](authority-contract/README.md#configuration) gives the one
configuration, what it refuses and how to deploy it. This is a capability of the engine: it qualifies
neither an application nor an installation. First establish the
[prerequisites](#provider-prerequisites-and-recovery).

- **A new, empty installation.** Forge has no tool to map the owners, grants, members or robots of a
  standalone installation to the application, and does not detect them. Do not add `AUTHORITY` to an
  installation in use.
- **One direction.** Forge does not record that an installation was delegated. Removing `AUTHORITY`, or
  setting it to standalone, starts standalone with its local rules: never do it to work around an outage.
- **Outage.** If the application cannot confirm an actor, operations answer a temporary refusal. The
  Worker keeps running, and public and share-link delivery continue.
- **Audience history.** Reading or changing a document's audience as a Manager counts that document's past
  audience changes, so its cost grows with the document's audit entries
  ([measures](#cost-of-the-audience-history)).

## The operation context

[`runOperation`](../src/core/operation.ts) runs one protected operation:

1. Binds the caller from the credential Forge authenticated (`bindIdentity`).
2. Makes one fresh actor lookup through the `AUTHORITY_CHANNEL` binding (`lookupOperation`).
3. Projects the confirmed facts (`projectDelegatedActor`).
4. Records one `authority.lookup` audit entry.

`runOperation` sends every delegated operation to `runDelegatedOperation`, which keeps this lifecycle.
Every document decision of the operation uses that one `Actor`; it can make at most one
second query, of groups (`OperationContext.groups`) or of people
(`OperationContext.subjects`). The context caches, replays and falls back to nothing. An operation concerns
one context at most: the one it was opened with, or the one it resolves from the facts and binds with
`bindContext`. Only the recovery page describes owners of several contexts.

The contract gives the [audit entry](authority-contract/README.md#what-forge-stores-and-audits) and the
[refusals](authority-contract/README.md#refusals-and-failures). Each entry is an `audit_log` row with
`member_id` and `artefact_id` NULL. Its outcome is `denied` also for a slug answered as unavailable
because the caller cannot see its artefact. If the entry of a completed operation cannot be stored, Forge
logs its operation ID and still returns the result: a committed write is never reported as a failure to
repeat. The entry bypasses the MCP credential guard: a credential revoked after the operation's writes
committed neither loses the entry nor turns the committed write into a refusal.

After each answer of the application, the lookup and the second query alike, `runOperation` checks the
credential again, on every page and tool: a session, personal token, grant or access token that expired
or was revoked while Forge waited reads and writes nothing. Database guards then cover sessions,
personal tokens and grants up to the commit. The expiry of an access token, or its own revocation, is
known only at that check.

Comment, notes, publication, edit and restoration operations, in the reading room as over MCP, apply
only to the document their slug named when the request arrived, or to its absence. `runOperation`
checks the caller only; `openDocumentOperation` reads the ID as soon as the slug is known and the
caller admitted, before a request body is awaited, and hands it to the core, which decides
with it wherever it resolves the slug, next to the caller's rights, as the settings operations do. If
the slug was freed or taken by another document meanwhile, they read and write nothing. A caller who
cannot see the document gets the same answer whether or not it moved; one who may edit its successor
gets a `conflict` for a revision. Only a first revision may fill a slug that named nothing on arrival,
and it never adds to a document that appeared since.

Standalone, `runOperation` runs as the authenticated local member: it makes no lookup and records
no lookup entry.

## Callers

| Caller                   | Authentication (validity only in delegated mode)                                                 | Bound identity                   |
| ------------------------ | ------------------------------------------------------------------------------------------------ | -------------------------------- |
| Browser session          | Live, unexpired, unrevoked session of the current member generation (`authenticateBrowser`)      | `human`                          |
| Consented MCP connection | OAuth grant in KV, grant credential source: generation and revocations (`grantMember`)           | `agent` for the consenting human |
| Personal API token       | Unrevoked token (`useApiToken`); generation and revocation guarded per statement (`mcpDatabase`) | `agent` for the holder           |
| Application service      | RFC 9068 access token from the identity source (`verifyServiceAccess`)                           | `service`                        |

In delegated mode, local `status`, `role` and `affiliation` never authenticate a credential and
never decide an operation. Sign-in and revalidation record the verified identity without local
admission; only a removed local row, like any revocation, ends its sessions.

A catalogue page and `list_artefacts` ask the application nothing about groups, so a delegated group
filter selects nothing: it never tells which documents carry a hidden group's grant. The
[access level](spec.md#access-levels) and its filter tell every internal reader that an internal or an
external group has access, never which one, its role or how many there are. Groups are searched
in the context of one document, from its access section or with `list_groups`.

## Revisions, reads and comments

- An upload preparation (`create_uploads`) is one operation: it checks the actor's facts and issues
  capabilities. `PUT /upload/…` makes no lookup and only stores the prepared bytes. It decides
  nothing about publication.
- Each publication (`publish`, `edit_file`, `restore_revision`, `edit_notes`) is a new operation.
  Its facts decide in the single revision batch, beside the credential guard and the head
  compare-and-set. A refusal writes nothing: no revision, consumed upload, attribution reference,
  audience change or success entry. Only a lost compare-and-set, which wrote nothing, is retried.
- Delegated, a revision keeps the visibility, inherited access and groups of its artefact: they change through the
  delegated audience operation and its guarded grant version. A local group list never becomes delegated
  grants.
- Reads, notes, the Manage document detail and comments decide with the request's or call's facts.
  The reading room's comment and notes endpoints make one lookup per request. Public and share-link
  delivery stay independent.
- Delegated, the Share and Details panels show only controls backed by operations on its facts:
  tags, rename, deletion and, for a Manager, the access form and the share links below. They show no
  local grants or revision restore. The owner or a global administrator also gets a link to the
  [ownership transfer](#ownership-transfer) page. Opening the document describes its owner and the authors
  of the versions shown in one `subjects.describe` query, only to name them
  ([`document-people.ts`](../src/core/document-people.ts)): without an answer, the page opens with their
  references. A step of an access change names nobody, since its query is about groups.

## Contexts

Every document belongs to one context. The contract gives the
[rank, power, creation and ownership rules](authority-contract/README.md#what-the-facts-give). These
modules apply them:

- [`creation-context.ts`](../src/core/creation-context.ts) alone chooses the context of a new document.
- [`delegated-creation.ts`](../src/core/delegated-creation.ts) prepares the uploads of a new document and
  publishes its first revision; both only create. The uploads keep the context chosen at preparation.
  Publication checks it against new facts and refuses if it can no longer be used, even when another
  unit remains. Every file is sent again, since saying that Forge holds one could reveal a document;
  the limit on inline files counts every distinct file for the same reason.
- A creation with both uploads and inline files follows the [rule of every publication](spec.md#9-mcp-server):
  uploads are checked before anything is stored, and their one hour is judged at that instant.
- The document, its context, first revision and initial audience are written in one batch. Groups are
  described once; the power is checked on every visible external group before any eligibility.
- The stored context names its instance and cannot change: the database refuses any later write to it.
- `discoverTargets` ([`group-query.ts`](../src/core/group-query.ts)) lists a visible group that is not
  eligible; a hidden group is not listed. Neither can become a new recipient, and both get the same
  refusal, decided on the description made by the writing operation.
- The [audience plan](../src/core/delegated-audience-plan.ts) applies that rule. `planInitialGrants`
  prepares the explicit grants of a new artefact with it, from a description the caller already made: the
  caller checks its powers on that description first. A change of audience gives the plan its power check,
  made between the confirmation and any eligibility.

### Creating a document

An agent can create a document from the conversation alone. All channels get the same decision from
`creation-context.ts` and add none of their own.

- **MCP**, with an OAuth connection or a personal API token, has two tools, `publish`
  and `create_uploads`, that can create. `context` is optional and takes one reference. Both return the
  context used; `publish` also returns the initial audience.
- A refusal about the context names its [`reason`](authority-contract/README.md#refusal-reasons). Its
  `contexts` lists only the contexts the person may create in, and nothing about the others. An outage is
  not a refusal.
- References are not names. An agent that only has a name asks for the reference.
- **Manage** has an optional form at `/create`, in English and French. It shows the same choices, selects
  only a sole unit, then shows the context and the default audience separately, with a message to copy to
  the assistant. It stores, grants and publishes nothing. After a refusal it selects nothing.
- `publish` revises a document only when the caller may edit it and passes `mode`; without `mode`, they
  meant a new document and get a conflict. A revision asks for no context, and naming another one is
  refused as `context_change_refused`. For anyone who cannot read the document, the slug counts as new
  until their own choice is settled, so the answer does not reveal it
  ([`delegated-publication.ts`](../src/core/delegated-publication.ts)).

### Existing documents

The rank keeps one definition, `accessRankSql` in [`artefact-access.ts`](../src/core/artefact-access.ts):
the head, details, lists, counts, facets, previews, openings, comments and every guarded write bind the
facts of their one lookup to it. Those facts list the contexts the actor is attached to and the rank they
inherit in each. A group reference never matches a context of the same name. A document **without a
stored context** has no effective owner and no inherited rank. On a document that
[opted out](authority-contract/README.md#inherited-access-of-one-document) (`artefacts.inherits_access`), the
inherited rank gives nothing: `receivedLevelSql` alone reads that choice, in delegated mode only. Its owner,
global administrators and granted groups keep their access.

- **Audit.** The entry names the stored context of the document, also when the actor may not know the
  document exists, and `null` for a catalogue page. `publish` and `create_uploads` on a slug whose document
  the actor cannot read are judged as creations: their entry names the context a creation settled, or `null`.
- **Uploads** prepared for a revision keep the context of their document. The issue, the
  publication before it stores an inline file, and its batch each require the chosen document itself, still
  at its slug and in that context. A document of another instance takes inline files only. Storage and D1
  share no transaction: a document lost while files are stored publishes nothing but may leave a blob.
  As for a creation, the limit on inline files counts every distinct file.
- **Ownership** is transferred and recovered as described under [Ownership transfer](#ownership-transfer).
- **No directory exchange on a read.** Details, rooms and catalogue pages make one lookup only. A Manager sees that
  groups have access (`audience.hasGroups`), not which; no catalogue filter by group selects anything, and
  the account page only counts the groups.
- **Shown, not decided, by the screens.** Manage and MCP show the core's decisions, as described under
  [What a Manager sees](#what-a-manager-sees). A group search always names one document: the general `/groups`
  page and the catalogue's **Find a group** stay closed.

### Opening an existing document

The contract gives the [power each new route needs](authority-contract/README.md#powers).
[`context-powers.ts`](../src/core/context-powers.ts) holds it for the context stored with the document,
and [`external-sharing.ts`](../src/core/external-sharing.ts) applies it to every write that may open a
route: visibility, audience, publication, share and short links and restore from trash. It runs before the
operation and again in its batch, and a refusal aborts the whole batch. Manage, MCP and the API add no
rule. A document without a context is never opened: its visibility and links can be reduced, and its groups
cannot be described, so they cannot change.

- **Order.** Rank; service; the powers known without asking the application, internal and anonymous; the one
  description of the groups; the confirmation; `open_identified`; eligibility. The first refusal decides the
  whole operation, and nothing is written.
- **Trash.** A restore describes the external groups only, and counts one as active unless the application
  says otherwise. The refusal names no group.

An ineligible, hidden, archived or unknown group gets one same refusal, which does not say which one it
was; MCP adds the `reason` `target_not_eligible` to all of them alike on `set_audience`. A service that
names any of them gets `ceiling_route`, whether or not the group already holds a hidden grant. During an outage of the group directory, a service that names any group, even a
visible one it only keeps, gets that same refusal: `unavailable` would tell that the group holds a grant. This is
only what the service is told, no decision of the application: the operation's audit still records `unavailable`,
nothing is written, and the same request can succeed after the outage. A person, or a service that names no
group, is told of the outage.

**One write for everything.** `setDelegatedAudience` changes visibility, inherited access and groups, and with
`shareLink` also creates one share link, in a single batch: a missing power for any of them leaves none. The
Manage access form asks for it with the field `shareLink=create`. The
document's page then gives the URL as after a link created alone, unless the change ended the person's Manager access: only its creation is then reported. MCP keeps
`create_share_link` apart.

**Changing groups.** No read names the groups, so the write itself gives the audience to confirm:

1. `setDelegatedAudience` ([`delegated-audience.ts`](../src/core/delegated-audience.ts)) with `groups` or
   `removeHidden`, and no presentation or an old one, writes nothing. It throws `StaleAudience`
   ([`delegated-audience-plan.ts`](../src/core/delegated-audience-plan.ts)), whose `current` is the audience
   that this Manager may see, their rank being read again after the description: visible grants, counts of hidden ones and a `presentation`.
2. The caller shows it, and starts a new operation with the complete list and that `presentation` once the
   person confirms. Forge never retries by itself.

MCP returns `current` in the `audience` field of the refusal, with the `reason` `audience_changed`. Manage
answers 409 with that audience in a form. An outage returns no audience. A change that names no group
needs no presentation and asks for no description.

**Who gets the answer.** A search result, a review, or any refusal of a change once the document was read, is released
only after the document's ID and the Manager rank were read again, last (`releaseToManager`). A person who lost that rank
meanwhile learns nothing else. The write batch alone decides a success, which may end its author's own Manager
access. An identity that ended or was refused meanwhile gets that refusal at once, without another read of the
document, whatever became of it. An outage stays `unavailable`, except for the service above.

### What a Manager sees

- **Context and powers.** `documentSharing` ([`document-sharing.ts`](../src/core/document-sharing.ts)) gives
  the stored context and four independent facts about the actor in it: their rank there, and
  opening documents to it, to external groups and to anyone. The document's page and the
  `sharing` field of MCP `get_artefact` show them apart from the owner, visibility and audience. A reader
  sees them too, without a control: only a Manager can use an opening. The context is named to people attached to it
  only; a Manager who is not learns that, and nothing else.
- **Inherited access.** `inheritsAccess`, in `get_artefact` and in the audience that `set_audience` returns, says
  whether the ranks of the context apply to the document. Every reader sees it, attached or not. It names no group.
  A Manager changes it with `set_audience`. The write is refused as `conflict` if the choice changed since it was
  read, or if a first share link was created or the last one disabled meanwhile, and is audited apart, as
  `artefact.inherited_access` with the value before and after. When it is turned off, `remaining` lists the kinds
  of access the document keeps: `public`, `groups` or `share_links`. A grant to an inactive group is kept, and
  opens nothing until the group is active again.
- **Three steps in Manage.** **See and change groups**, or a group found from the document, posts to
  `/artefacts/<slug>/access` and shows the current audience. **Review** shows the effect of the whole change:
  what is kept, added or removed, archived grants apart, hidden grants as a count, and existing links. It
  applies the limits of the write. Neither step writes. **Confirm**
  sends the change to the document's page, which decides everything again. It names the visibility that the
  review showed, and an opaque mark of its share links
  ([`reviewed-links.ts`](../src/core/reviewed-links.ts)): once any of them has changed, nothing is written and the
  person reviews again. So a reviewed reduction never opens, a link opened meanwhile is never kept unseen, and a
  review confirmed twice creates one link, since the batch checks the links too. Each step describes groups in the
  context of the document whose ID the form carries, whatever its slug names by then. A form submitted there directly gets
  the same decision. Asking for the current audience is a change without a presentation, so the audit records
  that step as `denied`.
- **Finding groups.** `/groups?artefact=<slug>` and MCP `list_groups`, whose `slug` is required, search in the
  document's context, for its Managers only: their rank is read again after the search. The links of a document's
  page also carry its ID, so a reused slug never leads the search to another document. A group the application shows but that cannot be added
  says why: `power_missing`, `target_not_eligible` or `ceiling_route`. A hidden group is absent from the results,
  and naming one gets the same answer as an unknown or ineligible one.
- **After a change.** It may remove the Manager's own access: Manage then says that the change was saved and
  opens the catalogue. If Forge cannot check that access, it says so and does not invite a second submission.
- **Trash.** Each document that can be restored shows which routes would come back, short URLs to its links
  included, and whether the restore would be refused for those that are not groups. The listing reads all this in
  the same statement as the deletion. No group is described there, so the page never says what its groups are:
  without `open_identified`, it only warns that an active external one would refuse the restore. This form
  must carry the deletion date shown: once the date is another one, nothing is restored.

## Document settings and favourites

Each of these is one operation, from the MCP tool call or from the submitted Manage form
(go-silex/unkill-forge#353):

- **Visibility alone** (MCP `set_visibility`), **title** (`set_artefact_title`, detail form), **tags**
  (`set_artefact_tags`, detail form), **rename** (`rename_artefact`, detail form), **archiving**
  (`set_artefact_archived`, detail form) and **deletion** (`delete_artefact`, detail form).
  The decision reads the head with the operation's facts. The guarded write checks again, in its
  own statement and with the same facts, the artefact ID, slug, liveness and the required rank
  (Editor for title and tags, Manager otherwise). A refusal aborts the whole batch, so neither the change,
  its audit entry, the rename's redirects nor the actor's attribution reference is written; Forge
  then reads the decision again to report it. An unchanged visibility, title or archived state writes nothing. An MCP call
  names its document by slug: it targets the document that slug named when the call arrived, so a
  document that took the slug during the lookup is refused as a conflict.
- **Favourites** (`POST /artefacts`) belong to the actor's attribution reference. Saving checks
  readability with the facts in the same transaction; an unreadable document aborts it.
- **Forms.** The form is read and validated before the lookup, so a malformed form, or one for an
  action that delegated mode does not serve there (such as a standalone transfer), is refused with 400
  and makes no lookup. A form rendered for a document whose slug now names another one is refused as a conflict and changes neither. A form submitted after the
  application withdrew the access, on the same session, is refused by the new lookup. Delegated,
  every statement of a submitted form runs behind the session's credential guard, like MCP writes:
  a session ended or revoked during the lookup commits nothing.
- **Notices.** Delegated, the notice after an action binds only the live session, without local
  status, role or affiliation, and never stores a secret. That of a new share link has the further
  conditions described [below](#share-links). The page that shows it is a new
  operation: an unavailable lookup there answers 503 for a reload, never a request to submit
  the form again.

## Audience and group selection

[`delegated-audience.ts`](../src/core/delegated-audience.ts) alone reads and changes a delegated
audience ([spec §6](spec.md#6-access-model)). Three kinds of operation use it
(go-silex/unkill-forge#354):

- **Reading.** A Manager's document detail (Manage) and `get_artefact` (MCP) name no group: they only
  say whether groups hold access. Seeing them is the first step of a change.
- **Changing.** The Manage access forms and MCP `set_audience` change visibility and grants in one guarded
  batch, after one description of the stored and requested groups. Omitted values stay unchanged; a form
  or call whose grants are no longer the ones shown is refused as a conflict and shows the current ones.
  Each visible grant is submitted with its choice: one that is neither kept nor explicitly removed refuses
  the save. Hidden grants go only with the collective checkbox or `removeHiddenGroups`, against the
  presentation that counted them.
- **Finding groups.** MCP `list_groups` and the read-only Manage `/groups` page make one search each, in
  the context of one document; every page of results is a new operation. A choice is no authorization: the
  next step describes it with the stored groups, offers it only when it may receive the document, and
  preselects no level.

After a save, the operation's own facts choose the next page: the document, or the catalogue when the
actor removed their own last access. That page is a new operation. If the acknowledgement of a write
is lost, Forge neither retries nor reports success; the reloaded page shows the current
audience.

### Cost of the audience history

A confirmation is valid for one version of the instance's grants on the document: the number of their
recorded changes. The read, the guard of an edit and the edit's result each count it. Measured on the local
D1 of the tests, with synthetic entries (go-silex/unkill-forge#329):

| Audit entries before the operation                                        | Read: rows | Edit: rows | Read: SQL time | Edit: SQL time |
| ------------------------------------------------------------------------- | ---------- | ---------- | -------------- | -------------- |
| 2 grant changes                                                           | 7          | 35         | 0.05–0.15 ms   | 0.1–0.15 ms    |
| 2 grant changes, 1,000 of another document                                | 7–8        | 35–38      | 0.05–0.15 ms   | 0.25–0.45 ms   |
| 2 grant changes, 1,000 publications of the document                       | 1,007      | 3,035      | 0.3–0.4 ms     | 0.75–0.8 ms    |
| 2 grant changes, 1,000 audience changes of the document by a local member | 2,007      | 6,035      | 0.7–0.85 ms    | 1.9 ms         |
| 200 grant changes                                                         | 403        | 1,223      | 0.2–0.25 ms    | 0.4–0.55 ms    |
| 1,000 grant changes                                                       | 2,003      | 6,023      | 0.55–0.7 ms    | 2–2.15 ms      |

- **Growth.** Each count goes through every audit entry of the document, found by the `audit_artefact_at`
  index: one row for an entry of another kind, such as a publication, and two for an audience change, with its
  author, found by ID. An audience change that the version does not count costs as much as one it does. With
  1,000 entries of another document, each count read at most one more row here; that is no promise of zero cost.
- **Queries.** A read is one statement. An edit is that statement, then one batch of five, two of which count
  again. Their number does not depend on the history.
- **Query plans.** They are the same for every history above. The read finds the document by slug, the guard and
  the result by ID; all three then search its owner, its grants, its audit entries and their authors by index.
  None scans a stored table. The attribution statement of an edit is counted in rows and time, without a plan.
- **Application lookup.** Each operation asks for one group description, which is not in these times. Here it is
  a double in the same process, too fast to measure. The actor lookup comes before and is not run.
- **Times.** Each is the range of two runs, themselves means of 20 operations; every edit adds an entry. D1
  reports whole milliseconds locally, so small values say little. In these runs an edit took 7 to 11 ms in all,
  mostly outside the reported SQL time. None of this predicts the latency of a deployed D1.

To measure again, run this command; it prints rows, times and query plans:

```sh
node node_modules/vitest/vitest.mjs run test/delegated-audience-history.test.ts --reporter=verbose
```

## Share links

[`share-management.ts`](../src/core/share-management.ts) alone creates, lists, reveals and revokes
share links, and [`share-link-stats.ts`](../src/core/share-link-stats.ts) reads their visits
(go-silex/unkill-forge#355). Every operation requires Manager access under its own facts:

- **Operations.** Each MCP call, submitted form, copy request and statistics page makes one lookup,
  and none makes a group query. A Manager's document detail and `get_artefact` list the links, without
  keys, on the lookup of that page or call. In delegated mode, nobody else sees the links or their
  number there.
- **Target.** A call that names a slug targets the document the slug named on arrival. A call that
  carries only a link ID targets that link's document, whatever its current slug: a link never moves to
  another document. Forms and copy requests carry the document ID, and the link must belong to it.
- **Writes.** The guarded write checks the document ID, slug when given, liveness, Manager rank and the
  active link or links again, with the same facts. A refusal aborts the batch: no link, revocation,
  audit entry or attribution reference is written. **Disable all links** also compares the confirmed number
  with the current one in the write itself; the notice of a stale number does not repeat it. Only an
  administrator in the facts may supply a key.
- **One delivery of a new URL.** MCP returns it once, in the result. Manage redirects after the
  creation, so a reload never creates a second link. The notice names the link, not its URL, and is bound
  to the session, address, document, acting identity and instance. The detail page that shows it is a
  new operation: one statement takes the notice and reads the sealed URL, only while the session is live,
  the link is active and its own facts give Manager access. Otherwise the notice waits, for at most two minutes. A missed notice loses
  nothing: a Manager can copy the link.
- **Refusals.** Without Manager access, a call with a link ID answers `not_found`, whether the link is
  active, revoked or unknown.
- **Ended sessions.** The page reads of a document's detail and of the statistics run behind the
  session's credential guard, like writes: a session revoked during the lookup reads nothing.
- **Audit.** Lookup entries never name a link, label, key, URL or document. The `share.create`,
  `share.revoke` and `share.revoke_all` entries hold only the link ID or the count.
- **Delivery by key** stays anonymous, public documents included: no lookup, and no effect from a
  withdrawal until the link is revoked.

## Short links and redirects

[`short-link-access.ts`](../src/core/short-link-access.ts) decides who manages a short link,
[`short-targets.ts`](../src/core/short-targets.ts) decides who may use a target, and `setRedirects`
in [`artefacts.ts`](../src/core/artefacts.ts) decides redirects (go-silex/unkill-forge#356). None
makes a group query.

- **Operations.** Each MCP call, submitted form and page makes one lookup. Retargeting decides both
  the visibility of the current link and the authority over the new target with that one actor.
- **Current link.** The code names the link it held when the call or form arrived: a code freed and
  taken again during the lookup answers `not_found`, and a link retargeted meanwhile refuses the
  update or deletion as a conflict. Forms also carry the link ID their page showed. A link to a share
  that the actor does not manage answers exactly like an unknown code.
- **Writes.** The guarded write checks the link ID, its destination, the actor's rank on both
  destinations, the active share and the submitted address again, with the same facts. A refusal
  aborts the batch: no link, audit entry or attribution reference is written.
- **Redirects** require the global administration fact. A local administrator row, a scoped
  administration or a Manager grant gives nothing. A call or form targets the documents its prefixes
  named on arrival, and a removal form carries the destination its page showed. A target slug taken by
  another document, or a redirect replaced or created since, refuses the whole change as a conflict; a
  redirect already gone counts as removed.
- **Delivery** of short codes and redirects stays anonymous, without a lookup.

## Covers on delegated pages

A delegated Manage catalogue page or document detail decides its covers with the page's single
lookup (`pagePreviews` in [`page-previews.ts`](../src/core/page-previews.ts)). Each shown head with
a publisher-supplied or generated cover gets an image address carrying a random, single-use
continuation. An image is part of that page's response, never a new operation:

- **Bound to** the page's operation ID, its browser session, the artefact ID, the revision the page
  showed and the cover sources that existed at the decision. Forge stores only a hash of the
  continuation, the session's stored hash, the operation ID, the artefact, the revision, whether the
  generated cover was part of the decision, and the expiry: no bearer value and no application fact.
- **Lifetime:** one use, at most **60 seconds** after the decision, never renewed. At exactly 60
  seconds the continuation is refused. Several simultaneous requests get it at most once.
- **Delivery** makes no lookup. It requires a same-origin image request (`Sec-Fetch-Site:
same-origin`, `Sec-Fetch-Dest: image`) and the same live, fresh session; another session, an
  ended session, a non-image request or the address alone gets 404 without using it. A use that
  completes at or after the cutoff is refused, even when the request arrived before it. Once
  used, the artefact must still be live at that revision under the slug the address names: a
  deletion, a new revision or a rename away from that slug refuses it. The answer is the cover of
  that revision only, in the catalogue cover order with raster validation, as a non-cacheable
  attachment. A generated cover captured after the decision is never added.
- **Withdrawal** after the page was authorized does not interrupt an image of that page within
  its limit. A reload, a new catalogue page, including one loaded by infinite scroll, or a new
  detail page is a new operation and a new decision.
- **Expired or used:** a lazily loaded image scrolled into view after 60 seconds gets 404 and
  keeps its empty cover frame, without a broken-image icon (a style that only an unloaded image
  renders); the rest of the page and the document stay usable. Refresh the page for a new decision.
- **Storage:** one bounded batch per page (at most 200 rows); each issue and the scheduled
  maintenance purge expired rows in bounded pages. Expiry is enforced on use, independently of
  cleanup.

Standalone, the member's browser still asks for each cover with its session and the address
carries no continuation. Public gallery covers are unchanged.

## Protected openings

A navigation to a private document on the read origin, top-level or framed, is one operation
([`opening.ts`](../src/read/opening.ts), go-silex/unkill-forge#310). The canonical address redirects
to a new one, `/a~<time>.<random>.<slug>/<slug>/…`, as deep as the canonical one so that relative URLs
keep their meaning. That redirect decides nothing, and a missing document gets the same one. Loading the
new address makes the one lookup, reads the head R and answers with the document and the opening: a
signed, `HttpOnly` cookie limited to that address. Forge stores nothing for an opening.

- **Bound to** the read session and its identity, the address, the document, R, the operation ID and
  the expiry, all signed. The address is no secret and allows nothing: it only says which opening, hence
  which revision, a resource belongs to. Published pages are never rewritten.
- **Lifetime:** at most **300 seconds** after the address is issued, never renewed. Every load of one
  address ends with it.
- **Resources** of an opening come from R without a lookup until it ends, even after a withdrawal
  ([`openings.ts`](../src/core/openings.ts)). An absolute URL, or an alias of the same document, is
  redirected to the address of the page or stylesheet that asks, where the cookie answers.
- **An alias** is a redirect to its destination ([spec §7](spec.md#7-read-host)), sent only with a live opening or
  after a decision, so that relative URLs resolve from the destination. Until then, only the address
  asked for shapes the answer. Outside a live opening, that decision does not stand for the
  destination, which makes its own.
- **Accepted risk.** Pages of the read origin share its cookies and can choose their referrer, so the
  server cannot tell which one asks. For at most 300 seconds, any page of the same read session, a
  hostile one included, can read every file of that document at R, even one never loaded, although
  access was withdrawn. It reaches no other document, revision, session or navigation.
- **Another document** asked at this address makes its own lookup, at its own head. The answers and
  redirects are the same whether it is refused or missing. A public one is redirected to its own address,
  with no lookup, even once the opening or the session has ended.
- **A document that became public** meanwhile gives its earlier revision to its live openings only. An
  absolute URL of such a page follows the public head, as every public address does.
- **Navigations** always decide again: a reload, history, a copied address, another tab, a link within
  the document or a nested frame. An address already loaded, or older than a minute, returns to the
  canonical one and starts over. Two loads that race for one address each make their own lookup.
- **Anything unproven**, such as missing metadata, an absolute URL from a page that hides its referrer or
  an expired opening, makes its own lookup at the current head. When the page that asks may show an earlier
  revision, the answer is 409 rather than a file from another revision. A page that hides its referrer
  and uses absolute URLs therefore misses those files for 300 seconds after a publication.
- **Prefetches and service workers** are refused: their stored answer would serve later navigations
  without a decision.
- **End:** an ended or stale session and a deleted document stop the opening at once. A rename does not.
  Restoring the document from the trash does not resume its earlier openings: a signed opening carries how
  many times the document had been deleted, counted from the audit entry each deletion commits.
- **Reading room.** The Manage page is one operation, after a round trip for the read session that makes
  no lookup. The guest page and each load of the document it frames are operations of their own. Each
  load announces its revision in `Server-Timing`, so the presenter shows the notes of what is displayed.
- **Retention.** The publication batch, the scheduled sweep and these reads share one definition of an
  expired revision ([`revision-expiry.ts`](../src/core/revision-expiry.ts)): beyond the count and
  superseded for longer than 300 seconds, counted by the database from the commit of the next one.
  Listing, restore, MCP reads and upload reuse keep the count.

Standalone, the read origin and retention are unchanged.

## Ownership transfer

[`delegated-transfer.ts`](../src/core/delegated-transfer.ts) alone transfers a document in delegated
mode, from `/artefacts/:slug/owner` (go-silex/unkill-forge#311). The page is separate because the
document page already uses its one second query to describe groups. The one second query of these pages
asks about people in the document's own context
([`subject-confirmation.ts`](../src/core/subject-confirmation.ts),
[contract](authority-contract/README.md#people)).

- **Who.** The effective owner or a global administrator (`canTransferSql`, on the operation's facts). A
  detached owner, a Manager through their rank or the holder of a scope gets the answer of a missing page,
  before any query about people.
- **Search.** Each page is one operation with one query. It lists only people the application says may own
  a document there, leaves the current owner out and stores no one.
- **Transfer.** The submitted form is a new operation. The application describes the chosen person again,
  then one batch stores their attribution reference, changes the owner and writes the audit entry,
  provided that the document, its slug, its expected owner and the actor's right still hold. The document
  ID guarded by the write binds the context too, since a stored context never changes. Any other transfer
  completed during the confirmation refuses the write, even when the document is back with the same owner.
- **Recipient refusals.** An ineligible, hidden or unknown person, or a service, gets the same refusal. An
  owner or document that changed is a conflict.
- **Taking a document over** is a separate, explicit action of a global administrator, and describes them
  too. Administration alone does not make them eligible: outside the document's context they choose someone
  attached to it.
- **Recovery page.** `/admin/owners` shows a global administrator up to 50 live documents, in slug order,
  with one description of their recorded owners
  ([`ownership-recovery.ts`](../src/core/ownership-recovery.ts)). An owner needs replacing only when the
  application says they may not own that document. The page changes nothing and is not filtered: finding
  every detached owner means going through all the pages.
- **An incomplete or contradictory answer** is an outage, not a refusal: 503, no owner state shown and
  nothing written. An answer that hides someone from an administrator is one of these.
- **A document without a context** cannot be transferred. When a context is retired, its documents stay
  there: they are never moved to another context to find an owner.
- **Names** are shown as the application supplies them, without interpretation, and never stored.
- A former owner who is attached again does not displace a successor. A transfer never changes the
  audience and needs no power to open access.
- Forge cannot appoint an administrator. If the last one is withdrawn, the application
  [restores that access](#provider-prerequisites-and-recovery).

## Local administration and own credentials

The application owns people, roles, groups and robots. In delegated mode every core change of local
members, roles, robots and their tokens, invitations, groups, their directory links and Directory Sync
is refused by [`localAdministration`](../src/core/local-authority.ts), whoever calls it. Sign-in
only records the identity: `startIdentitySession` ignores every bootstrap, invitation, automatic
admission and claimed affiliation it receives.

- **Trash** (`/admin/deleted`) stays, for a current global administrator: one operation per page or
  form.
- **Your access** (`/account`) shows the signed-in person the facts of that one operation, read-only and
  with the application as their source: identity, affiliation, global administration, administered
  groups and own groups. Groups appear as a count, since this page has no context to describe them in. A scope is shown as administration in the
  application, never as a right in Forge. Forge stores none of it.
- **Own connections** (`/connections`): one line per OAuth consent. Listing and revoking make no lookup,
  like tokens. A revocation is recorded in D1 first, which alone ends the connection; if that fails,
  nothing is reported as revoked. Refresh keeps the connection until 90 days without use. A new consent
  adds a connection and never replaces one. Each line is a recorded authorization with its latest end
  date, not a working state: one that a back-channel logout ended is refused at once but can stay listed
  until that date, because the listing cannot read the session sealed in the grant. A new authorization
  can be missing until KV shows it, and can be revoked here only from then on. Its time, to the second,
  tells apart two authorizations of the same client, in the list and before revoking.
- **Own API tokens** (`/tokens`): listing and revoking make no lookup, so a person can withdraw a
  credential while the application is unavailable or refuses them. A new token is an operation, for an
  internal person; the response shows it once, because no stored notice carries a secret.
- **Consent** (`/authorize`) makes no lookup and shows no local role. Every use of the connection
  is an operation.
- **A page without an operation**, such as `/tokens` or `/connections`, shows no role, affiliation or
  administration link.
- **Refusal or outage:** a Manage page answers 403 when the person is definitively refused, and 503 with
  `Retry-After` when the application cannot be reached. The two messages differ in English and French,
  name no group, recipient or credential, and link to the person's own connections and tokens. A
  document the person may not see stays not found. Copying a share link from an open page follows the
  same split: a 403 or 404 reads as a refusal that does not say why, a 503 as an outage.

The application's services are created, authorised and withdrawn there alone. Forge has no page or
registry for them, or for agents.

### Access reset

**Reset access** (`/admin/access-reset`) ends every credential Forge issued to one person: all their
browser sessions, OAuth connections with their refresh, and personal API tokens. It serves a lost device,
a leaked token or a departure, and needs neither the person nor their credentials.

- **Who.** A person in their own browser session whom the application confirms as a global administrator
  for that very request. The page and the form are two operations, so an administrator withdrawn between
  them ends nothing. A group administrator, an agent, a service or a local role cannot use it. A refusal
  answers 403, an outage 503, and neither changes anything.
- **Whom.** One person, by the exact subject of the configured identity source, who has signed in to this
  installation. The application is not asked about them, so they may already be inactive. A name or an
  email address selects nobody, and the page lists and suggests nobody. The form carries the person it
  showed: if the subject no longer names that same record, nothing changes. The page shows any character
  of a subject other than visible ASCII, and `%` itself, as `%{code}`, for example `%{20}` for a space, so
  two subjects never look the same. This is for display only: the lookup takes the original subject.
- **Effect.** One D1 batch records the audit entry and applies the
  [credential reset](../src/core/member-credentials.ts) that member changes already use: a new generation,
  higher than any other, refuses earlier sessions, grants and unfinished sign-ins, and open sessions and
  tokens are marked revoked. The same batch ends the uploads the person or their agents prepared, whether
  or not their bytes arrived. Either all of it is committed or none of it. Reactivating the person in the
  application restores none of it.
- **Result.** The response to the form reports the committed reset itself, without another lookup. A 503
  reports no success: read the audit entry below, or repeat the reset, which is safe but also ends what
  the person obtained since.
- **Limits.** This is not a ban. While the application admits the person, they can sign in, authorize
  clients and create tokens again: deactivate them in the application first to keep them out. It changes
  no role, membership, document, audience or share link, and it does not end the person's session at the
  identity provider. A request that already passed its checks completes. Ended connections can stay listed
  under the person's own connections until their end date.

To verify a reset, read its audit entry. `actor` is the application subject of the administrator, and
`operation_id` matches the `authority.lookup` entry that confirmed them:

```sql
SELECT a.at, admin.delegated_subject AS actor, json_extract(a.detail_json, '$.subject') AS target,
  json_extract(a.detail_json, '$.operation_id') AS operation_id
FROM audit_log a JOIN members admin ON admin.id = a.member_id
WHERE a.action = 'identity.revoke' AND json_extract(a.detail_json, '$.by') = 'administrator'
ORDER BY a.at DESC;
```

Then count what is still open for that person, which is zero until they sign in again:

```sql
SELECT
  (SELECT count(*) FROM sessions s WHERE s.member_id = i.member_id AND s.revoked_at IS NULL) AS sessions,
  (SELECT count(*) FROM api_tokens t WHERE t.member_id = i.member_id AND t.revoked_at IS NULL) AS tokens
FROM identities i WHERE i.provider = '<identity source>' AND i.subject = '<subject>';
```

OAuth grants live in KV and are refused by their generation, so these counts do not show them: a client
of the person gets 401 from `/mcp` and cannot refresh.

## Provider prerequisites and recovery

Three separate mechanisms meet around sign-in. Do not use one for another:

| Mechanism               | What it answers                              | Delegated mode                           | Standalone                                                        |
| ----------------------- | -------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| OIDC sign-in            | Who is this person?                          | Required, from the identity source alone | One of the sign-in providers                                      |
| Delegated authorization | What may this identity do now?               | Required, one lookup for each operation  | Not used: Forge's own members, roles and groups decide            |
| Directory Sync          | Which members and groups should Forge store? | Refused by the configuration             | Optional: the directory owns the members and groups it provisions |

Before an application can serve delegated mode, its operator establishes
[what the contract requires](authority-contract/README.md#what-the-application-establishes), including a
tested administrator recovery, described below.

**Recovering administrative access.** Forge has no local administrator, bootstrap or last-administrator
veto in delegated mode. The application may withdraw its last global administrator, and Forge then
refuses global administration to everyone. Nothing in Forge can restore it, by design. The application
therefore needs a way to name a global administrator that does not depend on Forge or on an existing
administrator, such as a procedure run by its own operator. Test it on a synthetic installation before
relying on it:

1. Withdraw every global administrator in the application. `/admin/deleted` answers 403 to each of them.
2. Run the application's recovery procedure to name one.
3. That person opens `/admin/deleted`. The next request is served, without signing in again and without
   any change in Forge.

While nobody administers, documents, grants and links stay as they are, and their Managers keep managing
them. While the application is unreachable, delegated operations answer 503; public and share-link
delivery, and revoking one's own connections and tokens, still work.

## Inventory

Every ordinary document and link operation is served through the operation context, including the
guard on new routes (go-silex/unkill-forge#302), and so are revision-bound openings
(go-silex/unkill-forge#310).
Browser routes of local administration go through `requireBrowserSession`, which answers 404 in
delegated mode; MCP offers only operation tools.

| Surface                                                                                                                                                 | Operations                                                                            | Caller                                     | Lookup boundary                                                        | Decision owner                                                    | Delegated slice                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Manage catalogue `GET /artefacts`                                                                                                                       | List, counts, filters, tag and group facets, pagination, infinite scroll (same route) | Session                                    | One per page                                                           | `catalogue.ts`, `catalogue-consistency.ts`, `catalogue-facets.ts` | **#330, served**                                                                      |
| MCP `list_artefacts`                                                                                                                                    | Search, tag and group filters, pagination                                             | Grant, token, service                      | One per tool call                                                      | `artefact-list.ts`                                                | **#330, served**                                                                      |
| Catalogue previews `GET /_forge/preview/…?use=` (member)                                                                                                | Cover of a row or detail that the page decided                                        | Session of the page (one-use continuation) | None: continues the page’s operation                                   | `page-previews.ts`, `gallery-previews.ts`                         | **#337, served**: one use within 60 s, see below                                      |
| Catalogue favourite `POST /artefacts`                                                                                                                   | Save or remove a favourite                                                            | Session                                    | One per action                                                         | `favourites.ts`                                                   | **#353, served**                                                                      |
| Document settings: MCP `set_visibility`, `set_artefact_tags`, `rename_artefact`, `delete_artefact`; Manage `POST /artefacts/:slug` tags, rename, delete | Visibility alone, tags, slug, deletion                                                | Grant, token, service, session             | One per call or submitted form                                         | `artefact-audience.ts`, `artefacts.ts`, `artefact-tags.ts`        | **#353, served**                                                                      |
| Catalogue view preference `/_forge/catalogue-view`                                                                                                      | Remember list or grid                                                                 | Browser cookie                             | No lookup; no document                                                 | `catalogue-view.ts`                                               | Exempt                                                                                |
| Upload preparation: MCP `create_uploads`                                                                                                                | Prepare upload capabilities                                                           | Grant, token, service                      | One per call                                                           | `uploads.ts`                                                      | **#336, served**                                                                      |
| Upload `PUT /upload/…`                                                                                                                                  | Stream prepared bytes                                                                 | Capability from the preparation            | No lookup; uses the prepared capability                                | `upload-storage.ts`                                               | **#336, served**: only in the issuing mode and instance; publication decides again    |
| Publication: MCP `publish`, `edit_file`, `restore_revision`                                                                                             | Commit one revision batch                                                             | Grant, token, service                      | One per call, checked again at commit                                  | `artefacts.ts`, `revision-commit.ts`                              | **#336, served**                                                                      |
| Revision notes: MCP `get_notes`, `edit_notes`, presenter notes `GET /view/:slug/notes`                                                                  | Read and write speaker notes                                                          | Grant, token, service, session             | One per call or request                                                | `revision-notes.ts`                                               | **#336, served**                                                                      |
| Ordinary reads: MCP `get_artefact`, `read_file`, `list_revisions`; Manage `GET /view/:slug`                                                             | Head, files, revisions, detail                                                        | Grant, token, service, session             | One per call or page                                                   | `artefact-queries.ts`, `artefact-head.ts`, `artefacts.ts`         | **#336, served**                                                                      |
| Comments: MCP comment tools, reading-room comment endpoint                                                                                              | List, add, reply, edit, set status, delete                                            | Grant, token, service, session             | One per call or request; long-lived rooms check again on every request | `comments.ts`, `comment-writes.ts`, `comment-rows.ts`             | **#336, served**                                                                      |
| Audience: MCP `set_audience`; Manage `POST /artefacts/:slug` combined access form                                                                       | Visibility and grants, as one write                                                   | Grant, token, service, session             | One per call or saved form                                             | `artefact-audience.ts`, `delegated-audience.ts`                   | **#354, served** (guard on new routes: #302)                                          |
| Share links: MCP share-link tools; Manage `POST /artefacts/:slug` create, revoke, revoke all; share-link copy and visits                                | Create, list, reveal, revoke one or all, statistics                                   | Grant, token, service, session             | One per call, form, copy or page                                       | `share-management.ts`, `share-link-stats.ts`                      | **#355, served** (guard on new routes: #302)                                          |
| Short links: MCP short-link tools; Manage `/links`                                                                                                      | Create, update, delete, list, statistics, visits                                      | Grant, token, service, session             | One per call or page                                                   | `short-links.ts`, `short-targets.ts`, `short-link-access.ts`      | **#356, served** (guard on new routes: #302)                                          |
| Redirects: MCP `set_redirects`; Manage `/admin/redirects`                                                                                               | Administrator redirects                                                               | Grant, token, session (never a service)    | One per call or page                                                   | `artefacts.ts`                                                    | **#356, served**                                                                      |
| MCP `list_groups`, Manage `/groups`                                                                                                                     | Group discovery and management                                                        | Grant, token, service, session             | One per call or page; discovery through the group query                | `group-query.ts`; standalone `groups.ts`                          | **#354, served**: read-only discovery (no local group administration)                 |
| Opening: reading room `GET /view/:slug`, private read-origin documents, framed resources, read handoff                                                  | Open a private artefact and its resources at one revision                             | Session (read cookie)                      | One per opening, bound to the revision                                 | `artefact-delivery.ts`, `read/`                                   | **#310, served**: up to 300 seconds at one revision, see [above](#protected-openings) |
| Ownership transfer `/artefacts/:slug/owner`                                                                                                             | Search recipients, transfer, take over                                                | Session                                    | One per page or form, with one people query                            | `delegated-transfer.ts`                                           | **#311, served**                                                                      |
| Ownership recovery `/admin/owners`                                                                                                                      | List recorded owners and whether each needs replacing                                 | Session                                    | One per page, with one people description                              | `ownership-recovery.ts`                                           | **Served**                                                                            |
| Creation choice `/create`                                                                                                                               | Choose a context and see the default audience; stores nothing                         | Session                                    | One per page or form                                                   | `creation-context.ts`                                             | **Served**                                                                            |
| Trash `/admin/deleted`                                                                                                                                  | List, restore, purge                                                                  | Session                                    | One per page or form                                                   | `artefacts.ts`, `purge.ts`                                        | **#311, served**                                                                      |
| Own API tokens `/tokens`; connection help `/connect`                                                                                                    | List, create, revoke; show the address                                                | Session                                    | None to list or revoke; one to create or show help                     | `own-tokens.ts`                                                   | **#311, served**                                                                      |
| Access reset `/admin/access-reset`                                                                                                                      | Select one person, end all their credentials                                          | Session (a person)                         | One per page or form                                                   | `access-reset.ts`, `member-credentials.ts`                        | **#398, served**                                                                      |
| Your access `/account`                                                                                                                                  | Show one's own facts, read-only                                                       | Session                                    | One per page                                                           | `delegated-account.tsx`                                           | **#300, served**                                                                      |
| Own connections `/connections`                                                                                                                          | List, revoke                                                                          | Session                                    | None                                                                   | `manage/oauth/own-connections.ts`                                 | **#300, served**                                                                      |
| Local administration: approvals, `/admin/members`, `/admin/bots`, group changes, invitations, MCP `whoami`                                              | Admission, roles, robots, groups                                                      | Session, grant, token                      | None                                                                   | `local-authority.ts` refuses                                      | **#311, removed** from delegated mode                                                 |
| OAuth consent `/authorize`, token `/token`                                                                                                              | Grant a connection, refresh                                                           | Session, client                            | Credential lifecycle, no lookup                                        | `manage/oauth/`                                                   | **#311, served**; refresh keeps credential checks only                                |
| OAuth client registration `/register`, discovery `/.well-known/oauth-*`                                                                                 | Register a client, publish metadata                                                   | Anonymous client                           | No lookup; no document                                                 | `manage/oauth/`                                                   | Exempt                                                                                |
| Sign-in `/login/…`, `/logout`, back-channel logout, Manage home `/`                                                                                     | Prove identity, route to the catalogue                                                | Identity source, session                   | No lookup                                                              | `manage/login/`, `manage/ui/index.tsx`                            | Retained without local admission                                                      |
| Public and share-link delivery: read origin, `/s/…`, public gallery, public previews, short redirects                                                   | Anonymous delivery                                                                    | None                                       | No actor, no lookup                                                    | `artefact-delivery.ts`, `short-redirect.ts`                       | Exempt                                                                                |
| Directory Sync API                                                                                                                                      | Provisioning                                                                          | Directory token                            | None                                                                   | `manage/directory/`                                               | Refused by delegated configuration                                                    |
