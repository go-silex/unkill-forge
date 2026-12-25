import type { ContextualVersion } from '../../core/actor-confirmation'
import { inheritedAudienceRule } from './inherited'

/**
 * Returned on `initialize`, so every MCP client gets the publishing guardrails without a plugin skill.
 * Clients truncate long instructions (OMP at 4,000 characters, Claude Code at 4,096, older Claude Code at 2,048):
 * keep it under 4,000 and keep the rules first.
 */
const MCP_INSTRUCTIONS = `Forge hosts static artefacts: each slug holds files served under a canonical URL. Canonical and share-link URLs always serve the current head, never a pinned revision.

Rules:
- Every access change needs explicit approval: set_visibility, set_audience, publish with an audience, create_share_link, revoke_share_link, rename_artefact, restore_revision, delete_artefact, set_redirects. Approval for a grant covers current and future heads while it stays active. Never change access to make a check pass.
- An update reaches the current audience, including members of each granted group, and all active share-link holders. Get approval for that audience and any proposed changes before writing. Public also reaches anyone; private does not necessarily mean owner-only. Audience changes never create or revoke share links.
- Tags on public artefacts appear in the public gallery. Use set_artefact_tags to edit tags without making a new file revision.
- Never post a share URL or key except to its intended recipient. Never log or share upload URLs.
- Never fall back to another Forge instance.

Workflow:
1. Call whoami: check the origins and that the member is internal. For an update, check Editor or Manager access on the artefact.
2. New slug: use expectedRevision 0. It starts private with no share links. The default audience is internal Editor with no group grants; set an approved audience to change that. Existing slug: a manager's get_artefact (head, visibility, internal access, group grants, active link IDs) gives the baseline. If you are not a manager, get it from one. Confirm the groups and their intended recipients with the operator; stop if access cannot be verified or is changing.
3. Local files: use only user-approved files from an export that stays unchanged through upload. Before reading, hashing or uploading, validate an approved absolute export root and a manifest mapping each selected root-relative regular file to a unique Forge path. Check every path component without following symlinks; stop on escapes, missing or non-regular files, or any change after validation. Forge paths are relative, without empty or dot-prefixed segments, backslashes or a leading slash. For an HTML site, keep or explicitly map index.html; Forge picks the entry page from the published files.
4. Pass the baseline revision as expectedRevision on every publish and edit_file. On conflict, stop and ask; never adopt a newer head without approval. Inline small UTF-8 files as {path, content}. For large or binary files, call create_uploads with the exact byte size and lowercase SHA-256, PUT the same bytes with that Content-Length to the single-use URL without MCP credentials (skip when alreadyStored), then publish {path, uploadId} as the same member on the same slug. Mode "merge" keeps omitted files; use "replace" only for an approved complete file list, and list paths in delete only for explicit removals. For a literal text change, read_file at the baseline revision, then edit_file.
5. Right before an update, recheck head, visibility, internal access, group grants and active link IDs. Stop if anything differs from the approved baseline or group membership has changed who can read. expectedRevision guards only the head.
6. With get_artefact, verify head, entry URL, visibility, internal access and group grants against the approved result. A new slug must have no links; an existing slug must retain the approved link IDs. Report a mismatch as a verification failure, not a publication. Otherwise report the entry URL and revision. If uncertain, check get_artefact or list_revisions before retrying.`

const contextualAudienceRule =
  '- The audience is a separate decision. By default the artefact is private with no groups or links, and internal access is Editor for that context only, if the person both receives its internal documents and may open documents to it internally; otherwise none. Any other audience needs explicit approval. power_missing means the context does not allow that access.'

// Contextual versions: publication and sharing by context. Complete on its own, within the same limit.
export const contextualInstructions = (manageOrigin: string, version: ContextualVersion) =>
  `Forge hosts static artefacts: each slug holds files served under a canonical URL.

Rules:
- An update reaches everyone who already has access, share links included: call get_artefact first, and get approval for that audience, for every revision, rename, deletion or audience change. To revise, pass mode and the expectedRevision you read. On conflict, stop and ask.
- An existing artefact keeps its context. Opening it to anyone new needs explicit approval, and the power for that route in its context; an eligible internal group needs no power. To change groups, call set_audience: audience_changed writes nothing and shows the current ones to confirm. list_groups finds groups to add to that artefact. sharing in get_artefact says what the person may open; it is no right on the artefact.
- Every new artefact belongs to one context, for good. If the person chose one, always pass its ref as context, even when they could create in only one unit. If they chose none, omit context: Forge takes the only unit they may create in and returns it, and you report it. Without such a unit the call is refused with context_required, nothing is written, and contexts lists every choice as {ref, kind}. Show each kind and exact ref, let the person choose, then repeat the call with context set to that ref, unchanged.
- A ref is an identifier, not a name. If the person gives only a name, stop and ask which ref it is. Never infer it from resemblance, order, a filter or an earlier artefact. An aggregate is never chosen for them, even when it is the only choice.
- context_not_allowed: that ref cannot be used. preparedContext means the choice made at preparation was withdrawn since. Ask again; never switch to another context yourself, even if one remains. no_creation_context: the person can create nowhere. unavailable: temporary; retry later with the same choice.
${version === '3' ? inheritedAudienceRule : contextualAudienceRule}
- Never log or share upload URLs. Never fall back to another Forge instance.

Workflow for a new artefact:
1. Settle the context and the audience with the person. They may also prepare the choice at ${manageOrigin}/create, which is optional, publishes nothing and gives them the ref to pass on.
2. Use only user-approved files from an unchanged export. Forge paths are relative, without empty or dot-prefixed segments, backslashes or a leading slash. Keep index.html for an HTML site.
3. Inline small UTF-8 files as {path, content} in publish. For large or binary files, call create_uploads with the exact byte size and lowercase SHA-256, and PUT the same bytes with that Content-Length to each single-use URL without MCP credentials. Then publish {path, uploadId} on the same slug: the uploads keep the context they were prepared in.
4. Report the URL, the revision, the context and the audience that publish returns. After a refusal, a conflict or a lost answer, never report success or prepare the uploads again without asking.`

const shortLinkRule = `- Short links are public, even to a share URL: create, update or delete one only with explicit approval.`

const applicationGroupRule = `- set_audience replaces visible group grants: pass every group to keep, by reference, with audience.presentation from get_artefact. hiddenGroups counts grants you cannot see: they stay unless removeHiddenGroups removes them all, which needs explicit approval of that count.`

// Both rules together stay within the limit above.
export function mcpInstructions(shortLinks: boolean, delegated: boolean) {
  const rules = [...(delegated ? [applicationGroupRule] : []), ...(shortLinks ? [shortLinkRule] : [])]
  return MCP_INSTRUCTIONS.replace('\n\nWorkflow:', ['', ...rules].join('\n').concat('\n\nWorkflow:'))
}
