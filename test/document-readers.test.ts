import { expect, it } from 'vitest'
import { type DocumentReaders, documentReaders } from '../src/core/document-readers'
import { artefact, db, delegated, grantReference, seedFounder } from './actor-projection-helpers'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture } from './groups-helpers'
import { type Browser, navigation, read, setupStorage } from './http'
import { setupOidc } from './oidc'

setupStorage()
setupOidc()

const slug = 'review'
const files = [{ path: 'index.html', content: '<p>Review</p>' }]

// What the comment form offers and says, and the panel state, read from the page itself.
async function room(browser: Browser, query = '') {
  const response = await browser.request(`/view/${slug}?_forge_room=1${query}`, { headers: navigation })
  expect(response.status).toBe(200)
  const seen = { choice: '', sentences: [] as string[], panels: [] as string[], scope: '' }
  const html = await response.text()
  await new HTMLRewriter()
    .on('.forge-comments__outside > span', {
      text: ({ text }) => {
        seen.choice += text
      },
    })
    .on('.forge-comments__readers > span', {
      element: () => {
        seen.sentences.push('')
      },
      text: ({ text }) => {
        seen.sentences[seen.sentences.length - 1] += text
      },
    })
    .on('.forge-comments__composer', {
      element: (element) => {
        seen.scope = element.getAttribute('data-scope') ?? ''
      },
    })
    .on('.forge-room__panel:not([hidden])', {
      element: () => {
        seen.panels.push('open')
      },
    })
    .transform(new Response(html))
    .text()
  return { ...seen, html }
}

it('offers to show a comment outside only while someone outside can read, and names them to the team', async () => {
  const fixture = await groupFixture()
  const owner = forgeTools(fixture.send, await apiAccess(fixture.owner))
  const guest = await addMember(fixture, 'readers-guest')
  const partners = await createGroup(fixture.owner, 'partners', 'Partners')
  const board = await createGroup(fixture.owner, 'board', 'Board')
  await createGroup(fixture.owner, 'design', 'Design', 'internal')
  await groupChange(fixture.owner, partners, 'add-member', { memberId: guest.id })
  const share = (...groups: string[]) =>
    owner('set_audience', {
      slug,
      internalAccess: 'reader',
      groups: groups.map((group) => ({ group, access: 'reader' })),
    })
  await owner('publish', { slug, mode: 'replace', files, audience: { internalAccess: 'reader' } })

  const alone = { choice: '', scope: 'internal', sentences: ['Only your team can see this comment.'] }
  expect(await room(fixture.owner)).toMatchObject(alone)
  await share('design')
  expect(await room(fixture.owner)).toMatchObject(alone)

  // A group without anyone in it brings no reader.
  await share('design', 'board')
  expect(await room(fixture.owner)).toMatchObject(alone)
  await groupChange(fixture.owner, board, 'add-member', { memberId: guest.id })

  await share('design', 'partners', 'board')
  expect(await room(fixture.owner)).toMatchObject({
    scope: 'internal',
    choice: 'Also show it outside the team: Board and Partners',
    sentences: [
      'Only your team can see this comment.',
      'Your team and Board and Partners can see this comment, as can anyone given access later.',
    ],
  })
  // Someone outside learns no group name, and has no choice to make.
  const outside = await room(guest.browser)
  expect(outside).toMatchObject({
    scope: 'shared',
    choice: '',
    sentences: ['Everyone with an account who can open this document can see this comment.'],
  })
  expect(outside.html).not.toMatch(/Board|Partners/)

  // Archived groups open nothing; anyone who signs in reads a public document.
  await db.prepare("UPDATE groups SET status = 'archived'").run()
  expect(await room(fixture.owner)).toMatchObject(alone)
  await owner('set_visibility', { slug, visibility: 'public' })
  expect((await room(fixture.owner)).choice).toBe('Also show it outside the team: anyone with an account')
})

it('opens one panel from the address, ignores an unknown one and links straight to the document', async () => {
  const fixture = await groupFixture()
  await forgeTools(fixture.send, await apiAccess(fixture.owner))('publish', { slug, mode: 'replace', files })
  expect((await room(fixture.owner, '&panel=comments')).panels).toEqual(['open'])
  expect((await room(fixture.owner, '&panel=other')).panels).toEqual([])
  const plain = await room(fixture.owner)
  expect(plain.panels).toEqual([])
  expect(plain.html).toMatch(new RegExp(`<noscript><a [^>]*href="${read}/a/${slug}/"`))
})

it('knows, delegated, that an outside group of this instance reads, but never which one', async () => {
  await seedFounder()
  const actor = await delegated('user-readers', { groups: ['grp-team'] })
  const id = await artefact({ slug: 'delegated-review' })
  const outside = async (): Promise<DocumentReaders['outside']> =>
    (await documentReaders(db, actor, id)).outside
  // The audience is never told to someone who cannot read the document.
  await expect(outside()).rejects.toMatchObject({ code: 'not_found' })
  await grantReference(id, 'grp-team', 'reader')
  expect(await outside()).toBeNull()
  await grantReference(id, 'grp-elsewhere', 'reader', 'external', 'another-instance')
  expect(await outside()).toBeNull()
  await grantReference(id, 'grp-client', 'reader', 'external')
  expect(await outside()).toBe('groups')
})
