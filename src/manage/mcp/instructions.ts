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

const shortLinkRule = `- Short links are public: anyone with the code follows it, and a short link to a share URL exposes that share link. create_short_link, update_short_link and delete_short_link need the user's explicit approval.`

const applicationGroupRule = `- set_audience replaces the visible group grants: pass every group to keep, by reference, with audience.presentation from get_artefact. hiddenGroups counts grants to groups you cannot see: they stay unless removeHiddenGroups removes them all, which needs explicit approval of that count.`

// Delegated mode serves the application's groups and no short links yet.
export function mcpInstructions(shortLinks: boolean, delegated: boolean) {
  const rule = delegated ? applicationGroupRule : shortLinks ? shortLinkRule : undefined
  return rule ? MCP_INSTRUCTIONS.replace('\n\nWorkflow:', `\n${rule}\n\nWorkflow:`) : MCP_INSTRUCTIONS
}
