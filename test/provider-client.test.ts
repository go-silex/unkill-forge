import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BoundActor } from '../src/core/delegated-identity'
import {
  type ContextualLookup,
  lookupContextualOperation,
  maxDescribedGroups,
  type Provider,
  providerDeadlineMs,
  searchPageSize,
} from '../src/core/provider-client'

const application = 'https://app.example'
const actorFactsPath = '/forge-authority/v3/actor'
const groupsPath = '/forge-authority/v3/groups'
const context = 'ctx-a'
const agent: BoundActor = {
  instance: 'forge-example',
  actor: { kind: 'agent', subject: 'agent-2001', represents: { kind: 'human', subject: 'user-1001' } },
}
const service: BoundActor = { instance: 'forge-example', actor: { kind: 'service', subject: 'service-42' } }
const facts = {
  status: 'active',
  affiliation: 'internal',
  administration: { global: false, scopes: [] },
  groups: ['grp-7c41', 'grp-03d2'],
  contexts: [
    {
      ref: context,
      kind: 'unit',
      create: false,
      inherited_rank: 'none',
      target_internal: false,
      open_identified: false,
      open_anonymous: false,
    },
  ],
}
const visible = (ref: string) => ({
  ref,
  discoverable: true,
  active: true,
  label: `Group ${ref}`,
  kind: 'team',
  affiliation: 'internal',
  eligible: true,
})

type Sent = { url: string; init: RequestInit; body: Record<string, unknown> }
type Reply = (sent: Sent) => Response | Promise<Response>
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
// Echoes the request's identity fields, as the contract requires, beside `extra`.
const echoed = (sent: Sent) => {
  const { contract_version, instance, operation_id, actor, context } = sent.body
  // A group query names its context; the actor lookup has none.
  return { contract_version, instance, operation_id, actor, context }
}
const ok = (extra: (sent: Sent) => object) => (sent: Sent) => json(200, { ...echoed(sent), ...extra(sent) })
const factsReply = ok(() => ({ facts }))

// A synthetic mutually authenticated channel: scripted replies, one per call, and nothing reaches a network.
function channel(...replies: Reply[]) {
  const sent: Sent[] = []
  const provider: Provider = {
    application,
    channel: {
      async fetch(input, init = {}) {
        const call = { url: String(input), init, body: JSON.parse(String(init.body)) }
        sent.push(call)
        const reply = replies[sent.length - 1]
        if (!reply) throw new Error('Unexpected call')
        return reply(call)
      },
    },
  }
  return { provider, sent }
}
type Confirmed = Extract<ContextualLookup, { outcome: 'confirmed' }>
const lookupActor = async (provider: Provider, bound: BoundActor) =>
  (await lookupContextualOperation(provider, bound, '3')).lookup
// The group query of an operation, in its one context.
const groupsOf = (lookup: Confirmed) => lookup.groupsIn(context, () => {})
function confirmed(lookup: ContextualLookup) {
  if (lookup.outcome !== 'confirmed') throw new Error(`Expected confirmation, got ${lookup.outcome}`)
  return lookup
}

afterEach(() => {
  vi.useRealTimers()
})

describe('actor lookup', () => {
  it('posts one identity-only query to the fixed path, once, without redirect or cache', async () => {
    const { provider, sent } = channel(factsReply)
    const lookup = confirmed(await lookupActor(provider, agent))
    expect(lookup.facts).toEqual(facts)
    expect(sent).toHaveLength(1)
    const [{ url, init, body }] = sent
    expect(url).toBe(`${application}${actorFactsPath}`)
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', cache: 'no-store' })
    expect(init.headers).toMatchObject({ 'content-type': 'application/json' })
    // The represented human travels with the agent; no document, action or credential does.
    expect(body).toEqual({ contract_version: '3', ...agent, operation_id: expect.stringMatching(/^op-/) })
  })

  it('confirms a plain service and refuses one given administration', async () => {
    expect((await lookupActor(channel(factsReply).provider, service)).outcome).toBe('confirmed')
    const admin = ok(() => ({ facts: { ...facts, administration: { global: false, scopes: ['grp-7c41'] } } }))
    expect(await lookupActor(channel(admin).provider, service)).toEqual({
      outcome: 'refused',
      reason: 'ceiling_violation',
    })
  })

  it('refuses a correlated identity mismatch definitively but not an uncorrelated 403', async () => {
    const mismatch = (sent: Sent) => json(403, { ...echoed(sent), error: { class: 'identity_mismatch' } })
    expect(await lookupActor(channel(mismatch).provider, agent)).toEqual({
      outcome: 'refused',
      reason: 'identity_mismatch',
    })
    const bare = () => json(403, { error: { class: 'identity_mismatch' } })
    expect(await lookupActor(channel(bare).provider, agent)).toEqual({ outcome: 'unavailable' })
  })

  it.each<[string, Reply]>([
    ['an unavailable provider', (sent) => json(503, { ...echoed(sent), error: { class: 'unavailable' } })],
    ['a body that is not JSON', () => new Response('<html>Bad gateway</html>', { status: 502 })],
    [
      'a redirect',
      () => new Response(null, { status: 302, headers: { location: 'https://other.example/' } }),
    ],
    ['a failed mutual authentication', () => Promise.reject(new TypeError('TLS handshake failed'))],
    ['a refusal of the client certificate', () => json(403, { error: 'client certificate required' })],
    ['another operation', ok(() => ({ operation_id: 'op-other', facts }))],
    ['another instance', ok(() => ({ instance: 'forge-other', facts }))],
    ['another actor', ok(() => ({ actor: { kind: 'human', subject: 'user-1001' }, facts }))],
    [
      'another represented human',
      ok(() => ({ actor: { ...agent.actor, represents: { kind: 'human', subject: 'user-1002' } }, facts })),
    ],
    ['an unknown version', ok(() => ({ contract_version: '4', facts }))],
    [
      'a field given twice',
      (sent) => {
        const text = JSON.stringify({ ...echoed(sent), facts })
        return new Response(text.replace('"status":', '"status":"inactive","status":'), { status: 200 })
      },
    ],
    ['partial facts', ok(() => ({ facts: { ...facts, groups: undefined } }))],
  ])('treats %s as unavailable after one attempt', async (_, reply) => {
    const { provider, sent } = channel(reply)
    const lookup = await lookupActor(provider, agent)
    expect(lookup).toEqual({ outcome: 'unavailable' })
    expect(sent).toHaveLength(1)
  })

  it('gives up at the deadline while the body is still arriving', async () => {
    vi.useFakeTimers()
    let aborted: AbortSignal | null | undefined
    const { provider } = channel((sent) => {
      aborted = sent.init.signal
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"contract_version":"3",'))
        },
      })
      return new Response(body, { status: 200 })
    })
    const pending = lookupActor(provider, agent)
    await vi.advanceTimersByTimeAsync(providerDeadlineMs)
    expect(await pending).toEqual({ outcome: 'unavailable' })
    expect(aborted?.aborted).toBe(true)
  })

  it('discards a late answer and never applies it to the next operation', async () => {
    vi.useFakeTimers()
    let late: Sent | undefined
    const { provider, sent } = channel(
      (call) => {
        late = call
        return new Promise((resolve) => setTimeout(() => resolve(factsReply(call)), providerDeadlineMs + 500))
      },
      // The next operation receives the first operation's answer.
      () => factsReply(late as Sent),
    )
    const first = lookupActor(provider, agent)
    await vi.advanceTimersByTimeAsync(providerDeadlineMs + 500)
    expect(await first).toEqual({ outcome: 'unavailable' })
    expect(await lookupActor(provider, agent)).toEqual({ outcome: 'unavailable' })
    expect(sent[1].body.operation_id).not.toBe(sent[0].body.operation_id)
  })

  it('offers no group query unless the actor is confirmed', async () => {
    const inactive = ok(() => ({ facts: { ...facts, status: 'inactive' } }))
    const lookup = await lookupActor(channel(inactive).provider, agent)
    expect(lookup).toEqual({ outcome: 'refused', reason: 'inactive' })
    expect('groupsIn' in lookup).toBe(false)
  })
})

describe('group description', () => {
  async function describe_(refs: string[], reply: Reply) {
    const { provider, sent } = channel(factsReply, reply)
    const lookup = confirmed(await lookupActor(provider, agent))
    return { result: await groupsOf(lookup).describe(refs), sent }
  }
  const hidden = (ref: string, active: boolean) => ({ ref, discoverable: false, active })
  const describing = (groups: (refs: string[]) => object[]) =>
    ok((sent) => ({ groups: groups(sent.body.describe as string[]) }))

  it('describes each distinct reference once under the same operation and identity', async () => {
    const existing = Array.from({ length: 50 }, (_, index) => `grp-existing-${index}`)
    const requested = Array.from({ length: 50 }, (_, index) => `grp-requested-${index}`)
    const refs = [...existing, ...requested, ...existing.slice(0, 5)]
    const { result, sent } = await describe_(
      refs,
      describing((asked) =>
        asked.toReversed().map((ref) => (ref.endsWith('-0') ? hidden(ref, true) : visible(ref))),
      ),
    )
    expect(sent).toHaveLength(2)
    const [factsCall, groupsCall] = sent
    expect(groupsCall.url).toBe(`${application}${groupsPath}`)
    expect(groupsCall.body).toEqual({ ...factsCall.body, context, describe: [...existing, ...requested] })
    if (result.outcome !== 'described') throw new Error('Expected a description')
    expect(result.groups.map((group) => group.ref)).toEqual([...existing, ...requested])
    expect(result.groups[0]).toEqual(hidden('grp-existing-0', true))
    expect(result.groups[1]).toEqual(visible('grp-existing-1'))
  })

  it('keeps a hidden active group apart from a hidden inactive or unknown one', async () => {
    const { result } = await describe_(
      ['grp-archived', 'grp-private', 'grp-deleted'],
      describing(() => [
        hidden('grp-archived', false),
        hidden('grp-private', true),
        hidden('grp-deleted', false),
      ]),
    )
    expect(result).toEqual({
      outcome: 'described',
      groups: [hidden('grp-archived', false), hidden('grp-private', true), hidden('grp-deleted', false)],
    })
  })

  it.each<[string, (refs: string[]) => object[]]>([
    ['a missing description', (refs) => refs.slice(1).map(visible)],
    ['a duplicate description', (refs) => [...refs.map(visible), visible(refs[0])]],
    ['an extra description', (refs) => [...refs.map(visible), visible('grp-extra')]],
    ['a hidden group with a label', (refs) => refs.map((ref) => ({ ...hidden(ref, true), label: 'Secret' }))],
    [
      'a visible group without affiliation',
      (refs) => refs.map((ref) => ({ ...visible(ref), affiliation: undefined })),
    ],
  ])('treats %s as unavailable for every reference', async (_, groups) => {
    const { result, sent } = await describe_(['grp-7c41', 'grp-55b0'], describing(groups))
    expect(result).toEqual({ outcome: 'unavailable' })
    expect(sent).toHaveLength(2)
  })

  it('refuses a correlated identity mismatch on the group query', async () => {
    const mismatch = (sent: Sent) => json(403, { ...echoed(sent), error: { class: 'identity_mismatch' } })
    expect((await describe_(['grp-7c41'], mismatch)).result).toEqual({
      outcome: 'refused',
      reason: 'identity_mismatch',
    })
  })

  it('makes one group query per operation and bounds the references', async () => {
    const { provider, sent } = channel(
      factsReply,
      describing((refs) => refs.map(visible)),
    )
    const lookup = confirmed(await lookupActor(provider, agent))
    const tooMany = Array.from({ length: maxDescribedGroups + 1 }, (_, index) => `grp-${index}`)
    await expect(groupsOf(lookup).describe(tooMany)).rejects.toThrow(RangeError)
    await expect(groupsOf(lookup).describe([])).rejects.toThrow(RangeError)
    expect((await groupsOf(lookup).describe(['grp-7c41'])).outcome).toBe('described')
    // No second query follows, of groups or of people, whatever the context.
    for (const again of [
      () => groupsOf(lookup).describe(['grp-7c41']),
      () => lookup.groupsIn('ctx-b', () => {}).search('design'),
      () => lookup.subjects(() => {}).search(context, 'design'),
    ])
      await expect(again()).rejects.toThrow('at most one')
    expect(sent).toHaveLength(2)
  })
})

describe('group search', () => {
  it('pages discoverable groups, each page under a new operation', async () => {
    const page = (groups: object[], next_cursor: string | null) => ok(() => ({ groups, next_cursor }))
    const { provider, sent } = channel(
      factsReply,
      page(
        [visible('grp-7c41'), { ...visible('grp-19ae'), active: false, eligible: false }],
        'cursor-opaque-1',
      ),
      factsReply,
      page([visible('grp-03d2')], null),
    )
    const first = await groupsOf(confirmed(await lookupActor(provider, agent))).search('design')
    if (first.outcome !== 'found') throw new Error('Expected a page')
    expect(first.groups.map((group) => [group.ref, group.active])).toEqual([
      ['grp-7c41', true],
      ['grp-19ae', false],
    ])
    expect(first.next).toBe('cursor-opaque-1')
    const cursor = first.next ?? undefined
    const second = await groupsOf(confirmed(await lookupActor(provider, agent))).search('design', cursor)
    expect(second).toMatchObject({ outcome: 'found', next: null })
    expect(sent[1].body.search).toEqual({ text: 'design', limit: searchPageSize })
    expect(sent[3].body.search).toEqual({ text: 'design', limit: searchPageSize, cursor: 'cursor-opaque-1' })
    expect(sent[3].body.operation_id).toBe(sent[2].body.operation_id)
    expect(sent[2].body.operation_id).not.toBe(sent[0].body.operation_id)
  })

  it.each<[string, object[]]>([
    ['a hidden group', [visible('grp-7c41'), { ref: 'grp-55b0', discoverable: false, active: true }]],
    ['a duplicate group', [visible('grp-7c41'), visible('grp-7c41')]],
    [
      'more groups than the page holds',
      Array.from({ length: searchPageSize + 1 }, (_, i) => visible(`grp-${i}`)),
    ],
  ])('treats a page with %s as unavailable', async (_, groups) => {
    const { provider } = channel(
      factsReply,
      ok(() => ({ groups, next_cursor: null })),
    )
    const lookup = confirmed(await lookupActor(provider, agent))
    expect(await groupsOf(lookup).search('design')).toEqual({ outcome: 'unavailable' })
  })
})

// The body completes at `elapsed` ms of the call while the deadline timer is still queued: the
// fake clock moves, but no timer runs.
describe('deadline at body completion', () => {
  const completedAfter = (elapsed: number, reply: Reply) => (sent: Sent) => {
    vi.setSystemTime(Date.now() + elapsed)
    return reply(sent)
  }
  const at = (elapsed: number) => (elapsed > providerDeadlineMs ? 'unavailable' : 'confirmed')

  it.each([1999, 2000, 2001, 2500])(
    'decides a facts answer completed at %i ms by its elapsed time',
    async (elapsed) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const { provider, sent } = channel(completedAfter(elapsed, factsReply))
      expect((await lookupActor(provider, agent)).outcome).toBe(at(elapsed))
      expect(sent).toHaveLength(1)
    },
  )

  it.each([1999, 2000, 2001, 2500])(
    'decides a group answer completed at %i ms by its elapsed time',
    async (elapsed) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const describing = ok((call) => ({ groups: (call.body.describe as string[]).map(visible) }))
      const { provider, sent } = channel(factsReply, completedAfter(elapsed, describing))
      const lookup = confirmed(await lookupActor(provider, agent))
      const result = await groupsOf(lookup).describe(['grp-7c41'])
      expect(result.outcome).toBe(elapsed > providerDeadlineMs ? 'unavailable' : 'described')
      expect(sent).toHaveLength(2)
    },
  )

  it('never turns a late refusal into a definitive mismatch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const mismatch = (sent: Sent) => json(403, { ...echoed(sent), error: { class: 'identity_mismatch' } })
    const late = completedAfter(providerDeadlineMs + 1, mismatch)
    expect(await lookupActor(channel(late).provider, agent)).toEqual({ outcome: 'unavailable' })
    const { provider } = channel(factsReply, late)
    const lookup = confirmed(await lookupActor(provider, agent))
    expect(await groupsOf(lookup).search('design')).toEqual({ outcome: 'unavailable' })
    const onTime = completedAfter(providerDeadlineMs, mismatch)
    expect(await lookupActor(channel(onTime).provider, agent)).toEqual({
      outcome: 'refused',
      reason: 'identity_mismatch',
    })
  })
})
