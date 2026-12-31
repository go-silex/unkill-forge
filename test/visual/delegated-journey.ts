import { vi } from 'vitest'
import { deleteArtefact, publish as publishRevision } from '../../src/core/artefacts'
import { createArtefact } from '../../src/core/contextual-creation'
import { allPowers, db, grantReference, inheriting, seedFounder, unit } from '../actor-projection-helpers'
import { consent, createToken } from '../conformance-fixture'
import { contextualDirectory } from '../contextual-directory'
import { contextualActor, contextualDocument } from '../contextual-documents'
import { contextual, type Facts, instance } from '../contextual-operation-harness'
import { audits, mcp, signedIn, toolResult } from '../delegated-operation-harness'
import { type Browser, emptyStorage, type Handle, manage, runtime as worker } from '../http'
import { mockProvider } from '../oidc'
import type { Agent, DelegatedSample } from './protocol'

// A unit with every power, one with none to open internally, and an aggregate above them.
const A = inheriting(unit, { ...allPowers, inherited_rank: 'reader' })
// The longest reference the contract allows.
const B = inheriting(`ctx-unit-b-${'0123456789'.repeat(11)}abcdefg`, { create: true })
const north = inheriting('ctx-agg-north', {
  kind: 'aggregate',
  create: true,
  inherited_rank: 'editor',
  target_internal: true,
})

const insider = (contexts: Facts['contexts'], facts: Partial<Facts> = {}): Facts => ({
  affiliation: 'internal',
  administration: { global: false, scopes: [] },
  groups: [],
  contexts,
  ...facts,
})
// What the application confirms about the signed-in person; `null` while it is down.
const samples = {
  // The creation choices, then the first ones withdrawn, or no right to create at all.
  'delegated-choices': insider([A, B, north]),
  'delegated-withdrawn': insider([{ ...B, target_internal: true }]),
  'delegated-none': insider([{ ...A, create: false }]),
  // The recorded owner of a document in the first unit, then once detached from it.
  'delegated-owner': insider([inheriting(unit, { inherited_rank: 'reader', target_internal: true })]),
  'delegated-detached': insider([B]),
  // A Manager with every power in the unit, then with none left to open anything.
  'delegated-sharing': insider([A, B], { groups: ['grp-team'] }),
  'delegated-reduced': insider([inheriting(unit, { create: true, inherited_rank: 'reader' })]),
  'delegated-outage': null,
  // An administrator of some scopes, and an external member.
  'delegated-scoped': insider([inheriting(unit)], {
    groups: ['grp-team', 'grp-harbour'],
    administration: { global: false, scopes: ['grp-team', 'grp-hidden'] },
  }),
  'delegated-external': insider([inheriting(unit)], { affiliation: 'external', groups: ['grp-harbour'] }),
  // A reader whose only access to the published document is one group.
  'delegated-opening': insider([inheriting(unit)], { groups: ['grp-team'] }),
} satisfies Record<Exclude<DelegatedSample, 'delegated-admin'>, Facts | null>
// `delegated-admin` is a global administrator outside the first unit, among the people the application
// describes to them.
const people = {
  'user-1001': { label: 'Robin Vale', contexts: [B], admin: true },
  'user-2009': { label: 'Alix Moreau', contexts: [B] },
  'user-2010': { label: 'Camille Laurent', contexts: [A] },
  'user-2011': { label: 'Sam Rivière-Montgomery', contexts: [A, B] },
}
// The groups the application describes. It lists one that cannot be added, and never `grp-hidden`.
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

// Every file of the published document says which revision it came from, whatever form of address asked.
function openingFiles(revision: number) {
  const root = '/a/field-guide'
  const rule = (name: string) => `:root{--${name}:"r${revision}"}`
  return [
    {
      path: 'index.html',
      content: `<!doctype html><html lang="en"><title>Field guide</title>
<link rel="stylesheet" href="relative.css"><link rel="stylesheet" href="${root}/absolute.css">
<link rel="stylesheet" href="${root}/unbound.css" referrerpolicy="no-referrer">
<link rel="stylesheet" href="/a/old-guide/published/theme.css">
<section class="slide active" id="one"><h1>Field guide r${revision}</h1><a href="page.html">Second page</a>
<iframe src="framed.html" title="Framed page"></iframe></section>
<script type="module">import { value } from './module.js'; document.body.dataset.module = value</script>
</html>`,
    },
    { path: 'relative.css', content: `@import url("${root}/imported.css");${rule('relative')}` },
    { path: 'imported.css', content: rule('imported') },
    { path: 'absolute.css', content: rule('absolute') },
    { path: 'unbound.css', content: rule('unbound') },
    { path: 'docs/theme.css', content: `@import url('../tokens.css');${rule('aliased')}` },
    { path: 'tokens.css', content: rule('tokens') },
    { path: 'module.js', content: `export const value = 'r${revision}'` },
    { path: 'late.txt', content: `r${revision}` },
    { path: 'framed.html', content: `<!doctype html><p>framed r${revision}</p>` },
    { path: 'page.html', content: `<!doctype html><section id="two"><h1>Second r${revision}</h1></section>` },
  ]
}

// An installation of contract version 3 over a synthetic application: every page, form, file and asset comes
// from the ordinary Worker, which admits its configuration from the environment.
export function delegatedJourney() {
  let browser: Browser | undefined
  let facts: Facts | null = samples['delegated-sharing']
  const { target, sent } = contextual(({ path, body }) => {
    if (!facts) return { status: 503, body: {} }
    if (!path.endsWith('/groups')) return { body: { ...body, facts: { status: 'active', ...facts } } }
    const { search, ...echo } = body as { search?: { text: string }; describe?: string[] }
    if (!search) {
      const shown = echo.describe?.map(
        (ref) => groups.find((group) => group.ref === ref) ?? { ref, discoverable: false, active: true },
      )
      return { body: { ...echo, groups: shown } }
    }
    const found = groups.filter(({ label }) => label.toLowerCase().includes(search.text.toLowerCase()))
    return { body: { ...echo, groups: found, next_cursor: null } }
  })
  const administrator = contextualDirectory({ people }).target
  let installed = target
  const signIn = () =>
    mockProvider().signedIn(worker(installed.env), 'user-1001', { userinfo: { name: 'Robin Vale' } })

  // Documents of contract version 3 store no internal level.
  const team = { reference: 'grp-team', affiliation: 'internal', access: 'reader' } as const
  const partners = ['grp-harbour', 'grp-hidden'].map(
    (reference) => ({ reference, affiliation: 'external', access: 'reader' }) as const,
  )
  const own = { context: unit, owner: 'user-1001' }
  async function shared() {
    await contextualDocument({ ...own, slug: 'field-notes' })
    await contextualDocument({ ...own, slug: 'river-atlas', grants: [team, ...partners] })
    // Someone else's, in the unit where only the group gives this person access.
    await contextualDocument({
      slug: 'shore-survey',
      context: B.ref,
      owner: 'user-2009',
      grants: [{ ...team, access: 'manager' }],
    })
  }
  // Documents an administrator recovers, one with no context and one in the trash, and a person to reset.
  async function recovery() {
    const document = { ...own, owner: 'user-2009' }
    await contextualDocument({ ...own, slug: 'field-notes' })
    await contextualDocument({ ...document, slug: 'coastal-survey', grants: [team] })
    await contextualDocument({ ...document, slug: 'trail-atlas', owner: 'user-2010' })
    await contextualDocument({ slug: 'old-map', context: null, owner: 'user-2009' })
    const id = await contextualDocument({ ...document, slug: 'tide-tables', grants: [team, ...partners] })
    const admin = await contextualActor('user-1001', { administration: { global: true, scopes: [] } })
    await deleteArtefact(installed, admin, 'tide-tables', id)
    await signedIn('camille-moreau', 'user-2001')
    await db.batch([
      db.prepare("UPDATE members SET name = 'Camille Moreau' WHERE id = 'camille-moreau'"),
      db.prepare(`UPDATE identities SET email = 'camille@forge.example', last_login_at = 1768471200000
        WHERE subject = 'user-2001'`),
    ])
  }
  // Who publishes the document a reader opens: neither of them is the other.
  const publisher = { groups: ['grp-team'], contexts: [inheriting(unit, allPowers)] }
  async function opening() {
    await seedFounder()
    const actor = await contextualActor('user-2009', publisher)
    // No group is requested, so creation never asks about one.
    const unasked = () => Promise.reject(new Error('Unexpected group query'))
    await createArtefact(
      target,
      { actor, bindContext: () => {}, groups: { describe: unasked, search: unasked } },
      { slug: 'field-guide', title: 'Field guide', context: unit, files: openingFiles(1) },
    )
    const id = await db.prepare("SELECT id FROM artefacts WHERE slug = 'field-guide'").first<string>('id')
    if (!id) throw new Error('Expected the published document')
    // The group is the reader's only access, so withdrawing it withdraws the document.
    await grantReference(id, 'grp-team', 'manager', 'internal', instance)
    await db
      .prepare(
        `INSERT INTO redirects (from_prefix, source_slug, target_artefact_id, target_path, created_at, created_by)
        VALUES ('/a/old-guide/published/', 'old-guide', ?, 'docs/', 1, 'founder')`,
      )
      .bind(id)
      .run()
  }
  async function publish(expectedRevision: number) {
    await publishRevision(target, await contextualActor('user-2009', publisher), {
      slug: 'field-guide',
      mode: 'replace',
      expectedRevision,
      files: openingFiles(expectedRevision + 1),
    })
  }
  // Two consents of the signed-in person, as the OAuth provider stores them.
  async function connect() {
    const member = await db
      .prepare("SELECT member_id FROM identities WHERE subject = 'user-1001'")
      .first<string>('member_id')
    const connections = [
      ['web', 'https://assistant.example/oauth/client.json', 'https://assistant.example/callback'],
      ['local', `${manage}/oauth/clients/local.json`, 'http://127.0.0.1:3000/callback'],
    ]
    for (const [id, clientId, redirectUri] of connections) {
      const grant = { id, clientId, redirectUri, userId: member, scope: ['mcp'], metadata: {} }
      const dates = { createdAt: 1_768_471_200, expiresAt: 1_769_076_000 }
      await installed.env.OAUTH_KV.put(`grant:${member}:${id}`, JSON.stringify({ ...grant, ...dates }))
    }
  }
  // The first sample of a journey decides its documents; a later one only changes what the application
  // confirms about the same person, between two of their requests.
  async function seed(sample: DelegatedSample) {
    installed = sample === 'delegated-admin' ? administrator : target
    if (!browser) {
      // The scenario begins with a standalone administrator: this installation starts without them.
      await emptyStorage()
      browser = await signIn()
      // Past the database's real clock, and still a timestamp the read cookie accepts.
      await db.prepare('UPDATE sessions SET expires_at = 9999999999999').run()
      await connect()
      if (sample === 'delegated-admin') await recovery()
      else if (sample === 'delegated-opening') await opening()
      else await shared()
    }
    if (sample !== 'delegated-admin') facts = samples[sample]
  }
  const send: Handle = async (path, init) => {
    const url = new URL(path, manage)
    const headers = new Headers(init?.headers)
    // The read origin keeps the browser's own cookies.
    if (url.origin === manage) headers.set('cookie', browser?.cookieHeader() ?? '')
    const locale = headers.get('accept-language')?.startsWith('fr') ? 'fr' : 'en'
    return worker({ ...installed.env, LOCALE: locale })(url, { ...init, headers })
  }
  // An agent of the same person: its result, then what the audit holds of everyone. `lookups` counts the
  // actor queries Forge has sent.
  const bearers = new Map<Agent, string>()
  async function tool(name: string, args: object, agent: Agent) {
    if (name === 'lookups') return sent.filter(({ path }) => path.endsWith('/actor')).length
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
  return {
    seed,
    send,
    tool,
    publish,
    // The application withdraws every group of the person.
    async withdraw() {
      if (facts) facts = { ...facts, groups: [] }
    },
  }
}
