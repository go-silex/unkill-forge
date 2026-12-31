import { env } from 'cloudflare:test'
import { actorQuery, type ContextFacts, confirmContextualActor } from '../src/core/actor-confirmation'
import { type Actor, actorFacts, projectContextualActor } from '../src/core/actor-projection'
import type { ArtefactAccess } from '../src/core/artefact-access'
import { accessRankSql } from '../src/core/artefact-access'
import { prepareDelegatedGrants, upsertDelegatedGrants } from '../src/core/delegated-grants'
import type { BoundActor } from '../src/core/delegated-identity'
import type { Affiliation, Member } from '../src/core/index'

export const db = (env as typeof env & { DB: D1Database }).DB
const instance = 'forge-example'
// The context of every document a test does not place elsewhere.
export const unit = 'ctx-unit-a'
// One attachment, which inherits nothing and holds no power unless named.
export const inheriting = (
  ref: string,
  held: Partial<Extract<ContextFacts, { inherited_rank: unknown }>> = {},
): ContextFacts => ({
  ref,
  kind: 'unit',
  create: false,
  inherited_rank: 'none',
  target_internal: false,
  open_identified: false,
  open_anonymous: false,
  ...held,
})
const founder = 'founder'

type Facts = {
  status: 'active' | 'inactive'
  affiliation: Affiliation
  administration: { global: boolean; scopes: string[] }
  groups: string[]
  contexts: ContextFacts[]
}
// Every power an attached insider may hold. An external person and a service hold none.
export const allPowers = { create: true, target_internal: true, open_identified: true, open_anonymous: true }
const activeFacts: Facts = {
  status: 'active',
  affiliation: 'internal',
  administration: { global: false, scopes: [] },
  groups: [],
  contexts: [inheriting(unit)],
}
const defaults = ({ kind }: BoundActor['actor'], { affiliation }: Partial<Facts>): Facts =>
  kind === 'service' || affiliation === 'external'
    ? activeFacts
    : { ...activeFacts, contexts: [inheriting(unit, allPowers)] }

export function bound(subject: string, kind: 'human' | 'service' = 'human', at = instance): BoundActor {
  return { instance: at, actor: { kind, subject } }
}

// The confirmation of one synthetic provider answer, or a failed exchange.
export function confirmation(actor: BoundActor, facts: Partial<Facts> | 'unavailable' = {}) {
  const query = actorQuery(actor, '3')
  if (facts === 'unavailable') return confirmContextualActor(query, { failure: true })
  return confirmContextualActor(query, {
    status: 200,
    body: { ...query, facts: { ...defaults(actor.actor, facts), ...facts } },
  })
}

// A delegated actor for one operation, with its attribution reference already stored.
export async function delegated(subject: string, facts: Partial<Facts> = {}, kind?: 'human' | 'service') {
  const actor = bound(subject, kind)
  const projected = await projectContextualActor(db, actor, confirmation(actor, facts), '3')
  if (!projected) throw new Error('Expected a projected actor')
  await projected.delegated.ensure.run()
  return projected
}

export async function localMember(
  id: string,
  { role = 'member', affiliation = 'internal', status = 'active' }: Partial<Member> = {},
): Promise<Member> {
  const stored = affiliation === 'external' ? 'viewer' : role === 'admin' ? 'admin' : 'publisher'
  await db
    .prepare(`INSERT INTO members (id, kind, name, email, role, status, created_at, generation, affiliation)
      VALUES (?1, 'human', ?1, NULL, ?2, ?3, 1, 1, ?4)`)
    .bind(id, stored, status, affiliation)
    .run()
  return {
    id,
    kind: 'human',
    name: id,
    email: null,
    role: stored === 'admin' ? 'admin' : 'member',
    affiliation,
    status,
  }
}

export async function localGroup(id: string, members: string[], affiliation = 'internal', status = 'active') {
  await db.batch([
    db
      .prepare(`INSERT INTO groups (id, slug, name, affiliation, created_by, created_at, status)
        VALUES (?1, ?1, ?1, ?2, ?3, 1, ?4)`)
      .bind(id, affiliation, founder, status),
    ...members.map((member) =>
      db
        .prepare(`INSERT INTO group_members (group_id, member_id, added_by, added_at)
          VALUES (?, ?, NULL, 1)`)
        .bind(id, member),
    ),
  ])
}

let documents = 0
export async function artefact({
  at = ++documents,
  owner = founder,
  internal = 'none',
  visibility = 'private',
  slug = `doc-${at}`,
  context = unit,
  installation = instance,
}: {
  owner?: string
  internal?: string
  visibility?: string
  slug?: string
  at?: number
  context?: string | null
  installation?: string
} = {}) {
  const id = crypto.randomUUID()
  await db
    .prepare(`INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at,
      updated_at, owner_id, internal_access, context_ref, context_instance)
      VALUES (?1, ?2, ?2, ?3, 1, ?4, ?5, ?5, ?4, ?6, ?7, ?8)`)
    .bind(id, slug, visibility, owner, at, internal, context, context === null ? null : installation)
    .run()
  return id
}

export function grantLocal(id: string, group: string, access: ArtefactAccess) {
  return db
    .prepare(`INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
      VALUES (?, ?, ?, ?, 1)`)
    .bind(id, group, access, founder)
    .run()
}

export function grantReference(
  id: string,
  reference: string,
  access: ArtefactAccess,
  affiliation: Affiliation = 'internal',
  at = instance,
) {
  const grants = prepareDelegatedGrants([{ reference, affiliation, access }])
  return upsertDelegatedGrants(db, { id, actorId: founder, now: 1 }, at, grants).run()
}

// The one document rank, as every consumer evaluates it, for one actor and artefact.
export async function rank(actor: Actor, id: string) {
  const facts = actorFacts(actor)
  const sql = 'SELECT '.concat(accessRankSql('a', '?1', facts === undefined ? undefined : '?3'))
  return db
    .prepare(sql.concat(' AS rank FROM artefacts a WHERE a.id = ?2'))
    .bind(actor.id, id, ...(facts === undefined ? [] : [facts]))
    .first<number>('rank')
}

export async function seedFounder() {
  await localMember(founder, { role: 'admin' })
}
