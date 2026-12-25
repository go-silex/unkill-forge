import type { Policy } from './inherited-interop'

// A synthetic application of contract version 3, written from the contract alone: it answers for one policy
// and holds no document.
export type Query = {
  contract_version: string
  instance: string
  actor: { kind: string; subject: string; represents?: { subject: string } }
  describe?: (string | { kind: 'human'; subject: string; context: string })[]
  search?: { text: string; limit: number; cursor?: string }
  context?: string
}

export function answer(policy: Policy, path: string, body: Query): { status?: number; body: object } {
  const { describe, search, ...echo } = body
  const viewer = policy.people[(body.actor.represents ?? body.actor).subject]
  if (!viewer) return { status: 403, body: { ...echo, error: { class: 'identity_mismatch' } } }
  if (path === '/forge-authority/v3/actor') {
    const { affiliation, admin, groups, contexts } = viewer
    const administration = { global: admin, scopes: [] }
    return { body: { ...echo, facts: { status: 'active', affiliation, administration, groups, contexts } } }
  }
  if (path === '/forge-authority/v3/groups' && describe) {
    const groups = (describe as string[]).map((ref) => {
      const group = policy.groups[ref]
      return group
        ? { ref, discoverable: true, active: true, eligible: true, kind: 'team', ...group }
        : { ref, discoverable: false, active: false }
    })
    return { body: { ...echo, groups } }
  }
  if (path === '/forge-authority/v3/subjects' && describe) {
    const subjects = (describe as { subject: string; context: string }[]).map((pair) => {
      const found = policy.people[pair.subject]
      const shares = viewer.contexts.some(({ ref }) => ref === pair.context)
      if (!viewer.admin && !(found && shares)) return { ...pair, discoverable: false }
      if (!found) return { ...pair, discoverable: true, known: false, eligible_owner: false }
      const eligible_owner =
        found.affiliation === 'internal' && found.contexts.some(({ ref }) => ref === pair.context)
      return { ...pair, discoverable: true, known: true, eligible_owner, label: found.label }
    })
    return { body: { ...echo, subjects } }
  }
  if (search) return { body: { ...echo, groups: [], subjects: [], next_cursor: null } }
  return { status: 404, body: {} }
}
