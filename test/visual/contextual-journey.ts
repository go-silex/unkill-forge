import { expect, vi } from 'vitest'
import { deleteArtefact } from '../../src/core/artefacts'
import { manageHeaders } from '../../src/manage/origin'
import { manageUi } from '../../src/manage/ui'
import { db, inheriting } from '../actor-projection-helpers'
import { consent, createToken } from '../conformance-fixture'
import { contextualDirectory } from '../contextual-directory'
import { contextualActor, contextualDocument, type DocumentSeed } from '../contextual-documents'
import { contextual } from '../contextual-operation-harness'
import { audits, mcp, toolResult } from '../delegated-operation-harness'
import { type Browser, emptyStorage, type Handle, manage, runtime as worker } from '../http'
import { mockProvider } from '../oidc'
import type { Agent } from './protocol'

const context = (ref: string, kind: 'unit' | 'aggregate', opens = true) => ({
  ref,
  kind,
  create: true,
  inherited_rank: 'reader' as const,
  target_internal: opens,
  open_identified: false,
  open_anonymous: false,
})
const A = context('ctx-unit-a', 'unit')
// The longest reference the contract allows, in a context that opens nothing internally.
const B = context(`ctx-unit-b-${'0123456789'.repeat(11)}abcdefg`, 'unit', false)
const north = context('ctx-agg-north', 'aggregate')
// The same attachments under contract version 3: an inherited rank, lower than what ownership gives the
// person in A, and no power to open internally in B.
const inheritedA = inheriting(A.ref, {
  create: true,
  inherited_rank: 'reader' as const,
  target_internal: true,
  open_identified: true,
  open_anonymous: true,
})
const inheritedB = inheriting(B.ref, { create: true })
const inheritedNorth = inheriting(north.ref, {
  kind: 'aggregate',
  create: true,
  inherited_rank: 'editor',
  target_internal: true,
})
// What the application confirms: each choice, then the first one withdrawn, or nothing at all.
const answers = {
  contextual: [A, B, north],
  'contextual-withdrawn': [B],
  'contextual-none': [{ ...A, create: false }],
  'contextual-outage': null,
  // The recorded owner of a document in the first unit, then once detached from it.
  'contextual-owner': [{ ...A, create: false }],
  'contextual-detached': [B],
  // The same owner with every power, then with none left.
  'contextual-sharing': [{ ...A, open_identified: true, open_anonymous: true }],
  'contextual-reduced': [context(A.ref, 'unit', false)],
  inherited: [inheritedA, inheritedB, inheritedNorth],
  // A global administrator who may no longer open A internally, so cannot restore into it.
  'inherited-admin': [{ ...inheritedA, target_internal: false }, inheritedNorth],
}
// A global administrator outside the first unit, and the people the application describes to them.
const people = {
  'user-1001': { label: 'Robin Vale', contexts: [B], admin: true },
  'user-2009': { label: 'Alix Moreau', contexts: [B] },
  'user-2010': { label: 'Camille Laurent', contexts: [A] },
  'user-2011': { label: 'Sam Rivière-Montgomery', contexts: [A, B] },
}
// The groups the application describes to that owner. It lists one they cannot add, and never the hidden one.
const groups = [
  { ref: 'grp-harbour', label: 'Harbour partners', affiliation: 'external', eligible: true },
  {
    ref: 'grp-coast',
    label: 'Coastal reviewers with an unusually long display name',
    affiliation: 'external',
    eligible: true,
  },
  { ref: 'grp-archive', label: 'Archive reviewers', affiliation: 'external', eligible: false },
  { ref: 'grp-team', label: 'Field team', affiliation: 'internal', eligible: true },
].map((group) => ({ ...group, discoverable: true, active: true, kind: 'team' }))
export type ContextualSample = keyof typeof answers | 'contextual-admin'

// An installation of contract version 2 over a synthetic application: every page, form and asset comes from
// the ordinary Worker, which admits its configuration from the environment.
export function contextualJourney() {
  let browser: Browser | undefined
  const signIn = () =>
    mockProvider().signedIn(worker(target.env), 'user-1001', { userinfo: { name: 'Robin Vale' } })
  let contexts: (typeof answers)[keyof typeof answers] = []
  let version: '2' | '3' = '2'
  let administering = false
  const { target } = contextual(({ path, body }) => {
    if (!contexts) return { status: 503, body: {} }
    if (path.endsWith('/groups')) {
      const { search, ...echo } = body as { search?: { text: string }; describe?: string[] }
      if (!search) {
        const shown = echo.describe?.map(
          (ref) => groups.find((group) => group.ref === ref) ?? { ref, discoverable: false, active: true },
        )
        return { body: { ...echo, groups: shown } }
      }
      const found = groups.filter(({ label }) => label.toLowerCase().includes(search.text.toLowerCase()))
      return { body: { ...echo, groups: found, next_cursor: null } }
    }
    const administration = { global: administering, scopes: [] }
    const facts = { status: 'active', affiliation: 'internal', administration, groups: [], contexts }
    return { body: { ...body, facts } }
  })
  const administrator = contextualDirectory({ people }).target
  let installed = target
  // A second sample changes the facts of the same person, between two of their requests.
  async function seed(sample: ContextualSample) {
    version = sample === 'inherited' || sample === 'inherited-admin' ? '3' : '2'
    administering = sample === 'inherited-admin'
    installed = sample === 'contextual-admin' ? administrator : target
    if (sample !== 'contextual-admin') contexts = answers[sample]
    if (browser) return
    // The scenario begins with a standalone administrator: this installation starts empty, without them.
    await emptyStorage()
    const held = await db
      .prepare(`SELECT (SELECT count(*) FROM members) AS members, (SELECT count(*) FROM sessions) AS sessions,
        (SELECT count(*) FROM artefacts) AS artefacts`)
      .first()
    expect(held).toEqual({ members: 0, sessions: 0, artefacts: 0 })
    browser = await signIn()
    await db.prepare('UPDATE sessions SET expires_at = 9e15').run()
    const team = { reference: 'grp-team', affiliation: 'internal', access: 'reader' } as const
    if (version === '3') return seedInherited([team])
    const document = { context: A.ref, owner: 'user-1001', internalAccess: 'editor' } as const
    await contextualDocument({ slug: 'field-notes', ...document, grants: [team] })
    const partners = { affiliation: 'external', access: 'reader' } as const
    const shared = ['grp-harbour', 'grp-hidden'].map((reference) => ({ ...partners, reference }))
    if (sample !== 'contextual-admin') {
      await contextualDocument({ slug: 'river-atlas', ...document, grants: [team, ...shared] })
      return
    }
    await contextualDocument({ ...document, slug: 'coastal-survey', owner: 'user-2009', grants: [team] })
    await contextualDocument({ ...document, slug: 'trail-atlas', owner: 'user-2010' })
    await contextualDocument({ slug: 'old-map', context: null, owner: 'user-2009' })
    const removed = { ...document, slug: 'tide-tables', owner: 'user-2009', grants: [team, ...shared] }
    const id = await contextualDocument(removed)
    const admin = await contextualActor('user-1001', { administration: { global: true, scopes: [] } })
    await deleteArtefact(installed, admin, removed.slug, id)
  }
  // Documents of contract version 3 store no internal level; one is in the trash of each context.
  async function seedInherited(grants: DocumentSeed['grants'] = []) {
    const partners = { affiliation: 'external', access: 'reader' } as const
    const shared = ['grp-harbour', 'grp-hidden'].map((reference) => ({ ...partners, reference }))
    const document = { context: A.ref, owner: 'user-1001' } as const
    await contextualDocument({ ...document, slug: 'river-atlas', grants: [...grants, ...shared] })
    await contextualDocument({ ...document, slug: 'field-notes' })
    const admin = await contextualActor('user-1001', { administration: { global: true, scopes: [] } })
    const removed = [
      { ...document, slug: 'tide-tables', grants: [...grants, ...shared] },
      { ...document, slug: 'ridge-map', context: north.ref, grants },
    ]
    for (const seeded of removed) {
      const id = await contextualDocument(seeded)
      await deleteArtefact(installed, admin, seeded.slug, id)
    }
  }
  const send: Handle = async (path, init) => {
    const url = new URL(path, manage)
    const headers = new Headers(init?.headers)
    headers.set('cookie', browser?.cookieHeader() ?? '')
    const locale = headers.get('accept-language')?.startsWith('fr') ? 'fr' : 'en'
    // Version 3 keeps the transport of the release: its configuration is not the one this environment names.
    if (version === '3' && /^\/(?:$|create|artefacts|account|admin|groups)/.test(url.pathname))
      return manageHeaders(
        await manageUi.request(new Request(url, { ...init, headers }), undefined, {
          ...installed,
          config: { ...installed.config, contractVersion: version, locale },
        }),
      )
    return worker({ ...installed.env, LOCALE: locale })(url, { ...init, headers })
  }
  // An agent of the same person: its result, then what the audit holds of everyone.
  const bearers = new Map<Agent, string>()
  async function tool(name: string, args: object, agent: Agent) {
    if (!browser) throw new Error('Expected a signed-in person')
    let bearer = bearers.get(agent)
    if (!bearer) {
      if (agent === 'token') bearer = await createToken(browser, target)
      else {
        // The storage of grants expires by the real clock, which the pages of these journeys do not follow. The
        // person consents from another session, opened on that clock.
        const shown = Date.now()
        vi.useRealTimers()
        bearer = (await consent(await signIn(), undefined, worker(target.env))).access_token
        vi.setSystemTime(shown)
      }
      bearers.set(agent, bearer)
    }
    const { value } = await toolResult(await mcp(bearer, name, args, 'tools/call', installed))
    const decisions = (await audits()).map(({ detail }) => [
      detail.operation,
      detail.outcome,
      detail.context,
      detail.kind,
    ])
    return { value, decisions }
  }
  return { seed, send, tool }
}
