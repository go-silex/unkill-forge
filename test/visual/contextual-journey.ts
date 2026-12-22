import { manageHeaders } from '../../src/manage/origin'
import { manageUi } from '../../src/manage/ui'
import { db, seedFounder } from '../actor-projection-helpers'
import { contextualDocument } from '../contextual-documents'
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
}
export type ContextualSample = keyof typeof answers

// The real Manage form under contract version 2, over a synthetic application. No setting selects
// that version. The home and catalogue also answer as version 2 does, so a link that leads there shows it;
// assets come from the ordinary Worker.
export function contextualJourney(assets: Handle) {
  let cookie = ''
  let contexts: (typeof answers)[ContextualSample] = []
  const { target } = contextual(({ body }) => {
    if (!contexts) return { status: 503, body: {} }
    const administration = { global: false, scopes: [] }
    const facts = { status: 'active', affiliation: 'internal', administration, groups: [], contexts }
    return { body: { ...body, facts } }
  })
  // A second sample changes the facts of the same person, between two of their requests.
  async function seed(sample: ContextualSample) {
    contexts = answers[sample]
    if (cookie) return
    await seedFounder()
    cookie = (await signedIn('reader-one', 'user-1001')).cookie
    await db.prepare('UPDATE sessions SET expires_at = 9e15').run()
    const team = { reference: 'grp-team', affiliation: 'internal', access: 'reader' } as const
    const document = { context: A.ref, owner: 'user-1001', internalAccess: 'editor' } as const
    await contextualDocument({ slug: 'field-notes', ...document, grants: [team] })
  }
  const send: Handle = async (path, init) => {
    const url = new URL(path, manage)
    if (!/^\/(?:$|create|artefacts|account)/.test(url.pathname)) return assets(url, init)
    const headers = new Headers(init?.headers)
    headers.set('cookie', cookie)
    const locale = headers.get('accept-language')?.startsWith('fr') ? 'fr' : 'en'
    return manageHeaders(
      await manageUi.request(new Request(url, { ...init, headers }), undefined, {
        ...target,
        config: { ...target.config, contractVersion: '2', locale },
      }),
    )
  }
  return { seed, send }
}
