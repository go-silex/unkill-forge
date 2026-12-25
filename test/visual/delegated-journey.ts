import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { publish as publishRevision } from '../../src/core/artefacts'
import { manageHandoff } from '../../src/manage/handoff'
import { manageHeaders } from '../../src/manage/origin'
import { manageUi } from '../../src/manage/ui'
import { read as readHost } from '../../src/read'
import { artefact, db, delegated, grantReference, seedFounder } from '../actor-projection-helpers'
import { application, confirm, directory, lookups, runtime, signedIn } from '../delegated-operation-harness'
import { type Handle, manage, read } from '../http'

const openingSlug = 'field-guide'
// Every file says which revision it came from, whatever form of address asked for it.
function openingFiles(revision: number) {
  const root = `/a/${openingSlug}`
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

// The application's facts for each person: an administrator of one group and of one they may not see, a
// global administrator, an external member, and nobody while the application is down.
const people = {
  scoped: {
    groups: ['grp-7c41', 'grp-hidden-2'],
    administration: { global: false, scopes: ['grp-7c41', 'grp-hidden-1'] },
  },
  global: { groups: ['grp-7c41'], administration: { global: true, scopes: [] } },
  member: { affiliation: 'external', groups: ['grp-1f20'] },
  outage: {},
}

// Delegated Manage pages over a synthetic application directory. Only these
// pages run on the delegated configuration; assets come from the standalone Worker.
export function delegatedJourney(assets: Handle) {
  let cookie = ''
  async function seed(person: keyof typeof people) {
    await seedFounder()
    const id = await artefact({ slug: 'field-guide', internal: 'none' })
    await db.batch([
      db.prepare("UPDATE artefacts SET title = 'Field guide' WHERE id = ?").bind(id),
      db
        .prepare(`INSERT INTO revisions (artefact_id, number, created_by, created_at, message, entry_path)
          VALUES (?1, 1, 'founder', 1, 'Seed', 'index.html')`)
        .bind(id),
      db
        .prepare(`INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
          VALUES (?1, 1, 'index.html', ?2, 1, 'text/html')`)
        .bind(id, '0'.repeat(64)),
    ])
    // References are opaque: this one differs from the team's by a space.
    const notes = await artefact({ slug: 'survey-notes', internal: 'reader' })
    await db.prepare("UPDATE artefacts SET title = 'Survey notes' WHERE id = ?").bind(notes).run()
    await grantReference(notes, 'grp-7c41 ', 'reader')
    await grantReference(id, 'grp-7c41', 'manager')
    await grantReference(id, 'grp-55b0', 'reader')
    await grantReference(id, 'grp-90aa', 'editor')
    await grantReference(id, 'grp-hidden-1', 'editor')
    await grantReference(id, 'grp-hidden-2', 'reader')
    const answer = directory(people[person], {
      'grp-7c41': { label: 'Editorial team' },
      'grp-55b0': { label: 'Équipe cartographie et relevés de terrain des itinéraires littoraux' },
      'grp-90aa': { label: 'Archived reviewers', active: false },
      'grp-1f20': { label: 'Partner reviewers', affiliation: 'external' },
      'grp-3e77': { label: 'Print team' },
      'grp-7c41 ': { label: 'Survey crew' },
      'grp-hidden-1': {},
      'grp-hidden-2': { active: false },
    })
    // The people an actor may discover; the last one is no longer eligible when confirmed.
    const candidates = {
      'user-2001': 'Camille Moreau',
      'user-2002': 'Équipe éditoriale — responsable des itinéraires littoraux et des relevés de terrain',
      'user-2003': 'Sam Rivera',
    }
    application.answer = (call) => {
      const { path, body } = call
      if (!path.endsWith('/recipients')) return answer(call)
      if (!body.search) {
        const subject = String(body.confirm)
        const eligible = subject in candidates && subject !== 'user-2003'
        return { status: 200, body: { ...body, recipient: { subject, eligible } } }
      }
      const text = body.search.text.toLowerCase()
      const recipients = Object.entries(candidates)
        .filter(([, label]) => label.toLowerCase().includes(text))
        .map(([subject, label]) => ({ subject, label }))
      return { status: 200, body: { ...body, recipients, next_cursor: null } }
    }
    if (person === 'outage') application.answer = () => 'fail'
    // Two consents of the same person, as the OAuth provider stores them.
    const connections = [
      ['web', 'https://assistant.example/oauth/client.json', 'https://assistant.example/callback'],
      ['local', `${manage}/oauth/clients/local.json`, 'http://127.0.0.1:3000/callback'],
    ]
    for (const [id, clientId, redirectUri] of connections) {
      const grant = { id, clientId, redirectUri, userId: 'reader-one', scope: ['mcp'], metadata: {} }
      const dates = { createdAt: 1_768_471_200, expiresAt: 1_769_076_000 }
      await runtime.env.OAUTH_KV.put(`grant:reader-one:${id}`, JSON.stringify({ ...grant, ...dates }))
    }
    cookie = (await signedIn('reader-one', 'user-1001')).cookie
    // Another person, for the access reset of a global administrator.
    await signedIn('camille-moreau', 'user-2001')
    await db.batch([
      db.prepare("UPDATE members SET name = 'Camille Moreau' WHERE id = 'camille-moreau'"),
      db.prepare(`UPDATE identities SET email = 'camille@forge.example', last_login_at = 1768471200000
        WHERE subject = 'user-2001'`),
    ])
    // The write guard reads the database's real clock; the fixture's own clock is fixed.
    await db.prepare('UPDATE sessions SET expires_at = 9e15').run()
  }
  async function publish(expectedRevision: number) {
    const editor = await delegated('user-editor', { groups: ['grp-7c41'] })
    await publishRevision(runtime, editor, {
      slug: openingSlug,
      mode: 'replace',
      expectedRevision,
      files: openingFiles(expectedRevision + 1),
    })
  }
  async function seedOpening() {
    await seedFounder()
    await publishRevision(runtime, await delegated('user-editor'), {
      slug: openingSlug,
      title: 'Field guide',
      mode: 'replace',
      expectedRevision: 0,
      files: openingFiles(1),
    })
    const id = await db
      .prepare('SELECT id FROM artefacts WHERE slug = ?')
      .bind(openingSlug)
      .first<string>('id')
    if (!id) throw new Error('Expected the published document')
    // The group is the reader's only access, so withdrawing it withdraws the document.
    await db.prepare(`UPDATE artefacts SET internal_access = 'none' WHERE id = ?`).bind(id).run()
    await db
      .prepare(
        `INSERT INTO redirects (from_prefix, source_slug, target_artefact_id, target_path, created_at, created_by)
        VALUES ('/a/old-guide/published/', 'old-guide', ?, 'docs/', 1, 'founder')`,
      )
      .bind(id)
      .run()
    await grantReference(id, 'grp-7c41', 'manager')
    application.answer = confirm({ groups: ['grp-7c41'] })
    cookie = (await signedIn('reader-one', 'user-1001')).cookie
    // Past the database's real clock, and still a timestamp the read cookie accepts.
    await db.prepare('UPDATE sessions SET expires_at = 9999999999999').run()
  }
  const send: Handle = async (path, init) => {
    const url = new URL(path, manage)
    const headers = new Headers(init?.headers)
    const locale = headers.get('accept-language')?.startsWith('fr') ? 'fr' : 'en'
    const target = { ...runtime, config: { ...runtime.config, locale } } as const
    if (
      url.origin === read &&
      /^\/(?:a[/~]|_forge\/(?:guest|session|room-session)(?:\/|$))/.test(url.pathname)
    ) {
      const ctx = createExecutionContext()
      const response = await readHost(new Request(url, { ...init, headers }), url, target, ctx)
      await waitOnExecutionContext(ctx)
      return response
    }
    if (
      url.origin === read ||
      !/^\/(?:account|connections|artefacts|groups|links|tokens|admin\/(?:redirects|deleted|access-reset)|view|auth\/handoff)(?:\/|$)/.test(
        url.pathname,
      )
    )
      return assets(url, init)
    headers.set('cookie', cookie)
    const request = new Request(url, { ...init, headers })
    return manageHeaders(
      url.pathname === '/auth/handoff'
        ? await manageHandoff(request, url, target)
        : await manageUi.request(request, undefined, target),
    )
  }
  return {
    seed,
    seedOpening,
    publish,
    // The application withdraws every group of the reader.
    async withdraw() {
      application.answer = confirm()
    },
    lookups: () => lookups().length,
    send,
  }
}
