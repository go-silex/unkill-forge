import { manageHeaders } from '../../src/manage/origin'
import { manageUi } from '../../src/manage/ui'
import { artefact, db, grantReference, seedFounder } from '../actor-projection-helpers'
import { application, directory, runtime, signedIn } from '../delegated-operation-harness'
import { type Handle, manage } from '../http'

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

// Delegated Manage pages over a synthetic application directory. The startup gate stays closed, so
// only these pages run on the delegated configuration; assets come from the ordinary Worker.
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
    // The write guard reads the database's real clock; the fixture's own clock is fixed.
    await db.prepare('UPDATE sessions SET expires_at = 9e15').run()
  }
  const send: Handle = async (path, init) => {
    const url = new URL(path, manage)
    if (
      !/^\/(?:account|connections|artefacts|groups|links|tokens|admin\/redirects|admin\/deleted)(?:\/|$)/.test(
        url.pathname,
      )
    )
      return assets(url, init)
    const headers = new Headers(init?.headers)
    headers.set('cookie', cookie)
    const locale = headers.get('accept-language')?.startsWith('fr') ? 'fr' : 'en'
    return manageHeaders(
      await manageUi.request(new Request(url, { ...init, headers }), undefined, {
        ...runtime,
        config: { ...runtime.config, locale },
      }),
    )
  }
  return { seed, send }
}
