import { expect, it } from 'vitest'
import { admin, Browser, manage, read, runtime, setupStorage } from './http'
import { mockProvider, setupOidc } from './oidc'

const endpoint = '/_forge/scheme'
const cookie = '__Host-forge-scheme'
const cookieFlags = 'Secure; HttpOnly; SameSite=Lax'

setupStorage()
setupOidc()

function attribute(tag: string, name: string) {
  return new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1]
}

function schemeForms(page: string) {
  return [...page.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/g)].flatMap(([, form, body]) => {
    const buttons = [...body.matchAll(/<button\b[^>]*>/g)]
      .map(([button]) => button)
      .filter((button) => attribute(button, 'name') === 'scheme')
    return buttons.length ? [{ form, body, buttons }] : []
  })
}

function expectSchemeRoot(page: string, scheme?: string) {
  const root = /<html\b[^>]*>/.exec(page)?.[0]
  expect(root).toBeDefined()
  expect(attribute(root ?? '', 'data-forge-scheme')).toBe(scheme)
}

it('sets and clears a scheme on Manage without losing the local path', async () => {
  const browser = new Browser(runtime())
  const local = '/?q=plan&view=list#results'
  const set = await browser.post(endpoint, { scheme: 'dark', return: local })
  expect(set.status).toBe(303)
  expect(set.headers.get('Location')).toBe(local)
  expect(set.headers.get('Set-Cookie')).toBe(`${cookie}=dark; Path=/; Max-Age=31536000; ${cookieFlags}`)

  const clear = await browser.request(endpoint, {
    method: 'POST',
    headers: { Origin: manage, Referer: `${manage}/?view=list` },
    body: new URLSearchParams({ scheme: 'system' }),
  })
  expect(clear.status).toBe(303)
  expect(clear.headers.get('Location')).toBe('/?view=list')
  expect(clear.headers.get('Set-Cookie')).toBe(`${cookie}=; Path=/; Max-Age=0; ${cookieFlags}`)
  expect(browser.cookie(cookie)).toBeUndefined()
})

it('refuses invalid forms on Manage without setting a cookie', async () => {
  const send = runtime()
  const path = endpoint
  const get = await send(path)
  expect(get.status).toBe(405)
  expect(get.headers.get('Allow')).toBe('POST')
  const cases = [
    [undefined, { scheme: 'light', return: '/' }, 403],
    [`${manage}.example`, { scheme: 'light', return: '/' }, 403],
    [manage, { scheme: 'auto', return: '/' }, 400],
    [manage, { scheme: 'dark', return: '//example.test' }, 400],
    [manage, { scheme: 'dark', return: '/.%2e/%252fexample.test' }, 400],
  ] as const
  for (const [source, fields, status] of cases) {
    const response = await send(path, {
      method: 'POST',
      headers: source ? { Origin: source } : undefined,
      body: new URLSearchParams(fields),
    })
    expect(response.status).toBe(status)
    expect(response.headers.has('Set-Cookie')).toBe(false)
  }
})

it.each(['system', 'light', 'dark'] as const)('submits the Manage form and renders %s', async (scheme) => {
  const send = runtime()
  const browser = await mockProvider().signedIn(send, admin)
  const path = '/artefacts?view=list'
  if (scheme === 'system')
    expect((await browser.post(endpoint, { scheme: 'dark', return: path })).status).toBe(303)
  const initial = await browser.request(path)
  expect(initial.status).toBe(200)
  const rendered = schemeForms(await initial.text())[0]
  const button = rendered?.buttons.find((option) => attribute(option, 'value') === scheme)
  if (!button) throw new Error(`No ${scheme} button in the rendered form`)
  const action = attribute(rendered.form, 'action')
  const method = attribute(rendered.form, 'method')
  expect(action).toBe(endpoint)
  expect(method?.toLowerCase()).toBe('post')
  const submission = await browser.request(new URL(action ?? '', manage), {
    method: method?.toUpperCase(),
    headers: { Origin: manage, Referer: `${manage}${path}` },
    body: new URLSearchParams([[attribute(button, 'name') ?? '', attribute(button, 'value') ?? '']]),
  })
  expect(submission.status).toBe(303)
  expect(submission.headers.get('Location')).toBe(path)
  const shell = await browser.request(new URL(submission.headers.get('Location') ?? '', manage))
  expect(shell.status).toBe(200)
  expect(shell.headers.get('Cache-Control')).toContain('no-store')
  const catalogue = await shell.text()
  const forced = scheme === 'system' ? undefined : scheme
  expectSchemeRoot(catalogue, forced)
  const forms = schemeForms(catalogue)
  expect(forms).toHaveLength(2)
  for (const { body, buttons } of forms) {
    expect(body).toContain('<legend>Theme</legend>')
    expect(buttons).toHaveLength(3)
    for (const [choice, label] of [
      ['system', 'System'],
      ['light', 'Light'],
      ['dark', 'Dark'],
    ]) {
      const option = buttons.find((tag) => attribute(tag, 'value') === choice) ?? ''
      expect(attribute(option, 'aria-label')).toBe(label)
      expect(attribute(option, 'title')).toBe(label)
      expect(attribute(option, 'aria-pressed')).toBe(String(choice === scheme))
    }
  }
  const value = browser.cookie(cookie)
  const card = await send('/login', { headers: value ? { Cookie: `${cookie}=${value}` } : undefined })
  expect(card.status).toBe(200)
  expect(card.headers.get('Cache-Control')).toContain('no-store')
  const signIn = await card.text()
  expectSchemeRoot(signIn, forced)
  expect(schemeForms(signIn)).toHaveLength(0)
  expectSchemeRoot(await (await send('/login')).text())
})

it('ignores the scheme cookie and treats the preference route as unknown on the read host', async () => {
  const send = runtime({ PUBLIC_INDEX: 'true' })
  const headers = { Cookie: `${cookie}=dark` }
  const landing = await send(`${read}/`, { headers })
  expect(landing.status).toBe(200)
  expectSchemeRoot(await landing.text())
  const [response, unknown] = await Promise.all(
    [endpoint, '/_forge/unknown'].map((path) =>
      send(`${read}${path}`, {
        method: 'POST',
        headers: { ...headers, Origin: read },
        body: new URLSearchParams({ scheme: 'dark', return: '/' }),
      }),
    ),
  )
  expect(response.status).toBe(404)
  expect(response.status).toBe(unknown.status)
  expect(response.headers.has('Set-Cookie')).toBe(false)
  expect(response.headers.has('Location')).toBe(false)
  const notFound = await response.text()
  expect(notFound).toBe(await unknown.text())
  expectSchemeRoot(notFound)
})

it.each([false, true])('honours a scheme in a bound theme only when opted in (%s)', async (enabled) => {
  const send = runtime({
    THEME: { fetch: () => new Response(null, { status: 404 }) },
    ...(enabled ? { BRAND: '{"schemeChoice":true}' } : {}),
  })
  const browser = await mockProvider().signedIn(send, admin)
  const response = await send('/artefacts', {
    headers: { 'Accept-Language': 'fr', Cookie: `${browser.cookieHeader()}; ${cookie}=dark` },
  })
  expect(response.status).toBe(200)
  const page = await response.text()
  if (enabled) {
    expectSchemeRoot(page, 'dark')
    const [form] = schemeForms(page)
    expect(form?.body).toContain('<legend>Thème</legend>')
    const dark = form?.buttons.find((button) => attribute(button, 'value') === 'dark') ?? ''
    expect(attribute(dark, 'aria-label')).toBe('Sombre')
    expect(attribute(dark, 'title')).toBe('Sombre')
    expect(attribute(dark, 'aria-pressed')).toBe('true')
  } else {
    expectSchemeRoot(page)
    expect(schemeForms(page)).toHaveLength(0)
  }
})

it('rejects a non-boolean schemeChoice', async () => {
  expect((await runtime({ BRAND: '{"schemeChoice":"true"}' })('/login')).status).toBe(503)
})

it('ships the complete dark palette and sheet backdrops for device and forced dark', async () => {
  const style = await (await runtime()('/style.css')).text()
  const darkMedia = /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g
  const deviceRules = [...style.matchAll(darkMedia)].map(([, rules]) => rules).join('\n')
  const outsideDarkMedia = style.replace(darkMedia, '')
  const deviceRoot = String.raw`:root:not\(\[data-forge-scheme="light"\]\)`
  const forcedRoot = String.raw`:root\[data-forge-scheme="dark"\]`
  const blocks = (css: string, root: string) =>
    [...css.matchAll(new RegExp(String.raw`:where\(${root}\)\s*\{([^{}]*)\}`, 'g'))]
      .map(([, declarations]) => declarations)
      .join('\n')
  for (const palette of [blocks(deviceRules, deviceRoot), blocks(outsideDarkMedia, forcedRoot)]) {
    expect(palette).toMatch(/--forge-page:\s*#14161d\b/)
    expect(palette).toMatch(/--forge-surface:\s*#1e212a\b/)
    expect(palette).toMatch(/--forge-ink:\s*#eef0f6\b/)
    expect(palette).toMatch(/--forge-muted:\s*#b2b7c6\b/)
    expect(palette).toMatch(/--forge-hairline:\s*#373d4b\b/)
    expect(palette).toMatch(/--forge-danger:\s*#ff9da9\b/)
    expect(palette).toMatch(/--forge-focus:\s*#b9b6ff\b/)
    expect(palette).toMatch(/--forge-link:\s*#c0beff\b/)
  }
  for (const [css, root] of [
    [deviceRules, deviceRoot],
    [outsideDarkMedia, forcedRoot],
  ]) {
    const rule = new RegExp(String.raw`:where\(${root}\s+([^{}]+?)\)::backdrop\s*\{([^{}]*)\}`, 'g')
    const selectors = [...css.matchAll(rule)]
      .filter(([, , declarations]) => /\bbackground\s*:/.test(declarations))
      .map(([, selector]) => selector)
      .join('\n')
    for (const sheet of [
      '.forge-detail__aside .forge-sheet',
      '.forge-sheet:has(.forge-sheet__fields)',
      '.forge-member-section .forge-sheet',
      '.forge-admin-split .forge-sheet',
      '.forge-page-head ~ .forge-table-scroll .forge-sheet',
    ]) {
      expect(selectors).toContain(sheet)
    }
  }
  expect(blocks(outsideDarkMedia, String.raw`:root\[data-forge-scheme="light"\]`)).toMatch(
    /\bcolor-scheme\s*:\s*light\s*(?:;|$)/,
  )
  expect(blocks(outsideDarkMedia, forcedRoot)).toMatch(/\bcolor-scheme\s*:\s*dark\s*(?:;|$)/)
})

it('keeps pressed account choices highlighted in forced colours', async () => {
  const style = await (await runtime()('/style.css')).text()
  const pressed =
    /@media\s*\(forced-colors:\s*active\)\s*\{\s*:where\(\.forge-account-menu__group\)[^{]*\[aria-pressed="true"\][^{]*\{([^}]*)\}/
  const declarations = pressed.exec(style)?.[1]
  expect(declarations).toMatch(/\bbackground:\s*Highlight;/i)
  expect(declarations).toMatch(/\bcolor:\s*HighlightText;/i)
  expect(declarations).toMatch(/\bforced-color-adjust:\s*none;/i)
})
