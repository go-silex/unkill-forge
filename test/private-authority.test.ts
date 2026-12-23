import { env as bindings } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vitest'
import type { Env } from '../src/config'
import { lookupContextualOperation } from '../src/core/provider-client'
import { state } from './conformance-fixture'
import { environment } from './delegated-operation-harness'
import { navigation, runtime as start } from './http'
import { inheritedConformance, type Policy, privateInstallation } from './inherited-interop'
import { mockProvider } from './oidc'
import type { Bench, Fault } from './private-authority'

// The private channel of contract version 3, SB-01, SB-03 and SB-04, over real Service bindings to a second
// Worker (`private-authority.ts`). SB-02 and SB-05 are in `scripts/deploy.test.ts` and
// `authority-settings.test.ts`. No binding here leaves the process.
const service = 'example-authority'
const {
  PRIVATE_BENCH: bench,
  PRIVATE_AUTHORITY: channel,
  ...others
} = bindings as unknown as Record<string, Fetcher> & { PRIVATE_BENCH: Service<typeof Bench> }

inheritedConformance('a private entrypoint of another Worker', () => ({
  service,
  channel: { fetch: (input, init) => channel.fetch(input as string, init as RequestInit) },
  commit: (policy) => bench.commit(policy),
}))

const policy: Policy = {
  people: {
    'user-ada': { label: 'Ada', affiliation: 'internal', admin: false, groups: [], contexts: [] },
  },
  groups: {},
}

// One protected page through the Worker, whose environment holds the binding itself.
async function open(change: object = {}, binding: Fetcher = channel, fault?: Fault) {
  const env = (AUTHORITY: object, AUTHORITY_CHANNEL: Fetcher): Env => ({
    ...environment,
    AUTHORITY: JSON.stringify(AUTHORITY),
    AUTHORITY_CHANNEL,
  })
  await bench.commit(policy)
  const working = start(env(privateInstallation(service), channel))
  const cookie = (await mockProvider().signedIn(working, 'user-ada')).cookieHeader()
  await bench.commit(policy, fault)
  const outside = vi.spyOn(globalThis, 'fetch')
  const before = await state()
  const send = start(env({ ...privateInstallation(service), ...change }, binding))
  const { status } = await send('/artefacts', { headers: { ...navigation, cookie } })
  expect(await state()).toEqual(before)
  expect(outside).not.toHaveBeenCalled()
  return { status, ...(await bench.observed()) }
}

describe('the private channel', () => {
  it('SB-01: reaches the named entrypoint for all three operations', async () => {
    expect(await open()).toEqual({ status: 200, received: 1, lookups: ['/forge-authority/v3/actor'] })
    await bench.commit(policy)
    const { instance, application } = privateInstallation(service)
    const confirmed = async () => {
      const bound = { instance, actor: { kind: 'human' as const, subject: 'user-ada' } }
      const { lookup } = await lookupContextualOperation({ application, channel }, bound, '3')
      if (lookup.outcome !== 'confirmed') throw new Error(`Expected confirmation, got ${lookup.outcome}`)
      return lookup
    }
    const context = 'ctx-unit-c'
    const groups = (await confirmed()).groupsIn(context, () => {})
    expect((await groups.describe(['grp-guild'])).outcome).toBe('described')
    const subjects = (await confirmed()).subjects(() => {})
    expect((await subjects.describe([{ subject: 'user-ada', context }])).outcome).toBe('described')
    expect((await bench.observed()).lookups).toEqual(
      ['actor', 'groups', 'actor', 'subjects'].map((name) => `/forge-authority/v3/${name}`),
    )
  })

  it.each([
    ['without props', 'PRIVATE_NO_PROPS', 1],
    ['with an extra prop', 'PRIVATE_EXTRA_PROP', 1],
    ['with the props of another instance', 'PRIVATE_OTHER_INSTANCE', 1],
    ['with an unrecognised prop', 'PRIVATE_OTHER_PROP', 1],
    ['to the public entrypoint', 'PUBLIC_AUTHORITY', 0],
  ])('SB-03: a binding %s gives no facts', async (_, name, received) => {
    expect(await open({}, others[name])).toEqual({ status: 503, received, lookups: [] })
  })

  it('SB-03: another instance in the body gives no facts', async () => {
    expect(await open({ instance: 'another-forge' })).toEqual({ status: 503, received: 1, lookups: [] })
  })

  it('SB-03: only the logical origin is answered, and public ingress never enters', async () => {
    await bench.commit(policy)
    const ask = async (target: Fetcher, origin: string) => {
      const response = await target.fetch(`${origin}/forge-authority/v3/actor`, {
        method: 'POST',
        headers: { 'x-instance': 'forge-inherited-example' },
        body: JSON.stringify({
          contract_version: '3',
          instance: 'forge-inherited-example',
          operation_id: 'op-synthetic',
          actor: { kind: 'human', subject: 'user-ada' },
        }),
      })
      return [response.status, (await response.text()).includes('facts')]
    }
    expect(await ask(channel, 'https://other.invalid')).toEqual([403, false])
    expect(await ask(channel, 'https://example-authority.invalid:8443')).toEqual([403, false])
    expect(await bench.observed()).toEqual({ received: 2, lookups: [] })
    expect(await ask(others.PUBLIC_AUTHORITY, 'https://example-authority.invalid')).toEqual([404, false])
    expect(await bench.observed()).toEqual({ received: 2, lookups: [] })
    expect(await ask(channel, 'https://example-authority.invalid')).toEqual([200, true])
  })

  it.each<Fault>(['late', 'late body', 'redirect', 'throw', 'not JSON', 'server error'])(
    'SB-04: %s is one attempt without facts, second request or other channel',
    async (fault) => {
      expect(await open({}, channel, fault)).toEqual({
        status: 503,
        received: 1,
        lookups: ['/forge-authority/v3/actor'],
      })
    },
  )
})
