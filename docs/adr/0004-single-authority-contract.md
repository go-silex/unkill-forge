# ADR-0004: Speak One Authority Contract

**Status:** Accepted. Supersedes parts of [ADR-0002](0002-delegated-authorization-contract.md) and
[ADR-0003](0003-restricted-external-sharing.md).

## Context

Delegated mode had three versions of its authority contract. Version 1 took actor facts and external
sharing from the application. Version 2 attached each document to a context and stored an internal access
level on it. Version 3 takes that level from the application, as the rank each person holds in the context.
Each version was a separate path through configuration, provider client, access rules, pages and tests. The
proposal of version 2 is in git history.

## Decision

**Version 3 is the only delegated contract.** The [authority contract](../authority-contract/README.md)
is its reference. There is one delegated mode, and one configuration value selects it:
`"mode":"contextual-inherited"` with `"contractVersion":"3"`.

Forge refuses the values of the earlier versions at deployment and at startup. It never starts them in
another mode. It does not convert an installation: an installation does not change version in place.

## Why

- A document has one source for internal access: the application. No stored level can disagree with it, and
  a changed rank applies at the next operation.
- One set of rules is enforced, tested and audited.
- An installation cannot run older rules by mistake.

## Consequences

- An application on version 1 or 2 changes before its installation upgrades, and the upgrade is a new, empty
  installation. See [Upgrading](../authority-contract/README.md#upgrading-from-contract-version-1-or-2).
- Until the application answers version 3, its installation stays on its current Forge release.
- The split of responsibilities, identity binding, operation boundary and withdrawal of ADR-0002 still hold.
- `EXTERNAL_SHARING` of ADR-0003 is a standalone setting. A delegated installation refuses it.
- Database migrations are append-only, so their comments still name earlier versions.
