import type { Config } from '../config'
import { type Actor, externalSharingSql, isDelegated } from './actor-projection'
import { ArtefactError } from './artefact-error'
import { resolveGroupGrantsSql } from './artefact-grants'
import { diagnostic } from './artefact-head'

// The one decision of restricted external sharing (ADR-0003, spec §6). With the deployment setting
// off, it adds nothing and the ordinary checks alone decide. With it on, a mutation that opens a new
// external route also needs `can_open_external(actor)`, read from the actor projection in the
// mutation's own batch: standalone, live membership of the designated group; delegated, the
// operation's `external_sharing` fact. Each channel is compared on its own with the live state the
// batch writes over, so an exposed artefact authorizes no other route and replacing group A with
// group B opens B. Routes that already exist are never checked again.
//
// The caller adds the guard to its batch where its predicates read the state just before the write
// of the new route, or for a route identified by a new row, just after that row is written. Allowed,
// it records which channels opened, without group data or labels; refused, it aborts the batch, so
// nothing of the operation is written.
export type ExternalRoute = 'public' | 'group' | 'share_link' | 'short_link'

const action = 'artefact.external_open'

// Predicates on `a`, the artefact the operation changes; arguments are SQL expressions.
export const opens = {
  // `requested` is the visibility the operation sets, or NULL to keep it.
  visibility: (requested: string) => `${requested} = 'public' AND a.visibility <> 'public'`,
  // `requested` is the prepared local grant list; an external group without a grant opens a route
  // whatever its other grants, and a kept grant opens none, even to an archived group.
  localGroups: (requested: string) =>
    `${requested} IS NOT NULL AND EXISTS (SELECT 1 `.concat(
      resolveGroupGrantsSql(requested),
      ` WHERE g.affiliation = 'external' AND NOT EXISTS (SELECT 1 FROM artefact_grants held
        WHERE held.artefact_id = a.id AND held.group_id = g.id))`,
    ),
  // `writes` is the prepared delegated grant list of `instance`; a reference keeps the affiliation it
  // was granted with, so only a new external reference opens a route.
  delegatedGroups: (writes: string, instance: string) =>
    `EXISTS (SELECT 1 FROM json_each(${writes}) w
      WHERE json_extract(w.value, '$.affiliation') = 'external' AND NOT EXISTS (
        SELECT 1 FROM artefact_grants held WHERE held.artefact_id = a.id AND held.group_id IS NULL
          AND held.delegated_instance = ${instance}
          AND held.delegated_group = json_extract(w.value, '$.reference')))`,
  // After its insert: the new share link of `a`. Every new share link opens a route.
  shareLink: (id: string) =>
    `EXISTS (SELECT 1 FROM share_links WHERE id = ${id} AND artefact_id = a.id AND revoked_at IS NULL)`,
  // Before its write: short link `id` would lead to share link `target` of `a` and does not already.
  // A short link not yet created leads nowhere.
  shortLink: (id: string, target: string) =>
    `${target} IS NOT NULL AND EXISTS (SELECT 1 FROM share_links WHERE id = ${target} AND artefact_id = a.id)
      AND NOT EXISTS (SELECT 1 FROM short_links WHERE id = ${id} AND share_link_id = ${target})`,
} as const

// Restoring a deleted artefact resumes every route it still holds: public visibility, grants to
// active external groups, active share links and the short links leading to them.
export const restoredRoutes: Record<ExternalRoute, string> = {
  public: `a.visibility = 'public'`,
  group: `EXISTS (SELECT 1 FROM artefact_grants held JOIN groups g ON g.id = held.group_id
    WHERE held.artefact_id = a.id AND g.affiliation = 'external' AND g.status = 'active')`,
  share_link: 'EXISTS (SELECT 1 FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL)',
  short_link: `EXISTS (SELECT 1 FROM short_links l JOIN share_links s ON s.id = l.share_link_id
    WHERE s.artefact_id = a.id AND s.revoked_at IS NULL)`,
}

// The guard of one operation on artefact `artefactId`, or null when the restriction is off. Its own
// parameters are ?1–?5; the predicates' own parameters, `params`, start at ?6. A delegated actor's
// capability is a constant of its facts, so the designated group is bound only standalone.
export function externalOpeningGuard(
  db: D1Database,
  config: Pick<Config, 'externalSharing'>,
  actor: Actor,
  now: number,
  artefactId: string,
  routes: Partial<Record<ExternalRoute, string>>,
  params: unknown[] = [],
): D1PreparedStatement | null {
  const policy = config.externalSharing
  if (!policy.restricted) return null
  const listed = Object.entries(routes)
    .map(([route, opened]) => `CASE WHEN ${opened} THEN '${route}' END`)
    .join(', ')
  const sql = `INSERT INTO audit_log (id, at, member_id, action, artefact_id, detail_json)
    SELECT ?1, ?2, ?3, CASE WHEN `.concat(
    externalSharingSql(actor, '?3', '?4'),
    ` THEN '${action}' END, id, json_object('routes', json(routes)) FROM (
      SELECT a.id, (SELECT json_group_array(value) FROM json_each(json_array(${listed}))
        WHERE value IS NOT NULL) AS routes
      FROM artefacts a WHERE a.id = ?5)
    WHERE json_array_length(routes) > 0`,
  )
  const group = isDelegated(actor) ? null : (policy.group ?? null)
  return db.prepare(sql).bind(crypto.randomUUID(), now, actor.id, group, artefactId, ...params)
}

export class ExternalSharingError extends ArtefactError {
  constructor() {
    super(
      'forbidden',
      'Opening new external access needs the External sharing capability. Nothing was changed; retry without new public visibility, external groups, share links or short links to share links.',
    )
  }
}

// Maps a refused guard; any other error is the caller's.
export function checkExternalOpening(error: unknown) {
  if (/NOT NULL constraint failed: audit_log\.action\b/.test(diagnostic(error)))
    throw new ExternalSharingError()
}
