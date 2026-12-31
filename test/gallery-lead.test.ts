import { expect, it } from 'vitest'
import { apiAccess, forgeTools } from './audience-fixtures'
import { admin, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const cover = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X+uoAAAAASUVORK5CYII='

it('leads the public grid with its first illustrated result, only when others follow', async () => {
  const send = runtime({ PUBLIC_INDEX: 'true' })
  const call = forgeTools(send, await apiAccess(await mockProvider().signedIn(send, admin)))
  for (const slug of ['lead-one', 'lead-two']) {
    await call('publish', {
      slug,
      title: slug,
      mode: 'replace',
      files: [
        { path: 'index.html', content: '<h1>Synthetic document</h1>' },
        { path: 'og.png', encoding: 'base64', content: cover },
      ],
      audience: { internalAccess: 'reader' },
    })
    await call('set_visibility', { slug, visibility: 'public' })
  }
  for (const [query, cards, leads] of [
    ['', 2, 1],
    ['?view=list', 2, 0],
    ['?q=lead-one', 1, 0],
  ] as const) {
    const page = await (await send(`${read}/${query}`)).text()
    expect(page.match(/class="forge-gallery__card"/g), query).toHaveLength(cards)
    expect(page.split('class="forge-gallery__read"').length - 1, query).toBe(leads)
  }
})
