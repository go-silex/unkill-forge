import type { ContextFacts, ContextualVersion } from '../src/core/actor-confirmation'
import { inheriting } from './actor-projection-helpers'
import { attached } from './contextual-documents'
import { contextual, type Facts, instance, type Sent } from './contextual-operation-harness'
import { contextualAuthority, inheritedAuthority, runtime } from './delegated-operation-harness'

// A synthetic application of one contextual version that answers about its people as §5.3 of the contract asks:
// the actor's facts and every description of another person come from the same table.
export type Person = {
  label: string
  contexts?: (string | ContextFacts)[]
  admin?: boolean
  status?: 'active' | 'inactive'
  affiliation?: 'internal' | 'external'
  groups?: string[]
}
type Pair = { kind: 'human'; subject: string; context: string }
type Reply = { status?: number; body: Record<string, unknown> }
export type Directory = {
  // Contract version 3 unless named.
  version?: ContextualVersion
  people: Record<string, Person>
  // Runs while Forge waits for the facts of the actor.
  confirming?: () => Promise<unknown>
  // The groups everyone may discover and any context may target, by reference.
  groups?: Record<string, 'internal' | 'external'>
  // Runs once a query about people has left Forge, before its answer.
  during?: () => Promise<unknown>
  // Replaces the answer about people.
  distort?: (reply: Reply, sent: Sent) => Reply
}

export function contextualDirectory(directory: Directory) {
  const { version = '3' } = directory
  const bare = version === '3' ? inheriting : attached
  const refs = ({ contexts = [] }: Person) =>
    contexts.map((held) => (typeof held === 'string' ? bare(held) : held))
  const described = ({ subject, context }: Pair, viewer: Person) => {
    const pair = { kind: 'human', subject, context }
    const person = directory.people[subject]
    const visible = viewer.admin || (person && refs(viewer).some(({ ref }) => ref === context))
    if (!visible) return { ...pair, discoverable: false }
    if (!person) return { ...pair, discoverable: true, known: false, eligible_owner: false }
    const { status = 'active', affiliation = 'internal', label } = person
    const eligible_owner =
      status === 'active' && affiliation === 'internal' && refs(person).some(({ ref }) => ref === context)
    return { ...pair, discoverable: true, known: true, eligible_owner, label }
  }
  const authority = version === '3' ? inheritedAuthority(instance) : contextualAuthority(instance)
  const { target, sent } = contextual(
    async (call: Sent) => {
      const { path, body } = call
      const { actor } = body
      const viewer = directory.people[actor.kind === 'agent' ? actor.represents.subject : actor.subject]
      if (path.endsWith('/actor')) {
        await directory.confirming?.()
        const { status = 'active', affiliation = 'internal', groups = [], admin = false } = viewer
        const administration = { global: admin, scopes: [] }
        const facts: Facts & { status: string } = {
          status,
          affiliation,
          administration,
          groups,
          contexts: refs(viewer),
        }
        return { body: { ...body, facts } }
      }
      await directory.during?.()
      if (path.endsWith('/groups'))
        return {
          body: {
            ...body,
            groups: (body.describe as string[]).map((ref) => {
              const affiliation = directory.groups?.[ref]
              if (!affiliation) return { ref, discoverable: false, active: true }
              const found = { ref, discoverable: true, active: true, eligible: true, affiliation }
              return { ...found, label: `Label ${ref}`, kind: 'team' }
            }),
          },
        }
      const { describe, search, ...echo } = body as Sent['body'] & {
        describe?: Pair[]
        search?: { text: string; limit: number; cursor?: string }
      }
      let answer: Record<string, unknown>
      if (describe) answer = { ...echo, subjects: describe.map((pair) => described(pair, viewer)) }
      else {
        const context = String(body.context)
        const found = Object.entries(directory.people)
          .filter(([, { label }]) => label.toLowerCase().includes(search?.text.toLowerCase() ?? ''))
          .map(([subject]) => described({ kind: 'human', subject, context }, viewer))
          .filter((entry) => 'eligible_owner' in entry && entry.eligible_owner)
        const from = Number(search?.cursor ?? 0)
        const until = from + (search?.limit ?? 0)
        const next_cursor = found.length > until ? String(until) : null
        answer = { ...echo, subjects: found.slice(from, until), next_cursor }
      }
      return directory.distort ? directory.distort({ body: answer }, call) : { body: answer }
    },
    runtime,
    authority,
  )
  return { target, sent }
}
