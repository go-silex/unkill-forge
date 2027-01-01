import type { Config } from '../config'
import { clientRankSql } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { checkSlug, checkTag } from './artefact-head'
import { folderFamily } from './folders'
import { visibleGroupSql } from './group-access'

// Both queries use a for live, readable artefacts. Bind tags last, one indexed lookup per tag
// rather than walking a JSON table for every candidate. Only parameter numbers enter the SQL.
// Delegated, no document carries a local group: a group selects nothing.
// `without`: after the tags, bind a prefix that no tag of the document may have.
// `client`: the group is the client of a preview, and selects what its people read, public documents included.
export function catalogueFilterSql(
  member: string,
  group: string,
  firstTag: number,
  tagCount: number,
  delegated: boolean,
  without = false,
  client = false,
) {
  let sql = client
    ? `${clientRankSql('a', group, delegated)} >= 1`
    : delegated
      ? `${group} IS NULL`
      : `(${group} IS NULL OR EXISTS (
    SELECT 1 FROM artefact_grants ag WHERE ag.artefact_id = a.id
    AND ag.group_id = (SELECT g.id FROM groups g WHERE g.slug = ${group} AND g.status = 'active' AND ${visibleGroupSql('g', member)})
  ))`
  for (let i = 0; i < tagCount; i++) {
    sql += ` AND EXISTS (SELECT 1 FROM artefact_tags t WHERE t.artefact_id = a.id AND t.tag = ?${firstTag + i})`
  }
  if (without)
    sql += ` AND NOT EXISTS (SELECT 1 FROM artefact_tags t WHERE t.artefact_id = a.id AND t.tag GLOB (?${firstTag + tagCount} || '?*'))`
  return sql
}

// Each surface supplies its own validated, canonical selection. Neither comma nor colon is a valid
// tag character, so the first colon ends the tags even when an opaque group reference contains one.
// A single tag keeps its old cursor key. Delegated, `opaque`: the group is the application's
// reference, any non-empty string (ADR-0002 §3), not a local slug. An excluded prefix comes first,
// after an exclamation mark, which no tag contains either.
export function catalogueFilter(tags: string[], group?: string, opaque = false, without?: string) {
  if (group !== undefined) {
    if (!opaque) checkSlug(group)
    else if (!group) throw new ArtefactError('invalid_input', 'Invalid group filter')
  }
  const key = (without ? `!${without},` : '') + tags.join(',') + (group ? `:${group}` : '')
  return { key: key || undefined, tags, group: group ?? null, without }
}

export function checked(params: URLSearchParams, name: 'favourites' | 'mine' | 'archived' | 'unfiled') {
  const values = params.getAll(name)
  if (values.length > 1 || (values.length === 1 && values[0] !== '1'))
    throw new ArtefactError('invalid_input', `Invalid ${name} filter`)
  return values.length === 1
}

// The family a tag belongs to. A prefix alone is an ordinary tag.
export function tagFamily(families: Config['catalogueFacets'], tag: string) {
  return families.find(({ prefix }) => tag.startsWith(prefix) && tag !== prefix)
}

export function manageFilters(params: URLSearchParams, families: Config['catalogueFacets'], opaque = false) {
  const groups = params.getAll('group')
  const group = groups[0] || ''
  if (groups.length > 1) throw new ArtefactError('invalid_input', 'Invalid group filter')
  const selected = new Map<string, string>()
  for (const value of params.getAll('facet')) {
    if (!value) continue
    checkTag(value)
    const family = tagFamily(families, value)
    if (!family || selected.has(family.prefix)) throw new ArtefactError('invalid_input', 'Invalid tag family')
    selected.set(family.prefix, value)
  }
  // Old links can name a tag inside or outside the configured families.
  let tag = params.get('tag') || ''
  if (tag) checkTag(tag)
  const legacy = tag && tagFamily(families, tag)
  if (legacy) {
    if (selected.has(legacy.prefix) && selected.get(legacy.prefix) !== tag)
      throw new ArtefactError('invalid_input', 'Conflicting tag filters')
    selected.set(legacy.prefix, tag)
    tag = ''
  }
  const family = folderFamily(families)
  const filed = family && selected.get(family.prefix)
  const unfiled = checked(params, 'unfiled')
  if (unfiled && (!family || filed)) throw new ArtefactError('invalid_input', 'Invalid unfiled filter')
  const facets = [...selected.values()].sort()
  // A retained tag plus ten families is a valid (necessarily empty) intersection.
  const filter = catalogueFilter(
    tag ? [...facets, tag] : facets,
    group || undefined,
    opaque,
    unfiled ? family?.prefix : undefined,
  )
  // The open folder: its tag, `null` for the documents in no folder, `undefined` outside folders.
  return { tag, facets, group, folder: unfiled ? null : filed, filter }
}
