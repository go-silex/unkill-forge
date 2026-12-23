import { deleteArtefact } from '../../src/core/artefacts'
import { manageHeaders } from '../../src/manage/origin'
import { manageUi } from '../../src/manage/ui'
import { db, seedFounder } from '../actor-projection-helpers'
import { contextualDirectory } from '../contextual-directory'
import { contextualActor, contextualDocument } from '../contextual-documents'
import { contextual } from '../contextual-operation-harness'
import { signedIn } from '../delegated-operation-harness'
import { type Handle, manage } from '../http'

const context = (ref: string, kind: 'unit' | 'aggregate', opens = true) => ({
  ref,
  kind,
  create: true,
  receive_internal: true,
  target_internal: opens,
  open_identified: false,
  open_anonymous: false,
})
const A = context('ctx-unit-a', 'unit')
// The longest reference the contract allows, in a context that opens nothing internally.
const B = context(`ctx-unit-b-${'0123456789'.repeat(11)}abcdefg`, 'unit', false)
const north = context('ctx-agg-north', 'aggregate')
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

// The real Manage form under contract version 2, over a synthetic application. No setting selects
// that version. The home and catalogue also answer as version 2 does, so a link that leads there shows it;
// assets come from the ordinary Worker.
export function contextualJourney(assets: Handle) {
  let cookie = ''
  let contexts: (typeof answers)[keyof typeof answers] = []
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
    const administration = { global: false, scopes: [] }
    const facts = { status: 'active', affiliation: 'internal', administration, groups: [], contexts }
    return { body: { ...body, facts } }
  })
  const administrator = contextualDirectory({ people }).target
  let installed = target
  // A second sample changes the facts of the same person, between two of their requests.
  async function seed(sample: ContextualSample) {
    installed = sample === 'contextual-admin' ? administrator : target
    if (sample !== 'contextual-admin') contexts = answers[sample]
    if (cookie) return
    await seedFounder()
    cookie = (await signedIn('reader-one', 'user-1001')).cookie
    await db.prepare('UPDATE sessions SET expires_at = 9e15').run()
    const team = { reference: 'grp-team', affiliation: 'internal', access: 'reader' } as const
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
  const send: Handle = async (path, init) => {
    const url = new URL(path, manage)
    if (!/^\/(?:$|create|artefacts|account|admin|groups)/.test(url.pathname)) return assets(url, init)
    const headers = new Headers(init?.headers)
    headers.set('cookie', cookie)
    const locale = headers.get('accept-language')?.startsWith('fr') ? 'fr' : 'en'
    return manageHeaders(
      await manageUi.request(new Request(url, { ...init, headers }), undefined, {
        ...installed,
        config: { ...installed.config, contractVersion: '2', locale },
      }),
    )
  }
  return { seed, send }
}
