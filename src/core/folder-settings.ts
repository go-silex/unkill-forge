import type { Runtime } from '../config'
import type { Actor } from './actor-projection'
import { requireMember } from './artefact-access'
import { ArtefactError } from './artefact-error'
import { guardedActor } from './artefact-head'
import { isArtefactTag } from './artefact-tags'
import { auditGuarded, refusedChange } from './audit'
import { folderFamily } from './folders'

export const maxFolderName = 100
export const maxGroupReference = 256

// `group`: the external group the folder is meant for, a local ID or the application's reference. It is
// only recorded: sharing checks it again, and it opens nothing by itself.
export type FolderSettings = { name: string; group: string | null }
export type RecipientGroup = { id: string; name: string; slug: string; active: boolean }

const applicationInstance = ({ config: { authority } }: Runtime) =>
  authority.mode === 'delegated' ? authority.instance : null

// ?1 is the application's instance, null in standalone. A reference of another instance reads as no group.
const groupSql =
  'CASE WHEN ?1 IS NULL THEN f.group_id WHEN f.delegated_instance = ?1 THEN f.delegated_group END'

export async function listFolderSettings(runtime: Runtime, actor: Actor) {
  requireMember(actor, 'admin')
  const { DB: db } = runtime.env
  const instance = applicationInstance(runtime)
  const [folders, groups] = await Promise.all([
    db
      .prepare('SELECT f.tag, f.name, '.concat(groupSql, ' AS "group" FROM catalogue_folders f'))
      .bind(instance)
      .all<FolderSettings & { tag: string }>(),
    // An archived group stays shown where a folder already names it.
    instance === null
      ? db
          .prepare(`SELECT g.id, g.name, g.slug, g.status = 'active' AS active FROM groups g
          WHERE g.affiliation = 'external' AND (g.status = 'active'
            OR EXISTS (SELECT 1 FROM catalogue_folders f WHERE f.group_id = g.id)) ORDER BY g.name, g.slug`)
          .all<{ id: string; name: string; slug: string; active: number }>()
      : { results: [] },
  ])
  return {
    settings: new Map(
      folders.results.map(({ tag, name, group }): [string, FolderSettings] => [tag, { name, group }]),
    ),
    groups: groups.results.map(
      ({ active, ...group }): RecipientGroup => ({ ...group, active: active === 1 }),
    ),
  }
}

// Parameters of every change: ?1 instance, ?2 tag, ?3 name, ?4 group, ?5 and ?6 the name and group the
// administrator saw, ?7 and ?8 the actor.
const seenSql = `f.tag = ?2 AND f.name = ?5 AND ${groupSql} IS ?6 AND `
const valuesSql = `?3, CASE WHEN ?1 IS NULL THEN ?4 END,
  CASE WHEN ?4 IS NOT NULL THEN ?1 END, CASE WHEN ?1 IS NOT NULL THEN ?4 END`
// A local group must be external and active, unless the folder already names it.
const recipientSql = ` AND (?4 IS NULL OR ?1 IS NOT NULL OR ?4 IS ?6 OR EXISTS (
  SELECT 1 FROM groups g WHERE g.id = ?4 AND g.status = 'active' AND g.affiliation = 'external'))`
const changeSql = {
  add: (admin: string) =>
    'INSERT INTO catalogue_folders (tag, name, group_id, delegated_instance, delegated_group) SELECT ?2, '.concat(
      valuesSql,
      ' WHERE ',
      admin,
      recipientSql,
      ' ON CONFLICT (tag) DO NOTHING',
    ),
  edit: (admin: string) =>
    'UPDATE catalogue_folders AS f SET (name, group_id, delegated_instance, delegated_group) = (SELECT '.concat(
      valuesSql,
      ') WHERE ',
      seenSql,
      admin,
      recipientSql,
    ),
  remove: (admin: string) => 'DELETE FROM catalogue_folders AS f WHERE '.concat(seenSql, admin),
}

// `next` null forgets the name and the group; the tag and its documents stay. `expected` is what the
// administrator saw, null for a folder without a name: a change made since is never overwritten.
export async function setFolder(
  runtime: Runtime,
  actor: Actor,
  tag: string,
  next: FolderSettings | null,
  expected: FolderSettings | null,
) {
  requireMember(actor, 'admin')
  const family = folderFamily(runtime.config.catalogueFacets)
  if (!family || !isArtefactTag(tag) || !tag.startsWith(family.prefix) || tag === family.prefix)
    throw new ArtefactError('invalid_input', 'The tag is not a folder of this instance')
  const { DB: db } = runtime.env
  const guarded = guardedActor(actor, 'f', 7)
  const change = changeSql[next ? (expected ? 'edit' : 'add') : 'remove']
  try {
    await db.batch([
      ...guarded.first,
      db
        .prepare(change(guarded.admin))
        .bind(
          applicationInstance(runtime),
          tag,
          next?.name ?? null,
          next?.group ?? null,
          expected?.name ?? null,
          expected?.group ?? null,
          ...guarded.values,
        ),
      auditGuarded(db, Date.now(), actor.id, next ? 'folder.set' : 'folder.remove', { tag, ...next }, null),
    ])
  } catch (error) {
    if (!refusedChange(error)) throw error
    throw new ArtefactError('conflict', 'The folder or its group has changed')
  }
}

// The group a folder is meant for, a local ID or the application's reference, for a member who shares from
// it. Null without one.
export async function folderGroup(runtime: Runtime, actor: Actor, tag: string) {
  requireMember(actor, 'internal')
  return runtime.env.DB.prepare(
    'SELECT '.concat(groupSql, ' AS "group" FROM catalogue_folders f WHERE f.tag = ?2'),
  )
    .bind(applicationInstance(runtime), tag)
    .first<string | null>('group')
}
