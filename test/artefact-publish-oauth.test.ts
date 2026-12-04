import { expect, it, vi } from 'vitest'
import { forgeTools, oauthAccess, signInToRead } from './audience-fixtures'
import { admin, Browser, listedId, location, provider, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

it('publishes one private HTML file over OAuth after GitHub sign-in and reads it as a colleague', async () => {
  const send = runtime({
    AUTH_PROVIDERS: JSON.stringify([
      provider,
      { id: 'github', type: 'github', label: 'GitHub', clientId: 'github-test-client' },
    ]),
    AUTH_GITHUB_CLIENT_SECRET: crypto.randomUUID(),
  })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const colleague = await idp.signedIn(send, 'colleague')
  const publisher = new Browser(send)
  const signIn = location(await publisher.request('/login/github'))
  const upstreamToken = crypto.randomUUID()
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input === 'https://github.com/login/oauth/access_token') {
      return Response.json({ access_token: upstreamToken, token_type: 'bearer' })
    }
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${upstreamToken}`)
    if (input === 'https://api.github.com/user') return Response.json({ id: 42, login: 'author' })
    if (input === 'https://api.github.com/user/emails') {
      return Response.json([{ email: 'author@example.com', primary: true, verified: true }])
    }
    throw new Error('Unexpected GitHub request')
  })
  const query = new URLSearchParams({
    state: signIn.searchParams.get('state') ?? '',
    code: crypto.randomUUID(),
  })
  expect((await publisher.request(`/login/github/callback?${query}`)).status).toBe(302)
  const pending = await publisher.request('/')
  expect(await pending.text()).toContain('Pending access')
  const members = '/admin/members'
  const id = await listedId(owner, members, 'author@example.com')
  expect(
    (await owner.post(members, { action: 'admit', id, role: 'member', affiliation: 'internal' })).status,
  ).toBe(303)

  const call = forgeTools(send, await oauthAccess(send, publisher))
  const slug = 'one-call'
  const url = `${read}/a/${slug}/`
  const content = '<h1>One call</h1>'
  expect(await call('publish', { slug, mode: 'replace', files: [{ path: 'index.html', content }] })).toEqual({
    revision: 1,
    url,
  })
  expect(await call('get_artefact', { slug })).toMatchObject({
    visibility: 'private',
    audience: { internalAccess: 'editor' },
    owner: { id },
  })
  expect(await (await signInToRead(colleague, slug)).text()).toBe(content)
})
