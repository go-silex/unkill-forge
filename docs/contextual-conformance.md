# Contextual conformance evidence

This page says what the tests observe of [contract version 2](proposals/contextual-authority-v2/README.md),
and what they do not. **Coverage is partial and nothing is qualified:** one adopted example,
[CTX-A22](#not-covered), has no surface to run on, so this page names no compatible build. All data is synthetic.
The evidence for version 1 is in [Delegated conformance evidence](delegated-conformance.md).

## What was observed

| Pinned item     | Revision                                                                                                                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engine          | `src/`, `migrations/` and dependencies as merged at `f53382722fbcf7f6eadab288f808ea4e83ba2ce1` (2.27.0 plus unreleased changes)                                                                                                                                                 |
| Schema          | Migrations `0001` to `0032`, applied to an empty database before each test                                                                                                                                                                                                      |
| Contract        | `contextual-authority-v2/draft.2`, blob `e8796b689580d13cc6d2437d62db18ae864c34dc`                                                                                                                                                                                              |
| Examples        | 96, tree `a12aaf4f3e74f4cf0d8b643c7a05a613a45375a4`, unchanged                                                                                                                                                                                                                  |
| Joint decisions | [Adoption](https://github.com/go-silex/unkill-forge/issues/340#issuecomment-7944288732), [amendment 1](https://github.com/go-silex/unkill-forge/issues/340#issuecomment-7969605021), [amendment 2](https://github.com/go-silex/unkill-forge/issues/340#issuecomment-7983185101) |
| Configuration   | `AUTHORITY` in mode `contextual`, version `2`, one OIDC provider, a synthetic `AUTHORITY_CHANNEL`; no local administrator, manual group or external sharing setting                                                                                                             |

A change to any of these, or to the tests, needs a new run. The engine commit above holds none of these tests,
so check out the commit of this page that you want to verify, then:

```sh
dir=$(mktemp -d)
git rev-parse HEAD
git archive HEAD | tar -x -C "$dir"
cd "$dir"
bun install --frozen-lockfile
bunx vitest run test/contextual- test/delegated- test/authority-settings.test.ts \
  --reporter=default --reporter=json --outputFile.json=conformance.json
jq -c '.testResults[].assertionResults[] | select(.meta.id) | [.status, .meta]' conformance.json
```

The last command prints, for each example and client, what the contract expects and what was observed:
answer, audit entry, exchanges with the application, tables written and stored documents. The Vitest command
runs those examples and every other suite this page names, except the Chromium journey, which needs Docker:

```sh
bun run test:visual
```

## How the examples are played

[`contextual-conformance`][x] plays each example as its actor's real client. Sign-in, consent, tokens, the
starting documents and the operation enter through the Worker, which admits its configuration from the
environment as in a deployment. The application then gives the recorded answers and nothing else. Each run
checks:

- the exact requests Forge sends, for the actor worked out from the credential alone, and under one
  operation ID;
- the answer, with the exact rows, choices and cursor of a list;
- one audit entry, with the same actor and operation ID;
- the stored documents and the tables written: none after a refusal or a read.

In Manage, a client that keeps cookies sends the requests and forms of the page: it runs no script and draws
nothing. Chromium runs [one journey][v] on the same Worker, where a person, their consented connection and
their API token act on one document.

Two kinds of proof are kept apart:

- **surface:** a client performs the operation where a person or an agent would;
- **decision:** the operation runs in the core, for the exact person and facts, without a page or a tool.

| Examples | Named surface | Proof                                                                                                    |
| -------- | ------------- | -------------------------------------------------------------------------------------------------------- |
| 71       | Manage        | Surface: a signed-in session over HTTP. 52 of them also run through MCP                                  |
| 7        | MCP           | Surface: a token, a consented connection or a service, as the example says                               |
| 17       | Manage        | [No such form](#forms-that-manage-does-not-have). Surface by the person's agent; decision for the person |
| 1        | Manage        | [None](#not-covered)                                                                                     |

An API token is an agent that represents its holder. When a person's example runs through MCP, the request
names that agent, and the rest of the exchange is the recorded one. The catalogue in Manage shows no rank, so
the ranks of CTX-A21 are checked through MCP only.

### Forms that Manage does not have

Manage prepares a new document, and an agent publishes it. Under version 2, Manage has no form to restore a
revision either. These examples name Manage, so their surface is **not tested**:

| Examples                                  | Operation                       | Decision for the person     | Agent's surface        |
| ----------------------------------------- | ------------------------------- | --------------------------- | ---------------------- |
| CTX-C01 to C07, C09 to C11, C13, C15, C16 | Create                          | [`contextual-creation`][cr] | MCP `publish`          |
| CTX-C08                                   | Publish a prepared new document | [`contextual-creation`][cr] | MCP `publish`          |
| CTX-C14                                   | Publish with another context    | [`contextual-creation`][cr] | MCP `publish`          |
| CTX-R07                                   | Publish as an external Reader   | [`contextual-rank`][r]      | MCP `publish`          |
| CTX-S16                                   | Restore a revision              | [`contextual-sharing`][sh]  | MCP `restore_revision` |

### Not covered

**CTX-A22** filters one catalogue page by context. No surface offers this optional filter, so the example is
not played and does not count as passed. The filter would choose rows among those already readable; it gives
no right. The rest of the catalogue is covered by the other examples and by [`contextual-rank`][r].

## Five opening examples

| Example | Expected                                                              | Observed in Manage                                                                               | Observed through MCP             |
| ------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------- |
| CTX-S11 | An internal group of another context is refused; nothing changes      | 400, refused without a reason; no change                                                         | `target_not_eligible`; no change |
| CTX-S14 | Removing a group and the internal access needs no power               | Saved; both removed                                                                              | Done; both removed               |
| CTX-S15 | Saving the same audience keeps a group that is no longer eligible     | Saved; no change                                                                                 | Done; no change                  |
| CTX-S24 | One search in the document's context tells which groups can be added  | The page offers exactly those groups, shows the other as unavailable, and links to the next page | The same groups and cursor       |
| CTX-S29 | A visible but ineligible external group is refused without the reason | 400, the same message as CTX-S11; no change                                                      | `target_not_eligible`; no change |

Each has the expected audit entry: context `ctx-unit-a`, with `groups.search` for CTX-S24 and
`groups.describe` for the others.

## Joint amendments

These are not among the 96 examples.

| Amendment                          | Observed                                                                                                                                                                                                                                                                                     | Test                       |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| 1. Names belong to the application | A contact detail in a name is shown and searchable; another name in the final answer changes neither the person nor their eligibility. An answer with an extra contact field is refused as unavailable. No name reaches the audit or an error. An unusable answer declares no ownership lost | [`contextual-transfer`][t] |
| 2. A service during a group outage | The service gets the same `ceiling_route` refusal whether or not a hidden group has access; the audit records `unavailable` and `groups.describe` only when the directory was asked. A person, or a service naming no group, is told of the outage. Nothing changes                          | [`contextual-release`][re] |

## Acceptance criteria

| Criterion of go-silex/unkill-forge#341  | State                                                                                   | Evidence                                                                                 |
| --------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 1. Pinned, isolated, closed start       | Observed: an empty start, and refusal of missing or incompatible settings               | [`contextual-startup`][s]                                                                |
| 2. Three clients on one authority       | Observed, except the CTX-A22 filter and the forms above                                 | [`contextual-journeys`][j], [`contextual-conformance`][x], [Chromium and both agents][v] |
| 3. Restricted author, external Reader   | Observed                                                                                | [`contextual-conformance`][x], [`contextual-surfaces`][su], [`contextual-sharing`][sh]   |
| 4. Losses, recovery and version 1 cases | Observed: the version 1 suites run again under version 2; standalone keeps its defaults | [`contextual-journeys`][j], [withdrawal][w], [identity][i], [`contextual-transfer`][t]   |
| 5. Expected against observed            | **Open:** coverage is partial, so no build is named for downstream acceptance           | This page and the JSON report                                                            |

## Limits

- An external person holds no API token under version 2. In [`contextual-journeys`][j], their third client is a
  second connection.
- The application is a synthetic double behind a binding. Mutual TLS, network timing and a real identity
  provider are not exercised, and the double proves nothing about a real application.
- The deadline examples use a controlled clock.
- The document without a context, which version 2 cannot create, is written directly to the database. So is
  the one in CTX-A20.
- Some focused tests call a page or the core directly. They use the same admitted configuration, and are
  decision proofs only.
- This page certifies no installation, provider or release.

[cr]: ../test/contextual-creation.test.ts
[i]: ../test/contextual-conformance-identity.test.ts
[j]: ../test/contextual-journeys.test.ts
[r]: ../test/contextual-rank.test.ts
[re]: ../test/contextual-release.test.ts
[s]: ../test/contextual-startup.test.ts
[sh]: ../test/contextual-sharing.test.ts
[su]: ../test/contextual-surfaces.test.ts
[t]: ../test/contextual-transfer.test.ts
[v]: ../test/visual/contextual-conformance.spec.ts
[w]: ../test/contextual-conformance-withdrawal.test.ts
[x]: ../test/contextual-conformance.test.ts
