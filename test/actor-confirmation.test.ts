import { describe, expect, it } from 'vitest'
import { actorQuery, confirmContextualActor, type ProviderAnswer } from '../src/core/actor-confirmation'
import type { BoundActor } from '../src/core/delegated-identity'
import { inheriting, unit } from './actor-projection-helpers'

const agent: BoundActor = {
  instance: 'forge-example',
  actor: { kind: 'agent', subject: 'agent-2001', represents: { kind: 'human', subject: 'user-1001' } },
}
const service: BoundActor = { instance: 'forge-example', actor: { kind: 'service', subject: 'service-42' } }
const facts = {
  status: 'active',
  affiliation: 'internal',
  administration: { global: false, scopes: ['grp-7c41'] },
  groups: ['grp-7c41', 'grp-19ae'],
  contexts: [inheriting(unit)],
}

describe('actor confirmation (ADR-0002 §2, §4)', () => {
  const query = actorQuery(agent, '3')
  const answer = (status: number, body: object): ProviderAnswer => ({ status, body: { ...query, ...body } })

  it('names one unguessable operation for the bound identity', () => {
    expect(query).toEqual({
      contract_version: '3',
      ...agent,
      operation_id: expect.stringMatching(/^op-[\w-]{43}$/),
    })
    expect(actorQuery(agent, '3').operation_id).not.toBe(query.operation_id)
  })

  it('confirms the represented human’s active facts for an agent, administration included', () => {
    const admin = { ...facts, administration: { global: true, scopes: [] } }
    expect(confirmContextualActor(query, answer(200, { facts: admin }))).toEqual({
      outcome: 'confirmed',
      facts: admin,
    })
  })

  it.each([
    [
      'an unknown or mismatched identity',
      answer(403, { error: { class: 'identity_mismatch' } }),
      'identity_mismatch',
    ],
    ['an inactive represented person', answer(200, { facts: { ...facts, status: 'inactive' } }), 'inactive'],
  ])('refuses %s definitively', (_, providerAnswer, reason) => {
    expect(confirmContextualActor(query, providerAnswer)).toEqual({ outcome: 'refused', reason })
  })

  it.each([
    ['global', { global: true, scopes: [] }],
    ['scoped', { global: false, scopes: ['grp-7c41'] }],
  ])('refuses a service given %s administration', (_, administration) => {
    const serviceQuery = actorQuery(service, '3')
    const body = { ...serviceQuery, facts: { ...facts, administration } }
    expect(confirmContextualActor(serviceQuery, { status: 200, body })).toEqual({
      outcome: 'refused',
      reason: 'ceiling_violation',
    })
    const plain = { ...serviceQuery, facts: { ...facts, administration: { global: false, scopes: [] } } }
    expect(confirmContextualActor(serviceQuery, { status: 200, body: plain })).toMatchObject({
      outcome: 'confirmed',
    })
  })

  it.each([
    ['a transport failure or late answer', { failure: true } as const],
    ['an unavailable provider', answer(503, { error: { class: 'unavailable' } })],
    ['another status', answer(500, { facts })],
    ['a refusal of another class', answer(403, { error: { class: 'forbidden' } })],
    [
      'a refusal that does not echo the request',
      { status: 403, body: { error: { class: 'identity_mismatch' } } },
    ],
    ['an unsupported contract version', answer(200, { contract_version: '4', facts })],
    ['another operation', answer(200, { operation_id: 'op-other', facts })],
    ['another instance', answer(200, { instance: 'forge-other', facts })],
    [
      'another represented person',
      answer(200, { actor: { ...agent.actor, represents: { kind: 'human', subject: 'user-1002' } }, facts }),
    ],
    ['another kind', answer(200, { actor: { kind: 'human', subject: 'agent-2001' }, facts })],
    ['malformed facts', answer(200, { facts: { ...facts, status: 'pending' } })],
    ['missing facts', answer(200, {})],
    ['an error beside facts', answer(200, { facts, error: { class: 'identity_mismatch' } })],
    ['a mismatch beside facts', answer(403, { facts, error: { class: 'identity_mismatch' } })],
  ])('treats %s as temporary, never as a binding', (_, providerAnswer) => {
    expect(confirmContextualActor(query, providerAnswer)).toEqual({ outcome: 'unavailable' })
  })
})
