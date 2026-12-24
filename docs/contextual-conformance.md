# Contextual conformance evidence

This page says what the tests observe of [contract version 2](proposals/contextual-authority-v2/README.md)
on Forge 2.28.0, and what they do not. It reports results for one build and one configuration. It approves no
build, installation or provider. All data is synthetic.
The evidence for version 1 is in [Delegated conformance evidence](delegated-conformance.md).

## What was observed

| Pinned item   | Revision                                                                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engine        | Tag `v2.28.0`, `c59100abdbcd1f8ccb2a925786148de0140c7aca`                                                                                                                                                                                           |
| Schema        | Migrations `0001` to `0032`, applied to an empty database before each test                                                                                                                                                                          |
| Contract      | Version `"2"`, `contextual-authority-v2/draft.2`, commit `bc9fbe40c6fa24734cd6c291ce735936d731b5f1`, blob `e8796b689580d13cc6d2437d62db18ae864c34dc`                                                                                                |
| Examples      | 96, tree `a12aaf4f3e74f4cf0d8b643c7a05a613a45375a4`, unchanged                                                                                                                                                                                      |
| Configuration | `AUTHORITY` in mode `contextual`, version `"2"`, instance `forge-example-v2`, application `https://app.example`; one OIDC provider, `team`; a synthetic `AUTHORITY_CHANNEL`. `ADMIN_EMAILS` is empty; no `EXTERNAL_SHARING` setting or manual group |

The joint decisions, with the SHA-256 of each comment without its final line break:

| Decision                                                                                   | SHA-256                                                            |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| [Adoption](https://github.com/go-silex/unkill-forge/issues/340#issuecomment-7944288732)    | `801de3c066f3398966b34ffa01ffe762e6dde284c1f758295c52c3c3ca0a6d5b` |
| [Amendment 1](https://github.com/go-silex/unkill-forge/issues/340#issuecomment-7969605021) | `e4f90e5e9dbb3797aaee2fd5f2e3a7d892077d27fefc0fbf1a299eed64daaa4a` |
| [Amendment 2](https://github.com/go-silex/unkill-forge/issues/340#issuecomment-7983185101) | `78c8231a9adc6a1cb9212bef694398c1ff375ccea3a90470aa697ca9197a677d` |
| [Amendment 3](https://github.com/go-silex/unkill-forge/issues/340#issuecomment-8002301662) | `c2bb21af00417bf2f5305e5f4729010e96070e94ab70bfaf9a70fc919595daab` |

A change to any of these, or to the tests, needs a new run. The tag does not hold all of these tests, so check out the
commit of this page that you want to verify, with the tag fetched. The two `git diff` commands print nothing when
the engine, its configuration, its dependencies, the contract and the examples are those of the tag:

```sh
git diff --stat v2.28.0 HEAD -- . ':!test' ':!docs'
git diff --stat v2.28.0 HEAD -- docs/proposals
dir=$(mktemp -d)
git archive HEAD | tar -x -C "$dir"
cd "$dir"
bun install --frozen-lockfile
node node_modules/.bin/vitest run test/contextual- test/delegated- test/authority-settings.test.ts \
  test/mcp.test.ts test/maintenance.test.ts test/inherited- test/private-authority.test.ts \
  test/actor-projection-guards.test.ts --reporter=default --reporter=json --outputFile.json=conformance.json
jq -c '.testResults[].assertionResults[] | select(.meta.id)
  | [(if .status == "passed" then .meta.result // .status else .status end), .meta]' \
  conformance.json > examples.jsonl
jq -c -s 'group_by(.[0])[] | [.[0][0], (map(.[1].id) | unique | length)]' examples.jsonl
```

`examples.jsonl` holds one line per example and client: its status, what the contract expects and what was
observed. The last command counts the examples that have each status:

| Status           | Examples | Meaning                                                                                                    |
| ---------------- | -------- | ---------------------------------------------------------------------------------------------------------- |
| `passed`         | 96       | At least one client got the expected result. This is not a pass for every surface                          |
| `not_offered`    | 17       | The example names a Manage form that does not exist. **The form is not tested**                            |
| `not_applicable` | 1        | CTX-A22: no surface accepts the filter, so **its filtering step is not tested**. Its actor exchange passes |
| any other        | 0        | A failed or skipped test keeps that status, whatever it was meant to show                                  |

A line whose `channel` is `core decision` shows what the core decided, not what a client did.
The suites of contract versions 1 and 3 run with their own configurations. They check that nothing else broke, and
are not evidence for version 2. The browser journeys need Docker:

```sh
bun run test:visual
bun run test:visual --examples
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
their API token act on one document. That installation also starts from empty storage.

Two kinds of proof are kept apart:

- **surface:** a client performs the operation where a person or an agent would;
- **decision:** the operation runs in the core, for the exact person and facts, without a page or a tool.

| Examples | Named surface | Proof                                                                                                                                    |
| -------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 72       | Manage        | Surface: a signed-in session over HTTP. 53 of them also run through MCP. For CTX-A22, [the actor exchange only](#ctx-a22-and-its-filter) |
| 7        | MCP           | Surface: a token, a consented connection or a service, as the example says                                                               |
| 17       | Manage        | [No such form](#forms-that-manage-does-not-have). Surface by the person's agent; decision for the person                                 |

An API token is an agent that represents its holder. When a person's example runs through MCP, the request
names that agent, and the rest of the exchange is the recorded one. The catalogue in Manage shows no rank, so
the ranks of CTX-A21 are checked through MCP only.

### Forms that Manage does not have

Manage prepares a new document, and an agent publishes it. Under version 2, Manage has no form to restore a
revision either. These examples name Manage, so their surface is **not tested**. For each one,
[`contextual-conformance`][x] signs the person in, checks every form that the creation, catalogue and document
pages post, and submits the closest one: the choice of a context, which stores no document, or the restoring form
of standalone Manage, which is refused.

| Examples                                  | Operation                       | Decision for the person     | Agent's surface        |
| ----------------------------------------- | ------------------------------- | --------------------------- | ---------------------- |
| CTX-C01 to C07, C09 to C11, C13, C15, C16 | Create                          | [`contextual-creation`][cr] | MCP `publish`          |
| CTX-C08                                   | Publish a prepared new document | [`contextual-creation`][cr] | MCP `publish`          |
| CTX-C14                                   | Publish with another context    | [`contextual-creation`][cr] | MCP `publish`          |
| CTX-R07                                   | Publish as an external Reader   | [`contextual-rank`][r]      | MCP `publish`          |
| CTX-S16                                   | Restore a revision              | [`contextual-sharing`][sh]  | MCP `restore_revision` |

### CTX-A22 and its filter

CTX-A22 filters one catalogue page by context. [`contextual-catalogue-surfaces`][cs] keeps two facts apart:

- **Actor exchange: passed**, in Manage and through MCP. Forge sends exactly the recorded actor, instance and
  version, and no filter. With the recorded answer, the person sees the rows of CTX-A21, which has the same
  documents, person and facts.
- **Filtering: not applicable**, under amendment 3. No surface of this build accepts the filter.

| Surface                                                               | What was tried                                             | Observed                                                                                      |
| --------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Every page that Manage registers, but the sign-in and invitation ones | 24 parameter names, written 3 ways                         | Refused, or the same page, SQL, bound values and exchanges; no parameter read names a context |
| The public gallery                                                    | The same                                                   | The same                                                                                      |
| The 7 MCP tools that list something                                   | The same names as arguments, with a token and a connection | `invalid_input` before any decision; every tool schema is closed                              |
| HTTP API                                                              | The group directory and a catalogue address                | 404: this configuration serves neither                                                        |

The same comparison does see the `q` filter that exists. `q`, `tag` and `group` do not take a context for a value of
theirs. A new Manage page fails the test until it is examined. A filter under a name that is neither tried nor read
in a recognizable way could escape it.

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

| Criterion of go-silex/unkill-forge#341  | State                                                                                                   | Evidence                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1. Pinned, isolated, closed start       | Observed: an empty start, and refusal of missing or incompatible settings                               | [`contextual-startup`][s]                                                                                                       |
| 2. Three clients on one authority       | Observed, except the [17 forms](#forms-that-manage-does-not-have); the CTX-A22 filter is not applicable | [`contextual-journeys`][j], [`contextual-conformance`][x], [`contextual-catalogue-surfaces`][cs], [Chromium and both agents][v] |
| 3. Restricted author, external Reader   | Observed                                                                                                | [`contextual-conformance`][x], [`contextual-surfaces`][su], [`contextual-sharing`][sh]                                          |
| 4. Losses, recovery and version 1 cases | Observed: the version 1 suites run again under version 2; standalone keeps its defaults                 | [`contextual-journeys`][j], [withdrawal][w], [identity][i], [`contextual-transfer`][t]                                          |
| 5. Expected against observed            | Recorded for `v2.28.0` in this configuration, with the limits below; the issue decides what this allows | This page and `examples.jsonl`                                                                                                  |

## Limits

- An external person holds no API token under version 2. In [`contextual-journeys`][j], their third client is a
  second connection.
- The application is a synthetic double behind a binding. Mutual TLS, network timing and a real identity
  provider are not exercised, and the double proves nothing about a real application.
- HTTP is not Chromium. Chromium runs the journeys of `test:visual`, not the 96 examples.
- The deadline examples use a controlled clock.
- The documents without a context, which version 2 cannot create, are written directly to the database. So is
  the one in CTX-A20. The tests of the 17 forms and of the filter prepare theirs through the core.
- Some focused tests call a page or the core directly. They use the same admitted configuration, and are
  decision proofs only.
- This page certifies no installation, provider or release.

[cr]: ../test/contextual-creation.test.ts
[cs]: ../test/contextual-catalogue-surfaces.test.ts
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
