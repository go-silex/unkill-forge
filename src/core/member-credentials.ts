export function activeInternalHumanAdmin(alias: string): string {
  return `${alias}.kind = 'human' AND ${alias}.status = 'active'
    AND ${alias}.role = 'admin' AND ${alias}.affiliation = 'internal'`
}

// The actor alias and parameter positions are supplied by the guarded mutation.
export function effectiveHumanAdminSession(generation: string, hash: string): string {
  return `actor.kind = 'human' AND actor.status = 'active' AND actor.role = 'admin'
    AND actor.affiliation = 'internal' AND actor.generation = ${generation}
    AND EXISTS (SELECT 1 FROM sessions s WHERE s.id_hash = ${hash} AND s.member_id = actor.id
      AND s.generation = ${generation} AND s.revoked_at IS NULL
      AND s.expires_at > unixepoch('subsec') * 1000)`
}

// The unique audit proof must be written in the same batch, only if the caller's guard matched.
export function resetMemberCredentials(
  db: D1Database,
  proofId: string,
  now: number,
  githubProviders?: readonly string[],
): D1PreparedStatement[] {
  const target = `(SELECT json_extract(detail_json, '$.id') FROM audit_log proof WHERE proof.id = ?1
    AND (?2 IS NULL OR EXISTS (SELECT 1 FROM identities
      WHERE member_id = json_extract(proof.detail_json, '$.id')
      AND provider NOT IN (SELECT value FROM json_each(?2)))))`
  const providers = githubProviders === undefined ? null : JSON.stringify(githubProviders)
  // Match removal's D1 ordering so this also fences old OAuth grants and unfinished sign-ins.
  return [
    db
      .prepare(
        'UPDATE members SET generation = (SELECT MAX(generation) + 1 FROM members) WHERE id = ' + target,
      )
      .bind(proofId, providers),
    db
      .prepare('UPDATE sessions SET revoked_at = ?3 WHERE revoked_at IS NULL AND member_id = ' + target)
      .bind(proofId, providers, now),
    db
      .prepare('UPDATE api_tokens SET revoked_at = ?3 WHERE revoked_at IS NULL AND member_id = ' + target)
      .bind(proofId, providers, now),
  ]
}
