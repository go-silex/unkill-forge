import { manageHeaders } from '../../src/manage/origin'
import { manageUi } from '../../src/manage/ui'
import { artefact, db, grantReference, seedFounder } from '../actor-projection-helpers'
import { application, directory, runtime, signedIn } from '../delegated-operation-harness'
import { type Handle, manage } from '../http'

// Delegated Manage pages over a synthetic application directory. The startup gate stays closed, so
// only these pages run on the delegated configuration; assets come from the ordinary Worker.
export function delegatedJourney(assets: Handle) {
  let cookie = ''
  // An administrator of the application, or the Manager of one group.
  async function seed(administrator: boolean) {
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
    await grantReference(id, 'grp-7c41', 'manager')
    await grantReference(id, 'grp-55b0', 'reader')
    await grantReference(id, 'grp-90aa', 'editor')
    await grantReference(id, 'grp-hidden-1', 'editor')
    await grantReference(id, 'grp-hidden-2', 'reader')
    application.answer = directory(
      { groups: ['grp-7c41'], administration: { global: administrator, scopes: [] } },
      {
        'grp-7c41': { label: 'Editorial team' },
        'grp-55b0': { label: 'Équipe cartographie et relevés de terrain des itinéraires littoraux' },
        'grp-90aa': { label: 'Archived reviewers', active: false },
        'grp-1f20': { label: 'Partner reviewers', affiliation: 'external' },
        'grp-3e77': { label: 'Print team' },
        'grp-hidden-1': {},
        'grp-hidden-2': { active: false },
      },
    )
    cookie = (await signedIn('reader-one', 'user-1001')).cookie
    // The write guard reads the database's real clock; the fixture's own clock is fixed.
    await db.prepare('UPDATE sessions SET expires_at = 9e15').run()
  }
  const send: Handle = async (path, init) => {
    const url = new URL(path, manage)
    if (!/^\/(?:artefacts|groups|links|admin\/redirects)(?:\/|$)/.test(url.pathname)) return assets(url, init)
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
