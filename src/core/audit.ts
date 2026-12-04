// This must immediately follow the mutation it audits in the same batch. A function `at` is read after `prepare()`.
export function auditChange(
  db: D1Database,
  at: number | (() => number),
  memberId: string | null,
  action: string,
  detail: object,
  artefactId: string | null = null,
): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
    SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1`)
    .bind(
      crypto.randomUUID(),
      typeof at === 'number' ? at : at(),
      memberId,
      action,
      artefactId,
      JSON.stringify(detail),
    )
}
