import type { ContextFacts } from './actor-confirmation'
import { type Actor, type ContextualProjection, contextFacts, inheritsRank } from './actor-projection'
import { rankSql } from './artefact-access'
import { ContextRefusal } from './creation-context'
import { type Descriptor, mayReceive } from './delegated-audience-plan'
import type { Opening } from './external-sharing'

// The powers that open a route under a contextual version (docs/proposals/contextual-authority-v2 §6.3), read
// in the one context of the document. None stands in for another, and neither does a power held in another
// context, ownership or administration. A new internal group needs none, only its eligibility
// (`mayReceive`). `external-sharing.ts` applies this to existing documents, `contextual-creation.ts` to
// new ones.
const powers = {
  internal: 'target_internal',
  identified: 'open_identified',
  anonymous: 'open_anonymous',
} as const
type Route = keyof typeof powers

export function requirePower(facts: ContextFacts | null, route: Route) {
  if (!facts?.[powers[route]]) throw new ContextRefusal('power_missing')
}

// Under contract version 3 no document carries a collective level, so a request that names one is refused
// whatever it asks for, `none` included, once the actor's rank is known and before any opening is checked.
export function refuseInternalLevel(actor: Actor, asked: { internalAccess?: unknown } | undefined) {
  if (inheritsRank(actor) && asked?.internalAccess !== undefined)
    throw new ContextRefusal('inherited_access_fixed')
}

// What the actor may open in `context`, for an interface to explain. It authorizes nothing: a write decides
// again, and only for a Manager of the document.
export type Openings = Record<Route, boolean>
export function openings(actor: ContextualProjection, context: string | null): Openings {
  const facts = context === null || actor.delegated.service ? null : contextFacts(actor, context)
  const held = (route: Route) => facts?.[powers[route]] ?? false
  return { internal: held('internal'), identified: held('identified'), anonymous: held('anonymous') }
}

// Of the groups about to become recipients, each one shown as external needs the power. A hidden one tells
// nothing here: it is only ever refused as not eligible.
const needsIdentified = (group: Descriptor) => group.discoverable && group.affiliation === 'external'
export function requireIdentifiedPower(facts: ContextFacts | null, added: Iterable<Descriptor>) {
  for (const group of added) if (needsIdentified(group)) requirePower(facts, 'identified')
}

// Why the actor cannot add this group to a document of `context`, in the order a write refuses it, or null.
export type RecipientRefusal = 'ceiling_route' | 'power_missing' | 'target_not_eligible'
export function recipientRefusal(
  actor: ContextualProjection,
  context: string | null,
  group: Descriptor,
): RecipientRefusal | null {
  if (actor.delegated.service) return 'ceiling_route'
  if (needsIdentified(group) && !openings(actor, context).identified) return 'power_missing'
  return mayReceive(group) ? null : 'target_not_eligible'
}

// The conditions under which `opening` opens each kind of route on the live document `a`; `group` is any
// grant, whatever its affiliation.
function openedRoutes(
  opening: Opening,
  inherited: boolean,
  instance: string,
  bind: (value: unknown) => string,
) {
  const opened: Record<Route | 'group', string[]> = { internal: [], identified: [], anonymous: [], group: [] }
  if (opening.internalAccess != null)
    opened.internal.push(`${rankSql(bind(opening.internalAccess))} > ${rankSql('a.internal_access')}`)
  if (opening.visibility === 'public') opened.anonymous.push(`a.visibility <> 'public'`)
  if (opening.link) opened.anonymous.push('1')
  if (opening.delegatedGroups) {
    const added = `EXISTS (SELECT 1 FROM json_each(${bind(opening.delegatedGroups.writes)}) w WHERE NOT EXISTS (
      SELECT 1 FROM artefact_grants held WHERE held.artefact_id = a.id AND held.group_id IS NULL
        AND held.delegated_instance = ${instance}
        AND held.delegated_group = json_extract(w.value, '$.reference'))`
    opened.group.push(`${added})`)
    opened.identified.push(`${added} AND json_extract(w.value, '$.affiliation') = 'external')`)
  }
  if (opening.restore) {
    const held = `EXISTS (SELECT 1 FROM artefact_grants held WHERE held.artefact_id = a.id
      AND held.group_id IS NULL AND held.delegated_instance = ${instance}`
    // With inherited ranks a live document is always open to its context.
    opened.internal.push(inherited ? '1' : `a.internal_access <> 'none'`)
    opened.anonymous.push(
      `a.visibility = 'public'`,
      'EXISTS (SELECT 1 FROM share_links WHERE artefact_id = a.id AND revoked_at IS NULL)',
    )
    opened.group.push(`${held})`)
    // Any external grant that is not known to be inactive counts, so one described by nobody does.
    if (opening.inactive !== 'all')
      opened.identified.push(`${held} AND held.delegated_affiliation = 'external' AND held.delegated_group
      NOT IN (SELECT value FROM json_each(${bind(JSON.stringify(opening.inactive ?? []))})))`)
  }
  return opened
}

// Why `opening` is refused on the live document `a`, as one SQL expression, or NULL when it is not; null
// when nothing requested can open a route.
export function contextualRefusalSql(
  actor: ContextualProjection,
  opening: Opening,
  bind: (value: unknown) => string,
): string | null {
  const { delegated } = actor
  const instance = bind(delegated.instance)
  const opened = openedRoutes(opening, inheritsRank(actor), instance, bind)
  const every = Object.values(opened).flat()
  if (!every.length) return null
  const contexts = bind(JSON.stringify(delegated.contexts))
  const missing = (Object.keys(powers) as Route[]).flatMap((route) =>
    opened[route].map(
      (condition) => `((${condition}) AND NOT EXISTS (SELECT 1 FROM json_each(${contexts}) held_context
        WHERE json_extract(held_context.value, '$.ref') = a.context_ref
          AND json_extract(held_context.value, '$.${powers[route]}')))`,
    ),
  )
  return `CASE WHEN (${every.map((condition) => `(${condition})`).join(' OR ')}) IS NOT TRUE THEN NULL
    WHEN ${delegated.service ? '1' : '0'} THEN 'ceiling_route'
    WHEN a.context_ref IS NULL OR a.context_instance IS NOT ${instance} THEN 'unbound_context'
    ${missing.length ? `WHEN ${missing.join(' OR ')} THEN 'power_missing'` : ''} END`
}
