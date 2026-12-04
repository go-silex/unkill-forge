import { expect, it, vi } from 'vitest'
import {
  admin,
  Browser,
  configuredEnv,
  formValue,
  type Handle,
  location,
  manage,
  provider,
  read,
  runtime,
  sessionCookie,
  setupStorage,
} from './http'
import { mockProvider, setupOidc } from './oidc'

setupStorage()
setupOidc()

const requestData = 'private-request-value'
const clientId = 'https://client.example.test/client.json'
const redirectUri = 'https://client.example.test/callback'
const clientName = '<strong>Test application</strong>'
const short = 'https://short.forge.example'
const forgeOrigins = [read, manage, short]
const localClientPath = '/oauth/clients/local.json'

async function errorCard(response: Response, status: number, referrer = 'same-origin') {
  expect(response.status).toBe(status)
  expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(response.headers.get('Referrer-Policy')).toBe(referrer)
  expect(response.headers.get('Content-Security-Policy')).toMatch(
    /^default-src 'none'; style-src 'self'; img-src 'self'; script-src 'sha256-[^']+' 'sha256-[^']+' 'sha256-[^']+'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'$/,
  )
  const body = await response.text()
  expect(body).toContain('forge-panel--error')
  expect(body).not.toContain(requestData)
  return body
}

it('offers providers in configuration order with one primary sign-in button', async () => {
  const send = runtime({
    AUTH_PROVIDERS: JSON.stringify([provider, { ...provider, id: 'backup', label: 'Backup identity' }]),
    AUTH_BACKUP_CLIENT_SECRET: crypto.randomUUID(),
  })
  const response = await send('/login')
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(response.headers.get('Content-Security-Policy')).toContain("font-src 'self'")
  const html = await response.text()
  expect(html).toContain('forge-panel--sign-in')
  expect(html.match(/<a class="forge-button[^"]*" href="\/login\/[^>]+>/g)).toEqual([
    '<a class="forge-button forge-button--primary" href="/login/team?return=%2F">',
    '<a class="forge-button" href="/login/backup?return=%2F">',
  ])
})

it('does not reflect a failed login callback, unknown path or malformed form', async () => {
  const send = runtime()
  const loginError = await errorCard(
    await send(`/login/team/callback?state=${requestData}&error_description=${requestData}`),
    400,
    'no-referrer',
  )
  expect(loginError).toContain('href="/login"')
  expect(loginError).toContain('href="/">Back to home')
  await errorCard(await send(`/${requestData}?value=${requestData}`), 404)
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const formError = await errorCard(await owner.post('/admin/members', { action: requestData }), 400)
  expect(formError).toContain('href="/artefacts"')
  const viewer = await idp.signedIn(send, 'viewer')
  await errorCard(await viewer.request(`/admin/members?value=${requestData}`), 403)
  const unavailable = runtime({
    DB: new Proxy(configuredEnv().DB, {
      get(db, key) {
        if (key === 'prepare')
          return () => {
            throw new Error(requestData)
          }
        return Reflect.get(db, key, db)
      },
    }),
  })
  await errorCard(await unavailable('/artefacts', { headers: { Cookie: owner.cookieHeader() } }), 503)
})

it('keeps protocol and machine misses plain and serves the browser HEAD without a body', async () => {
  const send = runtime()
  const browser = await send('/missing')
  const browserHeaders = Object.fromEntries(browser.headers)
  for (const path of ['/missing', '/missing/', '/oauthx']) {
    const get = path === '/missing' ? browser : await send(path)
    expect(Object.fromEntries(get.headers)).toEqual(browserHeaders)
    await errorCard(get, 404)
    const head = await send(path, { method: 'HEAD' })
    expect(head.status).toBe(404)
    expect(Object.fromEntries(head.headers)).toEqual(browserHeaders)
    expect(await head.text()).toBe('')
  }

  const { 'content-language': _language, ...plainHeaders } = browserHeaders
  const machineHeaders = { ...plainHeaders, 'content-type': 'text/plain; charset=UTF-8' }
  for (const [path, methods] of [
    ['/_forge/session', ['GET', 'HEAD']],
    ['/oauth/clients/local.json', ['OPTIONS', 'HEAD']],
    ['/OAuth/x', ['GET', 'HEAD']],
    ['/oauth%2Ftoken', ['GET', 'HEAD']],
    ['/oauth%252Ftoken', ['GET', 'HEAD']],
    ['/oauth%5Ctoken', ['GET', 'HEAD']],
    ['/mcp/', ['GET', 'HEAD']],
    ['/mcp%00', ['GET', 'HEAD']],
    ['/x%2F%2e%2e%2Foauth/token', ['GET', 'HEAD']],
    ['//oauth/token', ['GET', 'HEAD']],
    ['/LOGIN/team/backchannel-logout', ['GET', 'HEAD']],
    ['/bad%zz', ['GET', 'HEAD']],
    ['/not%20found', ['GET', 'HEAD']],
    ['/introuvée', ['GET', 'HEAD']],
    [`/${'x'.repeat(600)}`, ['GET', 'HEAD']],
  ] as const) {
    for (const method of methods) {
      const response = await send(`${manage}${path}`, { method })
      expect(response.status, `${method} ${path}`).toBe(404)
      expect(Object.fromEntries(response.headers), `${method} ${path}`).toEqual(machineHeaders)
      expect(await response.text()).toBe(method === 'HEAD' ? '' : 'Not found')
    }
  }

  const loginHeaders = {
    ...plainHeaders,
    'content-type': 'text/plain;charset=UTF-8',
    'referrer-policy': 'no-referrer',
  }
  for (const path of [
    '/login/team/backchannel-logout',
    '/login/team/backchannel-logout/',
    '/login/TEAM/BACKCHANNEL-LOGOUT',
    '/login/team%2Fbackchannel-logout',
    '/login/team%252Fbackchannel-logout',
    '/login//team//backchannel-logout',
    '/login/%zz',
  ]) {
    for (const method of ['GET', 'HEAD']) {
      const response = await send(path, { method })
      expect(response.status, `${method} ${path}`).toBe(404)
      expect(Object.fromEntries(response.headers), `${method} ${path}`).toEqual(loginHeaders)
      expect(await response.text()).toBe(method === 'HEAD' ? '' : 'Not found')
    }
  }
  await errorCard(await send('/login/team/backchannel-logoutx'), 404, 'no-referrer')
})

it('renders login and consent storage outages but leaves the logout failure plain', async () => {
  const send = runtime()
  const idp = mockProvider()
  const guest = new Browser(send)
  const callback = await idp.issue(await idp.begin(guest), 'example-user')
  const owner = await idp.signedIn(send, admin)
  const localClientId = `${manage}/oauth/clients/local.json`
  const providerFetch = fetch
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    input === localClientId ? send(localClientId) : providerFetch(input, init),
  )
  const localPath = new URL(authPath(localClientId), manage)
  localPath.searchParams.set('redirect_uri', 'http://127.0.0.1:7777/callback')
  const consentPage = await owner.request(localPath)
  expect(consentPage.status).toBe(200)
  const consent = formValue(await consentPage.text(), 'consent')
  let fault = /INSERT INTO login_flows/
  const unavailable = runtime({
    DB: new Proxy(configuredEnv().DB, {
      get(db, key) {
        if (key === 'prepare')
          return (sql: string) => {
            if (fault.test(sql)) throw new Error(requestData)
            return db.prepare(sql)
          }
        return Reflect.get(db, key, db)
      },
    }),
  })
  const start = await unavailable('/login/team')
  const { 'content-language': _language, ...referenceHeaders } = Object.fromEntries(start.headers)
  await errorCard(start, 503)
  fault = /DELETE FROM login_flows WHERE state_hash/
  await errorCard(await unavailable(callback, { headers: { Cookie: guest.cookieHeader() } }), 503)

  const headers = { Cookie: owner.cookieHeader(), Origin: manage }
  fault = /INSERT INTO oauth_consents/
  await errorCard(await unavailable(localPath, { headers }), 503)
  fault = /DELETE FROM oauth_consents WHERE token_hash/
  await errorCard(
    await unavailable('/authorize', {
      method: 'POST',
      headers,
      body: new URLSearchParams({ consent, decision: 'deny' }),
    }),
    503,
  )

  fault = /sessions/
  const logout = await unavailable('/logout', { method: 'POST', headers })
  expect(logout.status).toBe(503)
  expect(Object.fromEntries(logout.headers)).toEqual({
    ...referenceHeaders,
    'content-type': 'text/plain;charset=UTF-8',
  })
  expect(await logout.text()).toBe('Forge is unavailable')
})

it('keeps HEAD body-less and leaves machine logout and consent method errors plain', async () => {
  const send = runtime()
  for (const path of ['/missing', `${read}/missing`, '/login/team/callback']) {
    const response = await send(path, { method: 'HEAD' })
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
  }
  const head = await send('/authorize', { method: 'HEAD' })
  expect(head.status).toBe(405)
  expect(head.headers.get('Allow')).toBe('GET, POST')
  expect(await head.text()).toBe('')
  const wrongMethod = await send('/authorize', { method: 'PUT' })
  expect(wrongMethod.status).toBe(405)
  expect(wrongMethod.headers.get('Allow')).toBe('GET, POST')
  expect(wrongMethod.headers.get('Content-Type')).toMatch(/^text\/plain/)
  expect(await wrongMethod.text()).toBe('Method not allowed')
  const backchannel = await send('/login/team/backchannel-logout', {
    method: 'POST',
    body: new URLSearchParams({ logout_token: 'a'.repeat(17 * 1024) }),
  })
  expect(backchannel.status).toBe(413)
  expect(backchannel.headers.get('Content-Type')).toMatch(/^text\/plain/)
  expect(await backchannel.text()).toBe('Logout request body exceeds 16 KiB')
})

it('shows the same pending account and local sign-out form at home and consent', async () => {
  const send = runtime({ AUTH_PROVIDERS: JSON.stringify([{ ...provider, autoJoinRole: undefined }]) })
  const viewer = await mockProvider().signedIn(send, 'awaiting-approval')
  const home = await viewer.request('/')
  const authorize = await viewer.request(`/authorize?state=${requestData}`)
  expect(home.status).toBe(200)
  expect(authorize.status).toBe(403)
  expect(authorize.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
  expect(authorize.headers.get('Cache-Control')).toBe('no-store')
  expect(authorize.headers.get('Referrer-Policy')).toBe('same-origin')
  const html = await home.text()
  expect(html).toContain('forge-panel--pending')
  expect(html).toContain('awaiting-approval@example.test')
  const form = html.match(/<form class="forge-action" action="([^"]+)" method="(post)">([\s\S]*?)<\/form>/)
  expect(form?.[1]).toBe('/logout')
  expect(form?.[3]).not.toContain('<input')
  expect(await authorize.text()).toBe(html)
  const signedOut = await viewer.request(form?.[1] ?? '', {
    method: form?.[2].toUpperCase(),
    headers: { Origin: manage },
  })
  expect(signedOut.status).toBe(303)
  expect(location(signedOut).pathname).toBe('/login')
  expect(viewer.cookie(sessionCookie)).toBeUndefined()
  expect(location(await viewer.request('/')).pathname).toBe('/login')
})

function authPath(id = clientId, state = requestData, callback = redirectUri) {
  return `/authorize?${new URLSearchParams({
    client_id: id,
    redirect_uri: callback,
    response_type: 'code',
    state,
    code_challenge: 'a'.repeat(43),
    code_challenge_method: 'S256',
    resource: `${manage}/mcp`,
    scope: 'mcp',
  })}`
}

it('renders consent with the metadata domain and retains the bound Deny form', async () => {
  const send = runtime()
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const otherSession = await idp.signedIn(send, admin)
  const providerFetch = fetch
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    input === clientId
      ? Promise.resolve(
          Response.json({ client_id: clientId, client_name: clientName, redirect_uris: [redirectUri] }),
        )
      : providerFetch(input, init),
  )
  const state = requestData.padEnd(5_000, 'x')
  const path = authPath(clientId, state)
  expect(path.length).toBeGreaterThan(4096)
  const response = await owner.request(path)
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(response.headers.get('Referrer-Policy')).toBe('same-origin')
  expect(response.headers.get('Content-Security-Policy')).toContain(
    "form-action 'self' https://client.example.test",
  )
  const html = await response.text()
  expect(html).toContain('forge-facts')
  expect(html).toContain(
    '<span class="forge-badge forge-badge--ok">Metadata retrieved via this domain</span>',
  )
  expect(html).toContain('<code>client.example.test</code>')
  expect(html).toContain(`${admin} (admin)`)
  expect(html).toContain('&lt;strong&gt;Test application&lt;/strong&gt;')
  expect(html).not.toContain(clientName)
  expect(html).not.toContain(requestData)
  const switchForm = html.match(/<form class="forge-language-switch"[^>]*>.*?<\/form>/s)?.[0] ?? ''
  const switchToken = formValue(switchForm, 'consent')
  expect(switchToken).toBe(formValue(html, 'consent'))
  expect(switchToken).toMatch(/^[\w-]{43}$/)
  const body = new URLSearchParams({ language: 'fr', consent: switchToken })
  const headers = { Origin: manage, Referer: `${manage}/` }
  const wrongSession = await otherSession.request('/_forge/language', { method: 'POST', headers, body })
  expect(wrongSession.status).toBe(400)
  expect(wrongSession.headers.has('Set-Cookie')).toBe(false)
  const changed = await owner.request('/_forge/language', { method: 'POST', headers, body })
  expect(changed.status).toBe(303)
  expect(changed.headers.get('Location')).toBe(path)
  const resumed = await owner.request(location(changed))
  expect(resumed.headers.get('Content-Language')).toBe('fr')
  const french = await resumed.text()
  expect(french).toContain('<html lang="fr">')
  expect(french).toContain(
    '<span class="forge-badge forge-badge--ok">Métadonnées récupérées via ce domaine</span>',
  )
  expect(french).not.toContain(state)
  expect(html).toMatch(
    /method="post" action="\/authorize".*name="decision" value="deny".*name="decision" value="approve"/s,
  )
  const consent = formValue(french, 'consent')
  expect(consent).not.toBe(switchToken)
  await errorCard(await owner.post('/authorize', { consent: switchToken, decision: 'deny' }), 400)
  await errorCard(await owner.post('/authorize', { consent, decision: requestData }), 400)
  const denied = await owner.post('/authorize', { consent, decision: 'deny', state: 'ignored' })
  expect(denied.status).toBe(303)
  expect(location(denied)).toMatchObject({ origin: 'https://client.example.test', pathname: '/callback' })
  expect(location(denied).searchParams.get('state')).toBe(state)
  expect(location(denied).searchParams.get('error')).toBe('access_denied')
  await errorCard(await owner.post('/authorize', { consent, decision: 'deny' }), 400)
})

async function expectOriginRefusal(response: Response) {
  expect(response.headers.has('Location')).toBe(false)
  const html = await errorCard(response, 400)
  expect(html).toContain('Invalid authorization request')
  expect(html).not.toContain('action="/authorize"')
  expect(html).not.toContain('name="consent"')
}

it('refuses Forge-origin client IDs before fetching metadata for signed-in consent', async () => {
  const send = runtime({ SHORT_ORIGIN: short })
  const owner = await mockProvider().signedIn(send, admin)
  const outbound = vi.fn(async () => new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', outbound)
  const local = `${manage}${localClientPath}`
  for (const id of [
    ...forgeOrigins.map((origin) => `${origin}/client.json`),
    `${local}?test=1`,
    `${local}#test`,
    `${manage}/oauth/clients/other.json`,
    `${read}${localClientPath}`,
    `${manage}/oauth/clients/Local.json`,
    `${manage.toUpperCase()}${localClientPath}`,
    `${manage}/oauth/clients/%6cocal.json`,
  ]) {
    await expectOriginRefusal(await owner.request(authPath(id)))
    expect(outbound, id).not.toHaveBeenCalled()
  }
})

async function replaceConsentRequest(path: string) {
  const updated = await configuredEnv()
    .DB.prepare('UPDATE oauth_consents SET request_url = ?')
    .bind(new URL(path, manage).href)
    .run()
  expect(updated.meta.changes).toBe(1)
}

async function expectNoAuthorizationGrant() {
  const { keys } = await configuredEnv().OAUTH_KV.list({ prefix: 'grant:' })
  expect(keys).toEqual([])
}

it('refuses persisted Forge-origin client IDs before reparsing approval', async () => {
  const send = runtime({ SHORT_ORIGIN: short, ALLOW_DCR: 'true' })
  const owner = await mockProvider().signedIn(send, admin)
  const outbound = vi.fn(async () => new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', outbound)
  for (const origin of forgeOrigins) {
    const consent = await registeredConsent(send, owner)
    await replaceConsentRequest(authPath(`${origin}/client.json`))
    await expectOriginRefusal(await owner.post('/authorize', { consent, decision: 'approve' }))
    expect(outbound, origin).not.toHaveBeenCalled()
    await expectNoAuthorizationGrant()
  }
})

it.each(['CIMD', 'DCR'])('refuses Forge-origin callbacks on GET and POST consent for %s', async (kind) => {
  const send = runtime({ SHORT_ORIGIN: short, ALLOW_DCR: 'true' })
  const owner = await mockProvider().signedIn(send, admin)
  const ownCallbacks = forgeOrigins.map((origin) => `${origin}/callback`)
  const callbacks = [redirectUri, ...ownCallbacks]
  const externalId = 'https://client.example.test/consent-client.json'
  const id = kind === 'CIMD' ? externalId : await registerConsentClient(send, callbacks)
  const outbound = vi.fn(async (input: RequestInfo | URL) =>
    input === externalId
      ? Response.json({ client_id: externalId, client_name: clientName, redirect_uris: callbacks })
      : new Response(null, { status: 503 }),
  )
  vi.stubGlobal('fetch', outbound)
  for (const callback of ownCallbacks) {
    const allowed = await owner.request(authPath(id))
    expect(allowed.status).toBe(200)
    const consent = formValue(await allowed.text(), 'consent')
    const fetchesBeforeRefusal = outbound.mock.calls.length
    if (kind === 'CIMD') expect(fetchesBeforeRefusal).toBeGreaterThan(0)

    const refused = authPath(id, requestData, callback)
    await expectOriginRefusal(await owner.request(refused))
    expect(outbound, callback).toHaveBeenCalledTimes(fetchesBeforeRefusal)

    await replaceConsentRequest(refused)
    await expectOriginRefusal(await owner.post('/authorize', { consent, decision: 'approve' }))
    expect(outbound, callback).toHaveBeenCalledTimes(fetchesBeforeRefusal)
    await expectNoAuthorizationGrant()
  }
})

it('keeps malformed, unresolvable and unavailable authorization requests distinct', async () => {
  const send = runtime({ ALLOW_DCR: 'true' })
  const owner = await mockProvider().signedIn(send, admin)
  await errorCard(await owner.request(`/authorize?state=${requestData}`), 400)
  await errorCard(await owner.request(authPath(requestData)), 400)
  const providerFetch = fetch
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    input === clientId
      ? Promise.resolve(new Response(requestData, { status: 503 }))
      : providerFetch(input, init),
  )
  await errorCard(await owner.request(authPath()), 503)
  // Simulate failure to resolve the client when the stored authorization is parsed again on POST.
  for (const [id, status] of [
    [requestData, 400],
    [clientId, 503],
  ] as const) {
    const consent = await registeredConsent(send, owner)
    await configuredEnv()
      .DB.prepare('UPDATE oauth_consents SET request_url = ?')
      .bind(new URL(authPath(id), manage).href)
      .run()
    await errorCard(await owner.post('/authorize', { consent, decision: 'approve' }), status)
  }
  const unsupported = await owner.request('/authorize', {
    method: 'POST',
    headers: { Origin: manage },
    body: requestData,
  })
  await errorCard(unsupported, 400)
})

async function registerConsentClient(send: Handle, callbacks = [redirectUri]) {
  const registered = await send('/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: callbacks, token_endpoint_auth_method: 'none' }),
  })
  expect(registered.status).toBe(201)
  const { client_id } = await registered.json<{ client_id: string }>()
  return client_id
}

async function consentFrom(response: Response) {
  expect(response.status).toBe(200)
  return formValue(await response.text(), 'consent')
}

async function registeredConsent(send: Handle, owner: Browser) {
  return consentFrom(await owner.request(authPath(await registerConsentClient(send))))
}

const capacityCopy = {
  en: 'Too many pending authorizations. Try authorizing again later.',
  fr: 'Trop d’autorisations en attente. Réessayez plus tard.',
}

async function expectConsentRefusal(response: Response, status: 400 | 503, locale: string, copy: string) {
  expect(response.headers.has('Location')).toBe(false)
  expect(response.headers.get('Content-Language')).toBe(locale)
  const html = await errorCard(response, status)
  expect(html).toContain(`<html lang="${locale}">`)
  expect(html).toContain(copy)
  expect(html).toContain('action="/_forge/language"')
  expect(html).not.toContain('action="/authorize"')
  expect(html).not.toContain('/authorize?')
  expect(html).not.toContain('name="consent"')
  expect(html).not.toContain('name="decision"')
  return html
}

function consentCount() {
  return configuredEnv().DB.prepare('SELECT count(*) FROM oauth_consents').first<number>('count(*)')
}

async function expectDenied(browser: Browser, consent: string) {
  const response = await browser.post('/authorize', { consent, decision: 'deny' })
  expect(response.status).toBe(303)
  const target = location(response)
  expect(target.origin + target.pathname).toBe(redirectUri)
  expect(target.searchParams.get('state')).toBe(requestData)
  expect(target.searchParams.get('error')).toBe('access_denied')
}

it('allows a complete authorization URL of exactly 16 KiB and rejects one byte more locally', async () => {
  const send = runtime()
  const owner = await mockProvider().signedIn(send, admin)
  const outbound = vi.fn(async () =>
    Response.json({ client_id: clientId, client_name: clientName, redirect_uris: [redirectUri] }),
  )
  vi.stubGlobal('fetch', outbound)

  const url = new URL(authPath(), manage)
  url.searchParams.set('sizing', 'é')
  const encoder = new TextEncoder()
  const atLimit = new URL(url.href + 'a'.repeat(16_384 - encoder.encode(url.href).byteLength))
  const overLimit = new URL(`${atLimit.href}a`)
  expect(atLimit.search).toContain('sizing=%C3%A9')
  expect(encoder.encode(atLimit.href).byteLength).toBe(16_384)
  expect(encoder.encode(overLimit.href).byteLength).toBe(16_385)
  for (const [locale, copy] of [
    ['en', 'Authorization URL exceeds 16 KiB'],
    ['fr', 'L’URL d’autorisation dépasse 16 Kio'],
  ] as const) {
    const response = await owner.request(overLimit, { headers: { 'Accept-Language': locale } })
    const html = await expectConsentRefusal(response, 400, locale, copy)
    expect(html).not.toContain('sizing=')
    expect(html).not.toContain(clientId)
    expect(html).not.toContain(redirectUri)
  }
  expect(outbound).not.toHaveBeenCalled()
  expect(await consentCount()).toBe(0)

  await consentFrom(await owner.request(atLimit))
  expect(outbound).toHaveBeenCalled()
  expect(await consentCount()).toBe(1)
})

it('shares eight pending authorizations across a member’s sessions without affecting another member', async () => {
  const send = runtime({ ALLOW_DCR: 'true' })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const otherSession = await idp.signedIn(send, admin)
  const viewer = await idp.signedIn(send, 'viewer')
  const path = authPath(await registerConsentClient(send))
  const held = await consentFrom(await owner.request(path))
  const switchable = await consentFrom(await otherSession.request(path))
  for (let i = 0; i < 3; i++) {
    await consentFrom(await owner.request(path))
    await consentFrom(await otherSession.request(path))
  }
  await expectConsentRefusal(await owner.request(path), 503, 'en', capacityCopy.en)
  await expectConsentRefusal(
    await otherSession.request(path, { headers: { 'Accept-Language': 'fr' } }),
    503,
    'fr',
    capacityCopy.fr,
  )
  await consentFrom(await viewer.request(path))

  const changed = await otherSession.request('/_forge/language', {
    method: 'POST',
    headers: { Origin: manage, Referer: `${manage}/` },
    body: new URLSearchParams({ language: 'fr', consent: switchable }),
  })
  expect(changed.status).toBe(303)
  expect(changed.headers.get('Location')).toBe(path)
  const resumed = await otherSession.request(location(changed))
  expect(resumed.headers.get('Content-Language')).toBe('fr')
  expect(await consentFrom(resumed)).not.toBe(switchable)
  await errorCard(await otherSession.post('/authorize', { consent: switchable, decision: 'deny' }), 400)
  await expectConsentRefusal(await owner.request(path), 503, 'en', capacityCopy.en)

  await errorCard(await otherSession.post('/authorize', { consent: held, decision: 'deny' }), 400)
  await expectDenied(owner, held)
  await consentFrom(await otherSession.request(path))
})

it('prunes at most 16 oldest expired rows per request before readmitting consent', async () => {
  const send = runtime({ ALLOW_DCR: 'true' })
  const owner = await mockProvider().signedIn(send, admin)
  const id = await registerConsentClient(send)
  const path = authPath(id)
  const expiring = authPath(id, `${requestData}-expiring`)
  await consentFrom(await owner.request(expiring))
  for (let i = 0; i < 7; i++) await consentFrom(await owner.request(path))
  await expectConsentRefusal(await owner.request(path), 503, 'en', capacityCopy.en)

  const db = configuredEnv().DB
  await db.batch([
    db
      .prepare('UPDATE oauth_consents SET expires_at = 1 WHERE request_url = ?')
      .bind(new URL(expiring, manage).href),
    db
      .prepare(`
        WITH RECURSIVE numbers(n) AS (VALUES (0) UNION ALL SELECT n + 1 FROM numbers WHERE n < 16)
        INSERT INTO oauth_consents (token_hash, session_hash, request_url, expires_at)
        SELECT CASE n WHEN 1 THEN 'expired-z' WHEN 16 THEN 'expired-a' ELSE 'expired-' || n END, id_hash, ?,
          CASE WHEN n = 0 THEN 4 WHEN n IN (1, 16) THEN 3 ELSE 2 END
        FROM numbers CROSS JOIN sessions WHERE subject = ? ORDER BY n
      `)
      .bind(new URL(path, manage).href, admin),
  ])
  expect(await consentCount()).toBe(25)

  await expectConsentRefusal(await owner.request(path), 503, 'en', capacityCopy.en)
  const { results } = await db
    .prepare('SELECT token_hash FROM oauth_consents WHERE expires_at <= 4 ORDER BY rowid')
    .all<{ token_hash: string }>()
  // The newer row was inserted first; at the tied cutoff, rowid rather than token order decides.
  expect(results.map(({ token_hash }) => token_hash)).toEqual(['expired-0', 'expired-a'])
  expect(await consentCount()).toBe(9)

  await consentFrom(await owner.request(path))
  expect(await consentCount()).toBe(8)
})

it('admits only one of two simultaneous authorizations into the final global slot', async () => {
  const send = runtime({ ALLOW_DCR: 'true' })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin)
  const viewer = await idp.signedIn(send, 'viewer')
  const path = authPath(await registerConsentClient(send))
  const held = await consentFrom(await owner.request(path))
  const db = configuredEnv().DB
  const now = Date.now()
  await db.batch([
    db.prepare(`
      WITH RECURSIVE numbers(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 32)
      INSERT INTO members (id, kind, name, role, status, created_at)
      SELECT 'consent-fixture-' || n, 'human', 'Fixture', 'viewer', 'active', 0 FROM numbers
    `),
    db.prepare(`
      INSERT INTO identities (provider, subject, member_id, email_verified, last_login_at)
      SELECT 'team', id, id, 1, 0 FROM members WHERE id LIKE 'consent-fixture-%'
    `),
    db
      .prepare(`
        INSERT INTO sessions (id_hash, member_id, provider, subject, auth_time, created_at, validated_at,
          expires_at, generation)
        SELECT subject, member_id, provider, subject, ?, ?, ?, ?, 0
        FROM identities WHERE subject LIKE 'consent-fixture-%'
      `)
      .bind(now, now, now, now + 60_000),
    db
      .prepare(`
        WITH RECURSIVE slots(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM slots WHERE n < 8)
        INSERT INTO oauth_consents (token_hash, session_hash, request_url, expires_at)
        SELECT id_hash || '-' || n, id_hash, ?, ?
        FROM sessions CROSS JOIN slots WHERE subject LIKE 'consent-fixture-%'
          AND (subject <> 'consent-fixture-32' OR n <= 6)
      `)
      .bind(new URL(path, manage).href, now + 60_000),
  ])
  expect(await consentCount()).toBe(255)

  const responses = await Promise.all([owner.request(path), viewer.request(path)])
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 503])
  for (const response of responses) {
    if (response.status === 503) await expectConsentRefusal(response, 503, 'en', capacityCopy.en)
    else await consentFrom(response)
  }
  expect(await consentCount()).toBe(256)
  await expectDenied(owner, held)
  expect(await consentCount()).toBe(255)

  await db
    .prepare(`
      INSERT INTO oauth_consents (token_hash, session_hash, request_url, expires_at)
      VALUES ('consent-fixture-32-7', 'consent-fixture-32', ?, ?),
        ('consent-fixture-32-8', 'consent-fixture-32', ?, ?)
    `)
    .bind(new URL(path, manage).href, now + 60_000, new URL(path, manage).href, now + 60_000)
    .run()
  expect(await consentCount()).toBe(257)
  await expectConsentRefusal(await owner.request(path), 503, 'en', capacityCopy.en)
  expect(await consentCount()).toBe(257)
})

it('requires a fresh login if the session is revoked while consuming approval', async () => {
  const send = runtime({ ALLOW_DCR: 'true' })
  const owner = await mockProvider().signedIn(send, admin)
  const consent = await registeredConsent(send, owner)
  // Interleave revocation after the first session lookup, at the real consent-consumption seam.
  const db = configuredEnv().DB
  await db
    .prepare(`
    CREATE TRIGGER revoke_after_consent AFTER DELETE ON oauth_consents
    BEGIN UPDATE sessions SET revoked_at = unixepoch('subsec') * 1000 WHERE id_hash = OLD.session_hash; END
  `)
    .run()
  try {
    const body = await errorCard(await owner.post('/authorize', { consent, decision: 'approve' }), 401)
    expect(body).toContain('href="/login"')
  } finally {
    await db.prepare('DROP TRIGGER revoke_after_consent').run()
  }
})
