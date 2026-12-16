import type { Runtime } from '../config'
import { requireMember } from './artefact-access'
import { visibleGroupSql } from './group-access'
import type { Member } from './index'

export type ArtefactGroupOption = { id: string; slug: string; name: string; kind: string | null }

export async function artefactGroupOptions({ env: { DB: db } }: Runtime, member: Member) {
  requireMember(member)
  const query = "SELECT g.id, g.slug, g.name, g.kind FROM groups g WHERE g.status = 'active' AND ".concat(
    visibleGroupSql('g', '?1'),
    ' ORDER BY g.name, g.slug',
  )
  const { results } = await db.prepare(query).bind(member.id).all<ArtefactGroupOption>()
  return results
}
