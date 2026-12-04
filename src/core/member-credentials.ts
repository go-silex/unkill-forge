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
