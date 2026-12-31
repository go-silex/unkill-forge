// Who can read a document, in the words people are shown. This describes stored facts and authorizes
// nothing: `accessRankSql` alone decides access.
import { accessRankSql } from './artefact-access'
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

// The level of artefact `a` for an actor who can read it. Standalone, every reader is shown every grant.
// Delegated, only a Manager may know them all: anyone else reads through the context or through a group
// of their own affiliation, so only a group of the other affiliation could be news to them.
function levelSql(memberId: string, facts?: string) {
  const granted = (affiliation: Affiliation) =>
    facts === undefined
      ? `EXISTS (SELECT 1 FROM artefact_grants ag CROSS JOIN groups g ON g.id = ag.group_id
          WHERE ag.artefact_id = a.id AND g.affiliation = '${affiliation}' AND g.status = 'active')`
      : `EXISTS (SELECT 1 FROM artefact_grants ag WHERE ag.artefact_id = a.id AND ag.group_id IS NULL
          AND ag.delegated_instance = json_extract(${facts}, '$.instance')
          AND ag.delegated_affiliation = '${affiliation}')`
  const external = `json_extract(${facts}, '$.affiliation') = 'external'`
  const [inherited, unknown, known] =
    facts === undefined
      ? [`a.internal_access <> 'none'`, '', '']
      : [
          `(a.inherits_access = 1 AND a.context_instance IS json_extract(${facts}, '$.instance'))`,
          `WHEN ${external} THEN NULL`,
          `AND (${external} OR ${accessRankSql('a', memberId, facts)} = 3)`,
        ]
  return {
    scope: `CASE WHEN a.visibility = 'public' THEN 'public' WHEN ${inherited} THEN 'internal' ${unknown}
      WHEN ${granted('internal')} THEN 'team' ELSE 'private' END`,
    client: `(a.visibility = 'private' AND ${granted('external')} ${known})`,
    shared: `EXISTS (SELECT 1 FROM share_links INDEXED BY share_links_active_artefact
      WHERE artefact_id = a.id AND revoked_at IS NULL)`,
  }
}

export function audienceLevelColumns(memberId: string, facts?: string) {
  const { scope, client, shared } = levelSql(memberId, facts)
  return `${scope} AS scope, ${client} AS client, ${shared} AS shared`
}

// Whether the document answers the filter bound to `selected`; NULL keeps every document.
export function audienceFilterSql(selected: string, memberId: string, facts?: string) {
  const { scope, client, shared } = levelSql(memberId, facts)
  return `CASE WHEN ${selected} IS NULL THEN 1 WHEN ${selected} = 'client' THEN ${client}
    WHEN ${selected} = 'shared' THEN ${shared} ELSE ${scope} IS ${selected} END`
}

export function audienceLevel({ scope, client, shared }: AudienceLevelRow): AudienceLevel {
  return { scope, client: client === 1, shared: shared === 1 }
}
