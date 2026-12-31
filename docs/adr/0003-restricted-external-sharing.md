# ADR-0003: Restrict Who Can Open External Access, Not Who Can Change Exposed Content

**Status:** Accepted for standalone installations, through the `EXTERNAL_SHARING` setting ([go-silex/unkill-forge#302](https://github.com/go-silex/unkill-forge/issues/302)). Its delegated mode part is superseded by [ADR-0004](0004-single-authority-contract.md): a delegated installation refuses the setting.

## Context

Any Manager of an artefact can make it public, grant it to an external group or create a share link, and any internal member who manages an artefact can point a short link at its share link. Some deployments need to limit who may expose content outside the organization, without slowing down the people who maintain content already shared. Earlier discussion explored editorial approval before external publication; that design is not adopted.

## Decision

Add a deployment setting, off by default, that only narrows actions the [access model](../spec.md#6-access-model) already permits. When it is on, an operation that opens a new external route also needs one binary capability, `can_open_external(actor)`. The four channels are public visibility, a grant to an external group, a share link and a short link to a share link. Each is checked on its own, by comparing the artefact before and after the operation. An operation that would open any new route without the capability is refused as a whole. The normative rules, the action table and the counterexamples are in [the access model](../spec.md#6-access-model).

The capability source depends on the mode. A standalone instance uses one designated internal group; a missing or archived group enables nobody. A delegated instance does not use this restriction: the [authority contract](../authority-contract/README.md#powers) gives a separate power for each new route, and `EXTERNAL_SHARING` is refused. The actor contract itself belongs to the [delegated authorization decision](https://github.com/go-silex/unkill-forge/issues/295). Owners, admins and robots get no bypass. Withdrawal applies from the next operation and never revokes routes already open.

## Considered options

- **Editorial approval, forced draft or frozen share URLs:** would protect every later change to exposed content, at the cost of a second workflow for every update. Rejected: public and share URLs keep following the current head.
- **Check every write to an exposed artefact:** would block editors from fixing content that clients already see. Rejected: only new routes are checked.
- **Treat an exposed artefact as already open:** would let a public artefact gain share links or external groups without the capability, although each channel reaches different people and is revoked separately. Rejected: each channel is checked on its own.
- **Apply the allowed part of a mixed operation:** would leave an audience that nobody requested, such as group A removed without group B added. Rejected: the operation is refused as a whole.
- **Revoke routes when a publisher loses the capability:** would cut off recipients because of a change in someone else's role. Rejected: existing routes, links and ownership stay until changed through the ordinary access rules.
- **Let owners, admins or robots bypass the restriction:** would let the most widely held roles skip the control. Rejected: they need the capability like anyone else.
- **Resolve the capability locally in delegated mode:** would create a second authority next to the application's actor facts. Rejected.

## Consequences

- Editors can change what external readers see on public and share URLs without the capability.
- Managers can retrieve and forward an existing share link without the capability.
- Archived recipient grants return after the group is reactivated and its members are assigned again, without a new check, because the grant already existed.
- A refused operation changes nothing. The caller can repeat it without the new route, except a trash restore, which needs an admin with the capability.
