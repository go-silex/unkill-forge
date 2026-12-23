import { vi } from 'vitest'
import { attributionReference } from '../src/core/attribution'
import { grantField, grantValue } from '../src/manage/ui/delegated-access-form'
import { db } from './actor-projection-helpers'
import { consent, createToken, identitySource, state } from './conformance-fixture'
import { attached, contextualDocument } from './contextual-documents'
import { contextual, type Facts, instance, type Scenario, type Sent } from './contextual-operation-harness'
import { audits, mcp, putUpload, sha256, toolResult } from './delegated-operation-harness'
import { type Browser, formValue, jsonHeaders, manage, navigation, runtime as worker } from './http'
import { mockProvider } from './oidc'

// Plays one adopted example of contract version 2 as its actor's real client: sign-in, credentials, the
// documents of `engine.before` and the operation itself all enter through the Worker, which admits its
// configuration from the environment. Until the operation, the application grants what the preparation
// needs; then it gives the recorded answers and nothing else.

type Grant = { group: string; affiliation: 'internal' | 'external'; access: 'reader' | 'editor' | 'manager' }
export type Stored = {
  id: string
  context: string | null
  owner: { kind: 'human'; subject: string }
  visibility: 'private' | 'public'
  internal_access: 'none' | 'reader' | 'editor' | 'manager'
  grants: Grant[]
  share_links: { id: string; active: boolean }[]
  short_links: { code: string; target: string }[]
  deleted: boolean
}
type Input = {
  artefact?: string
  slug?: string
  context?: string | string[]
  upload?: string
  audience?: Pick<Partial<Stored>, 'visibility' | 'internal_access'> & { groups?: Grant[] }
  groups?: Pick<Grant, 'group' | 'access'>[]
  visibility?: string
  internal_access?: string
  share_link?: string
  code?: string
  presented?: { groups: { group: string }[]; hidden: number }
  revision?: number
  scope?: 'shared' | 'internal'
  text?: string
  expected_owner?: { subject: string }
  recipient?: { subject: string }
}
export type Example = Scenario & {
  engine: {
    before: {
      installation: { mode: string }
      artefacts: Stored[]
      prepared_upload?: { slug: string; context: string }
    }
    operation: { name: string; actor: { kind: string; subject: string }; input: Input }
  }
  expected: {
    rank?: string
    context?: string
    after: 'unchanged' | Stored
    rows?: { artefact: string; rank?: string; owner_state?: string }[]
    choices?: string[]
    unavailable_choices?: string[]
    next_cursor?: string
  }
}
export type Channel = 'browser' | 'token' | 'connection' | 'service'
// What a client is told: a page, or the result of a tool.
export type Answer =
  | { channel: 'browser'; status: number; page: string; retry: boolean }
  | { channel: Exclude<Channel, 'browser'>; isError: boolean; value: Record<string, unknown> }

const page = [{ path: 'index.html', content: '<p>Synthetic</p>' }]
const units = ['ctx-unit-a', 'ctx-unit-b']
const powers = {
  create: true,
  receive_internal: true,
  target_internal: true,
  open_identified: true,
  open_anonymous: true,
}
const everything: Facts & { status: string } = {
  status: 'active',
  affiliation: 'internal',
  administration: { global: true, scopes: [] },
  groups: [],
  contexts: units.map((ref) => attached(ref, powers)),
}

// The documents as the examples describe them, in their order. A link is known by its presence only.
export async function documents() {
  const { results } = await db
    .prepare(`SELECT a.id, a.slug, a.context_ref, a.visibility, a.internal_access, a.deleted_at,
      m.delegated_subject AS owner FROM artefacts a JOIN members m ON m.id = a.owner_id ORDER BY a.slug`)
    .all<Record<string, string | null>>()
  const documents = []
  for (const row of results) {
    const all = async <T>(sql: string) => (await db.prepare(sql).bind(row.id).all<T>()).results
    const grants = await all<Grant>(`SELECT delegated_group AS "group", delegated_affiliation AS affiliation,
      access FROM artefact_grants WHERE artefact_id = ? ORDER BY delegated_group`)
    const links = await all<{ active: number }>(
      'SELECT revoked_at IS NULL AS active FROM share_links WHERE artefact_id = ?',
    )
    const codes = await all<{ code: string }>(`SELECT code FROM short_links WHERE share_link_id IN
      (SELECT id FROM share_links WHERE artefact_id = ?) ORDER BY code`)
    documents.push({
      id: row.slug,
      context: row.context_ref,
      owner: row.owner,
      visibility: row.visibility,
      internal_access: row.internal_access,
      grants,
      share_links: links.map(({ active }) => active === 1),
      short_links: codes.map(({ code }) => code),
      deleted: row.deleted_at !== null,
    })
  }
  return documents
}
export const asStored = (stored: Stored) => ({
  ...stored,
  owner: stored.owner.subject,
  grants: [...stored.grants].sort((one, other) => (one.group < other.group ? -1 : 1)),
  share_links: stored.share_links.map(({ active }) => active),
  short_links: stored.short_links.map(({ code }) => code),
})

export async function replaying({ wire, engine }: Example) {
  const { before, operation } = engine
  const { actor, input } = operation
  // Groups a preparation may name: those the operation's person does not see stay hidden from them.
  const affiliations = new Map(
    before.artefacts.flatMap(({ grants }) => grants.map((grant) => [grant.group, grant.affiliation])),
  )
  const hidden = new Set<string>()
  const prepare = ({ path, body }: Sent) => {
    if (path.endsWith('/actor')) return { body: { ...body, facts: everything } }
    const { search, ...echo } = body
    if (search) return { body: { ...echo, [`${path.split('/').at(-1)}`]: [], next_cursor: null } }
    const groups = (body.describe as string[]).map((ref) =>
      hidden.has(ref)
        ? { ref, discoverable: false, active: true }
        : {
            ref,
            discoverable: true,
            active: true,
            eligible: true,
            label: `Label ${ref}`,
            kind: 'team',
            affiliation: affiliations.get(ref) ?? 'external',
          },
    )
    return { body: { ...body, groups } }
  }
  // The recorded exchange, about one operation of one actor. Both are known before Forge asks anything but
  // the operation ID, which its first query chooses and every later one must repeat.
  const recordedFor = (acting: unknown, operationId: string) => (value: unknown) =>
    JSON.parse(
      JSON.stringify(value)
        .replaceAll(wire[0].request.operation_id, operationId)
        .replaceAll(JSON.stringify(wire[0].request.actor), JSON.stringify(acting)),
    )
  let reply: (sent: Sent) => object | Promise<object> = prepare
  const { target, sent } = contextual((call) => reply(call))
  const send = worker(target.env)
  const tool = async (bearer: string, name: string, args: object) => {
    const result = await toolResult(await mcp(bearer, name, args, 'tools/call', target))
    return result as { isError: boolean; value: Record<string, unknown> }
  }
  const prepared = async (bearer: string, name: string, args: object) => {
    const { isError, value } = await tool(bearer, name, args)
    if (isError) throw new Error(`Preparation refused: ${name} ${JSON.stringify(value)}`)
    return value
  }

  const people = mockProvider()
  const signedIn = new Map<string, Promise<{ browser: Browser; bearer: string }>>()
  const person = (subject: string) => {
    const known = signedIn.get(subject)
    if (known) return known
    const entering = (async () => {
      const browser = await people.signedIn(send, subject)
      return { browser, bearer: await createToken(browser, target) }
    })()
    signedIn.set(subject, entering)
    return entering
  }

  const presented = new Set(input.presented?.groups.map(({ group }) => group))
  // A confirmed audience that names fewer groups, and hides none, is older than the last grant.
  const late = ({ group }: Grant) => input.presented?.hidden === 0 && !presented.has(group)
  const references = (chosen: Grant[]) => chosen.map(({ group, access }) => ({ reference: group, access }))
  const ids = new Map<string, string>()
  let shareUrl = ''
  let presentation: string | undefined
  let deletedAt = ''
  // The first example of a page is its most recent document.
  for (const document of [...before.artefacts].reverse()) {
    const { id: slug, context, grants, visibility, internal_access: internalAccess } = document
    if (context === null) {
      // No write of version 2 makes such a document: only its row can exist, from before.
      const owner = document.owner.subject
      ids.set(slug, await contextualDocument({ slug, context, owner, visibility, internalAccess }))
      continue
    }
    const { bearer } = await person(document.owner.subject)
    const first = references(grants.filter((grant) => !late(grant)))
    await prepared(bearer, 'publish', {
      slug,
      context,
      files: page,
      audience: { visibility, internalAccess, ...(first.length > 0 && { groups: first }) },
    })
    for (let revision = 1; revision <= (input.revision ?? 0); revision++)
      await prepared(bearer, 'publish', {
        slug,
        files: [{ path: 'index.html', content: `<p>Revision ${revision + 1}</p>` }],
        mode: 'replace',
        expectedRevision: revision,
      })
    ids.set(slug, `${await db.prepare('SELECT id FROM artefacts WHERE slug = ?').bind(slug).first('id')}`)
    if (document.share_links.length)
      shareUrl = String((await prepared(bearer, 'create_share_link', { slug })).url)
    for (const { code } of document.short_links)
      await prepared(bearer, 'create_short_link', { target: shareUrl, code })
    if (document.deleted) {
      await prepared(bearer, 'delete_artefact', { slug })
      deletedAt = `${await db.prepare('SELECT deleted_at FROM artefacts WHERE slug = ?').bind(slug).first('deleted_at')}`
    }
  }
  let uploads: object[] = page
  if (before.prepared_upload) {
    const { slug, context } = before.prepared_upload
    const { content } = page[0]
    const { bearer } = await person(actor.subject)
    const file = { path: 'index.html', size: content.length, sha256: await sha256(content) }
    const { files } = await prepared(bearer, 'create_uploads', { slug, context, files: [file] })
    const [{ url, uploadId }] = files as { url: string; uploadId: string }[]
    if ((await putUpload(url, content, target)) !== 204) throw new Error('Expected a stored upload')
    uploads = [{ path: 'index.html', uploadId }]
  }

  const document = input.artefact ?? input.slug ?? ''
  const artefactId = ids.get(document) ?? ''
  const reference = async (subject: string) =>
    (await attributionReference(db, instance, { kind: 'human', subject })).memberId

  // The operation as each client asks for it. One that a client does not offer is absent.
  const forms: Record<string, () => Promise<[path: string, fields?: [string, string][]]>> = {
    'artefact.read': async () => [`/artefacts/${document}`],
    'catalogue.page': async () => ['/artefacts'],
    'admin.recovery_page': async () => ['/admin/owners'],
    'transfer.search_subjects': async () => [`/artefacts/${document}/owner?query=${input.text}`],
    'audience.search_groups': async () => [
      `/groups?artefact=${document}&artefactId=${artefactId}&query=${input.text}`,
    ],
    'artefact.transfer': async () => {
      const { subject } = input.recipient as { subject: string }
      return [
        `/artefacts/${document}/owner`,
        [
          ['artefactId', artefactId],
          ['expectedOwnerId', await reference(`${input.expected_owner?.subject}`)],
          ...(subject === actor.subject
            ? [['action', 'recover'] as [string, string]]
            : [
                ['action', 'transfer'] as [string, string],
                ['recipient', JSON.stringify(subject)] as [string, string],
              ]),
        ],
      ]
    },
    'artefact.create_share_link': async () => [
      `/artefacts/${document}`,
      [
        ['action', 'create-share'],
        ['artefactId', artefactId],
        ['label', ''],
        ['key', ''],
      ],
    ],
    'artefact.restore_trash': async () => [
      '/admin/deleted',
      [
        ['action', 'restore'],
        ['slug', document],
        ['artefactId', artefactId],
        ['deletedAt', deletedAt],
      ],
    ],
    'artefact.set_audience': async () => {
      const kept = new Set(input.groups?.map(({ group }) => group))
      const fields: [string, string][] = [
        ['action', 'access'],
        ['artefactId', artefactId],
        ['visibility', input.visibility ?? ''],
        ['internalAccess', input.internal_access ?? ''],
      ]
      if (presentation) fields.push(['presentation', presentation])
      if (input.share_link) fields.push(['shareLink', 'create'])
      for (const { group, access } of input.groups ?? []) fields.push([grantField, grantValue(group, access)])
      // The list wanted is complete, but a form names each removal: also that of a grant added since.
      const granted = input.groups ? before.artefacts.flatMap(({ grants }) => grants.filter(late)) : []
      for (const group of [...presented, ...granted.map((grant) => grant.group)])
        if (!kept.has(group)) fields.push([grantField, grantValue(group, 'remove')])
      return [`/artefacts/${document}`, fields]
    },
    'short_link.create': async () => [
      '/links',
      [
        ['action', 'create'],
        ['target', shareUrl],
        ['code', input.code ?? ''],
      ],
    ],
    'comment.create': async () => [`/view/${document}/comments`],
  }
  const calls: Record<string, () => [name: string, args: object]> = {
    'artefact.read': () => ['get_artefact', { slug: document }],
    'catalogue.page': () => ['list_artefacts', {}],
    'artefact.create': () => {
      const { visibility, internal_access: internalAccess, groups } = input.audience ?? {}
      return [
        'publish',
        {
          slug: document,
          files: uploads,
          ...(input.context && { context: input.context }),
          ...(input.audience && {
            audience: {
              ...(visibility && { visibility }),
              ...(internalAccess && { internalAccess }),
              ...(groups && { groups: groups.map(({ group, access }) => ({ reference: group, access })) }),
            },
          }),
        },
      ]
    },
    'artefact.publish_new': () => ['publish', { slug: document, files: uploads }],
    'artefact.publish': () => [
      'publish',
      {
        slug: document,
        files: page,
        mode: 'replace',
        expectedRevision: 1,
        ...(input.context && { context: input.context }),
      },
    ],
    'artefact.restore_revision': () => ['restore_revision', { slug: document, revision: input.revision }],
    'artefact.create_share_link': () => ['create_share_link', { slug: document }],
    'short_link.create': () => ['create_short_link', { target: shareUrl, code: input.code }],
    'comment.create': () => [
      'add_comment',
      { slug: document, body: 'Synthetic comment', scope: input.scope },
    ],
    'audience.search_groups': () => ['list_groups', { slug: document, query: input.text }],
    'artefact.set_audience': () => [
      'set_audience',
      {
        slug: document,
        visibility: input.visibility,
        internalAccess: input.internal_access,
        ...(input.groups && {
          groups: input.groups.map(({ group, access }) => ({ reference: group, access })),
          presentation: presentation ?? 'none',
        }),
      },
    ],
  }

  // The credential of a client, and the actor the contract binds to it: the person of a browser, the
  // service of its own token, or the agent of a token or connection, for the person who granted it.
  async function credential(channel: Channel) {
    if (channel === 'service') {
      const issue = await (await identitySource())('k1')
      return { bearer: await issue(actor.subject), acting: { kind: 'service', subject: actor.subject } }
    }
    const { represents } = wire[0].request.actor as { represents?: { subject: string } }
    const subject = represents?.subject ?? actor.subject
    const { browser, bearer: token } = await person(subject)
    const human = { kind: 'human', subject }
    if (channel === 'browser') return { bearer: token, acting: human }
    const bearer = channel === 'connection' ? (await consent(browser, undefined, send)).access_token : token
    // An agent keeps the opaque reference that an earlier call of the same credential gave it.
    await prepared(bearer, 'list_artefacts', {})
    const reference = sent.at(-1)?.body.actor.subject
    return { bearer, acting: { kind: 'agent', subject: reference, represents: human } }
  }

  // The confirmation of the audience as this client was shown it, before the last grant if it is stale.
  async function present(channel: Channel, bearer: string) {
    const grants = before.artefacts.flatMap((document) => document.grants)
    for (const grant of grants) if (!presented.has(grant.group) && !late(grant)) hidden.add(grant.group)
    if (channel === 'browser') {
      const { browser } = await person(actor.subject)
      const shown = await browser.post(`/artefacts/${document}/access`, {
        action: 'review-groups',
        artefactId,
      })
      presentation = formValue(await shown.text(), 'presentation')
    } else {
      const groups = [{ reference: 'grp-other', access: 'reader' }]
      const { value } = await tool(bearer, 'set_audience', { slug: document, groups, presentation: 'none' })
      if (value.reason !== 'audience_changed') throw new Error('Expected the audience to confirm')
      presentation = (value.audience as { presentation: string }).presentation
    }
    if (!grants.some(late)) return
    const owner = await person(before.artefacts[0].owner.subject)
    const args = { slug: document, groups: references(grants) }
    const { value } = await tool(owner.bearer, 'set_audience', { ...args, presentation: 'none' })
    const current = (value.audience as { presentation: string }).presentation
    await prepared(owner.bearer, 'set_audience', { ...args, presentation: current })
  }

  // Performs the operation once and says what the client, the application and the audit saw of it.
  return async (channel: Channel) => {
    const { bearer, acting } = await credential(channel)
    if (input.groups && channel !== 'service') await present(channel, bearer)
    const form = channel === 'browser' ? await forms[operation.name]() : undefined
    const held = await documents()
    const untouched = await state()
    const from = sent.length
    const audited = (await audits()).length
    const slow = wire.some(({ response }) => response.transport || (response.arrives_after_ms ?? 0) >= 2000)
    if (slow) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    reply = async (call) => {
      const { response } = wire[sent.length - from - 1] ?? {}
      if (!response) throw new Error(`Unexpected exchange ${call.path}`)
      if (slow) vi.advanceTimersByTime(response.arrives_after_ms ?? 2000)
      if (response.transport === 'tls_failure') throw new Error('TLS failure')
      if (response.transport) return new Promise<never>(() => {})
      return {
        status: response.status,
        body: recordedFor(acting, sent[from].body.operation_id)(response.body),
      }
    }
    let answer: Answer
    try {
      if (form) {
        const { browser } = await person(actor.subject)
        const [path, fields] = form
        const headers = { ...navigation }
        let response: Response
        if (operation.name === 'comment.create')
          response = await browser.request(path, {
            method: 'POST',
            headers: { ...jsonHeaders, origin: manage },
            body: JSON.stringify({ action: 'add', body: 'Synthetic comment', scope: input.scope }),
          })
        else if (fields)
          response = await browser.request(path, {
            method: 'POST',
            headers: { ...headers, origin: manage },
            body: new URLSearchParams(fields),
          })
        else response = await browser.request(path, { headers })
        let html = await response.text()
        const retry = response.headers.has('retry-after')
        // A refusal of the ownership form is told on the page it returns to, which asks nothing of its own.
        const next = response.headers.get('location')
        if (next) html = `→ ${next}`
        answer = { channel: 'browser', status: response.status, page: html, retry }
      } else {
        const [name, args] = calls[operation.name]()
        answer = { channel: channel as Exclude<Channel, 'browser'>, ...(await tool(bearer, name, args)) }
      }
    } finally {
      if (slow) vi.useRealTimers()
    }
    const exchanges = sent.slice(from)
    const recorded = (await audits()).slice(audited).map(({ detail }) => detail)
    return {
      answer,
      held,
      untouched,
      asked: exchanges.map(({ path, body }) => ({ path, body })),
      conforming: wire.slice(0, exchanges.length).map(({ path, request }) => ({
        path,
        body: recordedFor(acting, exchanges[0].body.operation_id)(request),
      })),
      acting,
      audit: recorded,
      // A refusal told by a redirection: the page it leads to, prepared like the rest.
      async told() {
        if (answer.channel !== 'browser' || !answer.page.startsWith('→ ')) return ''
        reply = prepare
        const { browser } = await person(actor.subject)
        return (await browser.request(answer.page.slice(2), { headers: navigation })).text()
      },
    }
  }
}
// The clients that offer each operation to a person. Manage prepares a document and publishes none.
const [pages, tools, both]: Channel[][] = [['browser'], ['token'], ['browser', 'token']]
export const offered: Record<string, Channel[]> = {
  'artefact.read': both,
  'catalogue.page': both,
  'artefact.create': tools,
  'artefact.publish_new': tools,
  'artefact.publish': tools,
  'artefact.restore_revision': tools,
  'artefact.set_audience': both,
  'artefact.create_share_link': both,
  'short_link.create': both,
  'comment.create': both,
  'audience.search_groups': both,
  'transfer.search_subjects': pages,
  'artefact.transfer': pages,
  'admin.recovery_page': pages,
  'artefact.restore_trash': pages,
}
