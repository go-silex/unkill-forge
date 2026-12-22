import type { Runtime } from '../config'
import { type Actor, actorFacts } from './actor-projection'
import { accessRankSql, activeInternalSql, requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkSlug, tooLarge } from './artefact-head'

type SlideNote = { key: string | number; body: string }
export type RevisionNotesInput = { global?: string; slides?: SlideNote[] }
export type StoredNotes = { global: string; slidesJson: string }
// Fixed aliases and parameter slots shared with the head metadata query. `facts` is the bound facts
// slot; omitted, the predicate is the standalone check on ?2 and the text is unchanged in effect.
export function notesPresenceSql(facts?: string) {
  return 'CASE WHEN NOT ?3 AND '.concat(
    activeInternalSql('?2', facts),
    ' THEN EXISTS (\n  SELECT 1 FROM revision_notes n WHERE n.artefact_id = a.id AND n.revision = a.current_revision\n) END',
  )
}

const notesSelect = `SELECT r.number AS revision, COALESCE(n.global_md, '') AS global, n.slides_json AS slidesJson
      FROM artefacts a JOIN revisions r ON r.artefact_id = a.id AND r.number = COALESCE(?3, a.current_revision)
      LEFT JOIN revision_notes n ON n.artefact_id = a.id AND n.revision = r.number
      WHERE a.slug = ?1 AND a.id = COALESCE(?4, a.id) AND a.deleted_at IS NULL AND `
const notesReadSql = notesSelect.concat(activeInternalSql('?2'), ' AND ', accessRankSql('a', '?2'), ' > 0')
const delegatedNotesReadSql = notesSelect.concat(
  activeInternalSql('?2', '?5'),
  ' AND ',
  accessRankSql('a', '?2', '?5'),
  ' > 0',
)

function block(value: unknown, limit: number, label: string): string {
  if (typeof value !== 'string' || value.length > limit * 2 || !value.isWellFormed())
    throw new ArtefactError('invalid_input', `Invalid ${label}`)
  let length = 0
  for (const _ of value) if (++length > limit) throw new ArtefactError('invalid_input', `Invalid ${label}`)
  return value
}

export function normaliseNotes(input: RevisionNotesInput | null): StoredNotes | null {
  if (input === null) return null
  if (typeof input !== 'object' || Array.isArray(input))
    throw new ArtefactError('invalid_input', 'Invalid notes')
  const global = block(input.global === undefined ? '' : input.global, 20_000, 'global notes')
  if (input.slides !== undefined && !Array.isArray(input.slides))
    throw new ArtefactError('invalid_input', 'Invalid slide notes')
  const entries = input.slides ?? []
  if (entries.length > 500) throw new ArtefactError('invalid_input', 'Too many slide notes')
  const globalMd = global.trim() ? global : ''
  const slides: string[] = []
  const keys = new Set<string | number>()
  let keyType: string | undefined
  const encoder = new TextEncoder()
  let bytes = encoder.encode(globalMd).byteLength + 2
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') throw new ArtefactError('invalid_input', 'Invalid slide notes')
    const { key } = entry
    if (typeof key === 'string') {
      if (!block(key, 100, 'slide key')) throw new ArtefactError('invalid_input', 'Invalid slide key')
    } else if (typeof key !== 'number' || !Number.isSafeInteger(key) || key < 1) {
      throw new ArtefactError('invalid_input', 'Invalid slide key')
    }
    if ((keyType !== undefined && keyType !== typeof key) || keys.has(key))
      throw new ArtefactError('invalid_input', 'Slide keys must be unique and of one type')
    keyType = typeof key
    keys.add(key)
    const body = block(entry.body, 20_000, 'slide notes')
    if (body.trim()) {
      const slide = JSON.stringify({ key, body })
      bytes += encoder.encode(slide).byteLength + (slides.length ? 1 : 0)
      if (bytes > 256 * 1024) throw tooLarge('Notes bytes', 256 * 1024)
      slides.push(slide)
    }
  }
  if (!globalMd && slides.length === 0) return null
  return { global: globalMd, slidesJson: `[${slides.join(',')}]` }
}

export async function getNotes(
  runtime: Runtime,
  actor: Actor,
  slug: string,
  revision?: number,
  expectedId?: string,
) {
  const { DB: db } = runtime.env
  requireMember(actor, 'internal')
  checkSlug(slug)
  const facts = actorFacts(actor)
  // Without a revision, the head's notes; otherwise those of that retained revision.
  const row = await db
    .prepare(facts === undefined ? notesReadSql : delegatedNotesReadSql)
    .bind(slug, actor.id, revision ?? null, expectedId ?? null, ...(facts === undefined ? [] : [facts]))
    .first<{ revision: number; global: string; slidesJson: string | null }>()
  if (!row)
    throw new ArtefactError('not_found', revision === undefined ? 'Artefact not found' : 'Revision not found')
  return {
    revision: row.revision,
    notes:
      row.slidesJson === null
        ? null
        : { global: row.global, slides: JSON.parse(row.slidesJson) as SlideNote[] },
  }
}
