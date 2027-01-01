import { env } from 'cloudflare:test'
import { expect } from 'vitest'
import type { Env } from '../src/config'
import { apiAccess, forgeTools } from './audience-fixtures'
import { addMember, createGroup, groupChange, groupFixture } from './groups-helpers'

const { DB: db } = env as typeof env & Pick<Env, 'DB'>
export const families = JSON.stringify([
  { prefix: 'client-', label: { en: 'Clients', fr: 'Clients' }, folders: true },
  { prefix: 'type-', label: { en: 'Type', fr: 'Type' } },
])
const png = 'iVBORw0KGgoAAAANBw=='

export const decoded = (value: string) => value.replaceAll('&amp;', '&')
export const slugs = (html: string) =>
  [...new Set(Array.from(html.matchAll(/href="\/view\/([^/"?#]+)"/g), ([, slug]) => slug))].sort()
export const cards = (html: string) =>
  Array.from(html.matchAll(/<a class="forge-folder" href="([^"]+)">(.*?)<\/a>/gs), ([, href, card]) => ({
    href: decoded(href),
    text: Array.from(
      card.matchAll(/<span class="forge-folder__(?:name|count)">([^<]*)/g),
      ([, text]) => text,
    ).join(' '),
    cover: /src="([^"]+)"/.exec(card)?.[1],
  }))
// The sidebar is rendered twice: for a wide window and for a phone.
export const sidebar = (html: string) =>
  Array.from(
    (/<div class="forge-nav__folders".*?<\/div>/s.exec(html)?.[0] ?? '').matchAll(
      /<a [^>]*href="([^"]+)"[^>]*>/g,
    ),
    ([tag, href]) => (tag.includes('aria-current') ? `${decoded(href)} current` : decoded(href)),
  )
export const heading = (html: string) => /<h1 class="forge-title"><span><span>([^<]*)/.exec(html)?.[1]

export async function library() {
  const fixture = await groupFixture({ CATALOGUE_FACETS: families })
  const { owner, send } = fixture
  const partners = await createGroup(owner, 'partners', 'Partner team')
  const guest = await addMember(fixture, 'folder-guest')
  await groupChange(owner, partners, 'add-member', { memberId: guest.id })
  const colleague = await addMember(fixture, 'folder-colleague', 'internal')
  const call = forgeTools(send, await apiAccess(owner))
  let updatedAt = 1000
  const publish = async (slug: string, tags: string[], shared = false, cover = false) => {
    const files = [{ path: 'index.html', content: 'fixture' }]
    expect(
      await call('publish', {
        slug,
        title: slug,
        files: cover ? [...files, { path: 'og.png', content: png, encoding: 'base64' }] : files,
        mode: 'replace',
        expectedRevision: 0,
        tags,
        audience: {
          internalAccess: 'reader',
          groups: shared ? [{ group: 'partners', access: 'reader' }] : [],
        },
      }),
    ).toMatchObject({ revision: 1 })
    await db.prepare('UPDATE artefacts SET updated_at = ? WHERE slug = ?').bind(++updatedAt, slug).run()
  }
  return { fixture, call, publish, owner, partners, guest: guest.browser, colleague: colleague.browser }
}
