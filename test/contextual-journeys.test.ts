import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../src/config'
import { attributionReference } from '../src/core/attribution'
import { db } from './actor-projection-helpers'
import { consent, createToken, state } from './conformance-fixture'
import { contextualDirectory, type Directory, type Person } from './contextual-directory'
import { attached } from './contextual-documents'
import { instance } from './contextual-operation-harness'
import { documents } from './contextual-replay'
import { audits, mcp, toolResult } from './delegated-operation-harness'
import { type Browser, navigation, setupStorage, runtime as worker } from './http'
import { mockProvider, setupOidc } from './oidc'

// Whole journeys of contract version 2 on one synthetic authority: each person holds a browser session, a
// consented connection and an API token at once, and every step is observed on all three and in the
// stored documents. Every request enters through the Worker.
setupStorage()
setupOidc()
afterEach(() => vi.restoreAllMocks())

const a = 'ctx-unit-a'
const b = 'ctx-unit-b'
const files = [{ path: 'index.html', content: '<p>Synthetic</p>' }]
const creates = { create: true, receive_internal: true, target_internal: true }
const opens = { ...creates, open_identified: true }

async function installation(people: Record<string, Person>, groups: Directory['groups'] = {}) {
  const directory: Directory = { people, groups }
  const { target, sent } = contextualDirectory(directory)
  const send = worker(target.env as Env)
  const clients = async (subject: string) => {
    const browser = await mockProvider().signedIn(send, subject)
    const connection = (await consent(browser, undefined, send)).access_token
    // An external person holds no API token: their second agent is another connection.
    const external = people[subject].affiliation === 'external'
    const token = external
      ? (await consent(browser, undefined, send)).access_token
      : await createToken(browser, target)
    const tool = (bearer: string) => async (name: string, args: object) =>
      toolResult(await mcp(bearer, name, args, 'tools/call', target))
    return { browser, token: tool(token), connection: tool(connection) }
  }
  return { directory, people, sent, clients }
}
type Clients = Awaited<ReturnType<Awaited<ReturnType<typeof installation>>['clients']>>

// The access each client is given to a document: a page says it with its controls, a tool with a rank.
async function access({ browser, token, connection }: Clients, slug: string) {
  const page = await browser.request(`/artefacts/${slug}`, { headers: navigation })
  const ranks = await Promise.all(
    [token, connection].map(async (tool) => (await tool('get_artefact', { slug })).value),
  )
  return [page.status, ...ranks.map(({ access, error }) => access ?? error)]
}
const none = [404, 'not_found', 'not_found']
const every = (rank: string) => [200, rank, rank]
async function share({ token }: Pick<Clients, 'token'>, slug: string, reference: string) {
  const args = { slug, groups: [{ reference, access: 'reader' }] }
  const { value } = await token('set_audience', args)
  if (value.reason !== 'audience_changed') return value
  return (await token('set_audience', { ...args, presentation: value.audience.presentation })).value
}
const shown = async (slug: string) => (await documents()).find(({ id }) => id === slug)
const lastAudit = async () => {
  const { outcome, context, directory } = (await audits()).at(-1)?.detail ?? {}
  return [outcome, context, directory]
}
async function transfer(browser: Browser, slug: string, recipient: string, from: string) {
  const { memberId } = await attributionReference(db, instance, { kind: 'human', subject: from })
  const id = await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first('id')
  const response = await browser.post(`/artefacts/${slug}/owner`, {
    action: 'transfer',
    recipient: JSON.stringify(recipient),
    artefactId: `${id}`,
    expectedOwnerId: memberId,
  })
  expect(response.status).toBe(303)
}

describe('creation', { timeout: 20_000 }, () => {
  it('takes the only unit, asks between two, and opens to that unit at most', async () => {
    const people = {
      'user-ada': { label: 'Ada', contexts: [attached(a, creates)] },
      'user-eli': { label: 'Eli', contexts: [attached(a, { receive_internal: true })] },
      'user-ben': { label: 'Ben', contexts: [attached(a), attached(b, { receive_internal: true })] },
    } as Record<string, Person>
    const forge = await installation(people)
    const ada = await forge.clients('user-ada')
    const eli = await forge.clients('user-eli')
    const ben = await forge.clients('user-ben')
    const closed = { visibility: 'private', internal_access: 'none', grants: [], share_links: [] }

    // One unit: every client creates there, open to those who receive its internal documents.
    const preparing = await ada.browser.request('/create', { headers: navigation })
    expect(await preparing.text()).toContain(a)
    for (const client of ['token', 'connection'] as const) {
      const slug = `only-${client}`
      expect((await ada[client]('publish', { slug, files })).value).toMatchObject({ context: a })
      expect(await lastAudit()).toEqual(['allowed', a, null])
      expect(await shown(slug)).toMatchObject({
        ...closed,
        context: a,
        owner: 'user-ada',
        internal_access: 'editor',
      })
      expect(await access(ada, slug)).toEqual(every('manager'))
      expect(await access(eli, slug)).toEqual(every('editor'))
      expect(await access(ben, slug)).toEqual(none)
    }

    // Two units: no client chooses for the person, and both choices are kept apart.
    people['user-ada'].contexts = [attached(a, creates), attached(b, { create: true })]
    const before = await state()
    for (const client of ['token', 'connection'] as const) {
      const { value } = await ada[client]('publish', { slug: 'two', files })
      expect(value).toMatchObject({ reason: 'context_required' })
      expect(value.contexts.map(({ ref }: { ref: string }) => ref)).toEqual([a, b])
    }
    expect(await state()).toEqual(before)
    const choosing = await (await ada.browser.request('/create', { headers: navigation })).text()
    for (const ref of [a, b]) expect(choosing).toContain(ref)
    await ada.connection('publish', { slug: 'two', files, context: b })
    // The unit that opens nothing internally starts closed.
    expect(await shown('two')).toMatchObject({ context: b, ...closed })
    expect(await access(ben, 'two')).toEqual(none)

    // A person who may create nowhere is offered nothing, whatever they are attached to.
    expect((await eli.token('publish', { slug: 'three', files })).value.reason).toBe('no_creation_context')
    expect((await eli.connection('publish', { slug: 'three', files, context: a })).value.reason).toBe(
      'context_not_allowed',
    )
    expect(await shown('three')).toBeUndefined()
    for (const [person, publishes] of [
      [ada, true],
      [eli, false],
    ] as const) {
      const response = await person.browser.request('/connect', { headers: navigation })
      const html = await response.text()
      expect(html.includes('href="/connect#first-publish"')).toBe(publishes)
      expect(html.includes('id="first-publish"')).toBe(publishes)
    }
  })

  it('separates losing the creation from losing the attachment', async () => {
    const people = {
      'user-ada': { label: 'Ada', contexts: [attached(a, creates)] },
      'user-root': { label: 'Root', admin: true },
      'user-ben': { label: 'Ben', contexts: [a] },
      'user-cam': { label: 'Cam', contexts: [a] },
    } as Record<string, Person>
    const forge = await installation(people)
    const ada = await forge.clients('user-ada')
    const root = await forge.clients('user-root')
    const ben = await forge.clients('user-ben')
    await ada.token('publish', { slug: 'guide', files, audience: { internalAccess: 'none' } })

    people['user-ada'].contexts = [attached(a)]
    expect(await access(ada, 'guide')).toEqual(every('manager'))
    const revise = (tool: Clients['token'], expectedRevision: number) =>
      tool('publish', { slug: 'guide', files, mode: 'replace', expectedRevision })
    expect((await revise(ada.connection, 1)).isError).toBe(false)
    expect((await ada.token('publish', { slug: 'other', files })).value.reason).toBe('no_creation_context')

    // Detached, the same credentials reach nothing, and the stored ownership is untouched.
    people['user-ada'].contexts = []
    const before = await state()
    expect(await access(ada, 'guide')).toEqual(none)
    for (const tool of [ada.token, ada.connection]) expect((await revise(tool, 2)).isError).toBe(true)
    expect(await state()).toEqual(before)
    const recovery = await root.browser.request('/admin/owners', { headers: navigation })
    expect(await recovery.text()).toContain('Needs a new owner')

    // Two administrators' transfers from the same page: the first one wins, the second is told so.
    await transfer(root.browser, 'guide', 'user-ben', 'user-ada')
    expect(await lastAudit()).toEqual(['allowed', a, 'subjects.describe'])
    await transfer(root.browser, 'guide', 'user-cam', 'user-ada')
    expect((await lastAudit())[0]).toBe('denied')
    expect(await shown('guide')).toMatchObject({ owner: 'user-ben', context: a })
    expect(await access(ben, 'guide')).toEqual(every('manager'))

    // Attached again, the former owner is not given back what was transferred.
    people['user-ada'].contexts = [attached(a, creates)]
    expect(await access(ada, 'guide')).toEqual(none)
  })
})

describe('sharing', { timeout: 20_000 }, () => {
  it('adds up no power across contexts, and lets one recipient hold documents of both', async () => {
    const people = {
      'user-ada': { label: 'Ada', contexts: [attached(a, opens), attached(b, creates)] },
      'user-pat': { label: 'Pat', affiliation: 'external', groups: ['grp-partners'] },
      'user-ben': { label: 'Ben', contexts: [attached(b, opens)] },
    } as Record<string, Person>
    const forge = await installation(people, { 'grp-partners': 'external' })
    const ada = await forge.clients('user-ada')
    const pat = await forge.clients('user-pat')
    const ben = await forge.clients('user-ben')
    await ada.token('publish', { slug: 'in-a', files, context: a })
    await ada.token('publish', { slug: 'in-b', files, context: b })
    await ben.token('publish', { slug: 'ben-b', files })

    await share(ada, 'in-a', 'grp-partners')
    const before = await state()
    expect(await share(ada, 'in-b', 'grp-partners')).toMatchObject({ reason: 'power_missing' })
    expect(await lastAudit()).toEqual(['denied', b, 'groups.describe'])
    // An opening to the public is another power, that neither context gives.
    const publicly = { slug: 'in-a', visibility: 'public' }
    expect((await ada.connection('set_audience', publicly)).value.reason).toBe('power_missing')
    expect(await state()).toEqual(before)

    await share(ben, 'ben-b', 'grp-partners')
    expect(await access(pat, 'in-a')).toEqual(every('reader'))
    expect(await access(pat, 'ben-b')).toEqual(every('reader'))
    expect(await access(pat, 'in-b')).toEqual(none)

    // Membership is the application's: leaving and joining change every client at once, and no grant.
    const granted = await documents()
    people['user-pat'].groups = []
    for (const slug of ['in-a', 'ben-b']) expect(await access(pat, slug)).toEqual(none)
    people['user-pat'].groups = ['grp-partners']
    for (const slug of ['in-a', 'ben-b']) expect(await access(pat, slug)).toEqual(every('reader'))
    expect(await documents()).toEqual(granted)
  })

  it('keeps an explicit grant through a reassignment, which gives and takes only what its context does', async () => {
    const people = {
      'user-ada': { label: 'Ada', contexts: [attached(a, creates)] },
      'user-eli': {
        label: 'Eli',
        contexts: [attached(a, { receive_internal: true })],
        groups: ['grp-team'],
      },
    } as Record<string, Person>
    const forge = await installation(people, { 'grp-team': 'internal' })
    const ada = await forge.clients('user-ada')
    const eli = await forge.clients('user-eli')
    await ada.token('publish', { slug: 'granted', files })
    await ada.token('publish', { slug: 'internal', files, audience: { internalAccess: 'reader' } })
    await share(ada, 'granted', 'grp-team')
    expect(await lastAudit()).toEqual(['allowed', a, 'groups.describe'])
    const stored = await documents()
    expect((await shown('granted'))?.grants).toEqual([
      { group: 'grp-team', affiliation: 'internal', access: 'reader' },
    ])
    for (const slug of ['granted', 'internal']) expect((await access(eli, slug))[0]).toBe(200)

    people['user-eli'].contexts = [attached(b, creates)]
    // Decided and recorded in the unit of the document, not in the reader's new one, on all three clients.
    const read = async (slug: string, seen: unknown[], outcome: string) => {
      const from = (await audits()).length
      expect(await access(eli, slug)).toEqual(seen)
      const decisions = (await audits()).slice(from).map(({ detail }) => [detail.outcome, detail.context])
      expect(decisions).toEqual(Array(3).fill([outcome, a]))
    }
    await read('granted', every('reader'), 'allowed')
    await read('internal', none, 'denied')
    expect(await documents()).toEqual(stored)
    people['user-eli'].groups = []
    expect(await access(eli, 'granted')).toEqual(none)
  })
})
