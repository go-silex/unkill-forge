// Who can read a document, in the words people are shown. This describes stored facts and authorizes
// nothing: `accessRankSql` alone decides access.
import type { Affiliation } from './index'

// Everyone, everyone inside, only the chosen people and groups inside, or nobody else inside.
type AudienceScope = 'private' | 'team' | 'internal' | 'public'
export type AudienceLevel = {
  // Null when the reader may not know: an external person sees that a document left its context's
  // access, never whether a group inside still reads it.
  scope: AudienceScope | null
  // An external group has access. It adds to the scope; a public document needs no such mention.
  client: boolean
  // A share link is active, whoever else can read.
  shared: boolean
}
export const audienceFilters = ['private', 'team', 'internal', 'client', 'shared', 'public'] as const
export type AudienceFilter = (typeof audienceFilters)[number]
export type AudienceLevelRow = { scope: AudienceScope | null; client: number; shared: number }

export function hasActiveShareLinksSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM share_links INDEXED BY share_links_active_artefact
    WHERE artefact_id = ${alias}.id AND revoked_at IS NULL)`
}

// Whether a group of this affiliation has access to artefact `a`; archived ones count only in delegated
// mode, which does not know them.
export const grantedSql = (affiliation: Affiliation, facts?: string) =>
  facts === undefined
    ? `EXISTS (SELECT 1 FROM artefact_grants ag CROSS JOIN groups g ON g.id = ag.group_id
        WHERE ag.artefact_id = a.id AND g.affiliation = '${affiliation}' AND g.status = 'active')`
    : `EXISTS (SELECT 1 FROM artefact_grants ag WHERE ag.artefact_id = a.id AND ag.group_id IS NULL
        AND ag.delegated_instance = json_extract(${facts}, '$.instance')
        AND ag.delegated_affiliation = '${affiliation}')`

// The level of artefact `a` for an actor who can read it. Everyone inside learns that a group inside or
// outside has access, never which one (ADR-0002). An external person reads a document that is not public
// only through a group outside, so `client` tells them nothing new.
function levelSql(facts?: string) {
  const [inherited, unknown] =
    facts === undefined
      ? [`a.internal_access <> 'none'`, '']
      : [
          `(a.inherits_access = 1 AND a.context_instance IS json_extract(${facts}, '$.instance'))`,
          `WHEN json_extract(${facts}, '$.affiliation') = 'external' THEN NULL`,
        ]
  return {
    scope: `CASE WHEN a.visibility = 'public' THEN 'public' WHEN ${inherited} THEN 'internal' ${unknown}
      WHEN ${grantedSql('internal', facts)} THEN 'team' ELSE 'private' END`,
    client: `(a.visibility = 'private' AND ${grantedSql('external', facts)})`,
    shared: hasActiveShareLinksSql('a'),
  }
}

export function audienceLevelColumns(facts?: string) {
  const { scope, client, shared } = levelSql(facts)
  return `${scope} AS scope, ${client} AS client, ${shared} AS shared`
}

// Whether the document answers the filter bound to `selected`; NULL keeps every document.
export function audienceFilterSql(selected: string, facts?: string) {
  const { scope, client, shared } = levelSql(facts)
  return `CASE WHEN ${selected} IS NULL THEN 1 WHEN ${selected} = 'client' THEN ${client}
    WHEN ${selected} = 'shared' THEN ${shared} ELSE ${scope} IS ${selected} END`
}

export function audienceLevel({ scope, client, shared }: AudienceLevelRow): AudienceLevel {
  return { scope, client: client === 1, shared: shared === 1 }
}
