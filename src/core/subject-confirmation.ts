import { z } from 'zod'
import {
  type ActorQuery,
  type ContextualFacts,
  type ContextualQuery,
  correlate,
  type Mismatch,
  type ProviderAnswer,
  reference,
  type Unavailable,
  unavailable,
} from './actor-confirmation'

// What the application says about other people in one context, under contract versions 2 and 3
// (docs/proposals/contextual-authority-v2 §5.3): only who may own a document there, for a transfer or a
// recovery. It never grants access, and a label is a name as the application supplies it.
export type SubjectPair = { subject: string; context: string }
const pair = { kind: z.literal('human'), subject: reference, context: reference }
const hiddenSubject = z.strictObject({ ...pair, discoverable: z.literal(false) })
// An unknown person has no name and may own nothing.
const visibleSubject = z
  .strictObject({
    ...pair,
    discoverable: z.literal(true),
    known: z.boolean(),
    eligible_owner: z.boolean(),
    label: z.string().min(1).optional(),
  })
  .refine(({ known, eligible_owner, label }) => known === (label !== undefined) && (known || !eligible_owner))
// The fields of a search answer: one never stands for a description.
const searchOnly = { context: z.undefined().optional(), next_cursor: z.undefined().optional() }
const describedPage = z.object({
  ...searchOnly,
  subjects: z.array(z.discriminatedUnion('discoverable', [hiddenSubject, visibleSubject])),
})
const foundPage = z.object({ subjects: z.array(visibleSubject), next_cursor: reference.nullable() })

type SubjectDescriptor = z.output<typeof hiddenSubject> | z.output<typeof visibleSubject>
export type SubjectDescription =
  { outcome: 'described'; subjects: SubjectDescriptor[] } | Mismatch | Unavailable

export type RecipientPage =
  | { outcome: 'found'; recipients: { subject: string; label: string }[]; next: string | null }
  | Mismatch
  | Unavailable

export const pairKey = ({ subject, context }: SubjectPair) => JSON.stringify([subject, context])

// Whether the visibility of a descriptor is the one this actor's facts call for. An administrator sees
// every person, unknown ones included; anyone else sees the known people of their own contexts.
function consistent(
  descriptor: SubjectDescriptor,
  { administration, contexts }: Pick<ContextualFacts, 'administration' | 'contexts'>,
) {
  if (administration.global) return descriptor.discoverable
  return (
    !descriptor.discoverable || (descriptor.known && contexts.some(({ ref }) => ref === descriptor.context))
  )
}

// One descriptor for each requested pair, in request order. A missing, duplicate, extra or inconsistent
// descriptor makes the whole answer unavailable: it says nothing about anyone's eligibility.
export function describedSubjects(
  query: ActorQuery,
  pairs: readonly SubjectPair[],
  facts: Pick<ContextualFacts, 'administration' | 'contexts'>,
  answer: ProviderAnswer,
): SubjectDescription {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const body = describedPage.safeParse(correlated.body)
  if (!body.success || !body.data.subjects.every((entry) => consistent(entry, facts))) return unavailable
  const byPair = new Map(body.data.subjects.map((entry) => [pairKey(entry), entry]))
  if (byPair.size !== body.data.subjects.length || byPair.size !== pairs.length) return unavailable
  const subjects = pairs.map((entry) => byPair.get(pairKey(entry)))
  return subjects.every((entry) => entry !== undefined) ? { outcome: 'described', subjects } : unavailable
}

// A search lists only known people who may own a document in the context of the query.
export function foundSubjects(query: ContextualQuery, limit: number, answer: ProviderAnswer): RecipientPage {
  const correlated = correlate(query, answer)
  if ('outcome' in correlated) return correlated
  const body = foundPage.safeParse(correlated.body)
  if (!body.success) return unavailable
  const { subjects, next_cursor } = body.data
  const recipients = subjects.flatMap(({ subject, context, eligible_owner, label }) =>
    context === query.context && eligible_owner && label !== undefined ? [{ subject, label }] : [],
  )
  if (
    recipients.length !== subjects.length ||
    recipients.length > limit ||
    new Set(recipients.map(({ subject }) => subject)).size !== recipients.length
  )
    return unavailable
  return { outcome: 'found', recipients, next: next_cursor }
}
