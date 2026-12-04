import { accessRankSql } from './artefact-access'

export const artefactTagMaxLength = 32

export function isArtefactTag(value: string) {
  return /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(value)
}

// Valid tags cannot contain commas. Catalogue queries project their sorted aggregate in one D1 round trip.
export function unpackArtefactTags(tags: string | null) {
  return tags === null ? [] : tags.split(',')
}

export function replaceArtefactTags(
  db: D1Database,
  id: string,
  slug: string,
  tags: string[],
  memberId?: string,
) {
  const editor = ' AND (?4 IS NULL OR '.concat(accessRankSql('a', '?4'), ' >= 2)')
  // Use the same identity and live-artefact guard as metadata writes, even in a batch.
  return [
    db
      .prepare(
        `DELETE FROM artefact_tags WHERE artefact_id = (
        SELECT a.id FROM artefacts a WHERE a.id = ?1 AND a.slug = ?2 AND a.deleted_at IS NULL
      `.concat(editor, ')'),
      )
      .bind(id, slug, null, memberId ?? null),
    db
      .prepare(
        `INSERT INTO artefact_tags (artefact_id, tag)
        SELECT a.id, tags.value FROM artefacts a CROSS JOIN json_each(?3) AS tags
        WHERE a.id = ?1 AND a.slug = ?2 AND a.deleted_at IS NULL`.concat(editor),
      )
      .bind(id, slug, JSON.stringify(tags), memberId ?? null),
  ]
}
